import { EventForm } from '@/components/EventForm';
import { voiceSupport } from '@/server/pageHelpers';
import { requireSessionUser } from '@/server/session';

export const metadata = { title: 'New event · Live Translator' };

export default async function NewEventPage() {
  const user = await requireSessionUser('/events/new');
  const source = user.preferredLanguage;
  const defaults = ['hi', 'ne', 'fr', 'ar'].filter((l) => l !== source);
  return (
    <div className="stack">
      <h1>New event</h1>
      <EventForm
        {...voiceSupport()}
        initial={{
          title: '',
          speakerName: '',
          venue: '',
          sourceLanguage: source,
          languages: source === 'en' ? defaults : ['en', ...defaults].filter((l) => l !== source).slice(0, 4),
          accessPin: '',
          voiceMode: 'natural',
          naturalVoice: 'ash',
          voiceStyle: 'energetic',
          speakingSpeed: 1,
          cloneVoiceId: '',
          cloneConsentBy: '',
          saveTranscript: true,
        }}
      />
    </div>
  );
}
