/**
 * Execute a single workflow node for the Rust worker callback.
 *
 * This mirrors the per-node switch in `pages/api/workflow/[id]/execute.ts`.
 * The unflagged request path is left unchanged and does not import this file.
 */

import { chat } from "@/lib/openrouter";
import { decryptConfigSecrets } from "@/lib/encryption";
import {
  collectAvailableVariables,
  substituteVariables,
  type WorkflowConnection,
  type WorkflowNode,
} from "@/lib/workflow-engine";
import { isIntegration, getIntegrationConfigKey } from "@/lib/integrations/registry";
import { executeIntegration, buildExecutionOptions } from "@/lib/integrations/executor";
import { createIntegrationLogger } from "@/lib/integrations/logger";
import type { LogEntry } from "@/lib/integrations/types";
import { db } from "@/lib/db";

export interface ExecuteNodeStepInput {
  executionId: number;
  userId: string;
  node: WorkflowNode;
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown>;
}

export interface ExecuteNodeStepResult {
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
  outputData: Record<string, unknown>;
  logs: LogEntry[];
}

export async function executeNodeStep(
  input: ExecuteNodeStepInput,
): Promise<ExecuteNodeStepResult> {
  const { executionId, userId, node, nodes, connections, inputData } = input;
  const outputData = { ...input.outputData };
  const logs: LogEntry[] = [];
  const logger = createIntegrationLogger(node.type, node.id, executionId.toString(), {
    minLevel: "debug",
    consoleOutput: process.env.NODE_ENV !== "production",
  });

  const config = decryptConfigSecrets(JSON.parse(node.config || "{}"));

  switch (node.type) {
    case "entry": {
      if (node.entryType === "api" || node.entryType === "form" || node.entryType === "webhook") {
        outputData.userInput = inputData;
        if (inputData && typeof inputData === "object") {
          Object.assign(outputData, inputData);
        }
      }
      logs.push(...logger.getEntries());
      return { success: true, data: outputData, outputData, logs };
    }
    case "ai": {
      const aiConfig = (config.aiConfig || {}) as Record<string, string>;
      const availableVariables = collectAvailableVariables(
        node.id,
        connections,
        nodes,
        inputData,
        outputData,
      );
      const systemPrompt = aiConfig.systemPrompt
        ? substituteVariables(aiConfig.systemPrompt, availableVariables)
        : "";
      const userPrompt = aiConfig.userPrompt
        ? substituteVariables(aiConfig.userPrompt, availableVariables)
        : "";
      const aiResponse = await chat(userPrompt, aiConfig.model, { systemPrompt });
      if ("error" in aiResponse && aiResponse.error) {
        outputData[node.id] = { error: aiResponse.error };
        logs.push(...logger.getEntries());
        return {
          success: false,
          error: String(aiResponse.error),
          data: { error: aiResponse.error },
          outputData,
          logs,
        };
      }
      outputData[node.id] = { response: aiResponse.text };
      logs.push(...logger.getEntries());
      return {
        success: true,
        data: { response: aiResponse.text },
        outputData,
        logs,
      };
    }
    case "scheduler": {
      logger.warn("Scheduler node not yet implemented");
      logs.push(...logger.getEntries());
      return { success: true, data: {}, outputData, logs };
    }
    case "review": {
      logger.warn("Review node not yet implemented");
      logs.push(...logger.getEntries());
      return { success: true, data: {}, outputData, logs };
    }
    default: {
      if (!isIntegration(node.type)) {
        logger.warn(`Unknown node type: ${node.type}`);
        logs.push(...logger.getEntries());
        return { success: true, data: {}, outputData, logs };
      }

      const configKey = getIntegrationConfigKey(node.type);
      const integrationConfig = configKey ? config[configKey] || {} : {};
      const integrationVariables = collectAvailableVariables(
        node.id,
        connections,
        nodes,
        inputData,
        outputData,
      );
      const execOptions = buildExecutionOptions({
        nodeType: node.type,
        nodeConfig: integrationConfig,
        userId,
        executionId: executionId.toString(),
        nodeId: node.id,
        collectedVariables: integrationVariables,
        db,
      });
      const result = await executeIntegration(execOptions);
      logs.push(...result.logger.getEntries());
      if (!result.success) {
        outputData[node.id] = { error: result.error };
        logs.push(...logger.getEntries());
        return {
          success: false,
          error: result.error,
          data: { error: result.error },
          outputData,
          logs,
        };
      }
      const data = { success: true, ...(result.data || {}) };
      outputData[node.id] = data;
      logs.push(...logger.getEntries());
      return { success: true, data, outputData, logs };
    }
  }
}

/**
 * Rebuild `outputData` from succeeded steps so a callback can collect the
 * same upstream variables `execute.ts` would have in memory.
 */
export function outputDataFromSteps(
  steps: Array<{ nodeId: string; status: string; output: string | null }>,
  nodes: WorkflowNode[],
  inputData: Record<string, unknown>,
): Record<string, unknown> {
  const outputData: Record<string, unknown> = {};
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  for (const step of steps) {
    if (step.status !== "succeeded" || !step.output) {
      continue;
    }
    const node = nodeById.get(step.nodeId);
    let parsed: unknown;
    try {
      parsed = JSON.parse(step.output);
    } catch {
      continue;
    }
    if (node?.type === "entry") {
      if (parsed && typeof parsed === "object") {
        Object.assign(outputData, parsed);
      } else {
        outputData.userInput = inputData;
        Object.assign(outputData, inputData);
      }
      continue;
    }
    outputData[step.nodeId] = parsed;
  }
  return outputData;
}
