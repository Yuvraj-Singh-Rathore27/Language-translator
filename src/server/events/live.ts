import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { languageName, type EventStatus } from '@/lib/languages';
import type { AudioStore } from '../audioStore';
import type { Config } from '../config';
import type { Db } from '../db/pool';
import { HttpError } from '../http';
import { encodeSpeech, mp3DurationMs, withoutMp3Header } from '../mp3';
import type { Providers, SynthesizeInput, TextToSpeech } from '../providers/types';
import { MAX_NATURAL_SPEED, fitPace, pace, ttsInstructions, voiceFor, type PaceSample, type VoiceKind } from '../providers/voice';
import { EchoGuard, isHintEcho, wrongScript } from './echoGuard';
import { MatchStream } from './matchStream';
import { getEvent, lastSegmentSeq, type EventInfo } from './model';
import { OrderedEmitter } from './ordered';

export const rooms = {
  /** Everyone following the event (status updates) */
  all: (eventId: string) => `ev:${eventId}`,
  /** Listeners of one language channel */
  listen: (eventId: string, language: string) => `ev:${eventId}:l:${language}`,
  /** Organizer dashboards / speaker console */
  control: (eventId: string) => `ev:${eventId}:control`,
};

export interface Caption {
  seq: number;
  language: string;
  text: string;
  at: number;
  /** For a translation: the speaker's own words, so listeners can see exactly what was said */
  original?: string;
  /** Free mode: no audio is generated; the listener's phone reads the caption aloud. */
  speak?: boolean;
}

/** natural / cloned / match: server voices. device: the listener's phone voice (free mode). original: the speaker's audio. */
export type ChannelVoice = VoiceKind | 'match' | 'device' | 'original';

export interface AudioClip {
  seq: number;
  language: string;
  url: string;
  mimeType: string;
  voice: ChannelVoice;
  /** Known for matched clips, which are short and frequent: players queue them by time, not by count */
  durationMs?: number;
  /** Server time the sentence arrived; listeners are sent its age instead (`ageMs`) */
  origin?: number;
}

/** Voiced text: streamed as it is generated, or complete. */
type Speech = ({ chunks: AsyncIterable<Uint8Array> } | { audio: Buffer }) & { mimeType: string; kind: VoiceKind };

/** Where one segment's results go, once per channel. */
interface Outputs {
  caption(language: string, caption: Caption | null): void;
  clip(language: string, clip: AudioClip | null): void;
  skip(languages: string[]): void;
}

/** A sentence recognised and translated in the console's browser (free mode). */
export interface TextSegment {
  eventId: string;
  text: string;
  /** language code -> translated text */
  translations: Record<string, string>;
  socketId?: string;
}

export interface Segment {
  eventId: string;
  audio: Buffer;
  mimeType: string;
  durationMs?: number;
  /** The part of it from the first word on (a segment can begin with several seconds of silence) */
  spokenMs?: number;
  /** Socket that sent it; must be the event's capturing console */
  socketId?: string;
}

interface LanguageStats {
  latencies: number[];
  /** What listeners report: from the sentence reaching the server to its voice starting on their phone */
  heard: number[];
  /** Recent sentences' voice length against the speaker's time, to keep the voice from falling behind */
  pace: PaceSample[];
  /** Speed of the most recent sentence, and whether it was translated compactly to keep up */
  speed?: number;
  concise?: boolean;
  errors: number;
  lastVoice?: ChannelVoice;
}

interface Session {
  event: EventInfo;
  seq: number;
  inflight: number;
  context: string[];
  previous: Map<string, string>;
  captions: Map<string, OrderedEmitter<Caption>>;
  clips: Map<string, OrderedEmitter<AudioClip>>;
  recent: Map<string, Caption[]>;
  stats: Map<string, LanguageStats>;
  sttMs: number[];
  segments: number;
  errors: { at: number; message: string }[];
  capture: { socketId: string; device?: string } | null;
  lastSegmentAt: number | null;
  timer: NodeJS.Timeout | null;
  /** How the most recent sentence arrived: audio for the server AI, or text from free mode */
  inputMode: 'server' | 'browser' | null;
  /** "Match the speaker": live translation connections, while stage audio is streaming */
  match: MatchStream | null;
  /** What was recently played to listeners, to ignore it when the microphone hears it again */
  echo: EchoGuard;
  /** Segments ignored as echoes or other people talking */
  ignored: number;
}

/**
 * Segments being processed at once per event; beyond this the AI is falling behind the speaker.
 * A fast speaker sends a short segment every 2-4 s and each takes ~3-6 s, so leave plenty of room.
 */
const MAX_IN_FLIGHT = 12;
const RECENT_CAPTIONS = 15;
const LATENCY_WINDOW = 20;
/** Listener reports kept per language (many phones report every sentence) */
const HEARD_WINDOW = 100;
/**
 * A sentence not voiced within this time is skipped (its caption too, if that's not out yet), so
 * the sentences after it, which must play in order, aren't held up. Normally it takes 2-4 s.
 */
const SEGMENT_DEADLINE_MS = 8000;

export class LiveEvents {
  private sessions = new Map<string, Promise<Session>>();

  constructor(
    private config: Config,
    private db: Db,
    private io: Server,
    private providers: Providers,
    private audio: AudioStore,
  ) {}

  // ---------- session lifecycle ----------

  private session(eventId: string): Promise<Session> {
    let s = this.sessions.get(eventId);
    if (!s) {
      s = this.load(eventId);
      this.sessions.set(eventId, s);
      s.catch(() => this.sessions.delete(eventId));
    }
    return s;
  }

  private async load(eventId: string): Promise<Session> {
    const event = await getEvent(this.db, eventId);
    if (!event) throw new HttpError(404, 'Event not found', 'not_found');
    return {
      event,
      // Continue numbering after anything already in the transcript (e.g. after a server restart).
      seq: await lastSegmentSeq(this.db, eventId),
      inflight: 0,
      context: [],
      previous: new Map(),
      captions: new Map(),
      clips: new Map(),
      recent: new Map(),
      stats: new Map(),
      sttMs: [],
      segments: 0,
      errors: [],
      capture: null,
      lastSegmentAt: null,
      timer: null,
      inputMode: null,
      match: null,
      echo: new EchoGuard(),
      ignored: 0,
    };
  }

  /** Re-reads event settings (languages, voice, status) after the organizer changes them. */
  async refresh(eventId: string): Promise<void> {
    const existing = this.sessions.get(eventId);
    if (!existing) return;
    const s = await existing;
    const event = await getEvent(this.db, eventId);
    if (!event) return this.forget(eventId);
    s.event = event;
    if (event.voiceMode !== 'match' || event.status !== 'live') this.stopMatch(s);
  }

  /** Called after the status changed in the database. */
  async statusChanged(eventId: string, status: EventStatus): Promise<void> {
    await this.refresh(eventId);
    this.io.to(rooms.all(eventId)).to(rooms.control(eventId)).emit('event:status', { eventId, status });
    if (status === 'ended') {
      const s = await this.sessions.get(eventId);
      if (s?.capture) this.io.to(s.capture.socketId).emit('console:capture-lost', { eventId, reason: 'ended' });
      if (s) s.capture = null;
    }
  }

  forget(eventId: string): void {
    void this.sessions.get(eventId)?.then((s) => {
      if (s.timer) clearInterval(s.timer);
      s.match?.terminate();
    });
    this.sessions.delete(eventId);
  }

  /** Ends every live translation connection (server shutdown). */
  close(): void {
    for (const eventId of [...this.sessions.keys()]) this.forget(eventId);
  }

  // ---------- console: capture and audio ----------

  /** Makes this socket the device sending stage audio. A previous device is told it lost capture. */
  async claimCapture(eventId: string, socketId: string, device?: string): Promise<void> {
    const s = await this.session(eventId);
    if (s.capture && s.capture.socketId !== socketId) {
      this.io.to(s.capture.socketId).emit('console:capture-lost', { eventId, reason: 'taken' });
    }
    s.capture = { socketId, device };
    this.pushStats(eventId);
  }

  async releaseCapture(eventId: string, socketId: string): Promise<void> {
    const existing = this.sessions.get(eventId);
    if (!existing) return;
    const s = await existing;
    if (s.capture?.socketId === socketId) {
      s.capture = null;
      this.stopMatch(s);
      this.pushStats(eventId);
    }
  }

  /** Checks shared by both input paths; returns the next sequence number with its channels ready. */
  private nextSeq(s: Session, socketId: string | undefined): number {
    const event = s.event;
    if (event.status !== 'live') throw new HttpError(409, 'The event is not live. Press “Go live” first.', 'not_live');
    if (socketId && s.capture?.socketId !== socketId) {
      throw new HttpError(409, 'Another device is sending audio for this event.', 'not_capturing');
    }
    return this.allocateSeq(s);
  }

  private allocateSeq(s: Session): number {
    const seq = ++s.seq;
    const channels = [s.event.sourceLanguage, ...s.event.languages];
    for (const language of channels) this.ensureChannel(s, language, seq);
    // Channels that aren't part of this segment (language just disabled) must still move past it.
    for (const [language, emitter] of s.captions) {
      if (!channels.includes(language)) {
        emitter.put(seq, null);
        s.clips.get(language)?.put(seq, null);
      }
    }
    return seq;
  }

  /**
   * Free mode: the console's browser already recognised and translated the sentence. Captions go
   * straight out with `speak: true`, and each listener's phone reads them aloud. No AI calls.
   */
  async submitText(input: TextSegment): Promise<{ seq: number }> {
    const s = await this.session(input.eventId);
    const text = input.text.trim();
    if (!/[\p{L}\p{N}]/u.test(text)) throw new HttpError(400, 'Nothing to translate', 'empty_text');
    const event = s.event;
    const seq = this.nextSeq(s, input.socketId);
    s.inputMode = 'browser';
    s.segments++;
    s.lastSegmentAt = Date.now();
    s.context.push(text);
    if (s.context.length > 20) s.context.shift();

    const at = Date.now();
    const saved: { language: string; isSource: boolean; text: string }[] = [{ language: event.sourceLanguage, isSource: true, text }];
    s.captions.get(event.sourceLanguage)?.put(seq, { seq, language: event.sourceLanguage, text, at, speak: true });
    s.clips.get(event.sourceLanguage)?.put(seq, null);
    this.recordLatency(s, event.sourceLanguage, 0, 'device');
    for (const language of event.languages) {
      const translated = input.translations[language]?.trim();
      if (translated) {
        s.captions.get(language)?.put(seq, { seq, language, text: translated, original: text, at, speak: true });
        saved.push({ language, isSource: false, text: translated });
        this.recordLatency(s, language, 0, 'device');
      } else {
        s.captions.get(language)?.put(seq, null);
      }
      s.clips.get(language)?.put(seq, null);
    }
    if (event.saveTranscript) void this.saveTranscript(s, event.id, seq, saved);
    return { seq };
  }

  /** Accepts a finished speech segment from the stage and queues it for every language. */
  async submit(seg: Segment): Promise<{ seq: number }> {
    const s = await this.session(seg.eventId);
    // Everything below is synchronous until processing starts, so segments keep their arrival order.
    const event = s.event;
    if (event.status === 'live' && seg.audio.length === 0) throw new HttpError(400, 'Empty audio segment', 'empty_audio');
    if (seg.audio.length > this.config.MAX_SEGMENT_BYTES) throw new HttpError(413, 'Audio segment too large', 'segment_too_large');
    if (event.status === 'live' && s.inflight >= MAX_IN_FLIGHT) {
      this.error(s, 'Translation is falling behind the speaker; a segment was dropped.');
      throw new HttpError(429, 'Translation is falling behind; this segment was dropped.', 'busy');
    }

    const seq = this.nextSeq(s, seg.socketId);
    s.inputMode = 'server';
    // Languages whose live translation heard this sentence: nothing more to do for them here.
    const startedAt = Date.now() - (seg.spokenMs ?? seg.durationMs ?? 0);
    const matched = event.languages.filter((l) => s.match?.covers(l, startedAt));
    for (const l of matched) {
      s.captions.get(l)?.put(seq, null);
      s.clips.get(l)?.put(seq, null);
    }
    s.inflight++;
    void this.process(s, event, seq, seg, matched)
      .catch((err) => this.error(s, `Unexpected error: ${(err as Error).message}`))
      .finally(() => {
        s.inflight--;
      });
    return { seq };
  }

  private ensureChannel(s: Session, language: string, firstSeq: number): void {
    const eventId = s.event.id;
    if (!s.captions.has(language)) {
      s.captions.set(
        language,
        new OrderedEmitter<Caption>(firstSeq, (_seq, caption) => {
          const recent = s.recent.get(language) ?? [];
          recent.push(caption);
          if (recent.length > RECENT_CAPTIONS) recent.shift();
          s.recent.set(language, recent);
          this.io.to(rooms.listen(eventId, language)).to(rooms.control(eventId)).emit('caption', { eventId, ...caption });
        }),
      );
    }
    if (!s.clips.has(language)) {
      s.clips.set(
        language,
        new OrderedEmitter<AudioClip>(firstSeq, (_seq, { origin, ...clip }) => {
          // Its age lets each phone report how long after the speaker it actually plays.
          const ageMs = origin === undefined ? undefined : Date.now() - origin;
          this.io.to(rooms.listen(eventId, language)).emit('audio', { eventId, ...clip, ageMs });
        }),
      );
    }
  }

  // ---------- "match the speaker": continuous live translation ----------

  /** Stage audio as it is spoken (24 kHz mono PCM16), for live translation. */
  async streamAudio(eventId: string, pcm: Buffer, socketId: string): Promise<void> {
    const s = await this.session(eventId);
    const e = s.event;
    if (e.status !== 'live' || e.voiceMode !== 'match' || s.capture?.socketId !== socketId || !this.providers.match) return;
    s.match ??= new MatchStream(this.providers.match, {
      onClip: (language, audio, durationMs) => void this.matchedClip(s, language, audio, durationMs),
      onCaption: (language, text) => this.matchedCaption(s, language, text),
      onError: (language, message) => {
        this.languageStats(s, language).errors++;
        this.error(s, `Matching voice for ${languageName(language)}: ${message}`);
      },
      onRecovered: (language) => console.log(`[live ${s.event.code}] matching voice for ${languageName(language)} reconnected`),
    });
    s.match.push(pcm, e.languages);
  }

  /** The translation of the last words still goes out. */
  private stopMatch(s: Session): void {
    s.match?.stop();
    s.match = null;
  }

  /** A sequence number for output of one language; every other channel skips it. */
  private claimSeq(s: Session, language: string): number | null {
    if (!s.event.languages.includes(language)) return null; // just removed from the event
    const seq = this.allocateSeq(s);
    for (const channels of [s.captions, s.clips]) {
      for (const [l, emitter] of channels) if (l !== language) emitter.put(seq, null);
    }
    return seq;
  }

  private matchedCaption(s: Session, language: string, text: string): void {
    const seq = this.claimSeq(s, language);
    if (seq === null) return;
    s.clips.get(language)?.put(seq, null);
    s.captions.get(language)?.put(seq, { seq, language, text, at: Date.now() });
    if (s.event.saveTranscript) void this.saveTranscript(s, s.event.id, seq, [{ language, isSource: false, text }]);
  }

  private async matchedClip(s: Session, language: string, pcm: Buffer, durationMs: number): Promise<void> {
    const seq = this.claimSeq(s, language);
    if (seq === null) return;
    s.captions.get(language)?.put(seq, null);
    try {
      const { data, mimeType } = await encodeSpeech(pcm);
      const url = `/api/audio/${this.audio.put(data, mimeType)}`;
      s.clips.get(language)?.put(seq, { seq, language, url, mimeType, voice: 'match', durationMs });
    } catch (err) {
      this.error(s, `${languageName(language)}: ${(err as Error).message}`);
      s.clips.get(language)?.put(seq, null);
    }
  }

  private async process(s: Session, event: EventInfo, seq: number, seg: Segment, matched: string[]): Promise<void> {
    const t0 = Date.now();
    const channels = [event.sourceLanguage, ...event.languages.filter((l) => !matched.includes(l))];
    // Each channel gets exactly one caption and one clip for this segment: an item, or null to skip it.
    const waiting = { captions: new Set(channels), clips: new Set(channels) };
    const out: Outputs = {
      caption: (language, caption) => {
        if (waiting.captions.delete(language)) s.captions.get(language)?.put(seq, caption);
      },
      clip: (language, clip) => {
        if (waiting.clips.delete(language)) s.clips.get(language)?.put(seq, clip);
      },
      skip: (languages) => {
        for (const l of languages) {
          out.caption(l, null);
          out.clip(l, null);
        }
      },
    };
    // A sentence that still isn't voiced by now is too late to help, and every later sentence of its
    // language would wait behind it (they play in order). Skip it so the channel stays live.
    const deadline = setTimeout(() => {
      const late = [...new Set([...waiting.captions, ...waiting.clips])];
      if (!late.length) return;
      this.error(s, `Too slow: skipped one sentence in ${late.map(languageName).join(', ')} so the next ones aren’t held up.`);
      for (const l of late) this.languageStats(s, l).errors++;
      out.skip(late);
    }, SEGMENT_DEADLINE_MS);
    deadline.unref?.();
    try {
      await this.translateSegment(s, event, seq, seg, matched, t0, out);
    } finally {
      clearTimeout(deadline);
    }
  }

  private async translateSegment(
    s: Session,
    event: EventInfo,
    seq: number,
    seg: Segment,
    matched: string[],
    t0: number,
    out: Outputs,
  ): Promise<void> {
    const source = event.sourceLanguage;
    const targets = event.languages.filter((l) => !matched.includes(l));

    // 1. Speech recognition, once for everyone
    const seed = sttSeed(source, event.speakerName);
    const transcribe = (prompt: string | undefined) =>
      this.providers.stt.transcribe({ audio: seg.audio, mimeType: seg.mimeType, languageHint: source, prompt });
    let text: string;
    try {
      // The previous sentences help with names and terms; the seed keeps it in the right language and script.
      text = (await transcribe([seed, ...s.context.slice(-2)].filter(Boolean).join(' ') || undefined)).text;
      // With a strong accent, recognition sometimes writes the speaker's words in another script
      // (English in Urdu letters). Unless it's an echo, try once more with only the seed.
      if (wrongScript(text, source) && !s.echo.isRepeat(text)) {
        const again = (await transcribe(seed || undefined)).text;
        if (!wrongScript(again, source)) text = again;
      }
    } catch (err) {
      this.error(s, `Speech recognition failed: ${(err as Error).message}`);
      return out.skip([source, ...targets]);
    }
    s.sttMs.push(Date.now() - t0);
    if (s.sttMs.length > LATENCY_WINDOW) s.sttMs.shift();
    if (!/[\p{L}\p{N}]/u.test(text)) return out.skip([source, ...targets]);

    // The microphone heard a phone playing the translation, or someone else talking, or there was
    // only noise and recognition returned its hint: don't translate it (that loops forever and puts
    // listeners further and further behind).
    const ignore = seed && isHintEcho(text, seed) ? 'no speech, only the recognition hint' : s.echo.check(text, source);
    if (ignore) {
      s.ignored++;
      console.log(`[live ${event.code}] ignored “${text.slice(0, 80)}”: ${ignore}`);
      this.pushStats(event.id);
      return out.skip([source, ...targets]);
    }
    s.echo.played(text, 'source');

    for (const l of matched) s.match?.expectOutput(l);
    s.segments++;
    s.lastSegmentAt = Date.now();
    const context = s.context.slice(-this.config.CONTEXT_TURNS).map((t) => ({ speaker: event.speakerName, language: source, text: t }));
    s.context.push(text);
    if (s.context.length > 20) s.context.shift();
    const saved: { language: string; isSource: boolean; text: string }[] = [{ language: source, isSource: true, text }];

    // 2. The speaker's own language: live captions plus the original audio
    out.caption(source, { seq, language: source, text, at: Date.now() });
    const originalId = this.audio.put(seg.audio, seg.mimeType);
    out.clip(source, { seq, language: source, url: `/api/audio/${originalId}`, mimeType: seg.mimeType, voice: 'original', origin: t0 });
    this.recordLatency(s, source, Date.now() - t0, 'original');

    // 3. Each translated language in parallel: translate, then voice it
    const translator = this.providers.translator;
    await Promise.all(
      targets.map(async (language) => {
        let captioned = false;
        const caption = (translation: string) => {
          out.caption(language, { seq, language, text: translation, original: text, at: Date.now() });
          s.echo.played(translation, 'translation');
          saved.push({ language, isSource: false, text: translation });
          captioned = true;
        };
        const stats = this.languageStats(s, language);
        const v = voiceFor(this.providers, event, language);
        // Keep the voice as long as the speaker's speech: faster when it was running long, and a
        // compact translation when even the fastest clear voice can't keep up.
        const fit = fitPace(stats.pace, event.speakingSpeed, v.kind === 'cloned' ? 1.2 : MAX_NATURAL_SPEED);
        stats.speed = fit.speed;
        stats.concise = fit.concise;
        // The speaker's time for this segment: everything since the previous one ended.
        const speakerMs = seg.durationMs ?? seg.spokenMs;
        const measure = (audio: Buffer | undefined) => {
          const audioMs = audio && mp3DurationMs(audio);
          if (!audioMs || !speakerMs) return;
          stats.pace.push({ audioMs, speed: fit.speed, spokenMs: speakerMs });
          if (stats.pace.length > 12) stats.pace.shift();
        };
        const clip = (speech: Speech) => {
          let id = '';
          if ('chunks' in speech) {
            id = this.audio.putStream(speech.chunks, speech.mimeType, (err) => {
              if (!err) return measure(this.audio.get(id)?.data);
              this.error(s, `${languageName(language)}: ${err.message}`);
              stats.errors++;
            });
          } else {
            id = this.audio.put(speech.audio, speech.mimeType);
            measure(speech.audio);
          }
          out.clip(language, { seq, language, url: `/api/audio/${id}`, mimeType: speech.mimeType, voice: speech.kind, origin: t0 });
          this.recordLatency(s, language, Date.now() - t0, speech.kind);
        };
        try {
          const input = { text, sourceLanguage: source, targetLanguage: language, speakerName: event.speakerName, context, concise: fit.concise };
          const previousText = s.previous.get(language);
          const say = (part: string, delivery: string, before: string | undefined) =>
            this.say(s, event, v, {
              text: part,
              language,
              speed: fit.speed,
              instructions: ttsInstructions(language, delivery, event.voiceStyle, pace(text, seg.durationMs)),
              previousText: before,
            });

          let translation: string;
          let delivery = '';
          let voiced = false;
          if (translator.translateStream && v.tts.stream && this.providers.tts.stream) {
            // Start voicing the first phrase while the rest is still being translated. The rest is
            // voiced as soon as it's written and plays straight after, in the same clip.
            const { head, whole } = splitStream(translator.translateStream(input));
            const first = await head;
            if (first) {
              const start = await say(first.trim(), '', previousText);
              const rest = whole.then((full) => {
                const tail = full.slice(first.length).trim();
                return tail ? say(tail, '', first.trim()) : null;
              });
              rest.catch(() => {}); // reported through the clip's stream
              clip({ chunks: joinSpeech(start, rest), mimeType: start.mimeType, kind: start.kind });
              voiced = true;
            }
            translation = (await whole).trim();
            if (!translation) throw new Error('The translation came back empty');
          } else {
            const tr = await translator.translate(input);
            translation = tr.translation;
            delivery = tr.delivery;
          }
          s.previous.set(language, translation);
          caption(translation);
          if (!voiced) clip(await say(translation, delivery, previousText));
        } catch (err) {
          this.error(s, `${languageName(language)}: ${(err as Error).message}`);
          if (!captioned) out.caption(language, null);
          out.clip(language, null);
          this.languageStats(s, language).errors++;
        }
      }),
    );

    if (event.saveTranscript) await this.saveTranscript(s, event.id, seq, saved);
  }

  /** Voices text, as a stream where the voice offers one. A failing cloned voice falls back to the natural one. */
  private async say(s: Session, event: EventInfo, v: ReturnType<typeof voiceFor>, request: Omit<SynthesizeInput, 'voice'>): Promise<Speech> {
    const speak = async (tts: TextToSpeech, voice: string, kind: VoiceKind): Promise<Speech> =>
      tts.stream ? { ...(await tts.stream({ ...request, voice })), kind } : { ...(await tts.synthesize({ ...request, voice })), kind };
    try {
      return await speak(v.tts, v.voice, v.kind);
    } catch (err) {
      if (v.kind !== 'cloned') throw err;
      // Keep listeners hearing something: fall back to the natural voice for this segment.
      this.error(s, `Cloned voice failed for ${languageName(request.language)}; used the natural voice. ${(err as Error).message}`);
      return speak(this.providers.tts, event.naturalVoice, 'natural');
    }
  }

  private async saveTranscript(s: Session, eventId: string, seq: number, rows: { language: string; isSource: boolean; text: string }[]) {
    try {
      await this.db.query('INSERT INTO event_segments (id, event_id, seq, language, is_source, text) VALUES ?', [
        rows.map((r) => [randomUUID(), eventId, seq, r.language, r.isSource, r.text]),
      ]);
    } catch (err) {
      this.error(s, `Could not save the transcript: ${(err as Error).message}`);
    }
  }

  // ---------- audience ----------

  /** Recent captions for a language, for listeners who join or reconnect mid-speech. */
  recentCaptions(eventId: string, language: string): Promise<Caption[]> {
    const existing = this.sessions.get(eventId);
    if (!existing) return Promise.resolve([]);
    return existing.then((s) => [...(s.recent.get(language) ?? [])]).catch(() => []);
  }

  /** A listener's phone started playing a clip `ms` after its sentence reached the server. */
  heard(eventId: string, language: string, ms: number): void {
    void this.sessions.get(eventId)?.then((s) => {
      const st = this.languageStats(s, language);
      st.heard.push(ms);
      if (st.heard.length > HEARD_WINDOW) st.heard.shift();
    }).catch(() => {});
  }

  listenerCount(eventId: string, language: string): number {
    return this.io.of('/').adapter.rooms.get(rooms.listen(eventId, language))?.size ?? 0;
  }

  // ---------- monitoring ----------

  /** Starts sending stats to the organizer dashboard every 2 s while one is open. */
  async watch(eventId: string): Promise<EventStats> {
    const s = await this.session(eventId);
    if (!s.timer) {
      s.timer = setInterval(() => {
        const watchers = this.io.of('/').adapter.rooms.get(rooms.control(eventId))?.size ?? 0;
        if (watchers === 0 && s.timer) {
          clearInterval(s.timer);
          s.timer = null;
          return;
        }
        this.pushStats(eventId);
      }, 2000);
      s.timer.unref();
    }
    return this.statsOf(s);
  }

  private pushStats(eventId: string): void {
    void this.sessions.get(eventId)?.then((s) => this.io.to(rooms.control(eventId)).emit('stats', this.statsOf(s)));
  }

  async stats(eventId: string): Promise<EventStats> {
    return this.statsOf(await this.session(eventId));
  }

  private statsOf(s: Session): EventStats {
    const e = s.event;
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
    const channels = [e.sourceLanguage, ...e.languages].map((language) => {
      const st = s.stats.get(language);
      const isSource = language === e.sourceLanguage;
      const planned = isSource ? null : voiceFor(this.providers, e, language);
      const matching = !isSource && e.voiceMode === 'match' && Boolean(this.providers.match?.supports(language));
      return {
        language,
        isSource,
        listeners: this.listenerCount(e.id, language),
        voice: (s.inputMode === 'browser' ? 'device' : isSource ? 'original' : matching ? 'match' : planned!.kind) as ChannelVoice,
        // Explains when the voice that was asked for can't be used for this language.
        voiceNote:
          s.inputMode === 'browser' || isSource
            ? null
            : e.voiceMode === 'cloned' && planned!.kind !== 'cloned'
              ? this.cloneUnavailableReason(e, language)
              : e.voiceMode === 'match'
                ? this.matchNote(s, language)
                : null,
        avgLatencyMs: avg(st?.latencies ?? []),
        heardAvgMs: avg(st?.heard.slice(-HEARD_WINDOW / 2) ?? []),
        speed: !isSource && st?.speed && st.speed > e.speakingSpeed ? st.speed : null,
        concise: !isSource && Boolean(st?.concise),
        lastLatencyMs: st?.latencies.at(-1) ?? null,
        errors: st?.errors ?? 0,
      };
    });
    return {
      eventId: e.id,
      status: e.status,
      totalListeners: channels.reduce((n, c) => n + c.listeners, 0),
      channels,
      sttAvgMs: avg(s.sttMs),
      segments: s.segments,
      ignored: s.ignored,
      inflight: s.inflight,
      lastSegmentAt: s.lastSegmentAt,
      inputMode: s.inputMode,
      capture: s.capture ? { active: true, device: s.capture.device ?? null } : { active: false, device: null },
      errors: s.errors.slice(-5).reverse(),
      providers: {
        speechToText: this.providers.stt.name,
        translation: this.providers.translator.name,
        naturalVoice: this.providers.tts.name,
        clonedVoice: this.providers.clone?.name ?? null,
        matchVoice: this.providers.match?.name ?? null,
      },
    };
  }

  private matchNote(s: Session, language: string): string | null {
    if (!this.providers.match) return 'Matching the speaker needs OPENAI_API_KEY; using the natural voice.';
    if (!this.providers.match.supports(language)) return `The matching voice can’t speak ${languageName(language)}; using the natural voice.`;
    // While sentences are coming in, the connection should be up.
    const active = s.event.status === 'live' && s.capture && s.lastSegmentAt && Date.now() - s.lastSegmentAt < 15_000;
    return active && !s.match?.isLive(language) ? 'Not connected; using the natural voice for now.' : null;
  }

  private cloneUnavailableReason(e: EventInfo, language: string): string {
    if (!this.providers.clone) return 'Voice cloning is not configured (ELEVENLABS_API_KEY); using the natural voice.';
    if (!e.cloneVoiceId) return 'No cloned voice ID set; using the natural voice.';
    if (!e.cloneConsentBy) return 'Speaker consent not recorded; using the natural voice.';
    if (!this.providers.clone.supports(language)) {
      return `The cloning model can’t speak ${languageName(language)}; using the natural voice.`;
    }
    return 'Using the natural voice.';
  }

  private languageStats(s: Session, language: string): LanguageStats {
    let st = s.stats.get(language);
    if (!st) {
      st = { latencies: [], heard: [], pace: [], errors: 0 };
      s.stats.set(language, st);
    }
    return st;
  }

  private recordLatency(s: Session, language: string, ms: number, voice: ChannelVoice): void {
    const st = this.languageStats(s, language);
    st.latencies.push(ms);
    if (st.latencies.length > LATENCY_WINDOW) st.latencies.shift();
    st.lastVoice = voice;
  }

  private error(s: Session, message: string): void {
    console.error(`[live ${s.event.code}] ${message}`);
    s.errors.push({ at: Date.now(), message });
    if (s.errors.length > 50) s.errors.shift();
  }
}

/**
 * A first line for the speech recogniser: text in the speaker's language and script makes it
 * write accented speech in that language (Indian-accented English stays in English letters).
 */
export function sttSeed(sourceLanguage: string, speakerName: string): string {
  const name = speakerName.replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 60);
  // Deliberately unlike anything said on stage: recognition sometimes returns this hint for
  // silence, and those results are thrown away (see isHintEcho).
  if (sourceLanguage === 'en') return `${name} is speaking English to a live audience.`;
  if (sourceLanguage === 'hi') return `${name} दर्शकों से हिंदी में बात कर रहे हैं।`;
  return '';
}

export interface EventStats {
  eventId: string;
  status: EventStatus;
  totalListeners: number;
  channels: {
    language: string;
    isSource: boolean;
    listeners: number;
    voice: ChannelVoice;
    voiceNote: string | null;
    avgLatencyMs: number | null;
    /** Measured on listeners' phones: until the voice actually starts playing, waiting included */
    heardAvgMs: number | null;
    /** Voice speed, when raised above the event's setting to keep up with the speaker; and whether translations are being made compact */
    speed: number | null;
    concise: boolean;
    lastLatencyMs: number | null;
    errors: number;
  }[];
  sttAvgMs: number | null;
  segments: number;
  ignored: number;
  inflight: number;
  lastSegmentAt: number | null;
  inputMode: 'server' | 'browser' | null;
  capture: { active: boolean; device: string | null };
  errors: { at: number; message: string }[];
  providers: { speechToText: string; translation: string; naturalVoice: string; clonedVoice: string | null; matchVoice: string | null };
}

/** Phrases shorter than this aren't voiced on their own: too choppy. */
const MIN_FIRST_PHRASE = 24;

/**
 * Where a streamed translation can be split for voicing: just after the first phrase-ending mark
 * (। . ! ? ; : , and their Urdu/Arabic and CJK forms) that is at least MIN_FIRST_PHRASE characters
 * in and that the next word has already followed. -1 if there is none yet.
 */
export function firstBreak(text: string): number {
  for (const m of text.matchAll(/[।॥.!?;:,،؛؟](?=\s+\S)|[。！？、，](?=\S)/gu)) {
    const end = m.index + 1;
    if (end >= MIN_FIRST_PHRASE) return end;
  }
  return -1;
}

/**
 * Reads a streamed translation. `head`: its first phrase as soon as that is complete, or null if it
 * ends without a break. `whole`: the full text. Both reject if the translation fails.
 */
export function splitStream(deltas: AsyncIterable<string>): { head: Promise<string | null>; whole: Promise<string> } {
  let found!: (phrase: string | null) => void;
  let failed!: (err: unknown) => void;
  const head = new Promise<string | null>((resolve, reject) => {
    found = resolve;
    failed = reject;
  });
  const whole = (async () => {
    let full = '';
    let split = false;
    for await (const delta of deltas) {
      full += delta;
      if (split) continue;
      const cut = firstBreak(full);
      if (cut > 0) {
        split = true;
        found(full.slice(0, cut));
      }
    }
    return full;
  })();
  whole.then(() => found(null), failed);
  return { head, whole };
}

/** Two voiced parts of one sentence as one MP3 stream: the first part plays while the second is made. */
async function* joinSpeech(first: Speech, rest: Promise<Speech | null>): AsyncIterable<Uint8Array> {
  yield* withoutMp3Header(chunksOf(first));
  const second = await rest;
  if (second) yield* withoutMp3Header(chunksOf(second));
}

function chunksOf(speech: Speech): AsyncIterable<Uint8Array> {
  if ('chunks' in speech) return speech.chunks;
  const { audio } = speech;
  return (async function* () {
    yield audio;
  })();
}
