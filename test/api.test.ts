import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as audioRoute from '@/app/api/audio/[id]/route';
import * as login from '@/app/api/auth/login/route';
import * as logout from '@/app/api/auth/logout/route';
import * as register from '@/app/api/auth/register/route';
import * as eventRoute from '@/app/api/events/[id]/route';
import * as status from '@/app/api/events/[id]/status/route';
import * as transcript from '@/app/api/events/[id]/transcript/route';
import * as preview from '@/app/api/events/[id]/voice-preview/route';
import * as events from '@/app/api/events/route';
import * as languages from '@/app/api/languages/route';
import * as publicEvent from '@/app/api/public/events/[code]/route';
import * as qr from '@/app/api/public/events/[code]/qr/route';
import * as account from '@/app/api/user/route';
import * as profile from '@/app/api/user/profile/route';
import { lanAddress } from '@/server/util';
import { baseEvent, call, registerUser, resetDatabase, startServer } from './helpers';

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  await resetDatabase();
  server = await startServer();
});
afterAll(async () => {
  await server.close();
});

describe('auth', () => {
  it('registers, logs in, reads the profile and logs out', async () => {
    const email = `org-${Date.now()}@example.com`;
    const reg = await call(register.POST, { method: 'POST', body: { name: 'Organizer', email, password: 'correct horse battery', preferredLanguage: 'en' } });
    expect(reg.status).toBe(201);
    expect(reg.body.user).toMatchObject({ name: 'Organizer', preferredLanguage: 'en' });
    expect(reg.headers.get('set-cookie')).toMatch(/^lt_session=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    expect((await call(register.POST, { method: 'POST', body: { name: 'X', email: email.toUpperCase(), password: 'another password' } })).status).toBe(409);
    expect((await call(login.POST, { method: 'POST', body: { email, password: 'wrong password' } })).status).toBe(401);
    const ok = await call(login.POST, { method: 'POST', body: { email, password: 'correct horse battery' } });
    const token = ok.body.token;
    expect((await call(profile.GET, { token })).body.user.email).toBe(email);
    const patched = await call(profile.PATCH, { method: 'PATCH', token, body: { preferredLanguage: 'hi' } });
    expect(patched.body.user.preferredLanguage).toBe('hi');
    expect((await call(logout.POST, { method: 'POST', token })).status).toBe(204);
    expect((await call(profile.GET, { token })).status).toBe(401);
  });

  it('refuses cross-site state changes made with the session cookie', async () => {
    const { token } = await registerUser();
    const cookie = `lt_session=${token}`;
    expect((await call(profile.PATCH, { method: 'PATCH', cookie, origin: 'http://localhost:3000', body: { name: 'Same' } })).status).toBe(200);
    expect((await call(profile.PATCH, { method: 'PATCH', cookie, origin: 'https://evil.example', body: { name: 'Evil' } })).status).toBe(403);
  });

  it('deletes the account (and its events) only with the right password', async () => {
    const { token } = await registerUser();
    const created = await call(events.POST, { method: 'POST', token, body: baseEvent });
    expect((await call(account.DELETE, { method: 'DELETE', token, body: { password: 'nope' } })).status).toBe(401);
    expect((await call(account.DELETE, { method: 'DELETE', token, body: { password: 'correct horse battery' } })).status).toBe(204);
    expect((await call(publicEvent.GET, { params: { code: created.body.event.code } })).status).toBe(404);
  });
});

describe('events', () => {
  it('creates an event with a public code, lists it, and hides it from other organizers', async () => {
    const a = await registerUser();
    const b = await registerUser();
    const res = await call(events.POST, {
      method: 'POST',
      token: a.token,
      // The source language in the list is dropped; duplicates are removed.
      body: { ...baseEvent, languages: ['hi', 'ne', 'hi', 'en'], accessPin: '' },
    });
    expect(res.status).toBe(201);
    const e = res.body.event;
    expect(e).toMatchObject({
      title: 'Motivational Summit 2026',
      sourceLanguage: 'en',
      languages: ['hi', 'ne'],
      status: 'scheduled',
      accessPin: null,
      voiceMode: 'natural',
      naturalVoice: 'ash',
      voiceStyle: 'energetic',
      speakingSpeed: 1,
      saveTranscript: true,
    });
    expect(e.code).toMatch(/^[A-Z2-9]{6}$/);

    const mine = await call(events.GET, { token: a.token });
    expect(mine.body.events.map((x: { id: string }) => x.id)).toEqual([e.id]);
    expect((await call(events.GET, { token: b.token })).body.events).toEqual([]);
    expect((await call(eventRoute.GET, { token: b.token, params: { id: e.id } })).status).toBe(404);
    expect((await call(eventRoute.PATCH, { method: 'PATCH', token: b.token, params: { id: e.id }, body: { title: 'x' } })).status).toBe(404);
    expect((await call(status.POST, { method: 'POST', token: b.token, params: { id: e.id }, body: { action: 'start' } })).status).toBe(404);
  });

  it('validates settings, including consent for voice cloning', async () => {
    const { token } = await registerUser();
    const noLanguages = await call(events.POST, { method: 'POST', token, body: { ...baseEvent, languages: ['en'] } });
    expect(noLanguages.status).toBe(400);
    expect(noLanguages.body.error.message).toContain('at least one language');
    const badPin = await call(events.POST, { method: 'POST', token, body: { ...baseEvent, accessPin: '12' } });
    expect(badPin.body.error.message).toContain('PIN');
    const noConsent = await call(events.POST, { method: 'POST', token, body: { ...baseEvent, voiceMode: 'cloned', cloneVoiceId: 'abc123' } });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error.message).toContain('consent');
    const cloned = await call(events.POST, {
      method: 'POST',
      token,
      body: { ...baseEvent, voiceMode: 'cloned', cloneVoiceId: 'abc123', cloneConsentBy: 'Asha Rai (signed form)' },
    });
    expect(cloned.status).toBe(201);
    expect(cloned.body.event).toMatchObject({ voiceMode: 'cloned', cloneVoiceId: 'abc123', cloneConsentBy: 'Asha Rai (signed form)' });
    expect(cloned.body.event.cloneConsentAt).toBeTruthy();
  });

  it('edits settings partially and moves through live, paused and ended', async () => {
    const { token } = await registerUser();
    const e = (await call(events.POST, { method: 'POST', token, body: baseEvent })).body.event;
    const params = { id: e.id };
    const edited = await call(eventRoute.PATCH, { method: 'PATCH', token, params, body: { languages: ['fr', 'ar'], accessPin: '4321', speakingSpeed: 1.1 } });
    expect(edited.status).toBe(200);
    expect(edited.body.event).toMatchObject({ languages: ['ar', 'fr'], accessPin: '4321', title: baseEvent.title });
    expect(edited.body.event.speakingSpeed).toBeCloseTo(1.1);

    const live = await call(status.POST, { method: 'POST', token, params, body: { action: 'start' } });
    expect(live.body.event).toMatchObject({ status: 'live' });
    expect(live.body.event.startedAt).toBeTruthy();
    const changeSource = await call(eventRoute.PATCH, { method: 'PATCH', token, params, body: { sourceLanguage: 'hi' } });
    expect(changeSource.status).toBe(409);
    expect((await call(status.POST, { method: 'POST', token, params, body: { action: 'pause' } })).body.event.status).toBe('paused');
    expect((await call(status.POST, { method: 'POST', token, params, body: { action: 'end' } })).body.event.status).toBe('ended');
    expect((await call(status.POST, { method: 'POST', token, params, body: { action: 'start' } })).status).toBe(409);
    expect((await call(eventRoute.PATCH, { method: 'PATCH', token, params, body: { title: 'x' } })).status).toBe(409);
  });

  it('serves public info, a QR code and voice previews; deletes events', async () => {
    const { token } = await registerUser();
    const e = (await call(events.POST, { method: 'POST', token, body: { ...baseEvent, accessPin: '2468' } })).body.event;
    const pub = await call(publicEvent.GET, { params: { code: e.code.toLowerCase() } });
    expect(pub.body.event).toEqual({
      code: e.code,
      title: baseEvent.title,
      speakerName: baseEvent.speakerName,
      venue: baseEvent.venue,
      sourceLanguage: 'en',
      languages: ['en', 'hi', 'ne'],
      status: 'scheduled',
      requiresPin: true,
    });
    expect(JSON.stringify(pub.body)).not.toContain('2468');

    const svg = await call(qr.GET, { params: { code: e.code } });
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(svg.body).toContain('<svg');
    // Opened on localhost, the QR points phones at this machine's network address instead.
    const lan = lanAddress();
    expect(svg.headers.get('x-audience-url')).toBe(`http://${lan ?? 'localhost'}:3000/e/${e.code}`);

    const sample = await call(preview.POST, { method: 'POST', token, params: { id: e.id }, body: { language: 'hi' } });
    expect(sample.status).toBe(200);
    expect(sample.headers.get('x-voice')).toBe('natural');

    expect((await call(eventRoute.DELETE, { method: 'DELETE', token, params: { id: e.id } })).status).toBe(204);
    expect((await call(publicEvent.GET, { params: { code: e.code } })).status).toBe(404);
  });

  it('rejects malformed codes and unknown audio', async () => {
    expect((await call(publicEvent.GET, { params: { code: '../../etc' } })).status).toBe(404);
    expect((await call(audioRoute.GET, { params: { id: 'f'.repeat(32) } })).status).toBe(404);
  });

  it('lists languages with flags', async () => {
    const res = await call(languages.GET);
    expect(res.body.languages.find((l: { code: string }) => l.code === 'ne')).toMatchObject({ name: 'Nepali', flag: '🇳🇵' });
  });

  it('returns an empty transcript before anything was said', async () => {
    const { token } = await registerUser();
    const e = (await call(events.POST, { method: 'POST', token, body: baseEvent })).body.event;
    const res = await call(transcript.GET, { token, params: { id: e.id }, path: '/api/x?language=hi' });
    expect(res.body).toEqual({ language: 'hi', lines: [] });
    expect((await call(transcript.GET, { token, params: { id: e.id }, path: '/api/x?language=fr' })).status).toBe(400);
  });
});
