import { describe, expect, it } from 'vitest';
import { EchoGuard, isHintEcho, wrongScript } from '@/server/events/echoGuard';
import { sttSeed } from '@/server/events/live';

// Lines the stage microphone actually picked up in tests with an English speaker.
const SPEAKER = 'And I’ve done my Masters of Computer Application in Rajasthan University.';
const HINDI_ECHO = 'और मैंने राजस्थान विश्वविद्यालय से मास्टर्स ऑफ कंप्यूटर एप्लीकेशन किया है.';
const ROOM_VOICE = 'मम्मी फोन दे जल्दी फोन दे';
const URDU_SCRIPT_ECHO = 'ہیلو گائز، مائی نیم یوراج سنگھ راٹھور.';

describe('echo guard', () => {
  it('ignores text in a script the speaker’s language does not use', () => {
    expect(wrongScript(HINDI_ECHO, 'en')).toBe(true);
    expect(wrongScript(ROOM_VOICE, 'en')).toBe(true);
    expect(wrongScript(URDU_SCRIPT_ECHO, 'en')).toBe(true);
    expect(wrongScript(SPEAKER, 'en')).toBe(false);
  });

  it('accepts English words from a Hindi speaker, and the speaker’s own script', () => {
    expect(wrongScript('आज हम AI और machine learning के बारे में बात करेंगे', 'hi')).toBe(false);
    expect(wrongScript('Thank you Rajasthan University', 'hi')).toBe(false);
    expect(wrongScript('مرحبا بكم جميعا', 'ar')).toBe(false);
    expect(wrongScript('नमस्ते सबको', 'ar')).toBe(true);
  });

  it('ignores a line that repeats audio just played to listeners', () => {
    const g = new EchoGuard();
    expect(g.check(SPEAKER, 'en', 0)).toBeNull();
    g.played(SPEAKER, 'source', 0);
    g.played('Et j’ai fait mon master en applications informatiques à l’université du Rajasthan.', 'translation', 0);
    // The phone on the English channel replays the original; the microphone hears it again.
    expect(g.check('And I have done my masters of computer application in Rajasthan university', 'en', 5_000)).not.toBeNull();
    // The French channel's voice, heard by the microphone
    expect(g.check('Et j’ai fait mon master en applications informatiques à l’université du Rajasthan', 'fr', 5_000)).not.toBeNull();
    // Something new is translated
    expect(g.check('Today I want to talk to you about never giving up on your dreams.', 'en', 5_000)).toBeNull();
  });

  it('catches short echoes of a translation (a Hindi speaker, English listeners)', () => {
    // From a real session: the phone's English voice came back through the microphone.
    const g = new EchoGuard();
    g.played('आज का होस्ट हूँ।', 'source', 0);
    g.played('I am today’s host.', 'translation', 0);
    g.played('आज का भाषण', 'source', 0);
    g.played('Today’s speech', 'translation', 0);
    g.played('I want to say that today’s motivational speech is about courage', 'translation', 0);
    expect(g.check('I am today’s host.', 'hi', 4_000)).not.toBeNull();
    expect(g.check('today’s speech', 'hi', 8_000)).not.toBeNull();
    expect(g.check('Today’s speech', 'hi', 14_000)).not.toBeNull();
    // A piece of a longer translation
    expect(g.check('motivational speech', 'hi', 9_000)).not.toBeNull();
    // The speaker saying something new is translated
    expect(g.check('मैं यहाँ पे आप सबको कुछ बताने आया हूँ', 'hi', 9_000)).toBeNull();
  });

  it('forgets after a minute, and never blocks the speaker’s short repeated phrases', () => {
    const g = new EchoGuard();
    g.played(SPEAKER, 'source', 0);
    expect(g.check(SPEAKER, 'en', 61_000)).toBeNull();
    g.played('Never give up!', 'source', 0);
    expect(g.check('Never give up!', 'en', 1_000)).toBeNull();
  });

  it('throws away the recognition hint when it comes back instead of speech', () => {
    // From a real session: silence was "recognised" as the hint itself.
    const hi = sttSeed('hi', 'Yuvraj');
    expect(isHintEcho('युवराज दर्शकों से हिंदी में बात कर रहे हैं।', hi)).toBe(true);
    expect(isHintEcho('हेलो, मेरा नाम युवराज सिंह राठौड़ है और मैं', hi)).toBe(false);
    const en = sttSeed('en', 'Yuvraj');
    expect(isHintEcho('Yuvraj is speaking English to a live audience.', en)).toBe(true);
    expect(isHintEcho('Hello everyone, welcome to the summit.', en)).toBe(false);
    expect(isHintEcho('Hello guys, my name is Yuvraj Singh Rathore.', en)).toBe(false);
  });
});
