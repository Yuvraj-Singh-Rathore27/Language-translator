import { ownedEvent } from '@/server/events/access';
import { getEvent, setEventLanguages } from '@/server/events/model';
import { saveEventSettings } from '@/server/events/save';
import { checkCloneVoice } from '@/server/events/voiceCheck';
import { HttpError, readJson, route, validate, type IdParams } from '@/server/http';
import { services } from '@/server/registry';
import { EventFields, EventSettings } from '@/server/schemas';

export const dynamic = 'force-dynamic';

export const GET = route<IdParams>(async (req, ctx) => {
  const { event } = await ownedEvent(req, ctx);
  return Response.json({ event });
});

// Partial update: the given fields are merged into the current settings and validated as a whole.
export const PATCH = route<IdParams>(async (req, ctx) => {
  const { db, live, providers } = services();
  const { event } = await ownedEvent(req, ctx);
  if (event.status === 'ended') throw new HttpError(409, 'This event has ended and can no longer be changed.', 'event_ended');
  const patch = await readJson(req, EventFields.partial());
  const merged = validate(EventSettings, {
    title: event.title,
    speakerName: event.speakerName,
    venue: event.venue,
    sourceLanguage: event.sourceLanguage,
    languages: event.languages,
    accessPin: event.accessPin,
    voiceMode: event.voiceMode,
    naturalVoice: event.naturalVoice,
    voiceStyle: event.voiceStyle,
    speakingSpeed: event.speakingSpeed,
    cloneVoiceId: event.cloneVoiceId,
    cloneConsentBy: event.cloneConsentBy,
    saveTranscript: event.saveTranscript,
    ...stripUndefined(patch),
  });
  if (event.status === 'live' && merged.sourceLanguage !== event.sourceLanguage) {
    throw new HttpError(409, 'Pause the event before changing the speaker’s language.', 'event_live');
  }
  await checkCloneVoice(providers, merged, event);
  const updated = await db.transaction(async (tx) => {
    await saveEventSettings(tx, event.id, merged, event.cloneConsentBy);
    await setEventLanguages(tx, event.id, merged.languages);
    return (await getEvent(tx, event.id))!;
  });
  await live.refresh(event.id);
  return Response.json({ event: updated });
});

export const DELETE = route<IdParams>(async (req, ctx) => {
  const { db, live } = services();
  const { event } = await ownedEvent(req, ctx);
  await db.query('DELETE FROM events WHERE id = ?', [event.id]);
  await live.statusChanged(event.id, 'ended');
  live.forget(event.id);
  return new Response(null, { status: 204 });
});

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
