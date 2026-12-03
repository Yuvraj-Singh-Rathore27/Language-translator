import { getEventByCode, publicEvent } from '@/server/events/model';
import { HttpError, route } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

/** What the audience page needs: title, speaker, languages, status, whether a PIN is required. */
export const GET = route<{ params: Promise<{ code: string }> }>(async (_req, ctx) => {
  const { code } = await ctx.params;
  const event = /^[A-Za-z0-9]{4,12}$/.test(code) ? await getEventByCode(services().db, code) : null;
  if (!event) throw new HttpError(404, 'This event link is not valid.', 'not_found');
  return Response.json({ event: publicEvent(event) });
});
