import { notFound } from 'next/navigation';
import { ControlRoom } from '@/components/ControlRoom';
import { getEvent } from '@/server/events/model';
import { audienceUrlFor } from '@/server/pageHelpers';
import { services } from '@/server/registry';
import { requireSessionUser } from '@/server/session';
import { UUID_RE } from '@/server/util';

export const metadata = { title: 'Control room · Live Translator' };

export default async function ControlRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSessionUser(`/events/${id}`);
  const event = UUID_RE.test(id) ? await getEvent(services().db, id) : null;
  if (!event || event.organizerId !== user.id) notFound();
  const { url, isLocalhost } = await audienceUrlFor(event.code);
  // Default to free test mode when the server has no real speech AI configured.
  const aiConfigured = services().providers.stt.name !== 'mock';
  return (
    <ControlRoom
      audienceUrl={url}
      isLocalhost={isLocalhost}
      aiConfigured={aiConfigured}
      event={{
        id: event.id,
        code: event.code,
        title: event.title,
        speakerName: event.speakerName,
        venue: event.venue,
        sourceLanguage: event.sourceLanguage,
        languages: event.languages,
        status: event.status,
        accessPin: event.accessPin,
        voiceMode: event.voiceMode,
        saveTranscript: event.saveTranscript,
      }}
    />
  );
}
