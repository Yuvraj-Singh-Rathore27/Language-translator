import { clearSessionCookie, requireUser } from '@/server/auth';
import { route } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

// Signs out everywhere: bumping token_version invalidates every token issued so far.
export const POST = route(async (req) => {
  const { config, db } = services();
  const user = await requireUser(req);
  await db.query('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [user.id]);
  return new Response(null, { status: 204, headers: { 'Set-Cookie': clearSessionCookie(config) } });
});
