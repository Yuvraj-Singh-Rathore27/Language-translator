import { HttpError } from '../http';
import type { Providers } from '../providers/types';
import type { EventSettings } from '../schemas';

/**
 * Refuses a cloned voice ID that doesn't exist, so a typing mistake shows up when the event is
 * saved and not in front of an audience. An unchanged ID is not checked again.
 */
export async function checkCloneVoice(
  providers: Providers,
  next: Pick<EventSettings, 'voiceMode' | 'cloneVoiceId'>,
  previous?: { voiceMode: string; cloneVoiceId: string | null },
): Promise<void> {
  if (next.voiceMode !== 'cloned' || !next.cloneVoiceId) return;
  if (previous?.voiceMode === 'cloned' && previous.cloneVoiceId === next.cloneVoiceId) return;
  const problem = await providers.clone?.checkVoice?.(next.cloneVoiceId);
  if (problem) throw new HttpError(400, problem, 'voice_unavailable');
}
