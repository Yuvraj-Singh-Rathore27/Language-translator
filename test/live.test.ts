import type { Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as audioRoute from '@/app/api/audio/[id]/route';
import * as status from '@/app/api/events/[id]/status/route';
import * as transcript from '@/app/api/events/[id]/transcript/route';
import * as events from '@/app/api/events/route';
import { MockCloneTextToSpeech, MockSpeechToText, MockTextToSpeech, MockTranslator } from '@/server/providers/mock';
import type { CloneTextToSpeech, Providers, TranslateInput } from '@/server/providers/types';
import { baseEvent, call, emitAck, nextEvent, registerUser, resetDatabase, socketFor, startServer, testConfig } from './helpers';

/** Mock translator where the segment "slow" takes longer than the ones after it. */
class SlowFirstTranslator extends MockTranslator {
  async translate(input: TranslateInput) {
    if (input.text === 'slow') await new Promise((r) => setTimeout(r, 300));
    return super.translate(input);
  }
}

/** A cloned voice that speaks Hindi only, and fails on demand. */
class FlakyClone extends MockCloneTextToSpeech implements CloneTextToSpeech {
  failNext = false;
  constructor() {
    super(['hi']);
  }
  async synthesize() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('ElevenLabs 500: boom');
    }
    return super.synthesize();
  }
}

const clone = new FlakyClone();
const providers: Providers = {
  stt: new MockSpeechToText(),
  translator: new SlowFirstTranslator(),
  tts: new MockTextToSpeech(),
  clone,
};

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

async function organizerWithEvent(settings: Record<string, unknown> = {}) {
  const org = await registerUser({ name: 'Organizer' });
  const res = await call(events.POST, { method: 'POST', token: org.token, body: { ...baseEvent, ...settings } });
  expect(res.status).toBe(201);
  const event = res.body.event as { id: string; code: string };
  const console1 = await socketFor(server.url, { cookie: `lt_session=${org.token}` });
  sockets.push(console1);
  const joined = await emitAck(console1, 'console:join', { eventId: event.id });
  expect(joined.ok).toBe(true);
  await emitAck(console1, 'console:capture', { eventId: event.id, active: true, device: 'Mixer USB' });
  return { org, event, console: console1 };
}

async function listener(code: string, language: string, pin?: string) {
  const s = await socketFor(server.url, {});
  sockets.push(s);
  const res = await emitAck(s, 'audience:join', { code, language, pin });
  return { socket: s, res };
}

const say = (consoleSocket: Socket, eventId: string, text: string) =>
  emitAck(consoleSocket, 'console:audio', { eventId, audio: Buffer.from(text), mimeType: 'text/plain', durationMs: 1500 });

function collect(socket: Socket, event: string, count: number, timeoutMs = 5000): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const items: any[] = [];
    const timer = setTimeout(() => reject(new Error(`only got ${items.length}/${count} ${event}`)), timeoutMs);
    socket.on(event, (p) => {
      items.push(p);
      if (items.length === count) {
        clearTimeout(timer);
        resolve(items);
      }
    });
  });
}

const start = (token: string, id: string, action: 'start' | 'pause' | 'end' = 'start') =>
  call(status.POST, { method: 'POST', token, params: { id }, body: { action } });

describe('live auditorium translation', () => {
  it('broadcasts one stream per language, in order, to every listener of that language', async () => {
    const { org, event, console: con } = await organizerWithEvent();
    const hi1 = await listener(event.code, 'hi');
    const hi2 = await listener(event.code, 'hi');
    const ne = await listener(event.code, 'ne');
    const en = await listener(event.code, 'en');
    expect(hi1.res).toMatchObject({ ok: true, event: { title: baseEvent.title, status: 'scheduled' }, recent: [] });

    // Nothing is accepted before the event goes live.
    expect(await say(con, event.id, 'too early')).toMatchObject({ ok: false, error: { code: 'not_live' } });

    const liveNotice = nextEvent(hi1.socket, 'event:status');
    await start(org.token, event.id);
    expect(await liveNotice).toMatchObject({ status: 'live' });

    const hiAudio1 = collect(hi1.socket, 'audio', 3);
    const hiAudio2 = collect(hi2.socket, 'audio', 3);
    const hiCaptions = collect(hi1.socket, 'caption', 3);
    const neCaptions = collect(ne.socket, 'caption', 3);
    const enAudio = collect(en.socket, 'audio', 3);
    let hiGotNepali = false;
    hi1.socket.on('caption', (c: { language: string }) => c.language !== 'hi' && (hiGotNepali = true));

    // "slow" finishes translating after "fast" and "third": listeners must still hear it first.
    for (const text of ['slow', 'fast', 'third']) expect((await say(con, event.id, text)).ok).toBe(true);

    expect((await hiCaptions).map((c) => c.text)).toEqual(['[hi] slow', '[hi] fast', '[hi] third']);
    expect((await neCaptions).map((c) => c.text)).toEqual(['[ne] slow', '[ne] fast', '[ne] third']);
    const a1 = await hiAudio1;
    const a2 = await hiAudio2;
    expect(a1.map((a) => a.seq)).toEqual([1, 2, 3]);
    // Same clips for both Hindi listeners: the translation is done once per language, not per listener.
    expect(a2.map((a) => a.url)).toEqual(a1.map((a) => a.url));
    expect(a1[0]).toMatchObject({ language: 'hi', voice: 'natural' });
    expect(hiGotNepali).toBe(false);
    // The speaker's own language gets the original audio.
    expect((await enAudio)[0]).toMatchObject({ language: 'en', voice: 'original' });

    const clip = await call(audioRoute.GET, { params: { id: a1[0].url.split('/').pop() } });
    expect(clip.status).toBe(200);
    expect(clip.headers.get('cache-control')).toContain('public');

    // Organizer stats: listeners per language.
    const stats = await nextEvent(con, 'stats', 4000);
    const byLang = Object.fromEntries(stats.channels.map((c: { language: string; listeners: number }) => [c.language, c.listeners]));
    expect(byLang).toEqual({ en: 1, hi: 2, ne: 1 });
    expect(stats).toMatchObject({ totalListeners: 4, segments: 3, capture: { active: true, device: 'Mixer USB' } });

    // A late joiner gets the recent captions to catch up.
    const late = await listener(event.code, 'hi');
    expect(late.res.recent.map((c: { text: string }) => c.text)).toEqual(['[hi] slow', '[hi] fast', '[hi] third']);

    // Transcript saved per language, in order.
    const t = await call(transcript.GET, { token: org.token, params: { id: event.id }, path: '/x?language=ne&format=txt' });
    expect(t.body).toContain('[ne] slow\n[ne] fast\n[ne] third');
    const srt = await call(transcript.GET, { token: org.token, params: { id: event.id }, path: '/x?language=en&format=srt' });
    expect(srt.body).toMatch(/^1\n00:00:00,000 --> 00:00:0\d,\d{3}\nslow\n/);
  });

  it('switches a listener to another language channel', async () => {
    const { org, event, console: con } = await organizerWithEvent();
    await start(org.token, event.id);
    const l = await listener(event.code, 'hi');
    const switched = await emitAck(l.socket, 'audience:join', { code: event.code, language: 'ne' });
    expect(switched.ok).toBe(true);
    const caption = nextEvent(l.socket, 'caption');
    await say(con, event.id, 'hello');
    expect(await caption).toMatchObject({ language: 'ne', text: '[ne] hello' });
  });

  it('requires the PIN when the event has one, and rejects unknown languages', async () => {
    const { event } = await organizerWithEvent({ accessPin: '1357' });
    expect((await listener(event.code, 'hi')).res).toMatchObject({ ok: false, error: { code: 'pin_required' } });
    expect((await listener(event.code, 'hi', '0000')).res).toMatchObject({ ok: false, error: { code: 'pin_required', message: 'That PIN is not correct.' } });
    expect((await listener(event.code, 'hi', '1357')).res.ok).toBe(true);
    expect((await listener(event.code, 'fr', '1357')).res).toMatchObject({ ok: false, error: { code: 'bad_language' } });
    expect((await listener('NOPE99', 'hi')).res).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('keeps one capturing device, and only the organizer can send audio', async () => {
    const { org, event, console: first } = await organizerWithEvent();
    await start(org.token, event.id);
    const second = await socketFor(server.url, { cookie: `lt_session=${org.token}` });
    sockets.push(second);
    await emitAck(second, 'console:join', { eventId: event.id });
    const lost = nextEvent(first, 'console:capture-lost');
    await emitAck(second, 'console:capture', { eventId: event.id, active: true });
    expect(await lost).toMatchObject({ reason: 'taken' });
    expect(await say(first, event.id, 'from the old laptop')).toMatchObject({ ok: false, error: { code: 'not_capturing' } });
    expect((await say(second, event.id, 'from the new laptop')).ok).toBe(true);

    const stranger = await registerUser();
    const other = await socketFor(server.url, { token: stranger.token });
    sockets.push(other);
    expect(await emitAck(other, 'console:join', { eventId: event.id })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await say(other, event.id, 'hijack')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const anonymous = await socketFor(server.url, {});
    sockets.push(anonymous);
    expect(await emitAck(anonymous, 'console:join', { eventId: event.id })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('tells everyone when the event pauses and ends', async () => {
    const { org, event, console: con } = await organizerWithEvent();
    await start(org.token, event.id);
    const l = await listener(event.code, 'hi');
    const paused = nextEvent(l.socket, 'event:status');
    await start(org.token, event.id, 'pause');
    expect(await paused).toMatchObject({ status: 'paused' });
    expect(await say(con, event.id, 'during the break')).toMatchObject({ ok: false, error: { code: 'not_live' } });
    const ended = nextEvent(l.socket, 'event:status');
    const lost = nextEvent(con, 'console:capture-lost');
    await start(org.token, event.id, 'end');
    expect(await ended).toMatchObject({ status: 'ended' });
    expect(await lost).toMatchObject({ reason: 'ended' });
  });

  it('uses the cloned voice where the model speaks the language, and falls back to the natural voice', async () => {
    const { org, event, console: con } = await organizerWithEvent({
      voiceMode: 'cloned',
      cloneVoiceId: 'voice123',
      cloneConsentBy: 'Asha Rai, signed release',
    });
    await start(org.token, event.id);
    const hi = await listener(event.code, 'hi');
    const ne = await listener(event.code, 'ne');
    const hiClips = collect(hi.socket, 'audio', 2);
    const neClip = nextEvent(ne.socket, 'audio');
    await say(con, event.id, 'believe');
    expect(await neClip).toMatchObject({ voice: 'natural' }); // the clone model can't speak Nepali
    clone.failNext = true;
    await say(con, event.id, 'in yourself');
    const clips = await hiClips;
    expect(clips.map((c) => c.voice)).toEqual(['cloned', 'natural']); // second one fell back after the clone failed

    const stats = await nextEvent(con, 'stats', 4000);
    const ch = Object.fromEntries(stats.channels.map((c: { language: string }) => [c.language, c]));
    expect(ch.hi.voice).toBe('cloned');
    expect(ch.ne).toMatchObject({ voice: 'natural', voiceNote: expect.stringContaining('can’t speak Nepali') });
    expect(stats.errors[0].message).toContain('Cloned voice failed for Hindi');
  });

  it('free test mode: sends browser-translated text, read aloud by phones, with no AI calls', async () => {
    const { org, event, console: con } = await organizerWithEvent();
    await start(org.token, event.id);
    const hi = await listener(event.code, 'hi');
    const ne = await listener(event.code, 'ne');
    let audioSent = false;
    hi.socket.on('audio', () => (audioSent = true));
    const hiCaptions = collect(hi.socket, 'caption', 2);
    let neCaption = false;
    ne.socket.on('caption', () => (neCaption = true));

    const sendText = (text: string, translations: Record<string, string>) =>
      emitAck(con, 'console:text', { eventId: event.id, text, translations });
    // Chrome couldn't translate into Nepali, so only Hindi is provided.
    expect(await sendText('Believe in yourself', { hi: 'खुद पर विश्वास रखो' })).toMatchObject({ ok: true, seq: 1 });
    expect(await sendText('Start today', { hi: 'आज से शुरू करो', xx: 'ignored' })).toMatchObject({ ok: true, seq: 2 });
    expect(await sendText('   ', { hi: 'x' })).toMatchObject({ ok: false, error: { code: 'empty_text' } });

    const caps = await hiCaptions;
    expect(caps.map((c) => [c.seq, c.text, c.speak])).toEqual([
      [1, 'खुद पर विश्वास रखो', true],
      [2, 'आज से शुरू करो', true],
    ]);
    await new Promise((r) => setTimeout(r, 150));
    expect(audioSent).toBe(false);
    expect(neCaption).toBe(false);

    const t = await call(transcript.GET, { token: org.token, params: { id: event.id }, path: '/x?language=hi&format=txt' });
    expect(t.body).toContain('खुद पर विश्वास रखो\nआज से शुरू करो');
    const stats = await nextEvent(con, 'stats', 4000);
    expect(stats.inputMode).toBe('browser');
    expect(stats.channels.find((c: { language: string }) => c.language === 'hi').voice).toBe('device');

    // Only the organizer's capturing console may send text.
    const anonymous = await socketFor(server.url, {});
    sockets.push(anonymous);
    expect(await emitAck(anonymous, 'console:text', { eventId: event.id, text: 'hi', translations: {} })).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('carries languages with 3-letter codes (Konkani, Santali) on both input paths', async () => {
    const { org, event, console: con } = await organizerWithEvent({ languages: ['kok', 'sat', 'ta'] });
    await start(org.token, event.id);
    const kok = await listener(event.code, 'kok');
    const sat = await listener(event.code, 'sat');
    expect(kok.res.ok).toBe(true);

    // Server AI path
    const kokCaption = nextEvent(kok.socket, 'caption');
    const satAudio = nextEvent(sat.socket, 'audio');
    await say(con, event.id, 'welcome');
    expect(await kokCaption).toMatchObject({ language: 'kok', text: '[kok] welcome' });
    expect(await satAudio).toMatchObject({ language: 'sat', voice: 'natural' });

    // Free mode path: text translated in the browser
    const next = nextEvent(kok.socket, 'caption');
    expect(await emitAck(con, 'console:text', { eventId: event.id, text: 'Thank you', translations: { kok: 'देव बरें करूं' } })).toMatchObject({ ok: true });
    expect(await next).toMatchObject({ language: 'kok', text: 'देव बरें करूं', speak: true });
  });
});
