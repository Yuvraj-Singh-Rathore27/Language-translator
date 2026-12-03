import type { Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as audioRoute from '@/app/api/audio/[id]/route';
import * as statsRoute from '@/app/api/events/[id]/stats/route';
import * as status from '@/app/api/events/[id]/status/route';
import * as events from '@/app/api/events/route';
import { MockSpeechToText, MockTextToSpeech, MockTranslator } from '@/server/providers/mock';
import type { Providers, SynthesizeInput, TranslateInput } from '@/server/providers/types';
import { baseEvent, call, emitAck, nextEvent, registerUser, resetDatabase, socketFor, startServer, testConfig } from './helpers';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Writes the translation in two pieces, the second one late, like a model streaming its answer. */
class StreamingTranslator extends MockTranslator {
  async *translateStream(input: TranslateInput): AsyncIterable<string> {
    yield `[${input.targetLanguage}] ${input.text.split('|')[0]} `;
    await wait(400);
    yield input.text.split('|')[1] ?? '';
  }
}

/** A streaming voice whose "audio" is the text it was asked to say, in angle brackets. */
class StreamingVoice extends MockTextToSpeech {
  spoken: string[] = [];
  async stream(input: SynthesizeInput) {
    this.spoken.push(input.text);
    async function* chunks() {
      yield Buffer.from(`<${input.text}>`);
    }
    return { chunks: chunks(), mimeType: 'audio/mpeg' };
  }
}

const voice = new StreamingVoice();
const providers: Providers = { stt: new MockSpeechToText(), translator: new StreamingTranslator(), tts: voice };

let server: Awaited<ReturnType<typeof startServer>>;
const sockets: Socket[] = [];

beforeAll(async () => {
  await resetDatabase();
  server = await startServer(testConfig(), { providers });
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.disconnect();
});
afterAll(async () => {
  await server.close();
});

describe('streamed translation and voice', () => {
  it('starts the voice on the first phrase, before the translation is finished, and reports what listeners hear', async () => {
    const org = await registerUser({ name: 'Organizer' });
    const created = await call(events.POST, { method: 'POST', token: org.token, body: { ...baseEvent, languages: ['hi'] } });
    const event = created.body.event as { id: string; code: string };
    const con = await socketFor(server.url, { cookie: `lt_session=${org.token}` });
    sockets.push(con);
    await emitAck(con, 'console:join', { eventId: event.id });
    await emitAck(con, 'console:capture', { eventId: event.id, active: true });
    await call(status.POST, { method: 'POST', token: org.token, params: { id: event.id }, body: { action: 'start' } });

    const hi = await socketFor(server.url, {});
    sockets.push(hi);
    await emitAck(hi, 'audience:join', { code: event.code, language: 'hi' });

    const order: string[] = [];
    hi.on('audio', () => order.push('audio'));
    hi.on('caption', () => order.push('caption'));
    const audio = nextEvent(hi, 'audio');
    const caption = nextEvent(hi, 'caption');

    const text = 'Friends, today I want to tell you, about|courage.';
    const sentAt = Date.now();
    await emitAck(con, 'console:audio', { eventId: event.id, audio: Buffer.from(text), mimeType: 'text/plain', durationMs: 3000 });

    const clip = await audio;
    // The second piece of the translation arrives 400 ms later; the voice didn't wait for it.
    expect(Date.now() - sentAt).toBeLessThan(350);
    expect(clip).toMatchObject({ language: 'hi', voice: 'natural' });
    expect(typeof clip.ageMs).toBe('number');
    expect(clip.origin).toBeUndefined();
    expect((await caption).text).toBe('[hi] Friends, today I want to tell you, about courage.');
    // The voice started while the rest was still being translated.
    expect(order).toEqual(['audio', 'caption']);

    // One clip: the first phrase, then the rest, voiced separately.
    await wait(100);
    const res = await call(audioRoute.GET, { params: { id: clip.url.split('/').pop() } });
    expect(res.status).toBe(200);
    expect(voice.spoken).toEqual(['[hi] Friends, today I want to tell you,', 'about courage.']);
    expect((res.body as Buffer).toString()).toBe('<[hi] Friends, today I want to tell you,><about courage.>');

    // A listener's phone reports when the clip actually started playing.
    hi.emit('audience:heard', { ms: 2500 });
    hi.emit('audience:heard', { ms: -5 }); // ignored
    await wait(100);
    const stats = await call(statsRoute.GET, { token: org.token, params: { id: event.id } });
    const channel = (stats.body.channels as { language: string; heardAvgMs: number | null }[]).find((c) => c.language === 'hi');
    expect(channel?.heardAvgMs).toBe(2500);
  });
});
