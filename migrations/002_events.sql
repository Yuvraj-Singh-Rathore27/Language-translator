-- Auditorium events: one speaker, many listeners, one translated stream per language.
-- Replaces the earlier two-person conversation tables.

DROP TABLE IF EXISTS conversation_transcripts;
DROP TABLE IF EXISTS conversation_participants;
DROP TABLE IF EXISTS conversations;
DROP TABLE IF EXISTS voice_preferences;
ALTER TABLE users DROP COLUMN history_consent;

CREATE TABLE events (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  organizer_id      CHAR(36)     NOT NULL,
  -- Short code in the audience link and QR code: /e/CODE
  public_code       VARCHAR(12)  NOT NULL,
  title             VARCHAR(120) NOT NULL,
  speaker_name      VARCHAR(80)  NOT NULL,
  venue             VARCHAR(120) NULL,
  source_language   VARCHAR(8)   NOT NULL,
  status            VARCHAR(10)  NOT NULL DEFAULT 'scheduled',
  -- Optional numeric PIN listeners must enter. NULL means anyone with the link can listen.
  access_pin        VARCHAR(8)   NULL,
  -- natural: AI voice matching the speaker's tone. cloned: the speaker's own cloned voice (ElevenLabs).
  voice_mode        VARCHAR(10)  NOT NULL DEFAULT 'natural',
  natural_voice     VARCHAR(20)  NOT NULL DEFAULT 'ash',
  voice_style       VARCHAR(20)  NOT NULL DEFAULT 'energetic',
  speaking_speed    DOUBLE       NOT NULL DEFAULT 1.0,
  clone_voice_id    VARCHAR(64)  NULL,
  -- Who confirmed the speaker consented to voice cloning, and when. Cloning is never used without it.
  clone_consent_by  VARCHAR(120) NULL,
  clone_consent_at  DATETIME(3)  NULL,
  save_transcript   BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_at        DATETIME(3)  NULL,
  ended_at          DATETIME(3)  NULL,
  UNIQUE KEY events_code_uq (public_code),
  KEY events_organizer_idx (organizer_id, created_at),
  CONSTRAINT events_organizer_fk FOREIGN KEY (organizer_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT events_status_ck CHECK (status IN ('scheduled', 'live', 'paused', 'ended')),
  CONSTRAINT events_voice_mode_ck CHECK (voice_mode IN ('natural', 'cloned')),
  CONSTRAINT events_speed_ck CHECK (speaking_speed BETWEEN 0.7 AND 1.3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Languages the audience can pick, besides the speaker's own (source) language.
CREATE TABLE event_languages (
  event_id  CHAR(36)   NOT NULL,
  language  VARCHAR(8) NOT NULL,
  PRIMARY KEY (event_id, language),
  CONSTRAINT event_languages_event_fk FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Transcript: one row per speech segment per language (the source row has is_source = TRUE).
CREATE TABLE event_segments (
  id          CHAR(36)    NOT NULL PRIMARY KEY,
  event_id    CHAR(36)    NOT NULL,
  seq         INT         NOT NULL,
  language    VARCHAR(8)  NOT NULL,
  is_source   BOOLEAN     NOT NULL,
  text        TEXT        NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY event_segments_event_idx (event_id, language, seq),
  KEY event_segments_created_idx (created_at),
  CONSTRAINT event_segments_event_fk FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
