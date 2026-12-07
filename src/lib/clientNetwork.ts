// Office-network check for the "office Wi-Fi only" setting. The office's public IP (or range) is what the
// server sees, so an allow-list entry is either an exact address or an IPv4 CIDR range such as 203.0.113.0/28.

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

export function normalizeIp(raw: string): string {
  let ip = String(raw || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7); // IPv4-mapped IPv6
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

export function ipMatchesEntry(ipRaw: string, entry: string): boolean {
  const ip = normalizeIp(ipRaw);
  const [base, bits] = entry.trim().split('/');
  if (!bits) return normalizeIp(base) === ip;
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  const prefix = Number(bits);
  if (ipInt === null || baseInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (~((1 << (32 - prefix)) - 1)) >>> 0;
  return ((ipInt & mask) >>> 0) === ((baseInt & mask) >>> 0);
}

export function isIpAllowed(ip: string, allowListText: string): boolean {
  const entries = String(allowListText || '').split(/[\s,;]+/).filter(Boolean);
  return entries.some((entry) => ipMatchesEntry(ip, entry));
}

// The FIRST X-Forwarded-For entry is whatever the client sent, so trusting it lets anyone spoof their IP (bypassing
// the office-network lock and the per-IP login rate limit). x-real-ip is set by the edge itself (Vercel, or nginx
// `proxy_set_header X-Real-IP $remote_addr`); failing that, the LAST X-Forwarded-For hop is the one appended by the
// nearest proxy we actually sit behind. On Vercel the header holds a single, platform-written address, so both agree.
export function clientIpFromHeaders(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return normalizeIp(realIp);
  const hops = (headers.get('x-forwarded-for') || '').split(',').map((h) => h.trim()).filter(Boolean);
  return normalizeIp(hops[hops.length - 1] || 'unknown');
}
