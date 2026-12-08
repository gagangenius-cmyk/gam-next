import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { ipMatchesEntry, normalizeIp } from '@/lib/clientNetwork';

// Admin > Login Activity controls: "log this employee out everywhere" and
// "block this IP". Both are enforced in src/proxy.ts, which sits in front of
// every /admin page and /api route, so no route has to opt in.
//
// Sessions are stateless JWTs, so a forced logout stores a cut-off time per
// employee: any token issued at or before it is rejected. Signing in again
// afterwards mints a newer token, which works (unless the IP is blocked).
//
// The proxy reads both lists from a per-instance cache refreshed every
// CACHE_TTL_MS; the instance that made a change clears its cache at once, other
// instances pick it up within the TTL.

const CACHE_TTL_MS = 20_000;

export interface BlockedIpRow {
  id: number;
  ip: string;
  reason: string | null;
  blocked_by: number | null;
  blocked_by_name: string | null;
  created_at: string;
  expires_at: string | null;
}

interface SecurityState {
  revokedBefore: Map<number, number>; // employee id -> unix seconds
  blockedIps: string[];
  loadedAt: number;
}

let tablesReady: Promise<void> | null = null;
function ensureTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await sequelize.query(`CREATE TABLE IF NOT EXISTS crm_session_revocations (
        employee_id INT NOT NULL PRIMARY KEY,
        revoked_before INT UNSIGNED NOT NULL,
        revoked_by INT NULL,
        reason VARCHAR(255) NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await sequelize.query(`CREATE TABLE IF NOT EXISTS crm_blocked_ips (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ip VARCHAR(64) NOT NULL,
        reason VARCHAR(255) NULL,
        blocked_by INT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        INDEX idx_blocked_ips_active (is_active)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch((error) => {
      tablesReady = null;
      throw error;
    });
  }
  return tablesReady;
}

let cached: SecurityState | null = null;
let loading: Promise<SecurityState> | null = null;

async function loadState(): Promise<SecurityState> {
  await ensureTables();
  const [revocations, blocks] = await Promise.all([
    sequelize.query<{ employee_id: number; revoked_before: number }>(
      // Tokens live at most 24h (web) so older cut-offs can never match a live token.
      `SELECT employee_id, revoked_before FROM crm_session_revocations WHERE revoked_before > UNIX_TIMESTAMP() - 172800`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<{ ip: string }>(
      `SELECT ip FROM crm_blocked_ips WHERE is_active = 1 AND (expires_at IS NULL OR expires_at > NOW())`,
      { type: QueryTypes.SELECT },
    ),
  ]);
  return {
    revokedBefore: new Map(revocations.map((r) => [Number(r.employee_id), Number(r.revoked_before)])),
    blockedIps: blocks.map((b) => b.ip),
    loadedAt: Date.now(),
  };
}

async function getState(): Promise<SecurityState | null> {
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) return cached;
  if (!loading) {
    loading = loadState()
      .then((state) => (cached = state))
      .finally(() => { loading = null; });
  }
  try {
    return await loading;
  } catch (error) {
    // Fail open: a database hiccup must not lock every user out of the CRM.
    console.error('Session control state unavailable:', (error as Error).message);
    return cached;
  }
}

function invalidateCache() {
  cached = null;
}

export async function isIpBlocked(ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return false;
  const state = await getState();
  return !!state && state.blockedIps.some((entry) => ipMatchesEntry(ip, entry));
}

/** True when the employee was force-logged-out after this token was issued. */
export async function isSessionRevoked(employeeId: number, issuedAt: number | undefined): Promise<boolean> {
  if (!employeeId || !issuedAt) return false;
  const state = await getState();
  const cutoff = state?.revokedBefore.get(Number(employeeId));
  return cutoff !== undefined && issuedAt <= cutoff;
}

export async function forceLogoutEmployee(employeeId: number, byEmployeeId: number, reason: string | null): Promise<void> {
  await ensureTables();
  await sequelize.query(
    `INSERT INTO crm_session_revocations (employee_id, revoked_before, revoked_by, reason)
     VALUES (:employeeId, UNIX_TIMESTAMP(), :by, :reason)
     ON DUPLICATE KEY UPDATE revoked_before = VALUES(revoked_before), revoked_by = VALUES(revoked_by), reason = VALUES(reason)`,
    { replacements: { employeeId, by: byEmployeeId, reason } },
  );
  invalidateCache();
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}(\/(\d|[12]\d|3[0-2]))?$/;
const IPV6 = /^[0-9a-f:]+$/i;

/** Normalises an IP / IPv4 CIDR entry, or returns null if it isn't one. */
export function parseIpEntry(raw: string): string | null {
  const value = normalizeIp(String(raw || '').trim());
  if (IPV4.test(value)) {
    const [base] = value.split('/');
    return base.split('.').every((p) => Number(p) <= 255) ? value : null;
  }
  return IPV6.test(value) && value.includes(':') ? value.toLowerCase() : null;
}

export async function blockIp(ip: string, byEmployeeId: number, reason: string | null, hours: number | null): Promise<number> {
  await ensureTables();
  // One active row per entry: re-blocking updates the existing block.
  await sequelize.query(`UPDATE crm_blocked_ips SET is_active = 0 WHERE ip = :ip AND is_active = 1`, { replacements: { ip } });
  const [id] = await sequelize.query(
    `INSERT INTO crm_blocked_ips (ip, reason, blocked_by, expires_at)
     VALUES (:ip, :reason, :by, ${hours ? 'DATE_ADD(NOW(), INTERVAL :hours HOUR)' : 'NULL'})`,
    { replacements: { ip, reason, by: byEmployeeId, hours }, type: QueryTypes.INSERT },
  );
  invalidateCache();
  return Number(id);
}

export async function unblockIp(id: number): Promise<boolean> {
  await ensureTables();
  const [, meta] = await sequelize.query(`UPDATE crm_blocked_ips SET is_active = 0 WHERE id = :id AND is_active = 1`, {
    replacements: { id },
  });
  invalidateCache();
  return Number((meta as { affectedRows?: number })?.affectedRows ?? 0) > 0;
}

export async function listBlockedIps(): Promise<BlockedIpRow[]> {
  await ensureTables();
  return sequelize.query<BlockedIpRow>(
    `SELECT b.id, b.ip, b.reason, b.blocked_by, e.name AS blocked_by_name, b.created_at, b.expires_at
       FROM crm_blocked_ips b
       LEFT JOIN crm_employee e ON e.id = b.blocked_by
      WHERE b.is_active = 1 AND (b.expires_at IS NULL OR b.expires_at > NOW())
      ORDER BY b.id DESC`,
    { type: QueryTypes.SELECT },
  );
}

export interface SignedInRow {
  employee_id: number;
  employee_name: string | null;
  role_name: string | null;
  branch: number | null;
  ip_address: string | null;
  device_type: string | null;
  browser: string | null;
  os: string | null;
  signed_in_at: string;
}

/**
 * Employees with a successful sign-in in the last 24h (the web session
 * lifetime) that wasn't followed by a sign-out or a forced logout.
 */
export async function listSignedInEmployees(): Promise<SignedInRow[]> {
  await ensureTables();
  return sequelize.query<SignedInRow>(
    `SELECT l.employee_id, e.name AS employee_name, r.name AS role_name, e.branch,
            l.ip_address, l.device_type, l.browser, l.os, l.created_at AS signed_in_at
       FROM crm_login_logs l
       JOIN (
         SELECT employee_id, MAX(id) AS last_id
           FROM crm_login_logs
          WHERE employee_id IS NOT NULL AND created_at >= NOW() - INTERVAL 24 HOUR
            AND (event IN ('logout', 'forced_logout') OR (event = 'login' AND success = 1))
          GROUP BY employee_id
       ) last ON last.last_id = l.id
       LEFT JOIN crm_employee e ON e.id = l.employee_id
       LEFT JOIN crm_role r ON r.id = e.role
       LEFT JOIN crm_session_revocations sr ON sr.employee_id = l.employee_id
      WHERE l.event = 'login' AND l.success = 1
        AND (sr.revoked_before IS NULL OR sr.revoked_before < UNIX_TIMESTAMP(l.created_at))
      ORDER BY l.id DESC`,
    { type: QueryTypes.SELECT },
  );
}
