import { NextRequest, NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { isCeo, isBranchManagerOrCeo } from '@/lib/roleChecks';
import { clientIpFromHeaders } from '@/lib/clientNetwork';
import { recordLoginEvent } from '@/lib/loginActivity';
import { forceLogoutEmployee } from '@/lib/sessionControl';
import { revokeAllMobileSessionsForEmployee } from '@/lib/mobileAuth';
import { isFullAdminEmployeeId } from '@/lib/fullAdminEmployeeGuard';

// Ends every session of one employee (web and mobile app). CEO: anyone.
// Branch Manager: employees of their own branch, never a full-admin account.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  const ceo = isCeo(auth as never);
  if (!ceo && !isBranchManagerOrCeo(auth as never)) {
    return NextResponse.json({ error: 'Only Branch Manager or CEO can end sessions' }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const employeeId = Number(body?.employeeId);
  const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 255) : null;
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    return NextResponse.json({ error: 'employeeId is required' }, { status: 400 });
  }

  const [employee] = await sequelize.query<{ id: number; name: string; branch: number | null }>(
    'SELECT id, name, branch FROM crm_employee WHERE id = :employeeId LIMIT 1',
    { replacements: { employeeId }, type: QueryTypes.SELECT },
  );
  if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

  if (!ceo) {
    if (Number(employee.branch) !== Number(auth.branch)) {
      return NextResponse.json({ error: 'You can only end sessions of employees in your branch' }, { status: 403 });
    }
    if (await isFullAdminEmployeeId(employeeId)) {
      return NextResponse.json({ error: 'Only the CEO can end this account\'s sessions' }, { status: 403 });
    }
  }

  const [actor] = await sequelize.query<{ name: string }>('SELECT name FROM crm_employee WHERE id = :id LIMIT 1', {
    replacements: { id: Number(auth.id) },
    type: QueryTypes.SELECT,
  });
  await forceLogoutEmployee(employeeId, Number(auth.id), reason);
  await revokeAllMobileSessionsForEmployee(employeeId).catch((error) => console.error('Mobile session revoke failed:', error));
  await recordLoginEvent({
    employeeId,
    event: 'forced_logout',
    success: true,
    ip: clientIpFromHeaders(request.headers),
    userAgent: request.headers.get('user-agent'),
    reason: `Logged out by ${actor?.name || `employee #${auth.id}`}${reason ? `: ${reason}` : ''}`,
  });

  return NextResponse.json({ ok: true, message: `${employee.name} has been signed out of all devices` });
}
