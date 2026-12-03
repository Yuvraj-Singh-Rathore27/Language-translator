import { ownedEvent } from '@/server/events/access';
import { route, type IdParams } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

// The dashboard gets these over the socket every 2 s; this is for scripts and monitoring.
export const GET = route<IdParams>(async (req, ctx) => {
  const { event } = await ownedEvent(req, ctx);
  return Response.json(await services().live.stats(event.id));
});
