import { createMocks } from 'node-mocks-http';
import handler from '@/pages/api/workflow/[id]';
import { db } from '@/lib/db';
import { getServerSession } from 'next-auth/next';
import { isRateLimited } from '@/lib/rate-limit';

jest.mock('@/lib/db', () => ({
  db: {
    select: jest.fn(),
    transaction: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  }
}));

jest.mock('@/schema', () => ({
  workflowsTable: { id: 'id', userId: 'user_id' },
  workflowNodesTable: { workflowId: 'workflow_id' },
  workflowConnectionsTable: { workflowId: 'workflow_id' },
  usersTable: { email: 'email', apiTokenHash: 'api_token_hash' }
}));

jest.mock('drizzle-orm', () => ({
  eq: jest.fn(),
  and: jest.fn()
}));

jest.mock('next-auth/next', () => ({
  getServerSession: jest.fn()
}));

jest.mock('@/pages/api/auth/[...nextauth]', () => ({
  authOptions: {}
}));

jest.mock('@/lib/rate-limit', () => ({
  isRateLimited: jest.fn()
}));

jest.mock('@/lib/encryption', () => ({
  encrypt: jest.fn((value: string) => value),
  decrypt: jest.fn((value: string | null | undefined) => value ?? null),
  hashValue: jest.fn((value: string) => value),
  encryptConfigSecrets: jest.fn((config: Record<string, unknown>) => config),
  decryptConfigSecrets: jest.fn((config: Record<string, unknown>) => config),
}));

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

describe('/api/workflow/[id]', () => {
  const mockDb = db as jest.Mocked<typeof db>;
  const mockGetServerSession = getServerSession as jest.MockedFunction<typeof getServerSession>;
  const mockIsRateLimited = isRateLimited as jest.MockedFunction<typeof isRateLimited>;

  const user = { id: 'user-123', email: 'test@example.com' };
  const workflow = {
    id: 123,
    userId: 'user-123',
    name: 'Test Workflow',
    description: 'Test description',
    webhookSecret: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();

    mockGetServerSession.mockResolvedValue({
      user: { email: 'test@example.com' }
    } as never);

    mockIsRateLimited.mockResolvedValue(false);

    mockDb.select
      .mockReturnValueOnce(selectLimit([user]) as never)
      .mockReturnValueOnce(selectLimit([workflow]) as never)
      .mockReturnValue(selectLimit([user]) as never);

    mockDb.transaction.mockImplementation(async (callback) => {
      const mockQueryBuilder = {
        where: jest.fn().mockResolvedValue(undefined)
      };
      await callback({
        delete: jest.fn(() => mockQueryBuilder),
        insert: jest.fn(() => ({
          values: jest.fn().mockResolvedValue(undefined),
        })),
        update: jest.fn(() => ({
          set: jest.fn(() => mockQueryBuilder)
        }))
      } as never);
    });
  });

  describe('POST /api/workflow/[id] - Save workflow', () => {
    it('should save workflow nodes and connections successfully', async () => {
      const { req, res } = createMocks({
        method: 'POST',
        query: { id: '123' },
        body: {
          nodes: [
            {
              id: 'node-1',
              type: 'entry',
              x: 100,
              y: 100,
              label: 'Test Entry',
              fields: [{ id: 'field-1', key: 'Name', type: 'text' }]
            },
            {
              id: 'node-2',
              type: 'ai',
              x: 300,
              y: 100,
              label: 'Test AI',
              aiConfig: {
                systemPrompt: 'You are a helpful assistant',
                userPrompt: 'Process: {{ entry.fields.Name }}',
                outputType: 'JSON',
                outputStructure: '{"result": "string"}',
                hasTemplate: false,
                templateText: ''
              }
            }
          ],
          connections: [
            { from: 'node-1', to: 'node-2' }
          ]
        }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(200);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(true);
      expect(responseData.message).toBe('Workflow saved successfully');
      expect(mockDb.transaction).toHaveBeenCalled();
    });

    it('should return 400 for invalid nodes data', async () => {
      const { req, res } = createMocks({
        method: 'POST',
        query: { id: '123' },
        body: {
          nodes: 'invalid',
          connections: []
        }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(400);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(false);
      expect(responseData.message).toBe('Invalid nodes data');
    });

    it('should return 401 for unauthenticated requests', async () => {
      mockGetServerSession.mockResolvedValue(null);

      const { req, res } = createMocks({
        method: 'POST',
        query: { id: '123' },
        body: { nodes: [], connections: [] }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(401);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(false);
      expect(responseData.message).toBe('You must be signed in to access this resource');
    });

    it('should return 404 for non-existent workflow', async () => {
      mockDb.select.mockReset();
      mockDb.select
        .mockReturnValueOnce(selectLimit([user]) as never)
        .mockReturnValueOnce(selectLimit([]) as never);

      const { req, res } = createMocks({
        method: 'POST',
        query: { id: '999' },
        body: { nodes: [], connections: [] }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(404);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(false);
      expect(responseData.message).toBe('Workflow not found');
    });

    it('should handle rate limiting', async () => {
      mockIsRateLimited.mockResolvedValue(true);

      const { req, res } = createMocks({
        method: 'POST',
        query: { id: '123' },
        body: { nodes: [], connections: [] }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(429);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(false);
      expect(responseData.message).toBe('Rate limit exceeded. Please try again later.');
    });
  });

  describe('GET /api/workflow/[id] - Load workflow', () => {
    it('should load workflow with nodes and connections', async () => {
      // apiHandler resolves the session user first, then the workflow.
      mockGetServerSession.mockResolvedValue({
        user: { email: 'test@example.com' }
      } as never);

      mockDb.select.mockReset();
      mockDb.select
        .mockReturnValueOnce(selectLimit([user]) as never)
        .mockReturnValueOnce(selectLimit([workflow]) as never)
        .mockReturnValueOnce(selectWhere([
          {
            id: 'node-1',
            workflowId: 123,
            type: 'entry',
            positionX: 100,
            positionY: 100,
            label: 'Test Entry',
            config: JSON.stringify({
              fields: [{ id: 'field-1', key: 'Name', type: 'text' }]
            })
          }
        ]) as never)
        .mockReturnValueOnce(selectWhere([
          {
            workflowId: 123,
            fromNodeId: 'node-1',
            toNodeId: 'node-2'
          }
        ]) as never);

      const { req, res } = createMocks({
        method: 'GET',
        query: { id: '123' }
      });

      await handler(req, res);

      expect(res._getStatusCode()).toBe(200);
      const responseData = JSON.parse(res._getData());
      expect(responseData.success).toBe(true);
      expect(responseData.workflow).toBeDefined();
      expect(responseData.nodes).toBeDefined();
      expect(responseData.connections).toBeDefined();
    });
  });
});
