import { notFound, redirect } from 'next/navigation';
import { DeleteEventButton } from '@/components/DeleteEventButton';
import { EventForm } from '@/components/EventForm';
import { getEvent } from '@/server/events/model';
import { voiceSupport, formValues } from '@/server/pageHelpers';
import { services } from '@/server/registry';
import { requireSessionUser } from '@/server/session';
import { UUID_RE } from '@/server/util';

export const metadata = { title: 'Edit event · Live Translator' };

export default async function EditEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSessionUser(`/events/${id}/edit`);
  const event = UUID_RE.test(id) ? await getEvent(services().db, id) : null;
  if (!event || event.organizerId !== user.id) notFound();
  if (event.status === 'ended') redirect(`/events/${id}`);
  return (
    <div className="stack">
      <h1>Edit event</h1>
      <EventForm eventId={event.id} initial={formValues(event)} locked={event.status === 'live'} {...voiceSupport()} />
      <div className="card row">
        <div style={{ flex: 1 }}>
          <strong>Delete event</strong>
          <div className="muted small">Removes the event, its QR code and its transcripts.</div>
        </div>
        <DeleteEventButton eventId={event.id} />
      </div>
    </div>
  );
}
