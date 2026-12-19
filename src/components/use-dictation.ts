"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { dictationLimit, dictationSession, type Recognizer } from "@/lib/dictation";

export function useDictation(value: string, onChange: (value: string) => void, maxLength: number) {
  const active = useRef<ReturnType<typeof dictationSession> | null>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => active.current?.cancel(), []);

  const cancel = useCallback(() => {
    active.current?.cancel();
    active.current = null;
    setListening(false);
    setError("");
  }, []);

  function toggle() {
    if (active.current) {
      active.current.stop();
      return;
    }
    if (value.length >= maxLength) {
      setError(dictationLimit);
      return;
    }
    const browser = window as Window & {
      SpeechRecognition?: new () => Recognizer;
      webkitSpeechRecognition?: new () => Recognizer;
    };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech) {
      setError("Use your keyboard’s microphone to dictate on this device.");
      return;
    }
    setError("");
    try {
      const rec = new Speech();
      active.current = dictationSession(rec, value, onChange, maxLength, (message) => {
        active.current = null;
        setListening(false);
        setError(message);
      });
      setListening(true);
      rec.start();
    } catch {
      cancel();
      setError("Couldn’t start dictation. Check microphone access or use your keyboard’s microphone.");
    }
  }

  return { listening, toggle, cancel, error };
}
