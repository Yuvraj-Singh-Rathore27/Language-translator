# Live Auditorium Translator

Live AI translation for seminars, conferences and motivational talks. The speaker talks on stage in their own language. People in the audience scan a QR code, choose a language, and listen to the translated speech on their phone with live subtitles. They don't need an app or an account.

```
Stage mic / sound mixer ─► laptop running the event console (browser)
                              │  one segment per sentence (the console splits at pauses)
                              ▼
                     server: speech-to-text (once)
                              ├─► translate → voice ─► Hindi channel   ─► every Hindi listener
                              ├─► translate → voice ─► Nepali channel  ─► every Nepali listener
                              ├─► translate → voice ─► French channel  ─► …
                              └─► original captions + audio ─► speaker's-language channel
```

Each segment is translated and voiced **once per language**, and the result goes to everyone listening to that language. 1,000 Hindi listeners share one Hindi stream, so AI cost depends on the number of languages, not on the size of the audience.

## Features

- **Organizer:** create events, set the speaker's language, choose the languages to translate into, and set an optional audience PIN. Each event gets a QR code and a full-screen projector page (`/screen/CODE`). The control room has Go live / Pause / End and stage-audio capture: pick the mixer interface, wireless receiver or a built-in mic, with a level meter and a sound check before going live. It also shows listeners per language, translation delay per language, AI status and errors, and a live caption preview. You can play a voice sample before the event and download transcripts as text or subtitles (SRT) afterwards.
- **Audience (`/e/CODE`):** pick a language (pre-selected from the phone's language), tap Start listening, and get audio plus large subtitles. Listeners can pause/resume, change the volume and switch language at any time. The page reconnects automatically and catches up on recent subtitles, keeps the screen on, and shows the event on the lock screen.
- **Voice:**
  - *Natural AI voice*: each sentence is spoken with the tone the translator detects ("passionate and rising", "quiet and serious"), plus an overall style such as *energetic and inspiring*.
  - *Match the speaker*: OpenAI live translation (`gpt-realtime-translate`) listens to the speech itself and answers in a voice that follows the speaker's tone, pitch and pace. It is similar to the speaker, not a copy of them. It translates while the speaker is still talking, about 3 seconds behind, plus the length of one short clip. It speaks Hindi, English, French, Spanish and Japanese (of the languages offered here). Other languages, and any sentence spoken while the connection is down, use the natural voice. It can't be given instructions or a glossary, and can get names wrong. OpenAI bills it per minute of audio for each language ($0.034 in November 2026, about $2 per hour per language), on top of speech recognition for the original captions.
  - *Speaker's own voice*: the speaker's cloned voice from ElevenLabs speaks the translation. This needs a voice ID and a recorded consent confirmation. Any language the cloning model can't speak, or any segment where cloning fails, falls back to the natural voice. The control room shows which voice each channel uses and why.
- **Languages:** English; Hindi, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Odia, Assamese, Urdu, Nepali, Sanskrit, Konkani, Kashmiri, Manipuri, Sindhi, Dogri, Bodo and Santali; plus French, Arabic, Spanish and Japanese. An event can use any number of them at the same time. Each is written in its own script (Ol Chiki for Santali, Meitei Mayek for Manipuri, right-to-left Perso-Arabic for Urdu, Kashmiri and Sindhi). Languages without a 2-letter ISO code use the 3-letter one (`kok`, `mni`, `doi`, `brx`, `sat`). Translation quality and the AI voice are best for the larger languages; for Santali, Manipuri, Bodo, Dogri and Kashmiri, check a voice sample before the event.

## Quick start

Requirements: Node.js 20.9+ and MySQL 8.0.16+.

```bash
# MySQL with Homebrew (or: docker compose up -d)
brew install mysql@8.4 && brew services start mysql@8.4
mysql -u root -e "CREATE DATABASE translator; CREATE USER 'translator'@'localhost' IDENTIFIED BY 'translator'; GRANT ALL ON translator.* TO 'translator'@'localhost';"

cp .env.example .env     # add JWT_SECRET and API keys (see below)
npm install
npm run dev              # http://localhost:3000 (tables are created on first start)
```

Without API keys the app runs in **mock mode**: the full flow works, but subtitles are placeholders and the voice is a beep.

| Key | Used for |
| --- | --- |
| `OPENAI_API_KEY` | Speech recognition (`gpt-4o-transcribe`), the natural voice (`gpt-4o-mini-tts`) and the matching voice (`gpt-realtime-translate`) |
| `ANTHROPIC_API_KEY` | Translation with Claude (`claude-opus-5-5`, low effort for speed). Optional; without it, OpenAI translates. |
| `ELEVENLABS_API_KEY` | Optional: the speaker's cloned voice |

Always start with `npm run dev` / `npm start`. They run `server.ts`, which hosts Next.js and the realtime Socket.IO channel on one port.

### Running an event on a local network

1. Connect the mixer's output (or the wireless mic receiver) to the laptop, for example through a USB audio interface.
2. Open the event's control room on that laptop at `http://localhost:3000`. Browsers only allow audio capture on `localhost` or HTTPS.
3. Show the projector screen. On `localhost`, the QR code automatically uses the laptop's Wi-Fi address (for example `http://192.168.1.72:3000/e/CODE`), so phones on the same Wi-Fi can open it. If they can't, check that macOS's firewall allows incoming connections for Node.
4. Press **Go live**, then **Start audio capture**.

For listeners on mobile data or outside the venue network, deploy behind HTTPS and set `PUBLIC_BASE_URL`. For a temporary setup, use a tunnel such as `ngrok http 3000`, with its hostname in `DEV_ORIGINS` and its URL in `PUBLIC_BASE_URL`.

## Latency

A segment ends after about 0.5 s of silence; once 2.5 s have been spoken, a short breath is enough, and it is cut at 6 s at the latest. Then speech recognition runs once, and each language is translated and voiced in parallel. With OpenAI translation, the translation is streamed: the voice starts on the first phrase while the rest is still being translated, and the rest plays straight after in the same clip. The natural voice and the cloned ElevenLabs voice both stream, so phones start playing the first words while the rest is generated.

Keeping listeners live:
- Each language measures how long its voice takes compared with the speaker over the last few sentences. When the voice runs longer, the next sentences are voiced faster (up to 1.35×, or 1.2× for the cloned voice). If that is still not enough, the translator is asked for a compact interpretation, like a simultaneous interpreter: every idea, name and number, without filler words or repetition. The control room shows when a language is doing this.
- A speaker who doesn't pause is cut at the next gap between words after 4 s, not in the middle of a word.
- A sentence that isn't voiced within 8 s is skipped, so the sentences after it (which play in order) aren't held up.
- Translated speech is often longer than the original (Hindi takes 20–40% longer to say than English). When sentences are waiting, phones play up to 1.35× faster (pitch is kept), and skip the oldest once more than three are waiting.

The control room shows two delays per language. **Ready** is the time until the translated audio starts being produced. **Heard** is reported by listeners' phones: the time until it actually plays, including time waiting behind earlier sentences. If Heard keeps growing, the speaker is faster than the translation can be read out. For the lowest delay in the supported languages (Hindi among them), use *Match the speaker*, which translates while the speaker talks.

## Scaling

One server instance comfortably handles about 1,000 listeners. Listeners receive small subtitle/notification messages over Socket.IO and fetch each audio clip over HTTP. Clips are immutable (`Cache-Control: public, immutable`), so a CDN in front of `/api/audio/*` (for example CloudFront) serves them to large audiences. For 5,000+ listeners, run several instances with the Socket.IO Redis adapter, sticky sessions, and the audio store in S3. The per-event live state in `src/server/events/live.ts` is what needs to move to Redis.

## Project layout

```
server.ts                    custom server: Next.js + Socket.IO
migrations/                  MySQL schema (applied on start)
src/app/(app)/               organizer pages: events, control room, settings
src/app/(public)/            audience page /e/CODE and projector screen /screen/CODE
src/app/api/                 REST API (route handlers)
src/components/              ControlRoom, AudienceClient, EventForm, …
src/client/                  browser code: audio capture and sentence splitting, live player
src/server/events/           live engine (per-language channels, ordering, stats) and socket handlers
src/server/providers/        speech-to-text, translation (Claude/OpenAI), voices (OpenAI, ElevenLabs), mocks
test/                        Vitest: API, live events over Socket.IO, providers
```

### API

| | |
| --- | --- |
| Auth | `POST /api/auth/register`, `/login`, `/logout`; `GET/PATCH /api/user/profile`; `DELETE /api/user` |
| Events (organizer) | `GET/POST /api/events`, `GET/PATCH/DELETE /api/events/:id`, `POST /api/events/:id/status` (`start` / `pause` / `end`), `GET /api/events/:id/stats`, `GET /api/events/:id/transcript?language=hi&format=json\|txt\|srt`, `POST /api/events/:id/voice-preview` |
| Public | `GET /api/public/events/:code`, `GET /api/public/events/:code/qr` (SVG), `GET /api/audio/:id` |

Socket.IO. Audience: `audience:join {code, language, pin?}`. Console: `console:join`, `console:capture`, `console:audio`, `console:pcm` (24 kHz PCM16, for *Match the speaker*). Server → clients: `caption`, `audio`, `event:status`, `stats`, `console:capture-lost`.

## Tests

The tests use a MySQL database they can drop and recreate (its name must contain `test`). By default that is `mysql://translator:translator@localhost:3306/translator_test`.

```bash
mysql -u root -e "CREATE DATABASE IF NOT EXISTS translator_test; GRANT ALL ON translator_test.* TO 'translator'@'localhost';"
npm test && npm run typecheck && npm run build
```

`npm test` uses mock AI providers and never calls OpenAI. To check that `OPENAI_API_KEY` in `.env` works with the configured models (speech recognition, voice, translation), run `npm run test:openai`. It makes three small real API calls.

## Not built yet

Subscriptions and billing, multi-organizer teams, recording the stage audio itself, and a WebRTC/SFU media path. HTTP clips plus a CDN cover large audiences with simpler infrastructure. The earlier two-person conversation version is archived in `archive/two-person-version-0.3.tgz`.
