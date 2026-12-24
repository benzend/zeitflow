import type { NextApiRequest, NextApiResponse } from "next";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  executionStepsTable,
  workflowConnectionsTable,
  workflowExecutionsTable,
  workflowNodesTable,
} from "@/schema";
import { isRateLimited } from "@/lib/rate-limit";
import { verifyInternalRequest } from "@/lib/internal-hmac";
import {
  executeNodeStep,
  outputDataFromSteps,
} from "@/lib/execute-node-step";
import type { WorkflowConnection, WorkflowNode } from "@/lib/workflow-engine";

export const config = {
  api: {
    bodyParser: false,
  },
};

interface CallbackBody {
  executionId: number;
  nodeId: string;
  nodeType: string;
  config: unknown;
  variables: Record<string, unknown>;
  idempotencyKey: string;
  userId?: string;
  inputData?: Record<string, unknown>;
  entryType?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const clientIp =
    (typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0]?.trim()
      : undefined) ||
    req.socket.remoteAddress ||
    "unknown";

  if (
    await isRateLimited({
      key: `${clientIp}:internal-execute-node`,
      windowMs: 60_000,
      maxRequests: 600,
    })
  ) {
    return res.status(429).json({ success: false, error: "Rate limited" });
  }

  const rawBody = await readRawBody(req);
  const verified = verifyInternalRequest({
    secret: process.env.ZF_INTERNAL_SECRET,
    timestampHeader: req.headers["x-zf-timestamp"],
    signatureHeader: req.headers["x-zf-signature"],
    body: rawBody,
  });
  if (!verified.ok) {
    return res.status(401).json({ success: false, error: verified.error });
  }

  let body: CallbackBody;
  try {
    body = JSON.parse(rawBody) as CallbackBody;
  } catch {
    return res.status(400).json({ success: false, error: "Invalid JSON" });
  }

  if (
    !body ||
    typeof body.executionId !== "number" ||
    typeof body.nodeId !== "string" ||
    typeof body.idempotencyKey !== "string"
  ) {
    return res.status(400).json({ success: false, error: "Invalid callback payload" });
  }

  const existing = await db
    .select()
    .from(executionStepsTable)
    .where(eq(executionStepsTable.idempotencyKey, body.idempotencyKey))
    .limit(1);
  if (existing[0]?.status === "succeeded" && existing[0].output) {
    try {
      const data = JSON.parse(existing[0].output) as Record<string, unknown>;
      return res.status(200).json({ success: true, data });
    } catch {
      return res.status(200).json({ success: true, data: {} });
    }
  }

  const [execution] = await db
    .select()
    .from(workflowExecutionsTable)
    .where(eq(workflowExecutionsTable.id, body.executionId))
    .limit(1);
  if (!execution) {
    return res.status(404).json({ success: false, error: "Execution not found" });
  }

  const dbNodes = await db
    .select()
    .from(workflowNodesTable)
    .where(eq(workflowNodesTable.workflowId, execution.workflowId));
  const dbConnections = await db
    .select()
    .from(workflowConnectionsTable)
    .where(eq(workflowConnectionsTable.workflowId, execution.workflowId));

  const nodes: WorkflowNode[] = dbNodes.map((node) => ({
    id: node.id,
    type: node.type,
    label: node.label,
    entryType: node.entryType || undefined,
    config: node.config || undefined,
  }));
  const connections: WorkflowConnection[] = dbConnections.map((conn) => ({
    id: conn.id.toString(),
    fromNodeId: conn.fromNodeId,
    toNodeId: conn.toNodeId,
    sourceHandle: conn.sourceHandle,
    targetHandle: conn.targetHandle,
  }));

  const node = nodes.find((item) => item.id === body.nodeId);
  if (!node) {
    return res.status(404).json({ success: false, error: "Node not found" });
  }

  const steps = await db
    .select()
    .from(executionStepsTable)
    .where(eq(executionStepsTable.executionId, execution.id));

  let inputData: Record<string, unknown> = body.inputData || {};
  if (execution.inputData) {
    try {
      inputData = JSON.parse(execution.inputData) as Record<string, unknown>;
    } catch {
      inputData = {};
    }
  }

  const outputData = outputDataFromSteps(steps, nodes, inputData);

  try {
    const result = await executeNodeStep({
      executionId: execution.id,
      userId: execution.userId,
      node,
      nodes,
      connections,
      inputData,
      outputData,
    });
    if (!result.success) {
      return res.status(200).json({
        success: false,
        error: result.error || "Node execution failed",
        data: result.data,
      });
    }
    return res.status(200).json({
      success: true,
      data: result.data ?? {},
    });
  } catch (error) {
    console.error("Internal execute-node error:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to execute node",
    });
  }
}

async function readRawBody(req: NextApiRequest): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
