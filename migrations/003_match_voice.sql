-- match: live speech-to-speech translation in a voice that follows the speaker's tone and pitch.
ALTER TABLE events
  DROP CHECK events_voice_mode_ck,
  ADD CONSTRAINT events_voice_mode_ck CHECK (voice_mode IN ('natural', 'cloned', 'match'));
