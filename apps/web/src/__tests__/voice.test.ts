import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as chat from '@/app/api/chat/route';
import * as transcribe from '@/app/api/transcribe/route';
import { SESSION_COOKIE } from '@/lib/session';
import {
  appendSpeech,
  microphoneProblem,
  pickRecordingType,
  pickVoice,
  speechProblem,
} from '@/lib/use-voice';
import { Browser, useMemoryCommerce } from './helpers';

const KEY = 'gsk_top_secret';
const groq = vi.fn<typeof fetch>();
let browser: Browser;
let signIn: () => Promise<Browser>;
beforeAll(async () => {
  const commerce = await useMemoryCommerce();
  signIn = async () => {
    const { sessionToken } = await commerce.auth.signup({
      email: `${crypto.randomUUID()}@example.com`,
      password: 'correct horse',
    });
    const signedIn = new Browser();
    signedIn.cookies.set(SESSION_COOKIE, sessionToken);
    return signedIn;
  };
});
beforeEach(async () => {
  browser = await signIn();
  vi.stubEnv('GROQ_API_KEY', KEY);
  vi.stubGlobal('fetch', groq);
  groq.mockReset().mockImplementation(async () => Response.json({ text: '  biryani,\n under 300 ' }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const speak = (options: { body?: string; type?: string; headers?: Record<string, string>; from?: Browser } = {}) =>
  (options.from ?? browser).call(transcribe.POST, {
    body: options.body ?? 'sound',
    headers: {
      'content-type': options.type ?? 'audio/webm;codecs=opus',
      'x-forwarded-for': crypto.randomUUID(),
      ...options.headers,
    },
  });
const outcome = async (reply: ReturnType<typeof speak>) => {
  const { status, body } = await reply;
  return [status, body.error?.code];
};

describe('POST /api/transcribe', () => {
  it('sends the recording to Whisper and returns clean text', async () => {
    const { status, body } = await speak();
    expect([status, body]).toEqual([200, { text: 'biryani, under 300' }]);

    const [url, init] = groq.mock.calls[0]!;
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(init!.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    const form = init!.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('prompt')).toContain('Hinglish');
    const file = form.get('file') as File;
    expect([file.name, file.type, await file.text()]).toEqual(['speech.webm', 'audio/webm', 'sound']);
  });

  it.each([
    ['audio/mp4', 'speech.mp4'],
    ['audio/ogg; codecs=opus', 'speech.ogg'],
    ['audio/wav', 'speech.wav'],
    ['audio/mpeg', 'speech.mp3'],
  ])('accepts %s', async (type, name) => {
    expect((await speak({ type })).status).toBe(200);
    expect(((groq.mock.calls[0]![1]!.body as FormData).get('file') as File).name).toBe(name);
  });

  it('refuses strangers, other sites, other types, and empty or large files, before calling Groq', async () => {
    expect(await outcome(speak({ from: new Browser() }))).toEqual([401, 'NOT_SIGNED_IN']);
    expect(await outcome(speak({ headers: { origin: 'https://evil.example' } }))).toEqual([403, 'CROSS_SITE_REQUEST']);
    for (const type of ['text/html', 'video/webm', 'constructor', '']) {
      expect(await outcome(speak({ type }))).toEqual([415, 'UNSUPPORTED_AUDIO']);
    }
    expect(await outcome(speak({ body: '' }))).toEqual([400, 'VALIDATION_ERROR']);
    const large = 2 * 1024 * 1024 + 1;
    expect(await outcome(speak({ body: 'x'.repeat(large) }))).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(await outcome(speak({ headers: { 'content-length': String(large) } }))).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(groq).not.toHaveBeenCalled();
    expect((await speak({ body: 'x'.repeat(large - 1) })).status).toBe(200);
  });

  it('answers 503 without a key, so that the browser uses its own recognition', async () => {
    vi.stubEnv('GROQ_API_KEY', ' ');
    expect(await outcome(speak())).toEqual([503, 'TRANSCRIBE_UNAVAILABLE']);
    expect(groq).not.toHaveBeenCalled();
  });

  it('passes on a 429 as retryable', async () => {
    groq.mockResolvedValue(new Response('{}', { status: 429, headers: { 'retry-after': '6.2' } }));
    const { status, body, response } = await speak();
    expect([status, body.error.code, response.headers.get('retry-after')]).toEqual([429, 'TRANSCRIBE_BUSY', '7']);
    expect(body.error.message).toContain('Try again in 7 seconds');
  });

  it('hides why Groq failed from the user, and the key from the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    groq.mockResolvedValueOnce(new Response(`Invalid API key ${KEY}`, { status: 401 }));
    groq.mockRejectedValueOnce(new Error(`connect failed ${KEY}`));
    groq.mockResolvedValueOnce(new Response('not json'));
    for (let i = 0; i < 3; i++) {
      const { status, body } = await speak();
      expect([status, body.error.code]).toEqual([502, 'TRANSCRIBE_FAILED']);
      expect(JSON.stringify(body)).not.toContain(KEY);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain(KEY);
    groq.mockResolvedValueOnce(new Response('{}', { status: 400 }));
    expect(await outcome(speak())).toEqual([422, 'AUDIO_UNREADABLE']);
  });

  it('treats its own prompt, which Whisper repeats for silence, as nothing said', async () => {
    groq.mockResolvedValue(Response.json({ text: 'Hinglish Indian food order: biryani, paneer, dosa.' }));
    expect((await speak()).body).toEqual({ text: '' });
  });

  it('allows 15 recordings a minute for one user', async () => {
    for (let i = 0; i < 15; i++) expect((await speak()).status).toBe(200);
    expect(await outcome(speak())).toEqual([429, 'RATE_LIMITED']);
  });
});

it('GET /api/chat says whether voice is available, without the key', async () => {
  const { body } = await browser.call(chat.GET);
  expect(body.voiceAvailable).toBe(true);
  expect(JSON.stringify(body)).not.toContain(KEY);
  vi.stubEnv('GROQ_API_KEY', '');
  expect((await browser.call(chat.GET)).body.voiceAvailable).toBe(false);
});

describe('voice helpers', () => {
  it('adds speech to the draft and never replaces it', () => {
    expect(appendSpeech('', ' dosa ')).toBe('dosa');
    expect(appendSpeech('Two plates of ', 'dosa')).toBe('Two plates of dosa');
    expect(appendSpeech('Two plates', '  ')).toBe('Two plates');
  });

  it('records WebM where it can, and MP4 on Safari', () => {
    expect(pickRecordingType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickRecordingType((type) => type === 'audio/mp4')).toBe('audio/mp4');
    expect(pickRecordingType(() => false)).toBeUndefined();
  });

  it('explains each problem differently', () => {
    const codes = ['not-allowed', 'audio-capture', 'network', 'language-not-supported', 'no-speech', 'other'];
    expect(new Set(codes.map(speechProblem)).size).toBe(codes.length);
    expect(microphoneProblem('NotAllowedError')).toBe(speechProblem('not-allowed'));
    expect(microphoneProblem('NotFoundError')).toBe(speechProblem('audio-capture'));
  });

  it('prefers an Indian English voice', () => {
    const [us, hindi, named, indian] = [
      { lang: 'en-US', name: 'Samantha' },
      { lang: 'hi-IN', name: 'Lekha' },
      { lang: 'en-GB', name: 'English India' },
      { lang: 'en_IN', name: 'Rishi' },
    ];
    expect(pickVoice([us!, hindi!, named!, indian!])).toBe(indian);
    expect(pickVoice([us!, hindi!, named!])).toBe(named);
    expect(pickVoice([us!, hindi!])).toBeNull();
  });
});
