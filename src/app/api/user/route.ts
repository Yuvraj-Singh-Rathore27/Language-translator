import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { clearSessionCookie, requireUser } from '@/server/auth';
import { HttpError, readJson, route } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

// Deletes the account and everything tied to it: voice settings and transcripts of this user's speech.
export const DELETE = route(async (req) => {
  const { config, db } = services();
  const user = await requireUser(req);
  const body = await readJson(req, z.object({ password: z.string().min(1) }));
  const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [user.id]);
  if (!rows[0] || !(await bcrypt.compare(body.password, rows[0].password_hash))) {
    throw new HttpError(401, 'Incorrect password', 'invalid_credentials');
  }
  await db.query('DELETE FROM users WHERE id = ?', [user.id]);
  return new Response(null, { status: 204, headers: { 'Set-Cookie': clearSessionCookie(config) } });
});
