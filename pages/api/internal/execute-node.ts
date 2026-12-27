import type { NextApiRequest, NextApiResponse } from "next";
import { and, eq } from "drizzle-orm";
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

/** Hard cap while streaming the raw callback body. */
export const MAX_CALLBACK_BODY_BYTES = 1_048_576;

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

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload too large");
    this.name = "PayloadTooLargeError";
  }
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  let rawBody: string;
  try {
    rawBody = await readRawBody(req, MAX_CALLBACK_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return res.status(413).json({ success: false, error: "Payload too large" });
    }
    throw error;
  }

  // Authenticate before touching the rate limiter so unsigned traffic cannot
  // exhaust the 600 rpm bucket that legitimate workers share.
  const verified = verifyInternalRequest({
    secret: process.env.ZF_INTERNAL_SECRET,
    timestampHeader: req.headers["x-zf-timestamp"],
    signatureHeader: req.headers["x-zf-signature"],
    body: rawBody,
  });
  if (!verified.ok) {
    return res.status(401).json({ success: false, error: verified.error });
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

  const [execution] = await db
    .select()
    .from(workflowExecutionsTable)
    .where(eq(workflowExecutionsTable.id, body.executionId))
    .limit(1);
  if (!execution) {
    return res.status(404).json({ success: false, error: "Execution not found" });
  }
  if (execution.engine !== "rust") {
    return res.status(409).json({
      success: false,
      error: "Execution is not running on the Rust engine",
    });
  }

  const existing = await db
    .select()
    .from(executionStepsTable)
    .where(
      and(
        eq(executionStepsTable.idempotencyKey, body.idempotencyKey),
        eq(executionStepsTable.executionId, body.executionId),
        eq(executionStepsTable.nodeId, body.nodeId),
      ),
    )
    .limit(1);
  if (existing[0]?.status === "succeeded" && existing[0].output) {
    try {
      const data = JSON.parse(existing[0].output) as Record<string, unknown>;
      return res.status(200).json({ success: true, data });
    } catch {
      return res.status(200).json({ success: true, data: {} });
    }
  }

  if (execution.status !== "running") {
    return res.status(409).json({
      success: false,
      error: "Execution is not running",
    });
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

async function readRawBody(
  req: NextApiRequest,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string") {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buffer.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
