import { randomUUID } from 'node:crypto';
import { requireUser } from '@/server/auth';
import { isDuplicateKey } from '@/server/db/pool';
import { getEvent, listEvents, setEventLanguages } from '@/server/events/model';
import { saveEventSettings } from '@/server/events/save';
import { checkCloneVoice } from '@/server/events/voiceCheck';
import { readJson, route } from '@/server/http';
import { services } from '@/server/registry';
import { EventSettings } from '@/server/schemas';
import { conversationCode } from '@/server/util';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  const user = await requireUser(req);
  return Response.json({ events: await listEvents(services().db, user.id) });
});

export const POST = route(async (req) => {
  const { db, limiter, providers } = services();
  const user = await requireUser(req);
  limiter.check(`create-event:${user.id}`, 30);
  const settings = await readJson(req, EventSettings);
  await checkCloneVoice(providers, settings);
  const id = randomUUID();
  const event = await db.transaction(async (tx) => {
    // The public code goes into the audience link and QR code; retry on the rare clash.
    for (let attempt = 0; ; attempt++) {
      try {
        await tx.query(
          'INSERT INTO events (id, organizer_id, public_code, title, speaker_name, source_language) VALUES (?, ?, ?, ?, ?, ?)',
          [id, user.id, conversationCode(), settings.title, settings.speakerName, settings.sourceLanguage],
        );
        break;
      } catch (err) {
        if (!isDuplicateKey(err) || attempt >= 4) throw err;
      }
    }
    await saveEventSettings(tx, id, settings, null);
    await setEventLanguages(tx, id, settings.languages);
    return (await getEvent(tx, id))!;
  });
  return Response.json({ event }, { status: 201 });
});
