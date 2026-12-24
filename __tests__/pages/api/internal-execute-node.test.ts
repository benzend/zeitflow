/**
 * @jest-environment node
 */
import { createMocks } from "node-mocks-http";
import { signInternalRequest } from "@/lib/internal-hmac";

jest.mock("@/lib/db", () => ({
  db: {
    select: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock("@/lib/rate-limit", () => ({
  isRateLimited: jest.fn(),
}));

jest.mock("@/lib/execute-node-step", () => ({
  executeNodeStep: jest.fn(),
  outputDataFromSteps: jest.fn(() => ({})),
}));

jest.mock("@/schema", () => ({
  executionStepsTable: { idempotencyKey: "idempotency_key", executionId: "execution_id" },
  workflowExecutionsTable: { id: "id" },
  workflowNodesTable: { workflowId: "workflow_id" },
  workflowConnectionsTable: { workflowId: "workflow_id" },
}));

jest.mock("drizzle-orm", () => ({
  eq: jest.fn(),
}));

import handler from "@/pages/api/internal/execute-node";
import { isRateLimited } from "@/lib/rate-limit";

const SECRET = "unit-test-secret";

function signedRequest(body: object, overrides?: { timestamp?: string; signature?: string }) {
  const raw = JSON.stringify(body);
  const timestamp = overrides?.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature =
    overrides?.signature ?? signInternalRequest(SECRET, timestamp, raw);
  const { req, res } = createMocks({
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-zf-timestamp": timestamp,
      "x-zf-signature": signature,
    },
  });
  (req as unknown as { [Symbol.asyncIterator]: () => AsyncIterator<Buffer> })[
    Symbol.asyncIterator
  ] = async function* () {
    yield Buffer.from(raw);
  };
  return { req, res, raw };
}

describe("/api/internal/execute-node", () => {
  const originalSecret = process.env.ZF_INTERNAL_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ZF_INTERNAL_SECRET = SECRET;
    (isRateLimited as jest.Mock).mockResolvedValue(false);
  });

  afterAll(() => {
    process.env.ZF_INTERNAL_SECRET = originalSecret;
  });

  it("rejects a missing signature without consulting a session", async () => {
    const { req, res } = createMocks({ method: "POST" });
    (req as unknown as { [Symbol.asyncIterator]: () => AsyncIterator<Buffer> })[
      Symbol.asyncIterator
    ] = async function* () {
      yield Buffer.from("{}");
    };
    await handler(req, res);
    expect(res._getStatusCode()).toBe(401);
  });

  it("rejects a replayed timestamp", async () => {
    const { req, res } = signedRequest(
      { executionId: 1, nodeId: "n1", nodeType: "ai", config: {}, variables: {}, idempotencyKey: "k" },
      { timestamp: String(Math.floor(Date.now() / 1000) - 120) },
    );
    await handler(req, res);
    expect(res._getStatusCode()).toBe(401);
  });

  it("returns 429 when rate limited", async () => {
    (isRateLimited as jest.Mock).mockResolvedValue(true);
    const { req, res } = signedRequest({
      executionId: 1,
      nodeId: "n1",
      nodeType: "ai",
      config: {},
      variables: {},
      idempotencyKey: "k",
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(429);
  });
});
