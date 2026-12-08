import { NextRequest, NextResponse } from 'next/server';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/jwtSecret';
import { clientIpFromHeaders } from '@/lib/clientNetwork';
import { isIpBlocked, isSessionRevoked } from '@/lib/sessionControl';

// Edge-safe mirror of src/lib/auth.ts's verifyToken(): that file pulls in
// jsonwebtoken + sequelize (Node-only), which can't run in middleware, so
// this uses `jose` against the same HS256 secret/algorithm instead. Every
// /admin page already re-checks auth client-side via ProtectedRoute
// (src/components/auth/ProtectedRoute.tsx) and every API route re-checks via
// requireAuth() (src/lib/apiAuth.ts) - this is a first line of defense so an
// unauthenticated request never even reaches the admin page shell, not a
// replacement for either.
const encodedSecret = new TextEncoder().encode(getJwtSecret());

type StaffSession = { valid: boolean; roleName: string; employeeId: number; issuedAt?: number };

const NO_SESSION: StaffSession = { valid: false, roleName: '', employeeId: 0 };

// Cookie for the web app; Bearer for the mobile app and API clients.
async function readStaffSession(request: NextRequest): Promise<StaffSession> {
  const token = request.cookies.get('auth-token')?.value
    || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return NO_SESSION;

  try {
    const { payload } = await jwtVerify(token, encodedSecret, { algorithms: ['HS256'] });
    // A client-portal token (src/lib/clientAuth.ts) carries principalType:'client'
    // and must never satisfy the staff gate, matching requireAuth()'s own check.
    // Special-purpose tokens (MFA pending) aren't sessions either.
    if (payload.principalType === 'client' || payload.purpose) return NO_SESSION;
    return {
      valid: true,
      roleName: String(payload.roleName || '').trim().toLowerCase(),
      employeeId: Number(payload.id) || 0,
      issuedAt: typeof payload.iat === 'number' ? payload.iat : undefined,
    };
  } catch {
    return NO_SESSION;
  }
}

// Signing out must always work, even from a blocked network or a revoked session.
const ALWAYS_ALLOWED_API = ['/api/auth/logout', '/api/health'];

function clearSessionCookie(response: NextResponse): NextResponse {
  response.cookies.set('auth-token', '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 0, path: '/' });
  return response;
}

// The Marketing login is a single-purpose account: it may open the Leads Quality report and nothing else. The UI hides
// everything else, but this is the enforcement point - any other page redirects to the report, and any API outside this
// short list is refused, so the account cannot read other data by calling the endpoints directly.
const MARKETING_PAGE = '/admin/marketing-leads';
const MARKETING_ALLOWED_API = [
  '/api/admin/marketing-leads-dashboard',
  '/api/auth/',
  '/api/branch-currency',
  '/api/profile/change-password',
  '/api/health',
  '/api/client-error-report',
];

// Next.js 16 renamed the middleware convention to "proxy" - this file must
// live at src/proxy.ts and export a function named `proxy` (or default).
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith('/api/');
  const alwaysAllowed = isApi && ALWAYS_ALLOWED_API.includes(pathname);

  // Admin > Login Activity: blocked IPs can't use the CRM at all, including the login API.
  if (!alwaysAllowed && (await isIpBlocked(clientIpFromHeaders(request.headers)))) {
    return isApi
      ? clearSessionCookie(NextResponse.json({ error: 'Access from this network has been blocked', message: 'Sign-in from this network has been blocked. Please contact your administrator.' }, { status: 403 }))
      : clearSessionCookie(new NextResponse('Access from this network has been blocked. Please contact your administrator.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
  }

  const session = await readStaffSession(request);

  // Admin > Login Activity "Log out": every token issued before that moment stops working.
  if (session.valid && !alwaysAllowed && (await isSessionRevoked(session.employeeId, session.issuedAt))) {
    return isApi
      ? clearSessionCookie(NextResponse.json({ error: 'Your session was ended by an administrator. Please sign in again.' }, { status: 401 }))
      : clearSessionCookie(NextResponse.redirect(new URL('/login?reason=session_ended', request.url)));
  }

  const isMarketing = session.valid && session.roleName === 'marketing';

  if (isApi) {
    // APIs keep their own per-route auth; the proxy only fences in the Marketing account.
    if (isMarketing && !MARKETING_ALLOWED_API.some((allowed) => pathname === allowed || pathname.startsWith(allowed.endsWith('/') ? allowed : allowed + '/'))) {
      return NextResponse.json({ error: 'This account can only use the Leads Quality report' }, { status: 403 });
    }
    return NextResponse.next();
  }

  if (!session.valid) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  if (isMarketing && pathname !== MARKETING_PAGE && pathname !== MARKETING_PAGE + '/') {
    return NextResponse.redirect(new URL(MARKETING_PAGE, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*', '/api/:path*'],
};
