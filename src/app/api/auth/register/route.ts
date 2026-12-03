import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { sessionCookie, signToken } from '@/server/auth';
import { isDuplicateKey } from '@/server/db/pool';
import { HttpError, readJson, route } from '@/server/http';
import { getUserRow, publicUser } from '@/server/queries';
import { clientIp } from '@/server/rateLimit';
import { services } from '@/server/registry';
import { languageCode } from '@/server/schemas';

export const dynamic = 'force-dynamic';

const Body = z.object({
  name: z.string().trim().min(1, 'Please enter your name').max(80),
  email: z.email('Please enter a valid email').max(200),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  mobile: z.string().trim().max(30).optional(),
  preferredLanguage: languageCode.default('en'),
});

export const POST = route(async (req) => {
  const { config, db, limiter } = services();
  limiter.check(`auth:${clientIp(req)}`, 20);
  const body = await readJson(req, Body);
  const hash = await bcrypt.hash(body.password, 11);
  const id = randomUUID();
  const user = await db
    .transaction(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, name, email, mobile, password_hash, preferred_language)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, body.name, body.email.toLowerCase(), body.mobile ?? null, hash, body.preferredLanguage],
      );
      return (await getUserRow(tx, id))!;
    })
    .catch((err) => {
      if (isDuplicateKey(err)) throw new HttpError(409, 'An account with this email already exists', 'email_taken');
      throw err;
    });
  const token = signToken(config, user.id, user.token_version);
  return Response.json({ token, user: publicUser(user) }, { status: 201, headers: { 'Set-Cookie': sessionCookie(config, token) } });
});
