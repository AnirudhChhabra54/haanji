import { getCommerce } from '@/lib/commerce';
import { HttpError, limitShared, readBytes, userRoute } from '@/lib/http';
import { clientIp } from '@/lib/rate-limit';
import { MAX_AUDIO_BYTES, requireAudioType, requireGroqKey, transcribe } from '@/lib/transcribe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** The raw recording as the body, with its type in `Content-Type`. Answers `{ text }`. */
export const POST = userRoute(async (user, request) => {
  const key = requireGroqKey();
  const type = requireAudioType(request.headers.get('content-type'));
  const commerce = await getCommerce();
  await limitShared(commerce, `voice:user:${user.id}`, 15);
  await limitShared(commerce, `voice:ip:${clientIp(request)}`, 30);
  const audio = await readBytes(request, MAX_AUDIO_BYTES);
  if (audio.length === 0) throw new HttpError(400, 'VALIDATION_ERROR', 'The recording is empty.');
  return Response.json({ text: await transcribe(audio, type, key, request.signal) });
});
