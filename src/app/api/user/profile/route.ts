import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { readJson, route } from '@/server/http';
import { getUser } from '@/server/queries';
import { services } from '@/server/registry';
import { languageCode } from '@/server/schemas';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  const user = await requireUser(req);
  return Response.json({ user: await getUser(services().db, user.id) });
});

const Patch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  mobile: z.string().trim().max(30).nullable().optional(),
  preferredLanguage: languageCode.optional(),
});

export const PATCH = route(async (req) => {
  const { db } = services();
  const user = await requireUser(req);
  const body = await readJson(req, Patch);
  await db.query(
    `UPDATE users SET
       name = COALESCE(?, name),
       mobile = CASE WHEN ? THEN ? ELSE mobile END,
       preferred_language = COALESCE(?, preferred_language)
     WHERE id = ?`,
    [body.name ?? null, body.mobile !== undefined, body.mobile ?? null, body.preferredLanguage ?? null, user.id],
  );
  return Response.json({ user: await getUser(db, user.id) });
});
