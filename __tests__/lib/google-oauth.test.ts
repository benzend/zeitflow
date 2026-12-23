import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_SHEETS_SCOPE,
  GOOGLE_SIGN_IN_SCOPES,
  persistGoogleAccountTokens,
} from '@/lib/google-oauth';

const mockUpdate = jest.fn();
const mockSet = jest.fn();
const mockWhere = jest.fn();

jest.mock('@/lib/db', () => ({
  db: {
    update: (...args: unknown[]) => mockUpdate(...args),
  },
}));

jest.mock('@/schema', () => ({
  accountsTable: {
    provider: 'provider',
    providerAccountId: 'providerAccountId',
  },
}));

jest.mock('drizzle-orm', () => ({
  eq: jest.fn((...args: unknown[]) => args),
  and: jest.fn((...args: unknown[]) => args),
}));

jest.mock('@/lib/encryption', () => ({
  encrypt: jest.fn((value: string) => `enc:${value}`),
}));

describe('Google sign-in scopes', () => {
  it('requests identity scopes plus Sheets and Calendar access', () => {
    const scopes = GOOGLE_SIGN_IN_SCOPES.split(' ');

    expect(scopes).toEqual(expect.arrayContaining([
      'openid',
      'email',
      'profile',
      GOOGLE_SHEETS_SCOPE,
      GOOGLE_CALENDAR_SCOPE,
    ]));
    expect(GOOGLE_SHEETS_SCOPE).toBe('https://www.googleapis.com/auth/spreadsheets');
    expect(GOOGLE_CALENDAR_SCOPE).toBe('https://www.googleapis.com/auth/calendar');
  });
});

describe('persistGoogleAccountTokens', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWhere.mockResolvedValue(undefined);
    mockSet.mockReturnValue({ where: mockWhere });
    mockUpdate.mockReturnValue({ set: mockSet });
  });

  it('encrypts and stores refreshed Google tokens and scopes', async () => {
    await persistGoogleAccountTokens({
      provider: 'google',
      providerAccountId: 'google-123',
      access_token: 'access',
      refresh_token: 'refresh',
      id_token: 'id-token',
      expires_at: 123456,
      token_type: 'Bearer',
      scope: GOOGLE_SIGN_IN_SCOPES,
    });

    expect(mockSet).toHaveBeenCalledWith({
      access_token: 'enc:access',
      refresh_token: 'enc:refresh',
      id_token: 'enc:id-token',
      expires_at: 123456,
      token_type: 'Bearer',
      scope: GOOGLE_SIGN_IN_SCOPES,
    });
    expect(mockWhere).toHaveBeenCalled();
  });

  it('does not clear an existing refresh token when Google omits it', async () => {
    await persistGoogleAccountTokens({
      provider: 'google',
      providerAccountId: 'google-123',
      access_token: 'access',
      scope: GOOGLE_SIGN_IN_SCOPES,
    });

    expect(mockSet).toHaveBeenCalledWith({
      access_token: 'enc:access',
      scope: GOOGLE_SIGN_IN_SCOPES,
    });
    expect(mockSet.mock.calls[0][0]).not.toHaveProperty('refresh_token');
  });

  it('ignores non-Google accounts so other sign-in methods stay unchanged', async () => {
    await persistGoogleAccountTokens({
      provider: 'credentials',
      providerAccountId: 'user-1',
      access_token: 'access',
    });

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
