/**
 * Google NextAuth provider scope tests
 */

jest.mock('next-auth', () => ({
  __esModule: true,
  default: jest.fn(() => jest.fn()),
}));

jest.mock('next-auth/providers/google', () => ({
  __esModule: true,
  default: jest.fn((options: unknown) => ({ id: 'google', name: 'Google', options })),
}));

jest.mock('next-auth/providers/credentials', () => ({
  __esModule: true,
  default: jest.fn((options: unknown) => ({ id: 'credentials', name: 'Credentials', options })),
}));

jest.mock('next-auth/providers/email', () => ({
  __esModule: true,
  default: jest.fn((options: unknown) => ({ id: 'email', name: 'Email', options })),
}));

jest.mock('@auth/drizzle-adapter', () => ({
  DrizzleAdapter: jest.fn(() => ({
    linkAccount: jest.fn(),
  })),
}));

jest.mock('@/lib/db', () => ({
  db: {
    select: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock('@/schema', () => ({
  usersTable: {},
  accountsTable: {},
  sessionsTable: {},
  verificationTokensTable: {},
}));

jest.mock('drizzle-orm', () => ({
  eq: jest.fn(),
  and: jest.fn(),
}));

jest.mock('@/lib/email', () => ({
  sendMagicLinkEmail: jest.fn(),
}));

jest.mock('@/lib/encryption', () => ({
  encrypt: jest.fn((value: string) => value),
}));

jest.mock('@/lib/google-oauth', () => {
  const actual = jest.requireActual('@/lib/google-oauth');
  return {
    ...actual,
    persistGoogleAccountTokens: jest.fn(),
  };
});

jest.mock('bcryptjs', () => ({
  compare: jest.fn(),
}));

import { authOptions } from '@/pages/api/auth/[...nextauth]';
import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_SHEETS_SCOPE,
  GOOGLE_SIGN_IN_SCOPES,
} from '@/lib/google-oauth';

describe('Google NextAuth scopes', () => {
  it('requests Sheets and Calendar scopes without dropping identity scopes', () => {
    const googleProvider = authOptions.providers.find(
      (provider) => 'id' in provider && provider.id === 'google'
    ) as {
      options?: {
        authorization?: {
          params?: {
            scope?: string;
            access_type?: string;
            prompt?: string;
            include_granted_scopes?: string;
          };
        };
      };
    } | undefined;

    const params = googleProvider?.options?.authorization?.params;

    expect(params?.scope).toBe(GOOGLE_SIGN_IN_SCOPES);
    expect(params?.scope?.split(' ')).toEqual(expect.arrayContaining([
      'openid',
      'email',
      'profile',
      GOOGLE_SHEETS_SCOPE,
      GOOGLE_CALENDAR_SCOPE,
    ]));
    expect(params?.access_type).toBe('offline');
    expect(params?.prompt).toBe('consent');
    expect(params?.include_granted_scopes).toBe('true');
  });
});
