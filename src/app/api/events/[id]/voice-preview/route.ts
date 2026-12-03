import { z } from 'zod';
import { ownedEvent } from '@/server/events/access';
import { HttpError, readJson, route, type IdParams } from '@/server/http';
import { ttsInstructions, voiceFor } from '@/server/providers/voice';
import { services } from '@/server/registry';
import { languageCode } from '@/server/schemas';

export const dynamic = 'force-dynamic';

const SAMPLE: Record<string, string> = {
  en: 'Today is the day you stop waiting and start doing. Believe in yourself!',
  hi: 'आज वह दिन है जब आप इंतज़ार करना छोड़कर काम शुरू करते हैं। खुद पर विश्वास रखिए!',
  ne: 'आज त्यो दिन हो जब तपाईं पर्खन छोडेर काम सुरु गर्नुहुन्छ। आफूमाथि विश्वास गर्नुहोस्!',
  fr: 'Aujourd’hui, c’est le jour où vous arrêtez d’attendre et commencez à agir. Croyez en vous !',
  ar: 'اليوم هو اليوم الذي تتوقف فيه عن الانتظار وتبدأ بالعمل. آمن بنفسك!',
  es: 'Hoy es el día en que dejas de esperar y empiezas a actuar. ¡Cree en ti!',
  ja: '今日こそ、待つのをやめて行動を始める日です。自分を信じてください！',
};

/** Plays a sample line in the voice listeners of `language` will hear. */
export const POST = route<IdParams>(async (req, ctx) => {
  const { providers, limiter } = services();
  const { user, event } = await ownedEvent(req, ctx);
  limiter.check(`voice-preview:${user.id}`, 20);
  const { language } = await readJson(req, z.object({ language: languageCode }));
  const v = voiceFor(providers, event, language);
  const out = await v.tts
    .synthesize({
      text: SAMPLE[language] ?? SAMPLE.en!,
      language,
      voice: v.voice,
      speed: event.speakingSpeed,
      instructions: ttsInstructions(language, 'confident and uplifting', event.voiceStyle),
    })
    .catch((err: Error) => {
      console.error('[voice preview]', err.message);
      throw new HttpError(502, `The sample could not be created. ${err.message}`, 'voice_failed');
    });
  return new Response(new Uint8Array(out.audio), {
    headers: { 'Content-Type': out.mimeType, 'Cache-Control': 'no-store', 'X-Voice': v.kind },
  });
});
