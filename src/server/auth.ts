import type { IncomingHttpHeaders } from 'node:http';
import jwt from 'jsonwebtoken';
import type { Config } from './config';
import type { Db } from './db/pool';
import { HttpError } from './http';
import { services } from './registry';
import { header, parseCookies } from './util';

export const SESSION_COOKIE = 'lt_session';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

interface TokenClaims {
  sub: string;
  ver: number;
  exp: number;
}

export function signToken(config: Config, userId: string, tokenVersion: number): string {
  return jwt.sign({ ver: tokenVersion }, config.JWT_SECRET, {
    subject: userId,
    expiresIn: config.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

/** Checks the signature, and that the user still exists and hasn't signed out since the token was issued. */
export async function verifyToken(config: Config, db: Db, token: string): Promise<AuthUser> {
  let claims: TokenClaims;
  try {
    claims = jwt.verify(token, config.JWT_SECRET) as TokenClaims;
  } catch {
    throw new HttpError(401, 'Your session has expired. Please sign in again.', 'unauthorized');
  }
  const { rows } = await db.query<AuthUser & { token_version: number }>(
    'SELECT id, name, email, token_version FROM users WHERE id = ?',
    [claims.sub],
  );
  const user = rows[0];
  if (!user || user.token_version !== claims.ver) {
    throw new HttpError(401, 'Your session has expired. Please sign in again.', 'unauthorized');
  }
  return { id: user.id, name: user.name, email: user.email };
}

/** Bearer token (API clients) or session cookie (the web app). */
export function tokenFromHeaders(headers: Headers | IncomingHttpHeaders): { token: string; viaCookie: boolean } | null {
  const auth = header(headers, 'authorization') ?? '';
  if (auth.startsWith('Bearer ') && auth.length > 7) return { token: auth.slice(7), viaCookie: false };
  const cookie = parseCookies(header(headers, 'cookie'))[SESSION_COOKIE];
  return cookie ? { token: cookie, viaCookie: true } : null;
}

export async function requireUser(req: Request): Promise<AuthUser> {
  const s = services();
  const found = tokenFromHeaders(req.headers);
  if (!found) throw new HttpError(401, 'Please sign in', 'unauthorized');
  // Cookies ride along on cross-site requests; refuse state changes from other origins.
  if (found.viaCookie && req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.get('origin');
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    if (origin && host && new URL(origin).host !== host) {
      throw new HttpError(403, 'Cross-site request refused', 'forbidden');
    }
  }
  return verifyToken(s.config, s.db, found.token);
}

export function sessionCookie(config: Config, token: string): string {
  const exp = (jwt.decode(token) as TokenClaims | null)?.exp;
  const maxAge = exp ? Math.max(0, exp - Math.floor(Date.now() / 1000)) : 7 * 24 * 3600;
  const secure = config.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie(config: Config): string {
  const secure = config.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
