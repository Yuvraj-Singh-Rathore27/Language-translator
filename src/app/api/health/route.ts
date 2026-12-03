import { route } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

export const GET = route(async () => {
  await services().db.query('SELECT 1');
  return Response.json({ ok: true });
});
