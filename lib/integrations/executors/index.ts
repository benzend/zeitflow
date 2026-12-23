/**
 * Integration Executors (Server-Side Only)
 *
 * This file exports all integration executor functions.
 * These should only be imported in server-side code.
 */

export { executeEmail } from './email';
export { executeSlack } from './slack';
export { executeSMS } from './sms';
export { executeTelegram } from './telegram';
export { executeCondition } from './condition';
export { executeYouTube } from './youtube';
export { executeDiscord } from './discord';
export { executeHttpRequest } from './http-request';
export { executeGoogleSheets } from './google-sheets';
export { executeGitHub } from './github';
export { executeNotion } from './notion';
export { executeAirtable } from './airtable';
export { executeWhatsApp } from './whatsapp';
export { executeJira } from './jira';
export { executeHubSpot } from './hubspot';
export { executeWebhook } from './webhook';
export { executeLinear } from './linear';
export { executeGoogleDrive } from './google-drive';
export { executeStripe } from './stripe';
export { executeShopify } from './shopify';

import { ExecutionContext, IntegrationResult } from '../types';
import { executeEmail } from './email';
import { executeSlack } from './slack';
import { executeSMS } from './sms';
import { executeTelegram } from './telegram';
import { executeCondition } from './condition';
import { executeYouTube } from './youtube';
import { executeDiscord } from './discord';
import { executeHttpRequest } from './http-request';
import { executeGoogleSheets } from './google-sheets';
import { executeGitHub } from './github';
import { executeNotion } from './notion';
import { executeAirtable } from './airtable';
import { executeWhatsApp } from './whatsapp';
import { executeJira } from './jira';
import { executeHubSpot } from './hubspot';
import { executeWebhook } from './webhook';
import { executeLinear } from './linear';
import { executeGoogleDrive } from './google-drive';
import { executeStripe } from './stripe';
import { executeShopify } from './shopify';

type IntegrationExecutor = (
  config: unknown,
  context: ExecutionContext
) => Promise<IntegrationResult>;

/**
 * Map of integration IDs to their executor functions
 */
export const integrationExecutors: Record<string, IntegrationExecutor> = {
  email: executeEmail as IntegrationExecutor,
  slack: executeSlack as IntegrationExecutor,
  sms: executeSMS as IntegrationExecutor,
  telegram: executeTelegram as IntegrationExecutor,
  condition: executeCondition as IntegrationExecutor,
  youtube: executeYouTube as IntegrationExecutor,
  discord: executeDiscord as IntegrationExecutor,
  http_request: executeHttpRequest as IntegrationExecutor,
  google_sheets: executeGoogleSheets as IntegrationExecutor,
  github: executeGitHub as IntegrationExecutor,
  notion: executeNotion as IntegrationExecutor,
  airtable: executeAirtable as IntegrationExecutor,
  whatsapp: executeWhatsApp as IntegrationExecutor,
  jira: executeJira as IntegrationExecutor,
  hubspot: executeHubSpot as IntegrationExecutor,
  webhook: executeWebhook as IntegrationExecutor,
  linear: executeLinear as IntegrationExecutor,
  google_drive: executeGoogleDrive as IntegrationExecutor,
  stripe: executeStripe as IntegrationExecutor,
  shopify: executeShopify as IntegrationExecutor,
};

/**
 * Get executor for an integration by ID
 */
export function getIntegrationExecutor(
  integrationId: string
): IntegrationExecutor | undefined {
  return integrationExecutors[integrationId];
}
