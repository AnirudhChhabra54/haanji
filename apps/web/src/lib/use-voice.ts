'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from 'react';

// Web Speech API recognition is not in TypeScript's DOM library. Only what is used here.
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
  stop(): void;
}
type RecognitionClass = new () => Recognition;

const findRecognition = (): RecognitionClass | undefined => {
  const w = window as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const never = () => () => {};
/** False while rendering on the server and hydrating. */
const useSupport = (check: () => boolean) => useSyncExternalStore(never, check, () => false);

const MAX_RECORDING_MS = 20_000;
/** Safari and iOS record only MP4. */
const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

export const pickRecordingType = (isSupported: (type: string) => boolean): string | undefined =>
  RECORDING_TYPES.find(isSupported);

const canRecord = (): boolean =>
  typeof MediaRecorder !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia) &&
  pickRecordingType((type) => MediaRecorder.isTypeSupported(type)) !== undefined;

/** Adds speech after what is already typed. */
export function appendSpeech(draft: string, speech: string): string {
  const said = speech.trim();
  if (!said) return draft;
  return draft.trim() ? `${draft.trimEnd()} ${said}` : said;
}

const NOTHING_HEARD = 'Nothing was heard. Tap the mic and try again.';
const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow the microphone in your browser to speak your order.',
  'service-not-allowed': 'Allow the microphone in your browser to speak your order.',
  'audio-capture': 'No microphone was found. Connect one, or type your order.',
  network: "Your browser's speech service could not be reached. Check your connection, or type your order.",
  'language-not-supported': 'Your browser cannot recognise speech in this language. You can type instead.',
  'no-speech': NOTHING_HEARD,
};
/** Takes the error code of the Web Speech API. */
export const speechProblem = (code: string): string =>
  PROBLEMS[code] ?? 'Voice input stopped working. You can type instead.';

/** Takes the name of a `getUserMedia` error. */
export const microphoneProblem = (name: string): string =>
  speechProblem(
    name === 'NotAllowedError' || name === 'SecurityError'
      ? 'not-allowed'
      : name === 'NotFoundError' || name === 'NotReadableError'
        ? 'audio-capture'
        : name,
  );

/** One press of the mic. */
interface Session {
  /** Stop listening and use what was said. */
  finish(): void;
  /** Stop and drop it. */
  cancel(): void;
}

/**
 * Speech to text, added to the end of the draft. It records and sends the audio to this server when
 * that can transcribe (`server`), and otherwise uses the browser's own speech recognition.
 */
export function useDictation({
  server,
  draft,
  setDraft,
}: {
  server: boolean;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
}) {
  const hasRecognition = useSupport(() => Boolean(findRecognition()));
  const hasRecorder = useSupport(canRecord);
  const [serverFailed, setServerFailed] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'listening' | 'transcribing'>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const active = useRef<Session | null>(null);

  const cancel = useCallback(() => {
    const session = active.current;
    // Cleared first: whatever this session still reports is then ignored.
    active.current = null;
    session?.cancel();
    setPhase('idle');
  }, []);
  useEffect(() => cancel, [cancel]);

  const begin = (session: Session) => {
    active.current = session;
    setProblem(null);
    setPhase('listening');
    return {
      isCurrent: () => active.current === session,
      end: (message?: string) => {
        if (active.current !== session) return;
        active.current = null;
        setPhase('idle');
        if (message) setProblem(message);
      },
    };
  };

  const record = async () => {
    const stop = new AbortController();
    // Until the microphone opens, a second tap means "never mind".
    const session: Session = { finish: () => cancel(), cancel: () => stop.abort() };
    const { isCurrent, end } = begin(session);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      return end(microphoneProblem(error instanceof Error ? error.name : ''));
    }
    const closeMicrophone = () => stream.getTracks().forEach((track) => track.stop());
    if (!isCurrent()) return closeMicrophone();

    try {
      const mimeType = pickRecordingType((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];
      const finish = () => {
        if (recorder.state !== 'inactive') recorder.stop();
      };
      const timer = setTimeout(finish, MAX_RECORDING_MS);
      session.finish = finish;
      session.cancel = () => {
        stop.abort();
        finish();
      };
      recorder.ondataavailable = ({ data }) => void chunks.push(data);
      recorder.onstop = () => {
        clearTimeout(timer);
        closeMicrophone();
        if (!isCurrent()) return;
        session.finish = () => cancel();
        setPhase('transcribing');
        void upload(new Blob(chunks, { type: recorder.mimeType || mimeType }), stop.signal).then(
          ({ text, message, useBrowser }) => {
            if (!isCurrent()) return;
            if (useBrowser) setServerFailed(true);
            if (text) setDraft((current) => appendSpeech(current, text));
            end(message);
          },
        );
      };
      recorder.start();
    } catch {
      closeMicrophone();
      end(speechProblem('unknown'));
    }
  };

  const upload = async (
    audio: Blob,
    signal: AbortSignal,
  ): Promise<{ text?: string; message?: string; useBrowser?: boolean }> => {
    try {
      const response = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': audio.type },
        body: audio,
        signal,
      });
      const body = (await response.json().catch(() => null)) as {
        text?: string;
        error?: { message: string };
      } | null;
      if (response.ok) return body?.text ? { text: body.text } : { message: NOTHING_HEARD };
      // 4xx is about this recording or a limit. 5xx means that the service is down.
      if (response.status < 500 && body?.error) return { message: body.error.message };
    } catch {
      // The network failed: the same as a service that is down.
    }
    return hasRecognition
      ? { useBrowser: true, message: 'Switched to your browser’s voice input. Tap the mic and say it again.' }
      : { message: 'Voice input is not available right now. You can type instead.' };
  };

  /** Indian English also writes Hinglish in Latin letters. Not every browser has it. */
  const recognise = (base: string, lang = 'en-IN') => {
    const Recognition = findRecognition();
    if (!Recognition) return;
    const recognition = new Recognition();
    const { isCurrent, end } = begin({
      finish: () => recognition.stop(),
      cancel: () => recognition.abort(),
    });
    let failure: string | undefined;
    recognition.lang = lang;
    recognition.interimResults = true;
    recognition.onresult = ({ results }) => {
      if (!isCurrent()) return;
      setDraft(appendSpeech(base, Array.from(results, (r) => r[0]?.transcript ?? '').join('')));
    };
    recognition.onerror = ({ error }) => {
      if (error !== 'aborted') failure = error;
    };
    recognition.onend = () => {
      if (!isCurrent()) return;
      if (failure === 'language-not-supported' && lang !== navigator.language) {
        return recognise(base, navigator.language);
      }
      end(failure && speechProblem(failure));
    };
    try {
      recognition.start();
    } catch {
      end('Voice input could not start. You can type instead.');
    }
  };

  const viaServer = server && hasRecorder && !serverFailed;
  const toggle = () => {
    if (active.current) active.current.finish();
    else if (viaServer) void record();
    else recognise(draft);
  };
  return { supported: viaServer || hasRecognition, phase, problem, toggle, cancel };
}

const plainText = (text: string) =>
  text.replace(/[*_`#]/g, '').replace(/₹\s?([\d,]+)/g, '$1 rupees').replace(/\bD\d{4}\b/g, '');

/** Prefers an Indian English voice. Without one, the browser chooses by language. */
export const pickVoice = <V extends { lang: string; name: string }>(voices: readonly V[]): V | null =>
  voices.find((v) => v.lang.replace('_', '-').toLowerCase() === 'en-in') ??
  voices.find((v) => /^en/i.test(v.lang) && /india/i.test(v.name)) ??
  null;

export function useReadAloud() {
  const supported = useSupport(() => 'speechSynthesis' in window);
  const [on, setOn] = useState(false);
  /** The message being read, by id. */
  const [speaking, setSpeaking] = useState<string | null>(null);
  // Replies finish long after they were requested, so read the switch as it is then.
  const isOn = useRef(false);
  const voice = useRef<SpeechSynthesisVoice | null>(null);
  // Held here because Chrome can garbage-collect an utterance that is still speaking.
  const current = useRef<SpeechSynthesisUtterance | null>(null);

  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    const speech = window.speechSynthesis;
    // Chrome loads its voices later and then fires this event.
    const loadVoice = () => void (voice.current = pickVoice(speech.getVoices()));
    loadVoice();
    speech.addEventListener?.('voiceschanged', loadVoice);
    return () => {
      speech.removeEventListener?.('voiceschanged', loadVoice);
      speech.cancel();
    };
  }, []);

  const stop = useCallback(() => {
    current.current = null;
    setSpeaking(null);
    window.speechSynthesis?.cancel();
  }, []);

  const read = useCallback((id: string, text: string) => {
    if (!('speechSynthesis' in window) || !text) return;
    const utterance = new SpeechSynthesisUtterance(plainText(text));
    utterance.lang = 'en-IN';
    utterance.voice = voice.current;
    utterance.onend = utterance.onerror = () => {
      if (current.current === utterance) setSpeaking(null);
    };
    current.current = utterance;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setSpeaking(id);
  }, []);

  /** Reads a new reply, if reading aloud is on. */
  const announce = useCallback(
    (id: string, text: string) => {
      if (isOn.current) read(id, text);
    },
    [read],
  );

  const toggle = () => {
    isOn.current = !isOn.current;
    setOn(isOn.current);
    if (!isOn.current) return stop();
    // iOS allows speech later only if something was "spoken" during a tap.
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  };
  return { supported, on, speaking, toggle, announce, read, stop };
}
