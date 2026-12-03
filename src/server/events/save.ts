import type { DbClient } from '../db/pool';
import type { EventSettings } from '../schemas';

/** Writes event settings. Consent time is stamped when the consent record is first set or changes. */
export async function saveEventSettings(db: DbClient, eventId: string, e: EventSettings, previousConsentBy: string | null) {
  await db.query(
    `UPDATE events SET
       title = ?, speaker_name = ?, venue = ?, source_language = ?, access_pin = ?,
       voice_mode = ?, natural_voice = ?, voice_style = ?, speaking_speed = ?,
       clone_voice_id = ?, clone_consent_by = ?,
       clone_consent_at = CASE WHEN ? IS NULL THEN NULL WHEN ? THEN UTC_TIMESTAMP(3) ELSE clone_consent_at END,
       save_transcript = ?
     WHERE id = ?`,
    [
      e.title, e.speakerName, e.venue, e.sourceLanguage, e.accessPin,
      e.voiceMode, e.naturalVoice, e.voiceStyle, e.speakingSpeed,
      e.cloneVoiceId, e.cloneConsentBy,
      e.cloneConsentBy, e.cloneConsentBy !== previousConsentBy,
      e.saveTranscript,
      eventId,
    ],
  );
}
