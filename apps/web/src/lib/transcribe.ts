import { HttpError } from './http';

const URL_GROQ = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3-turbo';
/** Spelling hints. They also steer Hindi words towards Latin letters. */
const PROMPT =
  'Hinglish Indian food order: biryani, paneer, dosa, dal, roti, chai, under 300, no peanuts, haan ji';
const TIMEOUT_MS = 20_000;

export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;

/** Groq reads the format from the file name. */
const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
};

const groqKey = (): string | undefined => process.env.GROQ_API_KEY?.trim() || undefined;

/** Whether this server can transcribe. Without it, browsers use their own speech recognition. */
export const voiceAvailable = (): boolean => groqKey() !== undefined;

/** The key, or 503, which tells the browser to use its own speech recognition. */
export function requireGroqKey(): string {
  const key = groqKey();
  if (key) return key;
  throw new HttpError(503, 'TRANSCRIBE_UNAVAILABLE', 'Voice transcription is not set up on this server.');
}

/** `audio/webm;codecs=opus` is `audio/webm`. */
export function requireAudioType(header: string | null): string {
  const type = header?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (Object.hasOwn(EXTENSIONS, type)) return type;
  throw new HttpError(
    415,
    'UNSUPPORTED_AUDIO',
    `Send the recording as one of: ${Object.keys(EXTENSIONS).join(', ')}.`,
  );
}

/** Given silence, Whisper tends to repeat its prompt. */
const isPromptEcho = (text: string): boolean =>
  text.length > 20 && PROMPT.toLowerCase().includes(text.toLowerCase().replace(/[.\s]+$/, ''));

/** Speech to text. The audio is passed on and never stored; neither it nor the key is ever logged. */
export async function transcribe(
  audio: Buffer<ArrayBuffer>,
  type: string,
  key: string,
  signal: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.set('file', new Blob([audio], { type }), `speech.${EXTENSIONS[type]}`);
  form.set('model', MODEL);
  form.set('prompt', PROMPT);
  // Without it, Hindi comes back in Devanagari, which spending limits are not read from.
  form.set('language', 'en');
  form.set('response_format', 'json');
  form.set('temperature', '0');

  const failed = () =>
    new HttpError(502, 'TRANSCRIBE_FAILED', 'Your speech could not be transcribed right now.');
  let response: Response;
  try {
    response = await fetch(URL_GROQ, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch {
    throw failed();
  }
  if (response.status === 429) {
    const wait = Math.ceil(Number(response.headers.get('retry-after'))) || 10;
    throw new HttpError(
      429,
      'TRANSCRIBE_BUSY',
      `Voice is busy. Try again in ${wait} seconds, or type your order.`,
      { 'Retry-After': String(wait) },
    );
  }
  if (response.status === 400) {
    throw new HttpError(422, 'AUDIO_UNREADABLE', 'That recording could not be read. Please try again.');
  }
  if (!response.ok) {
    // The status only: provider messages can quote the key.
    console.error(`[haanji-web] transcription failed: HTTP ${response.status}`);
    throw failed();
  }
  const reply = (await response.json().catch(() => null)) as { text?: unknown } | null;
  if (typeof reply?.text !== 'string') throw failed();
  const text = reply.text.replace(/\s+/g, ' ').trim();
  return isPromptEcho(text) ? '' : text;
}
