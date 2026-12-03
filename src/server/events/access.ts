import { requireUser, type AuthUser } from '../auth';
import { HttpError, type IdParams } from '../http';
import { services } from '../registry';
import { UUID_RE } from '../util';
import { getEvent, type EventInfo } from './model';

/** The signed-in organizer and their event; 404 for other people's events. */
export async function ownedEvent(req: Request, ctx: IdParams): Promise<{ user: AuthUser; event: EventInfo }> {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const event = UUID_RE.test(id) ? await getEvent(services().db, id) : null;
  if (!event || event.organizerId !== user.id) throw new HttpError(404, 'Event not found', 'not_found');
  return { user, event };
}
