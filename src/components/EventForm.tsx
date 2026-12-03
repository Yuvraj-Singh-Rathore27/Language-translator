'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/client/api';
import { LANGUAGES, VOICES, VOICE_STYLES, VOICE_STYLE_IDS, languageName, type VoiceMode } from '@/lib/languages';
import { LanguageSelect } from './LanguageSelect';

export interface EventFormValues {
  title: string;
  speakerName: string;
  venue: string;
  sourceLanguage: string;
  languages: string[];
  accessPin: string;
  voiceMode: VoiceMode;
  naturalVoice: string;
  voiceStyle: string;
  speakingSpeed: number;
  cloneVoiceId: string;
  cloneConsentBy: string;
  saveTranscript: boolean;
}

export function EventForm(props: {
  eventId?: string;
  initial: EventFormValues;
  /** Whether the server has a voice-cloning service configured */
  cloneConfigured: boolean;
  /** Languages the cloning model can speak */
  cloneLanguages: string[];
  /** Whether the server can translate live in a voice that follows the speaker, and into which languages */
  matchConfigured: boolean;
  matchLanguages: string[];
  locked?: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState<EventFormValues>(props.initial);
  const [consentChecked, setConsentChecked] = useState(Boolean(props.initial.cloneConsentBy));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof EventFormValues>(key: K, value: EventFormValues[K]) => setV((cur) => ({ ...cur, [key]: value }));

  // Open "More options" when editing an event that already uses one of them.
  const i = props.initial;
  const [moreOpen, setMoreOpen] = useState(
    Boolean(i.venue || i.accessPin || i.voiceMode !== 'natural' || !i.saveTranscript),
  );

  function toggleLanguage(code: string) {
    set('languages', v.languages.includes(code) ? v.languages.filter((l) => l !== code) : [...v.languages, code]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!v.languages.some((l) => l !== v.sourceLanguage)) {
      setError('Pick at least one language to translate into.');
      return;
    }
    if (v.voiceMode === 'cloned' && !consentChecked) {
      setMoreOpen(true);
      setError('Confirm that the speaker has agreed to have their voice cloned.');
      return;
    }
    setBusy(true);
    const body = {
      ...v,
      venue: v.venue || null,
      accessPin: v.accessPin || null,
      cloneVoiceId: v.voiceMode === 'cloned' ? v.cloneVoiceId : v.cloneVoiceId || null,
      cloneConsentBy: v.voiceMode === 'cloned' || v.cloneConsentBy ? v.cloneConsentBy || null : null,
      languages: v.languages.filter((l) => l !== v.sourceLanguage),
    };
    try {
      const res = props.eventId
        ? await api<{ event: { id: string } }>(`/api/events/${props.eventId}`, { method: 'PATCH', body })
        : await api<{ event: { id: string } }>('/api/events', { body });
      router.push(`/events/${res.event.id}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const targets = LANGUAGES.filter((l) => l.code !== v.sourceLanguage);
  const selected = v.languages.filter((l) => l !== v.sourceLanguage);
  const matchMissing = selected.filter((l) => !props.matchLanguages.includes(l));
  const cloneMissing = selected.filter((l) => !props.cloneLanguages.includes(l));

  const voiceModes: { id: VoiceMode; title: string; text: string; available: boolean; why?: string }[] = [
    {
      id: 'natural',
      title: 'Natural AI voice',
      text: 'Recommended. A clear voice that follows the speaker’s energy.',
      available: true,
    },
    {
      id: 'match',
      title: 'Sounds like the speaker',
      text: 'Follows the speaker’s tone and pitch. Costs more.',
      available: props.matchConfigured,
      why: 'Needs an OpenAI key on the server.',
    },
    {
      id: 'cloned',
      title: 'Speaker’s own voice',
      text: 'A clone of the speaker’s voice. Needs their written consent.',
      available: props.cloneConfigured,
      why: 'Needs an ElevenLabs key on the server.',
    },
  ];

  return (
    <form className="stack" onSubmit={submit}>
      <div className="card stack">
        <h2 className="section-title">1 · About the event</h2>
        <div className="form-grid">
          <label className="field">
            Event name
            <input value={v.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Motivational Summit 2026" maxLength={120} required />
          </label>
          <label className="field">
            Speaker’s name
            <input value={v.speakerName} onChange={(e) => set('speakerName', e.target.value)} placeholder="Who is talking on stage?" maxLength={80} required />
          </label>
        </div>
      </div>

      <div className="card stack">
        <h2 className="section-title">2 · Languages</h2>
        <label className="field" style={{ maxWidth: 320 }}>
          The speaker talks in
          <LanguageSelect value={v.sourceLanguage} onChange={(c) => set('sourceLanguage', c)} disabled={props.locked} />
        </label>
        <div>
          <div className="row" style={{ marginBottom: 8, gap: 8 }}>
            <span className="muted small">The audience can listen in</span>
            <span className="spacer" />
            <span className={selected.length ? 'small' : 'small error'}>
              {selected.length ? `${selected.length} selected` : 'Pick at least one'}
            </span>
          </div>
          <div className="lang-chips">
            {targets.map((l) => {
              const on = v.languages.includes(l.code);
              return (
                <label key={l.code} className={`lang-chip${on ? ' on' : ''}`}>
                  <input type="checkbox" checked={on} onChange={() => toggleLanguage(l.code)} />
                  <span aria-hidden>{l.flag}</span> {l.name}
                </label>
              );
            })}
          </div>
        </div>
      </div>

      <details className="card more" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
        <summary>
          <span>
            <strong>More options</strong>
            <span className="muted small"> · voice, PIN, venue, transcript. The defaults work for most events.</span>
          </span>
        </summary>

        <div className="stack" style={{ marginTop: 16 }}>
          <div className="stack" style={{ gap: 10 }}>
            <h2 className="section-title" style={{ margin: 0 }}>
              Voice listeners hear
            </h2>
            <div className="radio-cards">
              {voiceModes.map((m) => {
                const disabled = !m.available && v.voiceMode !== m.id;
                return (
                  <label key={m.id} className={`radio-card${v.voiceMode === m.id ? ' on' : ''}${disabled ? ' disabled' : ''}`}>
                    <input type="radio" name="voiceMode" checked={v.voiceMode === m.id} onChange={() => set('voiceMode', m.id)} disabled={disabled} />
                    <span>
                      <strong>{m.title}</strong>
                      <br />
                      <span className="muted small">{m.available ? m.text : m.why}</span>
                    </span>
                  </label>
                );
              })}
            </div>

            {v.voiceMode === 'match' && props.matchConfigured && matchMissing.length ? (
              <p className="notice" style={{ margin: 0 }}>
                {matchMissing.map(languageName).join(', ')} will use the natural voice instead.
              </p>
            ) : null}
            {v.voiceMode === 'cloned' && props.cloneConfigured && cloneMissing.length ? (
              <p className="notice" style={{ margin: 0 }}>
                {cloneMissing.map(languageName).join(', ')} will use the natural voice instead.
              </p>
            ) : null}

            {v.voiceMode === 'cloned' ? (
              <div className="stack" style={{ gap: 12 }}>
                <div className="form-grid">
                  <label className="field">
                    Speaker’s ElevenLabs voice ID
                    <input
                      value={v.cloneVoiceId}
                      onChange={(e) => set('cloneVoiceId', e.target.value.trim())}
                      placeholder="e.g. 21m00Tcm4TlvDq8ikWAM"
                      maxLength={64}
                      required
                    />
                  </label>
                  <label className="field">
                    Consent confirmed by
                    <input
                      value={v.cloneConsentBy}
                      onChange={(e) => set('cloneConsentBy', e.target.value)}
                      placeholder="Your name / the speaker’s name"
                      maxLength={120}
                      required
                    />
                  </label>
                </div>
                <label className="check">
                  <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} />
                  <span>The speaker has agreed, in writing, to have their voice cloned and used at this event.</span>
                </label>
              </div>
            ) : null}

            <div className="form-grid">
              <label className="field">
                {v.voiceMode === 'natural' ? 'Voice' : 'Backup voice'}
                <select value={v.naturalVoice} onChange={(e) => set('naturalVoice', e.target.value)}>
                  {VOICES.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.label} ({x.character})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Tone
                <select value={v.voiceStyle} onChange={(e) => set('voiceStyle', e.target.value)}>
                  {VOICE_STYLE_IDS.map((s) => (
                    <option key={s} value={s}>
                      {VOICE_STYLES[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Speed: {v.speakingSpeed === 1 ? 'normal' : `${v.speakingSpeed.toFixed(2)}×`}
                <input
                  type="range"
                  min={0.7}
                  max={1.3}
                  step={0.05}
                  value={v.speakingSpeed}
                  onChange={(e) => set('speakingSpeed', Number(e.target.value))}
                />
              </label>
            </div>
          </div>

          <div className="stack" style={{ gap: 10 }}>
            <h2 className="section-title" style={{ margin: 0 }}>
              Access and records
            </h2>
            <div className="form-grid">
              <label className="field">
                Audience PIN (optional)
                <input
                  value={v.accessPin}
                  onChange={(e) => set('accessPin', e.target.value.replace(/\D/g, '').slice(0, 8))}
                  inputMode="numeric"
                  placeholder="Empty = anyone with the QR code can listen"
                />
              </label>
              <label className="field">
                Venue / stage (optional)
                <input value={v.venue} onChange={(e) => set('venue', e.target.value)} placeholder="e.g. Main Hall" maxLength={120} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={v.saveTranscript} onChange={(e) => set('saveTranscript', e.target.checked)} />
              <span>Save a transcript I can download after the event</span>
            </label>
          </div>
        </div>
      </details>

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : props.eventId ? 'Save changes' : 'Create event'}
        </button>
        <button type="button" className="btn" onClick={() => router.back()}>
          Cancel
        </button>
      </div>
    </form>
  );
}
