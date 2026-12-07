/**
 * Dynamic, DB-backed storage for Meta access tokens.
 *
 * Page/Conversions API access tokens rotate and expire — storing them only
 * in .env meant every rotation needed a redeploy. Tokens are now editable
 * from /admin/meta-leads/settings and stored encrypted (AES-256-GCM, see
 * src/lib/encryption.ts — the same scheme already used for MFA secrets) in
 * crm_meta_settings. The corresponding META_PAGE_ACCESS_TOKEN /
 * META_CONVERSIONS_ACCESS_TOKEN env vars still work as a fallback, mainly so
 * a fresh environment isn't broken before anyone has used the settings page.
 */

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { encryptSecret, decryptSecret } from '@/lib/encryption';

interface TokenRow {
  page_access_token_encrypted: string | null;
  conversions_access_token_encrypted: string | null;
  token_updated_at: string | null;
}

// Short-lived in-memory cache — webhook processing can call these more than
// once per lead (fetchLeadFromMeta + fetchFormName), and this is on the hot
// path of every inbound lead, so avoid a DB round trip for each call.
const CACHE_TTL_MS = 30_000;
let cache: { row: TokenRow | null; loadedAt: number } | null = null;

async function loadRow(): Promise<TokenRow | null> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.row;
  }
  const [row] = await sequelize.query<TokenRow>(
    `SELECT page_access_token_encrypted, conversions_access_token_encrypted, token_updated_at
     FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  cache = { row: row ?? null, loadedAt: Date.now() };
  return cache.row;
}

function invalidateCache() {
  cache = null;
}

export async function getMetaPageAccessToken(): Promise<string> {
  const row = await loadRow();
  if (row?.page_access_token_encrypted) {
    return decryptSecret(row.page_access_token_encrypted);
  }
  const envToken = process.env.META_PAGE_ACCESS_TOKEN;
  if (envToken) return envToken;
  throw new Error('No Meta Page Access Token configured — set it in /admin/meta-leads/settings or META_PAGE_ACCESS_TOKEN');
}

export async function getMetaConversionsAccessToken(): Promise<string> {
  const row = await loadRow();
  // Conversions API can reuse the Page token when no dedicated one is set —
  // DB values take priority over env vars at each step.
  if (row?.conversions_access_token_encrypted) {
    return decryptSecret(row.conversions_access_token_encrypted);
  }
  if (row?.page_access_token_encrypted) {
    return decryptSecret(row.page_access_token_encrypted);
  }
  const envToken = process.env.META_CONVERSIONS_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN;
  if (envToken) return envToken;
  throw new Error('No Meta Conversions API access token configured — set it in /admin/meta-leads/settings or META_CONVERSIONS_ACCESS_TOKEN/META_PAGE_ACCESS_TOKEN');
}

export async function setMetaPageAccessToken(plainToken: string): Promise<void> {
  await sequelize.query(
    `UPDATE crm_meta_settings SET page_access_token_encrypted = :token, token_updated_at = NOW() WHERE id = 1`,
    { replacements: { token: encryptSecret(plainToken) }, type: QueryTypes.UPDATE },
  );
  invalidateCache();
}

export async function setMetaConversionsAccessToken(plainToken: string): Promise<void> {
  await sequelize.query(
    `UPDATE crm_meta_settings SET conversions_access_token_encrypted = :token, token_updated_at = NOW() WHERE id = 1`,
    { replacements: { token: encryptSecret(plainToken) }, type: QueryTypes.UPDATE },
  );
  invalidateCache();
}

/**
 * Long-lived *user* token kept only so the Page token can be re-derived and the
 * ads API keeps working (see token-manager.ts). Read on its own so a database that
 * has not run the token-lifecycle migration yet simply has "no user token".
 */
export async function getMetaUserAccessToken(): Promise<string | null> {
  try {
    const [row] = await sequelize.query<{ t: string | null }>(
      `SELECT user_access_token_encrypted AS t FROM crm_meta_settings WHERE id = 1 LIMIT 1`,
      { type: QueryTypes.SELECT },
    );
    return row?.t ? decryptSecret(row.t) : null;
  } catch {
    return null;
  }
}

export async function setMetaUserAccessToken(plainToken: string): Promise<void> {
  await sequelize.query(
    `UPDATE crm_meta_settings SET user_access_token_encrypted = :token, token_updated_at = NOW() WHERE id = 1`,
    { replacements: { token: encryptSecret(plainToken) }, type: QueryTypes.UPDATE },
  );
}

/**
 * Tokens to try for the Marketing API, best first: the renewable user token, the
 * META_ADS_ACCESS_TOKEN env var, then the Page token. Callers fall through to the
 * next one when Meta rejects a token, so one dead token never stops the sync.
 */
export async function getMetaAdsAccessTokenCandidates(): Promise<string[]> {
  const out: string[] = [];
  const user = await getMetaUserAccessToken();
  if (user) out.push(user);
  if (process.env.META_ADS_ACCESS_TOKEN) out.push(process.env.META_ADS_ACCESS_TOKEN);
  try { out.push(await getMetaPageAccessToken()); } catch { /* no page token configured */ }
  return [...new Set(out)];
}

export interface MetaTokenStatus {
  pageTokenSource: 'database' | 'env' | 'missing';
  conversionsTokenSource: 'database' | 'env' | 'missing';
  tokenUpdatedAt: string | null;
}

export async function getMetaTokenStatus(): Promise<MetaTokenStatus> {
  const row = await loadRow();

  const pageTokenSource: MetaTokenStatus['pageTokenSource'] = row?.page_access_token_encrypted
    ? 'database'
    : process.env.META_PAGE_ACCESS_TOKEN ? 'env' : 'missing';

  const conversionsTokenSource: MetaTokenStatus['conversionsTokenSource'] = row?.conversions_access_token_encrypted
    ? 'database'
    : row?.page_access_token_encrypted
      ? 'database'
      : (process.env.META_CONVERSIONS_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN)
        ? 'env'
        : 'missing';

  return {
    pageTokenSource,
    conversionsTokenSource,
    tokenUpdatedAt: row?.token_updated_at ?? null,
  };
}
