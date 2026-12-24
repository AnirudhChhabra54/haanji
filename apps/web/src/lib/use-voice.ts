'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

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

/** Speech to text. Indian English also transcribes Hinglish, in Latin letters. */
export function useDictation(onText: (text: string) => void) {
  const supported = useSupport(() => Boolean(findRecognition()));
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = useRef<Recognition | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const toggle = () => {
    if (active.current) return active.current.stop();
    const Recognition = findRecognition();
    if (!Recognition) return;
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = true;
    recognition.onresult = ({ results }) =>
      onText(Array.from(results, (r) => r[0]?.transcript ?? '').join(''));
    recognition.onerror = ({ error }) => {
      if (error === 'aborted') return;
      setProblem(
        error === 'not-allowed' || error === 'service-not-allowed'
          ? 'Allow the microphone in your browser to speak your order.'
          : error === 'no-speech'
            ? 'Nothing was heard. Tap the mic and try again.'
            : 'Voice input stopped working. You can type instead.',
      );
    };
    recognition.onend = () => {
      active.current = null;
      setListening(false);
    };
    setProblem(null);
    active.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      active.current = null;
      setProblem('Voice input could not start. You can type instead.');
    }
  };
  return { supported, listening, problem, toggle };
}

const plainText = (text: string) =>
  text.replace(/[*_`#]/g, '').replace(/₹\s?([\d,]+)/g, '$1 rupees').replace(/\bD\d{4}\b/g, '');

export function useReadAloud() {
  const supported = useSupport(() => 'speechSynthesis' in window);
  const [on, setOn] = useState(false);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const speak = useCallback(
    (text: string) => {
      if (!on || !supported || !text) return;
      const speech = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(plainText(text));
      const voices = speech.getVoices();
      utterance.lang = 'en-IN';
      utterance.voice = voices.find((v) => v.lang.replace('_', '-') === 'en-IN') ?? null;
      speech.cancel();
      speech.speak(utterance);
    },
    [on, supported],
  );
  const toggle = () => {
    if (on) window.speechSynthesis.cancel();
    setOn(!on);
  };
  return { supported, on, toggle, speak };
}
