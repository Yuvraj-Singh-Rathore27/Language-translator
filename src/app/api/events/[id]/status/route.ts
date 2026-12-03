import { z } from 'zod';
import type { EventStatus } from '@/lib/languages';
import { ownedEvent } from '@/server/events/access';
import { getEvent } from '@/server/events/model';
import { HttpError, readJson, route, type IdParams } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

const Body = z.object({ action: z.enum(['start', 'pause', 'end']) });

/** Go live, pause (e.g. a break), or end the event for good. */
export const POST = route<IdParams>(async (req, ctx) => {
  const { db, live } = services();
  const { event } = await ownedEvent(req, ctx);
  const { action } = await readJson(req, Body);
  if (event.status === 'ended') throw new HttpError(409, 'This event has already ended.', 'event_ended');

  let status: EventStatus;
  if (action === 'start') {
    status = 'live';
    await db.query(`UPDATE events SET status = 'live', started_at = COALESCE(started_at, UTC_TIMESTAMP(3)) WHERE id = ?`, [event.id]);
  } else if (action === 'pause') {
    status = 'paused';
    await db.query(`UPDATE events SET status = 'paused' WHERE id = ?`, [event.id]);
  } else {
    status = 'ended';
    await db.query(`UPDATE events SET status = 'ended', ended_at = UTC_TIMESTAMP(3) WHERE id = ?`, [event.id]);
  }
  await live.statusChanged(event.id, status);
  return Response.json({ event: await getEvent(db, event.id) });
});
