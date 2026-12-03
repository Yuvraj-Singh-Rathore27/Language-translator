'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api } from '@/client/api';
import { BrowserRecognizer, createTranslators, freeModeSupport, translatorStatus, type TranslatorStatus } from '@/client/browserAI';
import { PcmStream } from '@/client/pcmStream';
import { SpeechSegmenter, listAudioInputs, openMicrophone, type SegmenterState } from '@/client/speechSegmenter';
import { useWakeLock } from '@/client/useWakeLock';
import { language as languageInfo, languageName, type EventStatus, type VoiceMode } from '@/lib/languages';
import type { EventStats } from '@/server/events/live';

export interface ControlRoomEvent {
  id: string;
  code: string;
  title: string;
  speakerName: string;
  venue: string | null;
  sourceLanguage: string;
  languages: string[];
  status: EventStatus;
  accessPin: string | null;
  voiceMode: VoiceMode;
  saveTranscript: boolean;
}

type Ack = { ok: true; [k: string]: unknown } | { ok: false; error: { code: string; message: string } };

/** server: audio goes to the server AI. browser: free test mode (Chrome recognition + on-device translation). */
type Engine = 'server' | 'browser';
const ENGINE_KEY = 'lt-engine';

const FREE_STATUS: Record<TranslatorStatus, string> = {
  available: 'Ready',
  downloadable: 'Downloads when you start',
  downloading: 'Downloading…',
  unavailable: 'Not available in Chrome',
  unsupported: 'Needs Chrome 138+ on a computer',
};

const VOICE_LABEL: Record<EventStats['channels'][number]['voice'], string> = {
  original: 'Speaker',
  match: 'Matches speaker',
  cloned: 'Cloned',
  natural: 'Natural',
  device: 'Phone voice',
};

const STATUS_LABEL: Record<EventStatus, string> = { scheduled: 'Not started', live: 'Live', paused: 'Paused', ended: 'Ended' };

export function ControlRoom(props: { event: ControlRoomEvent; audienceUrl: string; isLocalhost: boolean; aiConfigured: boolean }) {
  const [event, setEvent] = useState(props.event);
  const [stats, setStats] = useState<EventStats | null>(null);
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ seq: number; texts: Record<string, string> }[]>([]);
  const [busy, setBusy] = useState(false);

  // Capture
  const [devices, setDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [deviceId, setDeviceId] = useState('');
  // Off: a laptop or USB microphone, with noise filtering and only the nearest voice. On: a clean mixer feed.
  const [lineInput, setLineInput] = useState(false);
  const [farVoices, setFarVoices] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [level, setLevel] = useState(0);
  const [vad, setVad] = useState<SegmenterState | 'off'>('off');
  const [sent, setSent] = useState(0);
  const [copied, setCopied] = useState(false);
  const [previewLang, setPreviewLang] = useState(props.event.languages[0] ?? props.event.sourceLanguage);
  const [previewing, setPreviewing] = useState(false);

  // Free test mode
  const [engine, setEngine] = useState<Engine>(props.aiConfigured ? 'server' : 'browser');
  const sourceLocales = languageInfo(props.event.sourceLanguage)?.locales ?? [props.event.sourceLanguage];
  const [locale, setLocale] = useState(sourceLocales[0]!);
  const [freeStatus, setFreeStatus] = useState<Record<string, TranslatorStatus>>({});
  const [interim, setInterim] = useState('');
  const [heard, setHeard] = useState('');

  const socket = useRef<Socket | null>(null);
  const segmenter = useRef<SpeechSegmenter | null>(null);
  const pcmStream = useRef<PcmStream | null>(null);
  const recognizer = useRef<BrowserRecognizer | null>(null);
  const translators = useRef<Map<string, { translate(text: string): Promise<string> }>>(new Map());
  const textChain = useRef<Promise<void>>(Promise.resolve());
  const deviceLabel = useRef<string | undefined>(undefined);
  const status = useRef(event.status);
  status.current = event.status;
  const eventId = event.id;
  useWakeLock(capturing);

  const stopCapture = useCallback(
    (notify = true) => {
      segmenter.current?.stop();
      segmenter.current = null;
      pcmStream.current?.stop();
      pcmStream.current = null;
      recognizer.current?.stop();
      recognizer.current = null;
      setInterim('');
      setCapturing(false);
      setLevel(0);
      setVad('off');
      if (notify) socket.current?.emit('console:capture', { eventId, active: false });
    },
    [eventId],
  );

  const onSegment = useCallback(
    async (audio: Blob, durationMs: number, spokenMs: number) => {
      // Before going live this is a sound check: nothing is sent.
      if (status.current !== 'live' || !socket.current?.connected) return;
      const buffer = await audio.arrayBuffer();
      socket.current.timeout(20000).emit(
        'console:audio',
        { eventId, audio: buffer, mimeType: audio.type, durationMs, spokenMs },
        (err: Error | null, res?: Ack) => {
          if (err) setError('The server did not answer. Check the connection.');
          else if (res && !res.ok) setError(res.error.message);
          else setSent((n) => n + 1);
        },
      );
    },
    [eventId],
  );

  // Socket: stats, captions, status
  useEffect(() => {
    const s = io({ transports: ['websocket', 'polling'] });
    socket.current = s;
    s.on('connect', () => {
      setConnection('online');
      s.timeout(8000).emit('console:join', { eventId }, (err: Error | null, res?: Ack) => {
        if (err || !res) return setError('Could not connect to the event.');
        if (!res.ok) return setError(res.error.message);
        setStats(res.stats as EventStats);
        // After a reconnect, take the capture role back if this device was sending audio.
        if (segmenter.current || recognizer.current) s.emit('console:capture', { eventId, active: true, device: deviceLabel.current });
      });
    });
    s.on('disconnect', () => setConnection('connecting'));
    s.on('connect_error', () => setConnection('offline'));
    s.on('stats', (st: EventStats) => st.eventId === eventId && setStats(st));
    s.on('event:status', (e: { eventId: string; status: EventStatus }) => {
      if (e.eventId === eventId) setEvent((cur) => ({ ...cur, status: e.status }));
    });
    s.on('caption', (c: { eventId: string; seq: number; language: string; text: string }) => {
      if (c.eventId !== eventId) return;
      setPreview((rows) => {
        const next = rows.slice();
        const i = next.findIndex((r) => r.seq === c.seq);
        if (i >= 0) next[i] = { seq: c.seq, texts: { ...next[i]!.texts, [c.language]: c.text } };
        else next.push({ seq: c.seq, texts: { [c.language]: c.text } });
        return next.sort((a, b) => a.seq - b.seq).slice(-16);
      });
    });
    s.on('console:capture-lost', (e: { eventId: string; reason: string }) => {
      if (e.eventId !== eventId) return;
      stopCapture(false);
      setNotice(e.reason === 'taken' ? 'Another device took over sending the stage audio.' : 'The event has ended.');
    });
    return () => {
      s.disconnect();
      socket.current = null;
    };
  }, [eventId, stopCapture]);

  useEffect(() => {
    listAudioInputs().then(setDevices).catch(() => {});
    // Remember the engine choice on this computer, and pick the browser's own accent if it matches.
    try {
      const saved = localStorage.getItem(ENGINE_KEY);
      if (saved === 'server' || saved === 'browser') setEngine(saved);
    } catch {
      /* storage blocked: keep the default */
    }
    const preferred = navigator.languages.find((l) => sourceLocales.some((x) => x.toLowerCase() === l.toLowerCase()));
    if (preferred) setLocale(sourceLocales.find((x) => x.toLowerCase() === preferred.toLowerCase())!);
    return () => {
      segmenter.current?.stop();
      pcmStream.current?.stop();
      recognizer.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // In free mode, show which languages Chrome can translate on this computer.
  useEffect(() => {
    if (engine !== 'browser') return;
    let cancelled = false;
    void Promise.all(event.languages.map(async (l) => [l, await translatorStatus(event.sourceLanguage, l)] as const)).then(
      (entries) => !cancelled && setFreeStatus(Object.fromEntries(entries)),
    );
    return () => {
      cancelled = true;
    };
  }, [engine, event.languages, event.sourceLanguage]);

  function chooseEngine(next: Engine) {
    setEngine(next);
    try {
      localStorage.setItem(ENGINE_KEY, next);
    } catch {
      /* not remembered; fine */
    }
  }

  /** Free mode: translate a recognised sentence on this computer and send the text. Sentences go out in order. */
  const onSentence = useCallback(
    (text: string) => {
      setInterim('');
      if (status.current !== 'live') {
        setHeard(text); // sound check: nothing is sent
        return;
      }
      textChain.current = textChain.current.then(async () => {
        const translations: Record<string, string> = {};
        await Promise.all(
          [...translators.current].map(async ([language, t]) => {
            try {
              translations[language] = await t.translate(text);
            } catch {
              /* that language misses this sentence */
            }
          }),
        );
        await new Promise<void>((resolve) => {
          if (!socket.current?.connected) return resolve();
          socket.current.timeout(10000).emit('console:text', { eventId, text, translations }, (err: Error | null, res?: Ack) => {
            if (err) setError('The server did not answer. Check the connection.');
            else if (res && !res.ok) setError(res.error.message);
            else {
              setSent((n) => n + 1);
              setHeard(text);
            }
            resolve();
          });
        });
      });
    },
    [eventId],
  );

  async function startBrowserCapture(): Promise<boolean> {
    const support = freeModeSupport();
    if (!support.recognition) {
      setError('Free test mode needs Google Chrome on a computer (it uses Chrome’s built-in speech recognition).');
      return false;
    }
    setNotice(support.translator ? 'Preparing on-device translation…' : null);
    // Created inside this click: Chrome may need to download a language model first.
    const { translators: made, unavailable } = await createTranslators(event.sourceLanguage, event.languages, (language, f) =>
      setNotice(`Downloading the ${languageName(language)} translation model… ${Math.round(f * 100)}%`),
    );
    translators.current = made;
    setFreeStatus((cur) => {
      const next = { ...cur };
      for (const l of made.keys()) next[l] = 'available';
      for (const l of unavailable) next[l] = support.translator ? 'unavailable' : 'unsupported';
      return next;
    });
    setNotice(
      unavailable.length
        ? `Free mode can’t translate into ${unavailable.map(languageName).join(', ')}; those listeners get no subtitles until you use the AI server.`
        : null,
    );
    const rec = new BrowserRecognizer(locale, {
      onFinal: onSentence,
      onInterim: setInterim,
      onError: (m) => setError(m),
      onListening: (on) => setVad(on ? 'listening' : 'off'),
    });
    recognizer.current = rec;
    rec.start();
    deviceLabel.current = 'Chrome speech recognition (default microphone)';
    setCapturing(true);
    socket.current?.emit('console:capture', { eventId, active: true, device: deviceLabel.current });
    return true;
  }

  /** "Match the speaker": also stream the audio as it is spoken. Without it, listeners get the natural voice. */
  async function startPcmStream(stream: MediaStream) {
    const pcm = new PcmStream(stream, (audio) => {
      if (status.current === 'live' && socket.current?.connected) socket.current.emit('console:pcm', { eventId, audio });
    });
    try {
      await pcm.start();
      if (segmenter.current) pcmStream.current = pcm;
      else pcm.stop(); // capture was stopped meanwhile
    } catch (err) {
      pcm.stop();
      setNotice(`Matching the speaker’s voice doesn’t work in this browser; using the natural voice. (${(err as Error).message})`);
    }
  }

  async function startCapture(id = deviceId): Promise<boolean> {
    if (engine === 'browser') return startBrowserCapture();
    setError(null);
    setNotice(null);
    try {
      const stream = await openMicrophone({ deviceId: id || undefined, processing: !lineInput });
      const track = stream.getAudioTracks()[0];
      deviceLabel.current = track?.label;
      setDevices(await listAudioInputs());
      if (!id && track?.getSettings().deviceId) setDeviceId(track.getSettings().deviceId!);
      const seg = new SpeechSegmenter(stream, {
        onSegment,
        onLevel: setLevel,
        onState: setVad,
        // Translation can only start once a segment ends: end it at a short pause, and split long
        // speech at a breath after 2.5 s (see SpeechSegmenter), so listeners stay close behind.
        silenceMs: 500,
        maxSegmentMs: 6000,
        mainSpeakerOnly: !lineInput,
        onIgnored: () => setFarVoices((n) => n + 1),
      });
      segmenter.current?.stop();
      segmenter.current = seg;
      seg.start();
      pcmStream.current?.stop();
      pcmStream.current = null;
      if (event.voiceMode === 'match') await startPcmStream(stream);
      setCapturing(true);
      socket.current?.emit('console:capture', { eventId, active: true, device: track?.label });
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }

  /** One button: turns the microphone on if needed, then goes live. */
  async function goLive() {
    setError(null);
    if (!capturing && !(await startCapture())) return;
    await setStatus('start');
  }

  async function setStatus(action: 'start' | 'pause' | 'end') {
    if (action === 'end' && !window.confirm('End the event? Listeners will be told it has finished, and it can’t be restarted.')) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ event: ControlRoomEvent }>(`/api/events/${eventId}/status`, { body: { action } });
      setEvent((cur) => ({ ...cur, status: res.event.status }));
      if (action === 'end') stopCapture();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function playPreview() {
    setPreviewing(true);
    try {
      const res = await fetch(`/api/events/${eventId}/voice-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: previewLang }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'Preview failed');
      const kind = res.headers.get('X-Voice');
      const url = URL.createObjectURL(await res.blob());
      const audio = new Audio(url);
      audio.addEventListener('ended', () => URL.revokeObjectURL(url));
      await audio.play();
      setNotice(
        event.voiceMode === 'match'
          ? `Playing the backup voice in ${languageName(previewLang)}. The matching voice follows live speech, so it has no sample.`
          : `Playing the ${kind === 'cloned' ? 'speaker’s cloned' : 'natural'} voice in ${languageName(previewLang)}.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPreviewing(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(props.audienceUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the link is visible to copy by hand */
    }
  }

  const ended = event.status === 'ended';
  const live = event.status === 'live';
  const allLanguages = [event.sourceLanguage, ...event.languages];
  const secondsAgo = stats?.lastSegmentAt ? Math.max(0, Math.round((Date.now() - stats.lastSegmentAt) / 1000)) : null;
  const listeners = stats?.totalListeners ?? 0;
  const errorCount = stats?.errors.length ?? 0;
  const otherDeviceSending = Boolean(stats && !capturing && stats.capture.active);

  const micText = !capturing
    ? otherDeviceSending
      ? `Another device is sending the audio${stats?.capture.device ? ` (${stats.capture.device})` : ''}. Turning the microphone on here takes over.`
      : 'Microphone is off.'
    : !live
      ? `Testing: speak and watch the bar move. Nothing is sent to listeners yet.${heard ? ` Heard: “${heard}”` : ''}`
      : engine === 'browser'
        ? interim
          ? `Hearing: ${interim}`
          : 'On air. Listening for the speaker…'
        : vad === 'speaking'
          ? 'On air. Speaker talking…'
          : 'On air. Listening for the speaker…';

  // The three steps an organizer goes through, and which one is next.
  const steps = [
    { label: 'Share the QR code', done: listeners > 0 || live || ended },
    { label: 'Test the microphone', done: capturing || live || ended },
    { label: 'Go live', done: live || ended },
  ];
  const current = steps.findIndex((s) => !s.done);

  return (
    <div className="stack">
      {/* ---------- Header: what is happening and the one thing to do next ---------- */}
      <div className="card stack" style={{ gap: 14 }}>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="row" style={{ gap: 10 }}>
              <span className={`badge ${event.status}`}>{STATUS_LABEL[event.status]}</span>
              {connection !== 'online' ? (
                <span className="muted small">
                  <span className={`dot ${connection === 'connecting' ? 'warn' : 'off'}`} />{' '}
                  {connection === 'connecting' ? 'Connecting…' : 'Server unreachable'}
                </span>
              ) : (
                <span className="muted small">
                  {listeners} {listeners === 1 ? 'person' : 'people'} listening
                </span>
              )}
            </div>
            <h1 style={{ marginTop: 6, marginBottom: 2 }}>{event.title}</h1>
            <div className="muted">
              {event.speakerName} · speaks {languageName(event.sourceLanguage)} · translated into{' '}
              {event.languages.map(languageName).join(', ')}
            </div>
          </div>
          {!ended && !live ? (
            <Link className="btn btn-small" href={`/events/${eventId}/edit`}>
              Edit event
            </Link>
          ) : null}
        </div>

        {!ended ? (
          <ol className="steps-bar" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={s.label} className={s.done ? 'done' : i === current ? 'current' : ''}>
                <span className="n">{s.done ? '✓' : i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
        ) : null}

        <div className="row">
          {live ? (
            <>
              <button type="button" className="btn btn-lg" onClick={() => setStatus('pause')} disabled={busy}>
                ❚❚ Pause translation
              </button>
              <span className="spacer" />
              <button type="button" className="btn btn-danger" onClick={() => setStatus('end')} disabled={busy}>
                End event
              </button>
            </>
          ) : !ended ? (
            <>
              <button type="button" className="btn btn-primary btn-lg" onClick={goLive} disabled={busy}>
                {event.status === 'paused' ? '▶ Resume translation' : '● Go live'}
              </button>
              {!capturing ? (
                <button type="button" className="btn" onClick={() => void startCapture()}>
                  Test microphone first
                </button>
              ) : null}
              <span className="spacer" />
              {event.status === 'paused' ? (
                <button type="button" className="btn btn-danger" onClick={() => setStatus('end')} disabled={busy}>
                  End event
                </button>
              ) : null}
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              This event has ended.{event.saveTranscript ? ' You can download the transcript below.' : ''}
            </p>
          )}
        </div>
        {!ended && !live ? (
          <p className="muted small" style={{ margin: 0 }}>
            {event.status === 'paused'
              ? 'Listeners are told the speaker is on a break. Resume when the talk continues.'
              : 'Going live turns on the microphone and starts translating for everyone who scanned the QR code.'}
          </p>
        ) : null}

        {error ? (
          <p className="error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        ) : null}
        {notice ? <p className="notice" style={{ margin: 0 }}>{notice}</p> : null}
        {errorCount ? (
          <p className="error small" style={{ margin: 0 }}>
            {errorCount === 1 ? 'A translation problem was reported.' : `${errorCount} translation problems were reported.`} See
            “Technical details” at the bottom.
          </p>
        ) : null}
      </div>

      <div className="control-grid">
        <div className="stack">
          {/* ---------- Microphone ---------- */}
          {!ended ? (
            <div className="card stack" style={{ gap: 12 }}>
              <div className="row">
                <h2 className="section-title" style={{ margin: 0 }}>
                  Microphone
                </h2>
                <span className="spacer" />
                {capturing ? (
                  <button type="button" className="btn btn-small" onClick={() => stopCapture()}>
                    Turn off
                  </button>
                ) : (
                  <button type="button" className="btn btn-small" onClick={() => void startCapture()}>
                    Turn on
                  </button>
                )}
              </div>
              {engine === 'server' ? (
                <div className={`level${level > 0.85 ? ' hot' : ''}`} aria-hidden>
                  <div style={{ width: `${Math.round(level * 100)}%` }} />
                </div>
              ) : null}
              <div className={otherDeviceSending ? 'notice small' : 'muted small'} aria-live="polite">
                {micText}
                {capturing && sent ? ` · ${sent} ${sent === 1 ? 'sentence' : 'sentences'} sent` : ''}
              </div>
              {stats?.ignored || farVoices ? (
                <p className="notice small" style={{ margin: 0 }}>
                  Skipped {(stats?.ignored ?? 0) + farVoices} {(stats?.ignored ?? 0) + farVoices === 1 ? 'line' : 'lines'} that
                  weren’t you: voices further from the microphone, or a phone playing the translation. Speak close to the
                  microphone; when testing, use headphones on the phone.
                </p>
              ) : null}

              <details className="more">
                <summary className="small">Microphone settings</summary>
                <div className="stack" style={{ gap: 12, marginTop: 12 }}>
                  {engine === 'server' ? (
                    <>
                      <label className="field">
                        Which microphone
                        <select
                          value={deviceId}
                          onChange={(e) => {
                            setDeviceId(e.target.value);
                            if (capturing) void startCapture(e.target.value);
                          }}
                        >
                          <option value="">Computer’s default</option>
                          {devices.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="check">
                        <input type="checkbox" checked={lineInput} onChange={(e) => setLineInput(e.target.checked)} disabled={capturing} />
                        <span>
                          Audio comes from a sound mixer or wireless receiver
                          <br />
                          <span className="muted small">
                            Leave unticked for a laptop or USB microphone: background noise is filtered and only the voice closest to
                            the microphone is translated.
                          </span>
                        </span>
                      </label>
                    </>
                  ) : (
                    <>
                      <label className="field">
                        Speaker’s accent
                        <select value={locale} onChange={(e) => setLocale(e.target.value)} disabled={capturing}>
                          {sourceLocales.map((l) => (
                            <option key={l} value={l}>
                              {l}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="muted small" style={{ margin: 0 }}>
                        Uses this computer’s default microphone. Works in Google Chrome only.
                      </p>
                      <ul className="list small">
                        {event.languages.map((l) => (
                          <li key={l}>
                            <span>
                              {languageInfo(l)?.flag} {languageName(l)}
                            </span>
                            <span className={freeStatus[l] === 'unavailable' || freeStatus[l] === 'unsupported' ? 'error' : 'muted'}>
                              {freeStatus[l] ? FREE_STATUS[freeStatus[l]!] : 'Checking…'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <div className="field">
                    Translation engine
                    <div className="radio-cards">
                      <label className={`radio-card${engine === 'server' ? ' on' : ''}`}>
                        <input type="radio" name="engine" checked={engine === 'server'} onChange={() => chooseEngine('server')} disabled={capturing} />
                        <span>
                          <strong>AI (recommended)</strong>
                          <br />
                          <span className="muted small">Best quality with natural voices.</span>
                        </span>
                      </label>
                      <label className={`radio-card${engine === 'browser' ? ' on' : ''}`}>
                        <input type="radio" name="engine" checked={engine === 'browser'} onChange={() => chooseEngine('browser')} disabled={capturing} />
                        <span>
                          <strong>Free test mode</strong>
                          <br />
                          <span className="muted small">No API keys. Chrome translates; phones read it aloud.</span>
                        </span>
                      </label>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          ) : null}

          {/* ---------- Live captions ---------- */}
          <div className="card stack">
            <h2 className="section-title">What listeners see</h2>
            {preview.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                {live ? 'Waiting for the speaker…' : 'Subtitles appear here once you go live.'}
              </p>
            ) : (
              <div className="preview">
                {preview.map((row) => (
                  <div className="seg" key={row.seq}>
                    {row.texts[event.sourceLanguage] ? <div className="src">{row.texts[event.sourceLanguage]}</div> : null}
                    {event.languages.map((l) =>
                      row.texts[l] ? (
                        <div className="tr" key={l}>
                          <span className="lang-tag">{languageName(l)}</span>{' '}
                          <span lang={l} dir={languageInfo(l)?.rtl ? 'rtl' : undefined}>
                            {row.texts[l]}
                          </span>
                        </div>
                      ) : null,
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="stack">
          {/* ---------- Audience access ---------- */}
          {!ended ? (
            <div className="card stack">
              <h2 className="section-title">Let the audience join</h2>
              <div className="qr-box">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/public/events/${event.code}/qr`} alt={`QR code for ${props.audienceUrl}`} />
                <div className="stack" style={{ gap: 8, flex: 1, minWidth: 160 }}>
                  <span className="small">People scan this with their phone camera, pick a language and listen.</span>
                  <a className="btn btn-primary btn-small" href={`/screen/${event.code}`} target="_blank" rel="noreferrer">
                    Show QR on projector
                  </a>
                  <button type="button" className="btn btn-small" onClick={copyLink}>
                    {copied ? 'Link copied ✓' : 'Copy link'}
                  </button>
                  {event.accessPin ? (
                    <div className="small">
                      PIN: <strong>{event.accessPin}</strong>
                    </div>
                  ) : null}
                </div>
              </div>
              {props.isLocalhost ? (
                <p className="muted small" style={{ margin: 0 }}>
                  Phones must be on the same Wi-Fi as this computer.
                </p>
              ) : null}
            </div>
          ) : null}

          {/* ---------- Listeners per language ---------- */}
          <div className="card stack" style={{ gap: 4 }}>
            <h2 className="section-title">Listeners</h2>
            <ul className="list small">
              {allLanguages.map((l) => {
                const ch = stats?.channels.find((c) => c.language === l);
                const info = languageInfo(l);
                return (
                  <li key={l}>
                    <span>
                      {info?.flag} {info?.name ?? l}
                      {l === event.sourceLanguage ? <span className="muted"> (original)</span> : null}
                    </span>
                    <span className="row" style={{ gap: 10 }}>
                      {ch?.errors ? <span className="error">{ch.errors} failed</span> : null}
                      <strong>{ch?.listeners ?? 0}</strong>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* ---------- Voice sample ---------- */}
          {!ended && engine === 'server' && event.languages.length ? (
            <details className="card more">
              <summary>
                <strong>Hear a sample voice</strong>
              </summary>
              <div className="row" style={{ marginTop: 12 }}>
                <select value={previewLang} onChange={(e) => setPreviewLang(e.target.value)} style={{ flex: 1, minWidth: 140 }}>
                  {event.languages.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l)}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn" onClick={playPreview} disabled={previewing}>
                  {previewing ? 'Generating…' : '▶ Play'}
                </button>
              </div>
            </details>
          ) : null}

          {/* ---------- Transcript ---------- */}
          {event.saveTranscript ? (
            <TranscriptCard eventId={eventId} languages={allLanguages} open={ended} />
          ) : null}
        </div>
      </div>

      {/* ---------- Technical details (for troubleshooting) ---------- */}
      <details className="card more">
        <summary>
          <strong>Technical details</strong>
          <span className="muted small"> · delays, voices, AI providers, errors</span>
        </summary>
        <div className="stack" style={{ marginTop: 14 }}>
          <div className="stat-row">
            <div className="stat">
              <div className="v">{stats?.segments ?? 0}</div>
              <div className="k">sentences translated</div>
            </div>
            <div className="stat">
              <div className="v">{stats?.sttAvgMs != null ? `${(stats.sttAvgMs / 1000).toFixed(1)}s` : '–'}</div>
              <div className="k">speech recognition</div>
            </div>
            <div className="stat">
              <div className="v">{stats?.inflight ?? 0}</div>
              <div className="k">in progress</div>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Language</th>
                  <th>Voice</th>
                  <th>Ready</th>
                  <th>Heard</th>
                  <th>Errors</th>
                </tr>
              </thead>
              <tbody>
                {(stats?.channels ?? []).map((ch) => (
                  <tr key={ch.language}>
                    <td>
                      {languageInfo(ch.language)?.name ?? ch.language}
                      {ch.isSource ? <span className="muted small"> (original)</span> : null}
                    </td>
                    <td>
                      <span className={`voice-tag ${ch.voice}`}>{VOICE_LABEL[ch.voice]}</span>
                      {ch.voiceNote ? <div className="muted small">{ch.voiceNote}</div> : null}
                      {ch.speed != null ? (
                        <div className="muted small">
                          Keeping up: speaking at {ch.speed.toFixed(2)}×{ch.concise ? ', compact translation' : ''}
                        </div>
                      ) : null}
                    </td>
                    <td>{ch.avgLatencyMs != null ? `${(ch.avgLatencyMs / 1000).toFixed(1)} s` : '–'}</td>
                    <td>{ch.heardAvgMs != null ? `${(ch.heardAvgMs / 1000).toFixed(1)} s` : '–'}</td>
                    <td>{ch.errors ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted small">
            Ready: from the end of a sentence until its translated audio starts. Heard: until it actually
            plays on listeners’ phones, including sentences waiting in line; if this keeps growing, the
            speaker is faster than the translation can be read out.
            {event.voiceMode === 'match' ? ' Matching channels translate while the speaker talks, so they have no per-sentence delay.' : ''}{' '}
            {secondsAgo != null ? `Last sentence ${secondsAgo}s ago. ` : ''}
            {stats?.inputMode === 'browser'
              ? 'Free test mode: Chrome speech recognition and on-device translation; phones read aloud.'
              : stats
                ? `Recognition: ${stats.providers.speechToText} · Translation: ${stats.providers.translation} · Voice: ${stats.providers.naturalVoice}${stats.providers.clonedVoice && event.voiceMode === 'cloned' ? ` + ${stats.providers.clonedVoice}` : ''}${stats.providers.matchVoice && event.voiceMode === 'match' ? ` · Matching: ${stats.providers.matchVoice}` : ''}`
                : ''}
          </div>
          {props.isLocalhost ? (
            <p className="muted small" style={{ margin: 0 }}>
              Audience link: <code style={{ wordBreak: 'break-all' }}>{props.audienceUrl}</code>. For listeners outside this Wi-Fi, set{' '}
              <code>PUBLIC_BASE_URL</code>.
            </p>
          ) : null}
          {stats?.errors.length ? (
            <ul className="list small">
              {stats.errors.map((e) => (
                <li key={`${e.at}-${e.message}`}>
                  <span className="error">{e.message}</span>
                  <span className="muted">{new Date(e.at).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </details>
    </div>
  );
}

/** Download the saved transcript: one language picker instead of a link pair per language. */
function TranscriptCard(props: { eventId: string; languages: string[]; open: boolean }) {
  const [language, setLanguage] = useState(props.languages[0]!);
  const base = `/api/events/${props.eventId}/transcript?language=${language}`;
  return (
    <details className="card more" open={props.open}>
      <summary>
        <strong>Download transcript</strong>
      </summary>
      <div className="stack" style={{ gap: 10, marginTop: 12 }}>
        <select value={language} onChange={(e) => setLanguage(e.target.value)}>
          {props.languages.map((l) => (
            <option key={l} value={l}>
              {languageName(l)}
            </option>
          ))}
        </select>
        <div className="row" style={{ gap: 8 }}>
          <a className="btn btn-small" href={`${base}&format=txt`}>
            Text (.txt)
          </a>
          <a className="btn btn-small" href={`${base}&format=srt`}>
            Subtitles (.srt)
          </a>
        </div>
      </div>
    </details>
  );
}
