'use client';

import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { DeviceVoice } from '@/client/browserAI';
import { LivePlayer } from '@/client/livePlayer';
import { useWakeLock } from '@/client/useWakeLock';
import { language as languageInfo, languageFromLocale, languageName, type EventStatus } from '@/lib/languages';

export interface AudienceEvent {
  code: string;
  title: string;
  speakerName: string;
  venue: string | null;
  sourceLanguage: string;
  languages: string[];
  status: EventStatus;
  requiresPin: boolean;
}

interface Caption {
  seq: number;
  language: string;
  text: string;
  /** The speaker's own words (for a translated language) */
  original?: string;
  /** Free mode: read aloud with the phone's own voice */
  speak?: boolean;
}

type Ack = { ok: true; event: AudienceEvent; recent: Caption[] } | { ok: false; error: { code: string; message: string } };

const STATUS_TEXT: Record<EventStatus, string> = {
  scheduled: 'Not started yet',
  live: 'Live',
  paused: 'On a break',
  ended: 'Ended',
};

export function AudienceClient({ event: initial }: { event: AudienceEvent }) {
  const [event, setEvent] = useState(initial);
  const [language, setLanguage] = useState(initial.languages[1] ?? initial.languages[0]!);
  const [pin, setPin] = useState('');
  const [listening, setListening] = useState(false);
  const [joining, setJoining] = useState(false);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [connection, setConnection] = useState<'online' | 'reconnecting'>('online');
  const [audioOn, setAudioOn] = useState(true);
  const [volume, setVolume] = useState(1);
  const [speaking, setSpeaking] = useState(false);
  const [phoneVoice, setPhoneVoice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const socket = useRef<Socket | null>(null);
  const player = useRef<LivePlayer | null>(null);
  const voice = useRef<DeviceVoice | null>(null);
  const joined = useRef({ language, pin });
  const listeningRef = useRef(false);
  useWakeLock(listening);

  // Pre-select the phone's language when the event offers it ("kok-IN" is Konkani, not "ko").
  useEffect(() => {
    const preferred = (navigator.languages?.length ? navigator.languages : [navigator.language])
      .map(languageFromLocale)
      .find((code) => code && initial.languages.includes(code));
    if (preferred) setLanguage(preferred);
  }, [initial.languages]);

  useEffect(
    () => () => {
      socket.current?.disconnect();
      player.current?.stop();
      voice.current?.setEnabled(false);
    },
    [],
  );

  function join(s: Socket, lang: string, code: string): Promise<boolean> {
    return new Promise((resolve) => {
      s.timeout(10000).emit('audience:join', { code: event.code, language: lang, pin: code || undefined }, (err: Error | null, res?: Ack) => {
        if (err || !res) {
          setError('Could not reach the event. Check your connection.');
          return resolve(false);
        }
        if (!res.ok) {
          setError(res.error.message);
          return resolve(false);
        }
        setError(null);
        setEvent(res.event);
        setCaptions(res.recent.map((c) => ({ seq: c.seq, language: c.language, text: c.text, original: c.original })));
        joined.current = { language: lang, pin: code };
        resolve(true);
      });
    });
  }

  async function start() {
    setJoining(true);
    setError(null);
    // Must happen inside this tap, or phones won't allow sound.
    const p =
      player.current ??
      new LivePlayer({
        onPlayingChange: setSpeaking,
        onError: setError,
        // Tells the organizer how far behind the speaker listeners really are.
        onHeard: (ms) => socket.current?.emit('audience:heard', { ms: Math.round(ms) }),
      });
    player.current = p;
    const v = voice.current ?? new DeviceVoice();
    voice.current = v;
    v.unlock();
    await p.unlock();

    let s = socket.current;
    if (!s) {
      s = io({ transports: ['websocket', 'polling'] });
      socket.current = s;
      s.on('connect', () => {
        setConnection('online');
        // Rejoin automatically after a dropped connection.
        if (joined.current.language && listeningRef.current) void join(s!, joined.current.language, joined.current.pin);
      });
      s.on('disconnect', () => setConnection('reconnecting'));
      s.on('caption', (c: Caption) => {
        if (c.language !== joined.current.language) return;
        setCaptions((all) => [...all.filter((x) => x.seq !== c.seq), c].sort((a, b) => a.seq - b.seq).slice(-30));
        if (c.speak) {
          setPhoneVoice(true);
          voice.current?.speak(c.text, c.language, languageInfo(c.language)?.locales ?? []);
        }
      });
      s.on('audio', (clip: { seq: number; language: string; url: string; durationMs?: number; ageMs?: number }) => {
        if (clip.language === joined.current.language) {
          player.current?.push({ seq: clip.seq, url: clip.url, durationMs: clip.durationMs, ageMs: clip.ageMs });
        }
      });
      s.on('event:status', (e: { status: EventStatus }) => setEvent((cur) => ({ ...cur, status: e.status })));
      await new Promise<void>((resolve) => (s!.connected ? resolve() : s!.once('connect', () => resolve())));
    }
    const ok = await join(s, language, pin);
    setJoining(false);
    if (!ok) return;
    listeningRef.current = true;
    setListening(true);
    p.setEnabled(audioOn);
    p.setVolume(volume);
    v.setEnabled(audioOn);
    v.setVolume(volume);
    setMediaSession(event, language);
  }

  async function switchLanguage(lang: string) {
    setLanguage(lang);
    if (!listening || !socket.current) return;
    player.current?.setEnabled(false);
    voice.current?.setEnabled(false);
    const ok = await join(socket.current, lang, joined.current.pin);
    if (ok) {
      player.current?.setEnabled(audioOn);
      voice.current?.setEnabled(audioOn);
      setMediaSession(event, lang);
    }
  }

  function toggleAudio() {
    const next = !audioOn;
    setAudioOn(next);
    player.current?.setEnabled(next);
    voice.current?.setEnabled(next);
  }

  const latest = captions.at(-1);
  const older = captions.slice(-6, -1).reverse();
  const isSource = language === event.sourceLanguage;
  const ended = event.status === 'ended';

  return (
    <main className="audience">
      <header className="stack" style={{ gap: 6 }}>
        <span className={`badge ${event.status}`} style={{ alignSelf: 'flex-start' }}>
          {STATUS_TEXT[event.status]}
        </span>
        <h1>{event.title}</h1>
        <div className="muted">
          {event.speakerName}
          {event.venue ? ` · ${event.venue}` : ''}
        </div>
      </header>

      {!listening ? (
        <section className="stack">
          {ended ? (
            <div className="card">This event has ended. Thank you for listening!</div>
          ) : (
            <>
              <h2 style={{ margin: 0 }}>Select your language</h2>
              <div className="lang-grid" role="radiogroup" aria-label="Language">
                {event.languages.map((code) => {
                  const info = languageInfo(code);
                  return (
                    <button
                      key={code}
                      type="button"
                      role="radio"
                      aria-checked={language === code}
                      className={`lang-option${language === code ? ' on' : ''}`}
                      onClick={() => setLanguage(code)}
                    >
                      <span className="flag" aria-hidden>
                        {info?.flag}
                      </span>
                      <span className="names">
                        <span>{info?.nativeName ?? code}</span>
                        <small>{code === event.sourceLanguage ? 'Original language' : info?.name}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
              {event.requiresPin ? (
                <label className="field">
                  Event PIN
                  <input
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Shown on the screen at the venue"
                  />
                </label>
              ) : null}
              {error ? (
                <p className="error" role="alert">
                  {error}
                </p>
              ) : null}
              <button type="button" className="btn btn-primary btn-xl" onClick={start} disabled={joining || (event.requiresPin && pin.length < 4)}>
                {joining ? 'Connecting…' : 'Start listening'}
              </button>
              <p className="muted small center" style={{ margin: 0 }}>
                Use headphones for the best experience.
                {event.status === 'scheduled' ? ' The talk hasn’t started yet; you’ll hear it as soon as it begins.' : ''}
              </p>
            </>
          )}
        </section>
      ) : (
        <>
          <section className="card captions" aria-live="polite" style={{ flex: 1 }}>
            {latest ? (
              <>
                <div className="current" lang={language} dir={languageInfo(language)?.rtl ? 'rtl' : undefined}>
                  {latest.text}
                </div>
                {latest.original ? (
                  <div className="original" lang={event.sourceLanguage} dir={languageInfo(event.sourceLanguage)?.rtl ? 'rtl' : undefined}>
                    {latest.original}
                  </div>
                ) : null}
                {older.map((c) => (
                  <div className="older" key={c.seq} lang={language} dir={languageInfo(language)?.rtl ? 'rtl' : undefined}>
                    {c.text}
                  </div>
                ))}
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {ended
                  ? 'This event has ended. Thank you for listening!'
                  : event.status === 'live'
                    ? 'Waiting for the speaker…'
                    : event.status === 'paused'
                      ? 'The speaker is on a break. Translation resumes automatically.'
                      : 'The talk hasn’t started yet. Keep this page open.'}
              </p>
            )}
          </section>

          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="player-bar">
            <button type="button" className="btn btn-primary" onClick={toggleAudio} aria-pressed={!audioOn}>
              {audioOn ? '❚❚ Pause audio' : '▶ Resume audio'}
            </button>
            <label className="row" style={{ gap: 6, flex: 1 }} title="On iPhone, use the volume buttons">
              <span aria-hidden>🔊</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                aria-label="Volume"
                onChange={(e) => {
                  setVolume(Number(e.target.value));
                  player.current?.setVolume(Number(e.target.value));
                  voice.current?.setVolume(Number(e.target.value));
                }}
              />
            </label>
            <select value={language} onChange={(e) => void switchLanguage(e.target.value)} aria-label="Language" style={{ width: 'auto' }}>
              {event.languages.map((code) => (
                <option key={code} value={code}>
                  {languageInfo(code)?.flag} {languageInfo(code)?.nativeName}
                </option>
              ))}
            </select>
            <span className="muted small" style={{ width: '100%' }}>
              <span className={`dot ${connection === 'online' ? 'on' : 'warn'}`} />{' '}
              {connection === 'online'
                ? isSource
                  ? `Live captions in ${languageName(language)}`
                  : `${speaking ? 'Playing' : 'Listening in'} ${languageName(language)}${phoneVoice ? ' · phone voice' : ''}`
                : 'Reconnecting…'}
            </span>
          </div>
        </>
      )}
    </main>
  );
}

/** Shows the event on the phone's lock screen / notification while audio plays. */
function setMediaSession(event: AudienceEvent, language: string) {
  if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: event.title,
    artist: `${event.speakerName} · ${languageName(language)}`,
  });
}
