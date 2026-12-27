/**
 * Workflow execute API tests
 *
 * Covers the failure path that previously left execution rows stuck in
 * "running" after executeWorkflow threw.
 */

import { createMocks } from 'node-mocks-http';
import type { NextApiRequest, NextApiResponse } from 'next';

const mockGetServerSession = jest.fn();
const mockSelect = jest.fn();
const mockInsert = jest.fn();
const mockUpdate = jest.fn();
const mockUpdateSet = jest.fn();
const mockUpdateWhere = jest.fn();
const mockTransaction = jest.fn();

jest.mock('next-auth/next', () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));

jest.mock('@/pages/api/auth/[...nextauth]', () => ({
  authOptions: {},
}));

jest.mock('@/lib/db', () => ({
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
    insert: (...args: unknown[]) => mockInsert(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

jest.mock('@/schema', () => ({
  workflowsTable: { name: 'workflows' },
  workflowNodesTable: { name: 'workflow_nodes' },
  workflowConnectionsTable: { name: 'workflow_connections' },
  workflowExecutionsTable: { name: 'workflow_executions' },
  usersTable: { name: 'users' },
  slackBotsTable: { name: 'slack_bots' },
  executionJobsTable: { name: 'execution_jobs' },
}));

jest.mock('drizzle-orm', () => ({
  eq: jest.fn(),
}));

jest.mock('@/lib/openrouter', () => ({
  chat: jest.fn(),
}));

jest.mock('@/lib/integrations/registry', () => ({
  isIntegration: jest.fn(() => false),
  getIntegrationConfigKey: jest.fn(),
}));

jest.mock('@/lib/integrations/executor', () => ({
  executeIntegration: jest.fn(),
  buildExecutionOptions: jest.fn(),
}));

jest.mock('@/lib/webhook-utils', () => ({
  validateWebhookSecret: jest.fn(() => true),
}));

jest.mock('@/lib/encryption', () => ({
  decrypt: jest.fn((value: string) => value),
  hashValue: jest.fn((value: string) => value),
  decryptConfigSecrets: jest.fn((config: Record<string, unknown>) => config),
}));

import handler from '@/pages/api/workflow/[id]/execute';

function selectResult(rows: unknown[]) {
  const whereResult = Object.assign(Promise.resolve(rows), {
    limit: jest.fn().mockResolvedValue(rows),
  });
  return {
    from: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnValue(whereResult),
    }),
  };
}

const workflow = {
  id: 42,
  userId: 'user-123',
  webhookSecret: 'whsec',
};

const user = {
  id: 'user-123',
  email: 'test@example.com',
};

function setupAuthenticatedWorkflow(nodes: unknown[], connections: unknown[] = []) {
  mockGetServerSession.mockResolvedValue({
    user: { email: 'test@example.com' },
  });

  mockSelect
    .mockReturnValueOnce(selectResult(nodes))
    .mockReturnValueOnce(selectResult([workflow]))
    .mockReturnValueOnce(selectResult([user]))
    .mockReturnValueOnce(selectResult(connections));

  mockInsert.mockReturnValue({
    values: jest.fn().mockReturnValue({
      returning: jest.fn().mockResolvedValue([{ id: 99 }]),
    }),
  });

  mockUpdateWhere.mockResolvedValue(undefined);
  mockUpdateSet.mockReturnValue({ where: mockUpdateWhere });
  mockUpdate.mockReturnValue({ set: mockUpdateSet });
}

describe('/api/workflow/[id]/execute', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('marks a successful execution completed', async () => {
    setupAuthenticatedWorkflow([
      {
        id: 'entry-1',
        type: 'entry',
        label: 'Form',
        entryType: 'form',
        config: '{}',
      },
    ]);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      body: { inputData: { name: 'Ada' } },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(200);
    expect(res._getJSONData()).toEqual({
      success: true,
      executionId: 99,
      outputData: { userInput: { name: 'Ada' }, name: 'Ada' },
    });
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'completed',
        completedAt: expect.any(Date),
      })
    );
    expect(mockUpdateSet).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' })
    );
  });

  it('marks the execution failed when executeWorkflow throws and still returns 500', async () => {
    setupAuthenticatedWorkflow([
      {
        id: 'entry-1',
        type: 'entry',
        label: 'Form',
        entryType: 'form',
        config: '{not-json',
      },
    ]);

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      body: { inputData: {} },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(500);
    expect(res._getJSONData()).toEqual({ error: 'Failed to execute workflow' });
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        completedAt: expect.any(Date),
        error: expect.stringMatching(/JSON|Unexpected|not-json/i),
      })
    );
  });

  it('marks webhook-triggered executions failed when the run throws', async () => {
    mockSelect
      .mockReturnValueOnce(selectResult([
        {
          id: 'entry-1',
          type: 'entry',
          label: 'Webhook',
          entryType: 'webhook',
          config: '{not-json',
        },
      ]))
      .mockReturnValueOnce(selectResult([workflow]))
      .mockReturnValueOnce(selectResult([]));

    mockInsert.mockReturnValue({
      values: jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue([{ id: 77 }]),
      }),
    });
    mockUpdateWhere.mockResolvedValue(undefined);
    mockUpdateSet.mockReturnValue({ where: mockUpdateWhere });
    mockUpdate.mockReturnValue({ set: mockUpdateSet });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42', secret: 'whsec' },
      body: { inputData: { event: 'created' } },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(500);
    expect(res._getJSONData()).toEqual({ error: 'Failed to execute workflow' });
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        completedAt: expect.any(Date),
        error: expect.any(String),
      })
    );
  });

  it('still returns 500 if writing the failed status itself throws', async () => {
    setupAuthenticatedWorkflow([
      {
        id: 'entry-1',
        type: 'entry',
        label: 'Form',
        entryType: 'form',
        config: '{not-json',
      },
    ]);
    mockUpdateWhere.mockRejectedValue(new Error('db unavailable'));

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      body: { inputData: {} },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(500);
    expect(res._getJSONData()).toEqual({ error: 'Failed to execute workflow' });
  });

  it('marks API-token executions failed when the run throws', async () => {
    mockSelect
      .mockReturnValueOnce(selectResult([
        {
          id: 'entry-1',
          type: 'entry',
          label: 'API',
          entryType: 'api',
          config: '{not-json',
        },
      ]))
      .mockReturnValueOnce(selectResult([workflow]))
      .mockReturnValueOnce(selectResult([user]))
      .mockReturnValueOnce(selectResult([]));

    mockInsert.mockReturnValue({
      values: jest.fn().mockReturnValue({
        returning: jest.fn().mockResolvedValue([{ id: 55 }]),
      }),
    });
    mockUpdateWhere.mockResolvedValue(undefined);
    mockUpdateSet.mockReturnValue({ where: mockUpdateWhere });
    mockUpdate.mockReturnValue({ set: mockUpdateSet });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      headers: { authorization: 'Bearer zf_test_token' },
      body: { inputData: { source: 'mcp' }, entryNodeId: 'entry-1' },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(500);
    expect(res._getJSONData()).toEqual({ error: 'Failed to execute workflow' });
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        completedAt: expect.any(Date),
        error: expect.any(String),
      })
    );
  });

  it('does not write a failed status when no execution row was created', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: 'test@example.com' },
    });
    mockSelect.mockReturnValueOnce(selectResult([]));

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      body: { inputData: {} },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(404);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('enqueues a Rust execution and job in one transaction', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: 'test@example.com' },
    });
    mockSelect
      .mockReturnValueOnce(selectResult([
        {
          id: 'entry-1',
          type: 'entry',
          label: 'Form',
          entryType: 'form',
          config: '{}',
        },
      ]))
      .mockReturnValueOnce(selectResult([{ ...workflow, engine: 'rust' }]))
      .mockReturnValueOnce(selectResult([user]))
      .mockReturnValueOnce(selectResult([]));

    const inserted: unknown[] = [];
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        insert: jest.fn(() => ({
          values: jest.fn((values: unknown) => {
            inserted.push(values);
            return {
              returning: jest.fn().mockResolvedValue([{ id: 101 }]),
            };
          }),
        })),
      };
      return callback(tx);
    });

    const { req, res } = createMocks<NextApiRequest, NextApiResponse>({
      method: 'POST',
      query: { id: '42' },
      body: { inputData: { name: 'Ada' } },
    });

    await handler(req, res);

    expect(res._getStatusCode()).toBe(202);
    expect(res._getJSONData()).toEqual({
      success: true,
      executionId: 101,
      status: 'queued',
    });
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(inserted).toEqual([
      expect.objectContaining({
        workflowId: 42,
        status: 'queued',
        engine: 'rust',
      }),
      expect.objectContaining({
        executionId: 101,
        status: 'queued',
      }),
    ]);
  });
});
