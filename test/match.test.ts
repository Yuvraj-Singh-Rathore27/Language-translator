import type { AddressInfo } from 'node:net';
import type { Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import * as audioRoute from '@/app/api/audio/[id]/route';
import * as eventRoute from '@/app/api/events/[id]/route';
import * as preview from '@/app/api/events/[id]/voice-preview/route';
import * as status from '@/app/api/events/[id]/status/route';
import * as transcript from '@/app/api/events/[id]/transcript/route';
import * as events from '@/app/api/events/route';
import { MatchStream, type MatchHooks } from '@/server/events/matchStream';
import { CaptionCutter, SpeechCutter } from '@/server/events/speechCutter';
import { MockCloneTextToSpeech, MockSpeechToText, MockTextToSpeech, MockTranslator } from '@/server/providers/mock';
import { OpenAILiveTranslator } from '@/server/providers/openaiLive';
import type { LiveTranslationHandlers, LiveTranslator, Providers } from '@/server/providers/types';
import { baseEvent, call, emitAck, nextEvent, registerUser, resetDatabase, socketFor, startServer, testConfig } from './helpers';

/** 24 kHz mono PCM16: a tone, or silence when `level` is 0 */
function pcm(ms: number, level = 0.3): Buffer {
  const n = (24000 * ms) / 1000;
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * level * 32767), i * 2);
  return b;
}
const silence = (ms: number) => pcm(ms, 0);

/** A live translator driven by the test. */
class FakeLive implements LiveTranslator {
  readonly name = 'fake-live';
  autoReady = true;
  opened: (LiveTranslationHandlers & { language: string; heard: number; closed: boolean; terminated: boolean; expiresAt?: number })[] = [];
  nextExpiry: number | undefined;
  constructor(private languages = ['hi', 'fr']) {}
  supports(l: string) {
    return this.languages.includes(l);
  }
  open(language: string, h: LiveTranslationHandlers) {
    const entry = { ...h, language, heard: 0, closed: false, terminated: false };
    this.opened.push(entry);
    const expiry = this.nextExpiry;
    if (this.autoReady) queueMicrotask(() => h.onReady(expiry));
    const end = () => h.onClose();
    return {
      send: (b: Buffer) => void (entry.heard += b.length),
      close: () => ((entry.closed = true), end()),
      terminate: () => ((entry.terminated = true), end()),
    };
  }
  /** The most recent connection for a language */
  last(language: string) {
    return this.opened.filter((o) => o.language === language).at(-1)!;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('SpeechCutter', () => {
  const run = (...parts: Buffer[]) => {
    const clips: number[] = [];
    const c = new SpeechCutter((b, ms) => {
      expect(b.length).toBe(ms * 48);
      clips.push(ms);
    });
    // Deliver in odd-sized pieces: the stream's chunk size must not matter.
    const all = Buffer.concat(parts);
    for (let i = 0; i < all.length; i += 7001) c.push(all.subarray(i, i + 7001));
    c.flush();
    return clips;
  };

  it('cuts at pauses and drops the silence between clips', () => {
    expect(run(silence(1000), pcm(1500), silence(2000), pcm(600), silence(1000))).toEqual([1700, 800]); // + 100 ms each side
  });
  it('cuts long speech at a short gap, and bounds speech without any', () => {
    const clips = run(pcm(3000), silence(100), pcm(1000), silence(500));
    expect(clips).toHaveLength(2);
    expect(Math.max(...run(pcm(12_000)))).toBeLessThanOrEqual(5000);
    expect(run(pcm(12_000)).reduce((a, b) => a + b)).toBe(12_000);
  });
  it('emits the unfinished end on flush and ignores clicks', () => {
    expect(run(pcm(700))).toEqual([700]);
    expect(run(silence(400), pcm(20), silence(800))).toEqual([]);
  });
});

describe('CaptionCutter', () => {
  it('makes lines at sentence ends, including Hindi ones, and after a pause', () => {
    vi.useFakeTimers();
    try {
      const lines: string[] = [];
      const c = new CaptionCutter((t) => lines.push(t));
      for (const d of ['खुद', ' पर', ' भरोसा', ' रखो', '।', ' आज', ' ही']) c.push(d);
      expect(lines).toEqual(['खुद पर भरोसा रखो।']);
      vi.advanceTimersByTime(3000);
      expect(lines[1]).toBe('आज ही');
      for (let i = 0; i < 60; i++) c.push(' शब्द');
      expect(lines.length).toBeGreaterThan(2);
      for (const l of lines.slice(2)) {
        expect(l.length).toBeLessThanOrEqual(150);
        expect(l.endsWith('शब्द')).toBe(true); // never inside a word
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('MatchStream', () => {
  const make = (live = new FakeLive()) => {
    const log: string[] = [];
    const hooks: MatchHooks = {
      onClip: (l, _b, ms) => log.push(`clip ${l} ${ms}`),
      onCaption: (l, t) => log.push(`caption ${l} ${t}`),
      onError: (l, m) => log.push(`error ${l} ${m}`),
      onRecovered: (l) => log.push(`recovered ${l}`),
    };
    return { live, log, stream: new MatchStream(live, hooks) };
  };

  it('opens one connection per supported language and keeps audio spoken while connecting', async () => {
    const { live, stream } = make();
    const started = Date.now();
    stream.push(pcm(200), ['hi', 'ne']);
    stream.push(pcm(200), ['hi', 'ne']);
    expect(live.opened.map((o) => o.language)).toEqual(['hi']);
    await tick();
    expect(live.last('hi').heard).toBe(pcm(400).length);
    expect(stream.covers('hi', started)).toBe(true);
    expect(stream.covers('ne', started)).toBe(false);
    // It did not hear a sentence that began long before it connected.
    expect(stream.covers('hi', started - 5000)).toBe(false);
    // A language removed from the event is closed.
    stream.push(pcm(200), ['fr']);
    expect(live.last('hi').closed).toBe(true);
  });

  it('hands a sentence over to the natural voice while it is still connecting, without repeating it', async () => {
    const live = new FakeLive();
    live.autoReady = false;
    const { stream } = make(live);
    stream.push(pcm(200), ['hi']);
    expect(stream.covers('hi', Date.now())).toBe(false);
    live.last('hi').onReady();
    expect(live.last('hi').heard).toBe(0);
    stream.push(pcm(200), ['hi']);
    expect(live.last('hi').heard).toBe(pcm(200).length);
  });

  it('reports a lost connection once, reconnects with a growing delay, and reports recovery', async () => {
    vi.useFakeTimers();
    try {
      const { live, log, stream } = make();
      stream.push(pcm(200), ['hi']);
      await vi.advanceTimersByTimeAsync(10);
      live.autoReady = false;
      live.last('hi').onClose('server restarted');
      expect(log).toEqual(['error hi server restarted; using the natural voice until it reconnects.']);
      expect(stream.covers('hi', Date.now())).toBe(false);
      stream.push(pcm(200), ['hi']);
      expect(live.opened).toHaveLength(1); // waits before retrying
      await vi.advanceTimersByTimeAsync(1100);
      stream.push(pcm(200), ['hi']);
      expect(live.opened).toHaveLength(2);
      live.last('hi').onClose('still down');
      await vi.advanceTimersByTimeAsync(1100);
      stream.push(pcm(200), ['hi']);
      expect(live.opened).toHaveLength(2); // now waits 2 s
      await vi.advanceTimersByTimeAsync(1000);
      live.autoReady = true;
      stream.push(pcm(200), ['hi']);
      await vi.advanceTimersByTimeAsync(10);
      expect(log.slice(1)).toEqual(['recovered hi']);
      expect(stream.covers('hi', Date.now())).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renews a connection before it expires, without a gap', async () => {
    const { live, log, stream } = make();
    live.nextExpiry = Date.now() + 30_000; // inside the renewal window
    stream.push(pcm(200), ['hi']);
    await tick();
    live.nextExpiry = Date.now() + 3_600_000;
    stream.push(pcm(200), ['hi']);
    expect(live.opened).toHaveLength(2);
    const [old, renewed] = live.opened as [FakeLive['opened'][0], FakeLive['opened'][0]];
    expect(old.closed).toBe(false); // still translating while the new one connects
    await tick();
    expect(old.closed).toBe(true);
    stream.push(pcm(200), ['hi']);
    expect(renewed.heard).toBe(pcm(200).length);
    expect(log).toEqual([]);
  });

  it('reconnects when sentences go in and nothing comes back', async () => {
    vi.useFakeTimers();
    try {
      const { live, log, stream } = make();
      stream.push(pcm(200), ['hi']);
      await vi.advanceTimersByTimeAsync(10);
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(8000);
        stream.push(pcm(200), ['hi']);
        stream.expectOutput('hi');
      }
      expect(live.last('hi').terminated).toBe(true);
      expect(log[0]).toContain('no translation came back');
      // Output resets the count.
      await vi.advanceTimersByTimeAsync(1100);
      stream.push(pcm(200), ['hi']);
      await vi.advanceTimersByTimeAsync(10);
      for (let i = 0; i < 6; i++) {
        await vi.advanceTimersByTimeAsync(8000);
        live.last('hi').onAudio(Buffer.concat([pcm(400), silence(400)]));
        stream.expectOutput('hi');
      }
      expect(live.opened).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('OpenAI live translation', () => {
  let wss: WebSocketServer;
  let onConnection: (ws: WebSocket, auth: string | undefined) => void;
  let url: string;
  beforeAll(async () => {
    wss = new WebSocketServer({ port: 0, path: '/v1/realtime/translations' });
    wss.on('connection', (ws, req) => onConnection(ws, req.headers.authorization));
    await new Promise((r) => wss.once('listening', r));
    url = `ws://localhost:${(wss.address() as AddressInfo).port}/v1/realtime/translations`;
  });
  afterAll(() => void wss.close());

  const handlers = () => {
    const log: string[] = [];
    let closed!: () => void;
    const done = new Promise<void>((r) => (closed = r));
    let readied!: () => void;
    const ready = new Promise<void>((r) => (readied = r));
    const h: LiveTranslationHandlers = {
      onReady: (at) => (log.push(`ready ${at}`), readied()),
      onAudio: (b) => log.push(`audio ${b.length}`),
      onText: (t) => log.push(`text ${t}`),
      onError: (m) => log.push(`error ${m}`),
      onClose: (r) => (log.push(`close ${r}`), closed()),
    };
    return { log, done, ready, h };
  };
  const live = () => new OpenAILiveTranslator(testConfig({ OPENAI_API_KEY: 'sk-test' }), url);

  it('waits for its language to be confirmed before sending audio, and drains on close', async () => {
    const got: any[] = [];
    let auth: string | undefined;
    onConnection = (ws, a) => {
      auth = a;
      ws.send(JSON.stringify({ type: 'session.created', session: { expires_at: 2000, audio: { output: { language: 'es' } } } }));
      ws.on('message', (m) => {
        const e = JSON.parse(String(m));
        got.push(e);
        if (e.type === 'session.update') {
          setTimeout(() => ws.send(JSON.stringify({ type: 'session.updated', session: { audio: { output: { language: 'hi' } } } })), 50);
        }
        if (e.type === 'session.close') {
          ws.send(JSON.stringify({ type: 'session.output_transcript.delta', delta: 'नमस्ते' }));
          ws.send(JSON.stringify({ type: 'session.output_audio.delta', delta: Buffer.alloc(960).toString('base64') }));
          ws.send(JSON.stringify({ type: 'session.closed' }));
        }
      });
    };
    const { log, done, ready, h } = handlers();
    const s = live().open('hi', h);
    s.send(pcm(200)); // too early: would be translated into Spanish
    await ready;
    s.send(pcm(200));
    s.close();
    s.send(pcm(200)); // after close: ignored
    await done;
    expect(auth).toBe('Bearer sk-test');
    expect(got.map((e) => e.type)).toEqual(['session.update', 'session.input_audio_buffer.append', 'session.close']);
    expect(got[0].session.audio.output).toEqual({ language: 'hi' });
    expect(Buffer.from(got[1].audio, 'base64')).toEqual(pcm(200));
    expect(log).toEqual(['ready 2000000', 'text नमस्ते', 'audio 960', 'close undefined']);
  });

  it('keeps going after a recoverable error, and says why when it is refused', async () => {
    onConnection = (ws) => {
      ws.on('message', (m) => {
        if (JSON.parse(String(m)).type !== 'session.update') return;
        ws.send(JSON.stringify({ type: 'session.updated', session: { audio: { output: { language: 'hi' } } } }));
        ws.send(JSON.stringify({ type: 'error', error: { message: 'bad chunk' } }));
        ws.send(JSON.stringify({ type: 'session.output_transcript.delta', delta: 'ok' }));
        ws.close(1011, 'going away');
      });
    };
    const a = handlers();
    live().open('hi', a.h);
    await a.done;
    expect(a.log).toEqual(['ready undefined', 'error bad chunk', 'text ok', 'close going away']);

    onConnection = (ws) => ws.send(JSON.stringify({ type: 'error', error: { message: 'model not available' } }));
    const b = handlers();
    live().open('hi', b.h);
    await b.done;
    expect(b.log).toEqual(['close model not available']);
  });

  it('only offers languages the model can speak', () => {
    expect(['hi', 'fr', 'es', 'ja', 'en'].every((l) => live().supports(l))).toBe(true);
    expect(['ne', 'ta', 'ar', 'kok'].some((l) => live().supports(l))).toBe(false);
  });
});

describe('events that match the speaker', () => {
  class CheckedClone extends MockCloneTextToSpeech {
    checks: string[] = [];
    async checkVoice(id: string) {
      this.checks.push(id);
      return id === 'sadsadsa' ? `ElevenLabs has no voice with the ID “${id}”.` : null;
    }
    async synthesize(): Promise<{ audio: Buffer; mimeType: string }> {
      throw new Error('ElevenLabs 402: plan required');
    }
  }
  const live = new FakeLive();
  const clone = new CheckedClone();
  const providers: Providers = { stt: new MockSpeechToText(), translator: new MockTranslator(), tts: new MockTextToSpeech(), clone, match: live };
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

  async function liveEvent(settings: Record<string, unknown> = {}) {
    const org = await registerUser();
    const res = await call(events.POST, { method: 'POST', token: org.token, body: { ...baseEvent, voiceMode: 'match', ...settings } });
    expect(res.status).toBe(201);
    expect(res.body.event.voiceMode).toBe('match');
    const event = res.body.event as { id: string; code: string };
    const con = await socketFor(server.url, { cookie: `lt_session=${org.token}` });
    sockets.push(con);
    await emitAck(con, 'console:join', { eventId: event.id });
    await emitAck(con, 'console:capture', { eventId: event.id, active: true });
    await call(status.POST, { method: 'POST', token: org.token, params: { id: event.id }, body: { action: 'start' } });
    const listen = async (language: string) => {
      const s = await socketFor(server.url, {});
      sockets.push(s);
      const got: any[] = [];
      s.on('caption', (c) => got.push({ caption: c.text, seq: c.seq }));
      s.on('audio', (a) => got.push({ audio: a.voice, url: a.url, seq: a.seq, durationMs: a.durationMs }));
      await emitAck(s, 'audience:join', { code: event.code, language });
      return got;
    };
    const say = (text: string) =>
      emitAck(con, 'console:audio', { eventId: event.id, audio: Buffer.from(text), mimeType: 'text/plain', durationMs: 9000, spokenMs: 50 });
    const stream = () => con.emit('console:pcm', { eventId: event.id, audio: pcm(200) });
    /** Streams the first audio and waits for this event's own new Hindi connection. */
    const connect = async () => {
      const before = live.opened.length;
      stream();
      await until(() => {
        expect(live.opened.length).toBe(before + 1);
        expect(live.last('hi').heard).toBe(9600);
      });
      return live.last('hi');
    };
    return { org, event, con, listen, say, stream, connect };
  }
  const until = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

  it('sends live translation to its language and the natural voice to the others', async () => {
    const { org, event, con, listen, say, stream, connect } = await liveEvent();
    const hi = await listen('hi');
    const ne = await listen('ne');
    const en = await listen('en');
    const link = await connect(); // Hindi only

    await say('believe in yourself');
    link.onText('खुद पर भरोसा रखो।');
    link.onAudio(Buffer.concat([pcm(900), silence(500)]));
    await until(() => {
      expect(hi.map((x) => x.caption ?? x.audio)).toEqual(['खुद पर भरोसा रखो।', 'match']);
      expect(ne.map((x) => x.caption ?? x.audio)).toEqual(['[ne] believe in yourself', 'natural']);
      expect(en.map((x) => x.caption ?? x.audio)).toEqual(['believe in yourself', 'original']);
    });
    expect(hi[1].durationMs).toBe(1000);
    const clip = await call(audioRoute.GET, { params: { id: hi[1].url.split('/').pop() } });
    expect(clip.headers.get('content-type')).toBe('audio/mpeg');
    expect(clip.body.length).toBeGreaterThan(1000);

    const stats = await nextEvent(con, 'stats', 4000);
    const ch = Object.fromEntries(stats.channels.map((c: { language: string }) => [c.language, c]));
    expect(ch.hi).toMatchObject({ voice: 'match', voiceNote: null });
    expect(ch.ne).toMatchObject({ voice: 'natural', voiceNote: expect.stringContaining('can’t speak Nepali') });

    // Later sentences keep going out on every channel, in order.
    await say('start today');
    link.onText('आज शुरू करो।');
    await until(() => {
      expect(hi.at(-1).caption).toBe('आज शुरू करो।');
      expect(ne.filter((x) => x.caption).at(-1).caption).toBe('[ne] start today');
    });
    expect(hi.map((x) => x.seq)).toEqual([...hi.map((x) => x.seq)].sort((a, b) => a - b));
    await until(async () => {
      const t = await call(transcript.GET, { token: org.token, params: { id: event.id }, path: '/x?language=hi&format=txt' });
      expect(t.body).toContain('खुद पर भरोसा रखो।\nआज शुरू करो।');
    });

    // Pausing closes the connection (it is billed by the minute).
    await call(status.POST, { method: 'POST', token: org.token, params: { id: event.id }, body: { action: 'pause' } });
    expect(link.closed).toBe(true);
    const opened = live.opened.length;
    stream();
    await tick();
    expect(live.opened.length).toBe(opened);
  });

  it('uses the natural voice when there is no audio stream or the connection is down', async () => {
    const { con, listen, say, connect } = await liveEvent({ languages: ['hi'] });
    const hi = await listen('hi');
    await say('no stream yet');
    await until(() => expect(hi.map((x) => x.caption ?? x.audio)).toEqual(['[hi] no stream yet', 'natural']));

    (await connect()).onClose('connection lost');
    await say('while it is down');
    await until(() => expect(hi.slice(2).map((x) => x.caption ?? x.audio)).toEqual(['[hi] while it is down', 'natural']));
    const stats = await nextEvent(con, 'stats', 4000);
    expect(stats.errors[0].message).toContain('Matching voice for Hindi: connection lost; using the natural voice');
    expect(stats.channels.find((c: { language: string }) => c.language === 'hi').voiceNote).toContain('Not connected');
  });

  it('takes stream audio only from the capturing organizer', async () => {
    const { event } = await liveEvent();
    const opened = live.opened.length;
    const stranger = await socketFor(server.url, { token: (await registerUser()).token });
    const anonymous = await socketFor(server.url, {});
    sockets.push(stranger, anonymous);
    for (const s of [stranger, anonymous]) s.emit('console:pcm', { eventId: event.id, audio: pcm(200) });
    await new Promise((r) => setTimeout(r, 100));
    expect(live.opened.length).toBe(opened);
  });

  it('stops when the voice is changed during the event', async () => {
    const { org, event, connect } = await liveEvent({ languages: ['hi'] });
    const link = await connect();
    const res = await call(eventRoute.PATCH, { method: 'PATCH', token: org.token, params: { id: event.id }, body: { voiceMode: 'natural' } });
    expect(res.status).toBe(200);
    expect(link.closed).toBe(true);
  });

  it('refuses a cloned voice ID that does not exist, when it is entered', async () => {
    const { token } = await registerUser();
    const cloned = { ...baseEvent, voiceMode: 'cloned', cloneConsentBy: 'Asha' };
    const bad = await call(events.POST, { method: 'POST', token, body: { ...cloned, cloneVoiceId: 'sadsadsa' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'voice_unavailable', message: expect.stringContaining('sadsadsa') });

    const ok = await call(events.POST, { method: 'POST', token, body: { ...cloned, cloneVoiceId: 'goodVoice' } });
    expect(ok.status).toBe(201);
    const params = { id: ok.body.event.id };
    const checks = clone.checks.length;
    expect((await call(eventRoute.PATCH, { method: 'PATCH', token, params, body: { title: 'New title', voiceMode: 'cloned' } })).status).toBe(200);
    expect(clone.checks.length).toBe(checks); // unchanged ID: not checked again
    expect((await call(eventRoute.PATCH, { method: 'PATCH', token, params, body: { voiceMode: 'cloned', cloneVoiceId: 'sadsadsa' } })).status).toBe(400);

    // The voice sample says what went wrong.
    const sample = await call(preview.POST, { method: 'POST', token, params, body: { language: 'hi' } });
    expect(sample.status).toBe(502);
    expect(sample.body.error.message).toContain('ElevenLabs 402: plan required');
  });
});
