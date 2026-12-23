/**
 * Google OAuth scopes and token persistence for NextAuth sign-in.
 *
 * Sheets and Calendar workflow/API paths read the user's stored Google
 * account tokens. Those tokens only include scopes requested at sign-in.
 */

import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { encrypt } from '@/lib/encryption';
import { accountsTable } from '@/schema';

export const GOOGLE_SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

export const GOOGLE_SIGN_IN_SCOPES = [
  'openid',
  'email',
  'profile',
  GOOGLE_SHEETS_SCOPE,
  GOOGLE_CALENDAR_SCOPE,
].join(' ');

export interface GoogleOAuthAccountTokens {
  provider?: string | null;
  providerAccountId?: string | null;
  access_token?: string | null;
  refresh_token?: string | null;
  expires_at?: number | null;
  token_type?: string | null;
  scope?: string | null;
  id_token?: string | null;
}

/**
 * NextAuth only writes OAuth tokens when an account is first linked.
 * Persist refreshed Google tokens (and newly granted scopes) on later sign-ins
 * so existing users can run Sheets and Calendar steps after re-consenting.
 *
 * Missing refresh tokens are left unchanged: Google omits them on some grants.
 */
export async function persistGoogleAccountTokens(
  account: GoogleOAuthAccountTokens | null | undefined
): Promise<void> {
  if (!account || account.provider !== 'google' || !account.providerAccountId) {
    return;
  }

  const updates: {
    access_token?: string | null;
    refresh_token?: string | null;
    expires_at?: number | null;
    token_type?: string | null;
    scope?: string | null;
    id_token?: string | null;
  } = {};

  if (account.access_token) {
    updates.access_token = encrypt(account.access_token);
  }
  if (account.refresh_token) {
    updates.refresh_token = encrypt(account.refresh_token);
  }
  if (account.id_token) {
    updates.id_token = encrypt(account.id_token);
  }
  if (account.expires_at != null) {
    updates.expires_at = account.expires_at;
  }
  if (account.token_type) {
    updates.token_type = account.token_type;
  }
  if (account.scope) {
    updates.scope = account.scope;
  }

  if (Object.keys(updates).length === 0) {
    return;
  }

  await db
    .update(accountsTable)
    .set(updates)
    .where(
      and(
        eq(accountsTable.provider, 'google'),
        eq(accountsTable.providerAccountId, account.providerAccountId)
      )
    );
}
