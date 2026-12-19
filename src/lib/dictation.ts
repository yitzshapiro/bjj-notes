type SpeechResult = { 0: { transcript: string }; isFinal: boolean };

export type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: (event: { resultIndex: number; results: ArrayLike<SpeechResult> }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
};

/**
 * Each event describes the current recording, including earlier finals and replaceable
 * interim results. Some mobile engines also repeat a whole phrase in the next slot.
 * Only merge at complete result boundaries, never inside a phrase or the typed prefix.
 */
export function dictationText(prefix: string, results: ArrayLike<SpeechResult>, maxLength: number) {
  const phrases: { text: string; key: string }[] = [];
  for (let i = 0; i < results.length; i++) {
    const text = results[i][0].transcript.trim();
    if (!text) continue;
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    let suffix = "";
    let replace = phrases.length;
    for (let j = phrases.length - 1; j >= 0 && key; j--) {
      suffix = (phrases[j].key + " " + suffix).trim();
      if (suffix.length > key.length) break;
      if (key === suffix || key.startsWith(suffix + " ")) replace = j;
    }
    phrases.length = replace;
    phrases.push({ text, key });
  }
  const spoken = phrases.map((phrase) => phrase.text).join(" ");
  const space = prefix && spoken && !/\s$/.test(prefix) && !/^[.,!?;:]/.test(spoken) ? " " : "";
  return (prefix + space + spoken).slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "");
}

export const dictationLimit = "Text limit reached. Shorten the text to keep dictating.";

export function dictationSession(
  rec: Recognizer,
  prefix: string,
  onChange: (text: string) => void,
  maxLength: number,
  onEnd: (message: string) => void,
) {
  let active = true;
  let visible = prefix;
  let stopping: ReturnType<typeof setTimeout> | undefined;

  function close(abort: boolean) {
    active = false;
    clearTimeout(stopping);
    if (abort) {
      try {
        rec.abort();
      } catch {
        // Some engines throw when the microphone has already closed.
      }
    }
  }

  rec.lang = "en-US";
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = ({ results }) => {
    if (!active || !results.length) return;
    const next = dictationText(prefix, results, maxLength);
    if (next === visible) return;
    visible = next;
    onChange(next);
    if (next.length >= maxLength) {
      close(true);
      onEnd(dictationLimit);
    }
  };
  rec.onend = () => {
    if (!active) return;
    close(false);
    onEnd("");
  };
  rec.onerror = ({ error }) => {
    if (!active) return;
    close(true);
    if (error === "not-allowed" || error === "service-not-allowed") {
      onEnd("Allow microphone access or use your keyboard’s microphone.");
    } else if (error === "no-speech") {
      onEnd("No speech detected. Tap Dictate to try again.");
    } else {
      onEnd("Dictation stopped. Try again or use your keyboard’s microphone.");
    }
  };

  return {
    // Stop lets the engine finish the last phrase. Editing or sending calls cancel
    // instead so nothing can change the field after the user acts on its text.
    stop() {
      if (!active || stopping) return;
      stopping = setTimeout(() => {
        close(true);
        onEnd("");
      }, 1500);
      try {
        rec.stop();
      } catch {
        close(true);
        onEnd("");
      }
    },
    cancel() {
      if (active) close(true);
    },
  };
}
