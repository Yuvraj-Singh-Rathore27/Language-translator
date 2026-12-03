import WebSocket from 'ws';
import type { Config } from '../config';
import type { LiveTranslationHandlers, LiveTranslationSession, LiveTranslator } from './types';

/**
 * Languages gpt-realtime-translate can speak (OpenAI realtime translation guide, Nov 2026).
 * It accepts other codes, such as Nepali, but the result is not usable.
 */
const OUTPUT_LANGUAGES = new Set(['es', 'pt', 'fr', 'ja', 'ru', 'zh', 'de', 'ko', 'hi', 'id', 'vi', 'it', 'en']);

const CONNECT_TIMEOUT_MS = 10_000;
/** How long to wait for the last words after the speaker stops. */
const DRAIN_TIMEOUT_MS = 15_000;
/** About 20 s of unsent audio: the network can't keep up, so reconnect instead of drifting behind. */
const MAX_BUFFERED_BYTES = 1_300_000;

interface ServerEvent {
  type: string;
  delta?: string;
  session?: { expires_at?: number; audio?: { output?: { language?: string } } };
  error?: { message?: string; code?: string };
}

/**
 * Live speech-to-speech translation. The translated voice follows the speaker's own tone, pitch
 * and speaking style, because the model hears the speech itself instead of a transcript.
 */
export class OpenAILiveTranslator implements LiveTranslator {
  readonly name: string;

  constructor(
    private config: Config,
    private baseUrl = 'wss://api.openai.com/v1/realtime/translations',
  ) {
    this.name = `openai:${config.OPENAI_LIVE_MODEL}`;
  }

  supports(language: string): boolean {
    return OUTPUT_LANGUAGES.has(language);
  }

  open(language: string, handlers: LiveTranslationHandlers): LiveTranslationSession {
    return new OpenAILiveSession(
      `${this.baseUrl}?model=${encodeURIComponent(this.config.OPENAI_LIVE_MODEL)}`,
      this.config.OPENAI_API_KEY ?? '',
      language,
      handlers,
    );
  }
}

class OpenAILiveSession implements LiveTranslationSession {
  private ws: WebSocket;
  private ready = false;
  private closed = false;
  private expiresAt: number | undefined;
  private timer: NodeJS.Timeout;

  constructor(
    url: string,
    apiKey: string,
    private language: string,
    private handlers: LiveTranslationHandlers,
  ) {
    this.ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    this.timer = setTimeout(() => this.finish('connecting timed out'), CONNECT_TIMEOUT_MS);
    this.timer.unref();
    this.ws.on('open', () => {
      this.ws.send(
        JSON.stringify({
          type: 'session.update',
          // The stage feed arrives as the organizer set it up, so no second noise filter here.
          session: { audio: { input: { transcription: null, noise_reduction: null }, output: { language } } },
        }),
      );
    });
    this.ws.on('message', (data) => this.onMessage(String(data)));
    this.ws.on('error', (err) => this.finish(err.message));
    this.ws.on('close', (code, reason) => this.finish(String(reason) || `connection closed (${code})`));
    // Rejected before the WebSocket opened: the body says why (bad key, no access to the model, ...).
    this.ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c));
      res.on('end', () => {
        let message = body.slice(0, 200);
        try {
          message = (JSON.parse(body) as ServerEvent).error?.message ?? message;
        } catch {
          /* not JSON */
        }
        this.finish(`OpenAI ${res.statusCode}: ${message}`);
      });
    });
  }

  send(pcm: Buffer): void {
    if (!this.ready || this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) return this.finish('the connection to OpenAI is too slow');
    this.ws.send(JSON.stringify({ type: 'session.input_audio_buffer.append', audio: pcm.toString('base64') }));
  }

  close(): void {
    if (this.closed) return;
    if (!this.ready || this.ws.readyState !== WebSocket.OPEN) return this.finish();
    // OpenAI sends the rest of the translation, then session.closed.
    this.ready = false;
    this.ws.send(JSON.stringify({ type: 'session.close' }));
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(), DRAIN_TIMEOUT_MS);
    this.timer.unref();
  }

  terminate(): void {
    this.finish();
  }

  private onMessage(raw: string): void {
    if (this.closed) return;
    let e: ServerEvent;
    try {
      e = JSON.parse(raw) as ServerEvent;
    } catch {
      return;
    }
    switch (e.type) {
      case 'session.created':
        this.expiresAt = e.session?.expires_at ? e.session.expires_at * 1000 : undefined;
        break;
      case 'session.updated':
        // A new session starts out set to Spanish; only send audio once our language is confirmed.
        if (this.ready || e.session?.audio?.output?.language !== this.language) break;
        this.ready = true;
        clearTimeout(this.timer);
        this.handlers.onReady(this.expiresAt);
        break;
      case 'session.output_audio.delta':
        if (e.delta) this.handlers.onAudio(Buffer.from(e.delta, 'base64'));
        break;
      case 'session.output_transcript.delta':
        if (e.delta) this.handlers.onText(e.delta);
        break;
      case 'session.closed':
        this.finish();
        break;
      case 'error': {
        const message = e.error?.message ?? e.error?.code ?? 'unknown error';
        // Once running, most errors are recoverable and the session stays open.
        if (this.ready) this.handlers.onError(message);
        else this.finish(message);
        break;
      }
    }
  }

  private finish(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    clearTimeout(this.timer);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close();
    else this.ws.terminate();
    this.handlers.onClose(reason);
  }
}
