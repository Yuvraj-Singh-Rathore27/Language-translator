import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { sessionCookie, signToken } from '@/server/auth';
import { HttpError, readJson, route } from '@/server/http';
import { publicUser, type UserRow } from '@/server/queries';
import { clientIp } from '@/server/rateLimit';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

const Body = z.object({ email: z.string().trim().min(1), password: z.string().min(1) });

// A real hash to compare against when the email is unknown, so timing doesn't reveal which emails exist.
let dummyHash: string | undefined;

export const POST = route(async (req) => {
  const { config, db, limiter } = services();
  limiter.check(`auth:${clientIp(req)}`, 20);
  const body = await readJson(req, Body);
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE email = ?', [body.email.toLowerCase()]);
  const user = rows[0];
  dummyHash ??= await bcrypt.hash('not-a-real-password', 11);
  const ok = await bcrypt.compare(body.password, user?.password_hash ?? dummyHash);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password', 'invalid_credentials');
  const token = signToken(config, user.id, user.token_version);
  return Response.json({ token, user: publicUser(user) }, { headers: { 'Set-Cookie': sessionCookie(config, token) } });
});
