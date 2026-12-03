import type { EventStatus, VoiceMode } from '@/lib/languages';
import type { DbClient } from '../db/pool';

interface EventRow {
  id: string;
  organizer_id: string;
  public_code: string;
  title: string;
  speaker_name: string;
  venue: string | null;
  source_language: string;
  status: EventStatus;
  access_pin: string | null;
  voice_mode: VoiceMode;
  natural_voice: string;
  voice_style: string;
  speaking_speed: number;
  clone_voice_id: string | null;
  clone_consent_by: string | null;
  clone_consent_at: Date | null;
  save_transcript: boolean;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
}

export interface EventInfo {
  id: string;
  organizerId: string;
  code: string;
  title: string;
  speakerName: string;
  venue: string | null;
  sourceLanguage: string;
  /** Translated languages (not including the source language) */
  languages: string[];
  status: EventStatus;
  accessPin: string | null;
  voiceMode: VoiceMode;
  naturalVoice: string;
  voiceStyle: string;
  speakingSpeed: number;
  cloneVoiceId: string | null;
  cloneConsentBy: string | null;
  cloneConsentAt: Date | null;
  saveTranscript: boolean;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
}

/** What the audience is allowed to see. */
export function publicEvent(e: EventInfo) {
  return {
    code: e.code,
    title: e.title,
    speakerName: e.speakerName,
    venue: e.venue,
    sourceLanguage: e.sourceLanguage,
    /** Everything a listener can choose: the speaker's own language first */
    languages: [e.sourceLanguage, ...e.languages],
    status: e.status,
    requiresPin: Boolean(e.accessPin),
  };
}
export type PublicEvent = ReturnType<typeof publicEvent>;

function toInfo(r: EventRow, languages: string[]): EventInfo {
  return {
    id: r.id,
    organizerId: r.organizer_id,
    code: r.public_code,
    title: r.title,
    speakerName: r.speaker_name,
    venue: r.venue,
    sourceLanguage: r.source_language,
    languages,
    status: r.status,
    accessPin: r.access_pin,
    voiceMode: r.voice_mode,
    naturalVoice: r.natural_voice,
    voiceStyle: r.voice_style,
    speakingSpeed: Number(r.speaking_speed),
    cloneVoiceId: r.clone_voice_id,
    cloneConsentBy: r.clone_consent_by,
    cloneConsentAt: r.clone_consent_at,
    saveTranscript: r.save_transcript,
    createdAt: r.created_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
  };
}

async function withLanguages(db: DbClient, rows: EventRow[]): Promise<EventInfo[]> {
  if (!rows.length) return [];
  const { rows: langs } = await db.query<{ event_id: string; language: string }>(
    'SELECT event_id, language FROM event_languages WHERE event_id IN (?) ORDER BY language',
    [rows.map((r) => r.id)],
  );
  return rows.map((r) =>
    toInfo(
      r,
      langs.filter((l) => l.event_id === r.id).map((l) => l.language),
    ),
  );
}

export async function getEvent(db: DbClient, id: string): Promise<EventInfo | null> {
  const { rows } = await db.query<EventRow>('SELECT * FROM events WHERE id = ?', [id]);
  return (await withLanguages(db, rows))[0] ?? null;
}

export async function getEventByCode(db: DbClient, code: string): Promise<EventInfo | null> {
  const { rows } = await db.query<EventRow>('SELECT * FROM events WHERE public_code = ?', [code.toUpperCase()]);
  return (await withLanguages(db, rows))[0] ?? null;
}

export async function listEvents(db: DbClient, organizerId: string): Promise<EventInfo[]> {
  const { rows } = await db.query<EventRow>('SELECT * FROM events WHERE organizer_id = ? ORDER BY created_at DESC LIMIT 200', [
    organizerId,
  ]);
  return withLanguages(db, rows);
}

export async function setEventLanguages(db: DbClient, eventId: string, languages: string[]): Promise<void> {
  await db.query('DELETE FROM event_languages WHERE event_id = ?', [eventId]);
  if (languages.length) {
    await db.query('INSERT INTO event_languages (event_id, language) VALUES ?', [languages.map((l) => [eventId, l])]);
  }
}

export interface TranscriptLine {
  seq: number;
  text: string;
  createdAt: Date;
}

export async function eventTranscript(db: DbClient, eventId: string, language: string): Promise<TranscriptLine[]> {
  const { rows } = await db.query<{ seq: number; text: string; created_at: Date }>(
    'SELECT seq, text, created_at FROM event_segments WHERE event_id = ? AND language = ? ORDER BY seq LIMIT 20000',
    [eventId, language],
  );
  return rows.map((r) => ({ seq: r.seq, text: r.text, createdAt: r.created_at }));
}

export async function lastSegmentSeq(db: DbClient, eventId: string): Promise<number> {
  const { rows } = await db.query<{ last: number | null }>('SELECT MAX(seq) AS last FROM event_segments WHERE event_id = ?', [eventId]);
  return Number(rows[0]?.last ?? 0);
}
