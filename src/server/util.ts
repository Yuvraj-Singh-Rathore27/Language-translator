import { randomInt } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Config } from './config';

type HeaderSource = Headers | IncomingHttpHeaders;

export function header(headers: HeaderSource, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/** Base URL the client used to reach us, so audio links work from phones on the LAN too. */
export function baseUrlFromHeaders(headers: HeaderSource, secure = false): string {
  const proto = header(headers, 'x-forwarded-proto')?.split(',')[0]?.trim() || (secure ? 'https' : 'http');
  const host = header(headers, 'x-forwarded-host') ?? header(headers, 'host') ?? 'localhost';
  return `${proto}://${host}`;
}

export function requestBaseUrl(config: Config, req: Request): string {
  return config.PUBLIC_BASE_URL ?? baseUrlFromHeaders(req.headers, new URL(req.url).protocol === 'https:');
}

/** This machine's address on the local network (e.g. 192.168.1.72), if it has one. */
export function lanAddress(): string | null {
  const candidates: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) candidates.push(a.address);
  }
  const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  return candidates.find(isPrivate) ?? candidates[0] ?? null;
}

/**
 * The address the audience should open. PUBLIC_BASE_URL wins; when the organizer is on
 * localhost (phones can't open that), use this machine's Wi-Fi address instead.
 */
export function audienceBaseUrl(config: Config, headers: HeaderSource, secure = false): string {
  if (config.PUBLIC_BASE_URL) return config.PUBLIC_BASE_URL.replace(/\/$/, '');
  const base = baseUrlFromHeaders(headers, secure);
  const url = new URL(base);
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    const lan = lanAddress();
    if (lan) url.hostname = lan;
  }
  return url.origin;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

// No 0/O/1/I/L so codes are easy to read out loud and type.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function conversationCode(length = 6): string {
  let s = '';
  for (let i = 0; i < length; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
