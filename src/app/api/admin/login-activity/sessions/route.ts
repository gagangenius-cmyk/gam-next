import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { isCeo, isBranchManagerOrCeo } from '@/lib/roleChecks';
import { listSignedInEmployees } from '@/lib/sessionControl';

// Employees currently signed in (successful sign-in in the last 24h, not since
// signed out or force-logged-out). Branch Managers see their own branch.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  const ceo = isCeo(auth as never);
  if (!ceo && !isBranchManagerOrCeo(auth as never)) {
    return NextResponse.json({ error: 'Only Branch Manager or CEO can view sessions' }, { status: 403 });
  }
  const rows = await listSignedInEmployees();
  return NextResponse.json({ rows: ceo ? rows : rows.filter((r) => Number(r.branch) === Number(auth.branch)) });
}
