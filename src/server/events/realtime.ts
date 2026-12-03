import type { Server, Socket } from 'socket.io';
import { isSupportedLanguage } from '@/lib/languages';
import { tokenFromHeaders, verifyToken, type AuthUser } from '../auth';
import type { Config } from '../config';
import type { Db } from '../db/pool';
import { HttpError, isHttpError } from '../http';
import { rooms, type LiveEvents } from './live';
import { getEvent, getEventByCode, publicEvent } from './model';

type Ack = (response: { ok: true; [k: string]: unknown } | { ok: false; error: { code: string; message: string } }) => void;

interface SocketData {
  /** Set when an organizer is signed in; listeners are anonymous */
  user?: AuthUser;
  listening?: { eventId: string; language: string };
  consoles: Set<string>;
  pinAttempts: number;
}

/** One second of 24 kHz mono PCM16 */
const MAX_PCM_BYTES = 48_000;

function toBuffer(raw: unknown): Buffer | null {
  return Buffer.isBuffer(raw) ? raw : raw instanceof ArrayBuffer ? Buffer.from(raw) : null;
}

/**
 * Socket.IO events.
 * Audience:  audience:join { code, language, pin? }, audience:leave, audience:heard { ms }
 * Organizer: console:join { eventId }, console:capture { eventId, active, device? }, console:audio { eventId, audio, mimeType, durationMs, spokenMs },
 *            console:pcm { eventId, audio } ("match the speaker": the stage audio as it is spoken)
 * Server:    caption, audio, event:status, stats, console:capture-lost
 */
export function registerRealtime(io: Server, config: Config, db: Db, live: LiveEvents) {
  io.use(async (socket, next) => {
    const data = socket.data as SocketData;
    data.consoles = new Set();
    data.pinAttempts = 0;
    // Optional: organizers are identified by their session cookie or token.
    const token =
      (socket.handshake.auth as { token?: string } | undefined)?.token ?? tokenFromHeaders(socket.handshake.headers)?.token;
    if (token) {
      try {
        data.user = await verifyToken(config, db, token);
      } catch {
        /* treat as anonymous listener */
      }
    }
    next();
  });

  io.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;

    const fail = (ack: Ack | undefined, err: unknown) => {
      const e = isHttpError(err) ? err : new HttpError(500, 'Something went wrong', 'internal_error');
      if (!isHttpError(err)) console.error('[socket] error', err);
      if (typeof ack === 'function') ack({ ok: false, error: { code: e.code, message: e.message } });
    };

    async function ownedEvent(eventId: unknown) {
      if (!data.user) throw new HttpError(401, 'Please sign in', 'unauthorized');
      const event = typeof eventId === 'string' ? await getEvent(db, eventId) : null;
      if (!event || event.organizerId !== data.user.id) throw new HttpError(404, 'Event not found', 'not_found');
      return event;
    }

    // ---------- audience ----------

    socket.on('audience:join', async (payload: { code?: string; language?: string; pin?: string }, ack?: Ack) => {
      try {
        const event = await getEventByCode(db, String(payload?.code ?? '').trim());
        if (!event) throw new HttpError(404, 'This event link is not valid.', 'not_found');
        if (event.accessPin) {
          if (data.pinAttempts >= 10) throw new HttpError(429, 'Too many wrong PINs. Reload the page to try again.', 'rate_limited');
          if (String(payload?.pin ?? '') !== event.accessPin) {
            data.pinAttempts++;
            throw new HttpError(403, payload?.pin ? 'That PIN is not correct.' : 'This event needs a PIN.', 'pin_required');
          }
        }
        const info = publicEvent(event);
        const language = String(payload?.language ?? '');
        if (!info.languages.includes(language)) throw new HttpError(400, 'That language is not available for this event.', 'bad_language');

        if (data.listening) await socket.leave(rooms.listen(data.listening.eventId, data.listening.language));
        data.listening = { eventId: event.id, language };
        await socket.join([rooms.all(event.id), rooms.listen(event.id, language)]);
        ack?.({ ok: true, event: info, recent: await live.recentCaptions(event.id, language) });
      } catch (err) {
        fail(ack, err);
      }
    });

    socket.on('audience:leave', async (_payload: unknown, ack?: Ack) => {
      if (data.listening) {
        await socket.leave(rooms.listen(data.listening.eventId, data.listening.language));
        await socket.leave(rooms.all(data.listening.eventId));
        data.listening = undefined;
      }
      ack?.({ ok: true });
    });

    // A clip started playing on this phone `ms` after its sentence reached the server (no reply).
    socket.on('audience:heard', (payload: { ms?: number }) => {
      const ms = Number(payload?.ms);
      if (!data.listening || !Number.isFinite(ms) || ms < 0 || ms > 120_000) return;
      live.heard(data.listening.eventId, data.listening.language, Math.round(ms));
    });

    // ---------- organizer console ----------

    socket.on('console:join', async (payload: { eventId?: string }, ack?: Ack) => {
      try {
        const event = await ownedEvent(payload?.eventId);
        await socket.join(rooms.control(event.id));
        data.consoles.add(event.id);
        ack?.({ ok: true, stats: await live.watch(event.id) });
      } catch (err) {
        fail(ack, err);
      }
    });

    socket.on('console:capture', async (payload: { eventId?: string; active?: boolean; device?: string }, ack?: Ack) => {
      try {
        const event = await ownedEvent(payload?.eventId);
        if (payload.active) await live.claimCapture(event.id, socket.id, payload.device?.slice(0, 120));
        else await live.releaseCapture(event.id, socket.id);
        ack?.({ ok: true });
      } catch (err) {
        fail(ack, err);
      }
    });

    socket.on(
      'console:audio',
      async (payload: { eventId?: string; audio?: Buffer | ArrayBuffer; mimeType?: string; durationMs?: number; spokenMs?: number }, ack?: Ack) => {
        try {
          const eventId = String(payload?.eventId ?? '');
          if (!data.user || !data.consoles.has(eventId)) throw new HttpError(403, 'Open the event console first', 'forbidden');
          const audio = toBuffer(payload.audio);
          if (!audio) throw new HttpError(400, 'audio must be binary', 'validation_error');
          const result = await live.submit({
            eventId,
            audio,
            mimeType: String(payload.mimeType || 'audio/webm'),
            durationMs: Number(payload.durationMs) || undefined,
            spokenMs: Number(payload.spokenMs) || undefined,
            socketId: socket.id,
          });
          ack?.({ ok: true, ...result });
        } catch (err) {
          fail(ack, err);
        }
      },
    );

    // Sent five times a second with no reply; sentences also arrive as console:audio.
    socket.on('console:pcm', (payload: { eventId?: string; audio?: Buffer | ArrayBuffer }) => {
      const eventId = String(payload?.eventId ?? '');
      const pcm = toBuffer(payload?.audio);
      if (!data.user || !data.consoles.has(eventId) || !pcm?.length || pcm.length % 2 || pcm.length > MAX_PCM_BYTES) return;
      live.streamAudio(eventId, pcm, socket.id).catch((err) => console.error('[socket] audio stream error', err));
    });

    // Free mode: a sentence recognised and translated by the console's browser.
    socket.on(
      'console:text',
      async (payload: { eventId?: string; text?: string; translations?: Record<string, unknown> }, ack?: Ack) => {
        try {
          const eventId = String(payload?.eventId ?? '');
          if (!data.user || !data.consoles.has(eventId)) throw new HttpError(403, 'Open the event console first', 'forbidden');
          const text = typeof payload.text === 'string' ? payload.text.slice(0, 2000) : '';
          const translations: Record<string, string> = {};
          for (const [language, value] of Object.entries(payload.translations ?? {})) {
            if (typeof value === 'string' && isSupportedLanguage(language)) translations[language] = value.slice(0, 2000);
          }
          ack?.({ ok: true, ...(await live.submitText({ eventId, text, translations, socketId: socket.id })) });
        } catch (err) {
          fail(ack, err);
        }
      },
    );

    socket.on('disconnect', () => {
      for (const eventId of data.consoles) void live.releaseCapture(eventId, socket.id);
    });
  });
}
