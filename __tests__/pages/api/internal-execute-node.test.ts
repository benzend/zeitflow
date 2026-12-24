/**
 * @jest-environment node
 */
import { createMocks } from "node-mocks-http";
import { signInternalRequest } from "@/lib/internal-hmac";

const mockSelect = jest.fn();

jest.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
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
  executionStepsTable: {
    idempotencyKey: "idempotency_key",
    executionId: "execution_id",
    nodeId: "node_id",
  },
  workflowExecutionsTable: { id: "id" },
  workflowNodesTable: { workflowId: "workflow_id" },
  workflowConnectionsTable: { workflowId: "workflow_id" },
}));

jest.mock("drizzle-orm", () => ({
  eq: jest.fn(),
  and: jest.fn(),
}));

import handler, { MAX_CALLBACK_BODY_BYTES } from "@/pages/api/internal/execute-node";
import { isRateLimited } from "@/lib/rate-limit";
import { executeNodeStep } from "@/lib/execute-node-step";

const SECRET = "unit-test-secret";

function attachBody(req: unknown, raw: string | Buffer) {
  (req as { [Symbol.asyncIterator]: () => AsyncIterator<Buffer> })[
    Symbol.asyncIterator
  ] = async function* () {
    yield typeof raw === "string" ? Buffer.from(raw) : raw;
  };
}

function signedRequest(
  body: object,
  overrides?: { timestamp?: string; signature?: string; contentLength?: string },
) {
  const raw = JSON.stringify(body);
  const timestamp = overrides?.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature =
    overrides?.signature ?? signInternalRequest(SECRET, timestamp, raw);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-zf-timestamp": timestamp,
    "x-zf-signature": signature,
  };
  if (overrides?.contentLength) {
    headers["content-length"] = overrides.contentLength;
  }
  const { req, res } = createMocks({
    method: "POST",
    headers,
  });
  attachBody(req, raw);
  return { req, res, raw };
}

function selectLimit(rows: unknown[]) {
  return {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue(rows),
      }),
    }),
  };
}

function selectWhere(rows: unknown[]) {
  return {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockResolvedValue(rows),
    }),
  };
}

const runningRustExecution = {
  id: 1,
  workflowId: 9,
  userId: "user-1",
  status: "running",
  engine: "rust",
  inputData: "{}",
};

const callbackBody = {
  executionId: 1,
  nodeId: "n1",
  nodeType: "ai",
  config: {},
  variables: {},
  idempotencyKey: "k",
};

describe("/api/internal/execute-node", () => {
  const originalSecret = process.env.ZF_INTERNAL_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ZF_INTERNAL_SECRET = SECRET;
    (isRateLimited as jest.Mock).mockResolvedValue(false);
    (executeNodeStep as jest.Mock).mockResolvedValue({
      success: true,
      data: { ok: true },
    });
  });

  afterAll(() => {
    process.env.ZF_INTERNAL_SECRET = originalSecret;
  });

  it("rejects a missing signature without consulting a session", async () => {
    const { req, res } = createMocks({ method: "POST" });
    attachBody(req, "{}");
    await handler(req, res);
    expect(res._getStatusCode()).toBe(401);
    expect(isRateLimited).not.toHaveBeenCalled();
  });

  it("rejects a replayed timestamp", async () => {
    const { req, res } = signedRequest(callbackBody, {
      timestamp: String(Math.floor(Date.now() / 1000) - 120),
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(401);
    expect(isRateLimited).not.toHaveBeenCalled();
  });

  it("does not consume the rate-limit bucket for unsigned requests", async () => {
    (isRateLimited as jest.Mock).mockResolvedValue(true);
    const { req, res } = createMocks({ method: "POST" });
    attachBody(req, "{}");
    await handler(req, res);
    expect(res._getStatusCode()).toBe(401);
    expect(isRateLimited).not.toHaveBeenCalled();
  });

  it("returns 413 when the raw body exceeds the size cap", async () => {
    const { req, res } = signedRequest(callbackBody, {
      contentLength: String(MAX_CALLBACK_BODY_BYTES + 1),
    });
    await handler(req, res);
    expect(res._getStatusCode()).toBe(413);
    expect(isRateLimited).not.toHaveBeenCalled();
  });

  it("returns 413 when the streamed body exceeds the size cap", async () => {
    const oversized = Buffer.alloc(MAX_CALLBACK_BODY_BYTES + 8, 97);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const { req, res } = createMocks({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-zf-timestamp": timestamp,
        "x-zf-signature": signInternalRequest(SECRET, timestamp, oversized),
      },
    });
    attachBody(req, oversized);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(413);
    expect(isRateLimited).not.toHaveBeenCalled();
  });

  it("returns 429 when a signed request is rate limited", async () => {
    (isRateLimited as jest.Mock).mockResolvedValue(true);
    const { req, res } = signedRequest(callbackBody);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(429);
  });

  it("rejects callbacks for executions that are not on the Rust engine", async () => {
    mockSelect.mockReturnValueOnce(
      selectLimit([{ ...runningRustExecution, engine: "node" }]),
    );
    const { req, res } = signedRequest(callbackBody);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(409);
    expect(executeNodeStep).not.toHaveBeenCalled();
  });

  it("rejects callbacks for executions that are no longer running", async () => {
    mockSelect
      .mockReturnValueOnce(
        selectLimit([{ ...runningRustExecution, status: "completed" }]),
      )
      .mockReturnValueOnce(selectLimit([]));
    const { req, res } = signedRequest(callbackBody);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(409);
    expect(executeNodeStep).not.toHaveBeenCalled();
  });

  it("returns a cached succeeded step for a scoped idempotency key", async () => {
    mockSelect
      .mockReturnValueOnce(selectLimit([runningRustExecution]))
      .mockReturnValueOnce(
        selectLimit([
          {
            status: "succeeded",
            output: JSON.stringify({ cached: true }),
            executionId: 1,
            nodeId: "n1",
          },
        ]),
      );
    const { req, res } = signedRequest(callbackBody);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(200);
    expect(JSON.parse(res._getData())).toEqual({
      success: true,
      data: { cached: true },
    });
    expect(executeNodeStep).not.toHaveBeenCalled();
  });

  it("executes a node for a running Rust execution", async () => {
    mockSelect
      .mockReturnValueOnce(selectLimit([runningRustExecution]))
      .mockReturnValueOnce(selectLimit([]))
      .mockReturnValueOnce(
        selectWhere([
          {
            id: "n1",
            type: "ai",
            label: "AI",
            entryType: null,
            config: "{}",
          },
        ]),
      )
      .mockReturnValueOnce(selectWhere([]))
      .mockReturnValueOnce(selectWhere([]));
    const { req, res } = signedRequest(callbackBody);
    await handler(req, res);
    expect(res._getStatusCode()).toBe(200);
    expect(executeNodeStep).toHaveBeenCalled();
  });
});
