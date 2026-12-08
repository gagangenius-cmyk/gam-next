import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { isCeo, isBranchManagerOrCeo } from '@/lib/roleChecks';
import { clientIpFromHeaders, ipMatchesEntry } from '@/lib/clientNetwork';
import { blockIp, listBlockedIps, parseIpEntry, unblockIp } from '@/lib/sessionControl';

const ALLOWED_HOURS = new Set([1, 24, 24 * 7, 24 * 30]);

// IP blocks from Admin > Login Activity, enforced in src/proxy.ts. Branch
// Managers can see the list; only the CEO can change it (it affects everyone).
export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  if (!isBranchManagerOrCeo(auth as never) && !isCeo(auth as never)) {
    return NextResponse.json({ error: 'Only Branch Manager or CEO can view blocked IPs' }, { status: 403 });
  }
  return NextResponse.json({ rows: await listBlockedIps(), canManage: isCeo(auth as never), yourIp: clientIpFromHeaders(request.headers) });
}

export async function POST(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  if (!isCeo(auth as never)) return NextResponse.json({ error: 'Only the CEO can block IP addresses' }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const ip = parseIpEntry(String(body?.ip || ''));
  if (!ip) return NextResponse.json({ error: 'Enter a valid IP address (or IPv4 range such as 203.0.113.0/24)' }, { status: 400 });
  if (ip.endsWith('/0') || /\/([0-9]|1[0-5])$/.test(ip)) {
    return NextResponse.json({ error: 'That range is too wide; use /16 or narrower' }, { status: 400 });
  }
  // Never let the CEO lock themselves (and probably the whole office) out.
  if (ipMatchesEntry(clientIpFromHeaders(request.headers), ip)) {
    return NextResponse.json({ error: 'You cannot block the network you are using right now' }, { status: 400 });
  }
  const hours = body?.hours == null || body.hours === '' ? null : Number(body.hours);
  if (hours !== null && !ALLOWED_HOURS.has(hours)) return NextResponse.json({ error: 'Invalid duration' }, { status: 400 });
  const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 255) : null;

  const id = await blockIp(ip, Number(auth.id), reason, hours);
  return NextResponse.json({ ok: true, id, message: `${ip} is blocked${hours ? ` for ${hours >= 24 ? `${hours / 24} day(s)` : `${hours} hour(s)`}` : ''}` });
}

export async function DELETE(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  if (!isCeo(auth as never)) return NextResponse.json({ error: 'Only the CEO can unblock IP addresses' }, { status: 403 });
  const id = Number(request.nextUrl.searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  if (!(await unblockIp(id))) return NextResponse.json({ error: 'Block not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
