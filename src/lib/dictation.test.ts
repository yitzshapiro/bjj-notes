import { afterEach, describe, expect, it, vi } from "vitest";
import { dictationLimit, dictationSession, dictationText, type Recognizer } from "./dictation";

const final = (transcript: string) => ({ 0: { transcript }, isFinal: true });
const interim = (transcript: string) => ({ 0: { transcript }, isFinal: false });

function recording(prefix = "", limit = 6000) {
  const change = vi.fn();
  const end = vi.fn();
  const rec: Recognizer = {
    lang: "",
    continuous: false,
    interimResults: false,
    start: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    onresult: vi.fn(),
    onend: vi.fn(),
    onerror: vi.fn(),
  };
  const session = dictationSession(rec, prefix, change, limit, end);
  return { rec, change, end, session };
}

afterEach(() => vi.useRealTimers());

describe("speech transcripts", () => {
  it("uses the initial note as a stable prefix across interim, final and replayed events", () => {
    const { rec, change } = recording("Round 1\n");
    expect(rec.interimResults).toBe(true);
    rec.onresult({ resultIndex: 0, results: [interim("I got sweet")] });
    rec.onresult({ resultIndex: 0, results: [interim("I got swept")] });
    rec.onresult({ resultIndex: 0, results: [final("I got swept")] });
    rec.onresult({ resultIndex: 1, results: [final("I got swept"), interim("from half")] });
    rec.onresult({ resultIndex: 1, results: [final("I got swept"), final("from half guard")] });
    rec.onresult({ resultIndex: 0, results: [final("I got swept"), final("from half guard")] });
    expect(change.mock.calls.map(([value]) => value)).toEqual([
      "Round 1\nI got sweet",
      "Round 1\nI got swept",
      "Round 1\nI got swept from half",
      "Round 1\nI got swept from half guard",
    ]);
  });

  it("merges duplicate mobile finals and growing cumulative alternatives across multiple slots", () => {
    const results = [
      final("We drilled"),
      final("two on one"),
      final("two on one"),
      final("Two-on-one grips."),
      interim("We drilled two on one grips then rolled"),
    ];
    expect(dictationText("Earlier.", results, 800)).toBe("Earlier. We drilled two on one grips then rolled");
    expect(dictationText("", [final("I"), final("I got"), final("I got passed")], 800)).toBe("I got passed");
  });

  it("preserves intentional repetition inside phrases, separate ideas and previous recordings", () => {
    const repeated = [final("Frame, frame, frame."), final("I tried"), final("again"), final("I tried")];
    expect(dictationText("Frame, frame, frame.", repeated, 800)).toBe(
      "Frame, frame, frame. Frame, frame, frame. I tried again I tried",
    );
    expect(dictationText("", [final("Push hard"), final("hard enough to move")], 800)).toBe(
      "Push hard hard enough to move",
    );
  });

  it("stops at the field limit and never splits a surrogate pair", () => {
    const { rec, change, end } = recording("Note", 10);
    rec.onresult({ resultIndex: 0, results: [interim("guard retention")] });
    rec.onresult({ resultIndex: 0, results: [final("other text")] });
    expect(change.mock.calls).toEqual([["Note guard"]]);
    expect(end).toHaveBeenCalledWith(dictationLimit);
    expect(rec.abort).toHaveBeenCalledOnce();
    expect(dictationText("", [final("test🥋")], 5)).toBe("test");
  });
});

describe("dictation lifecycle", () => {
  it("accepts the last correction after Stop and ignores anything after end", () => {
    const { session, rec, change, end } = recording();
    rec.onresult({ resultIndex: 0, results: [interim("card")] });
    session.stop();
    expect(rec.stop).toHaveBeenCalledOnce();
    rec.onresult({ resultIndex: 0, results: [final("guard")] });
    rec.onend();
    rec.onresult({ resultIndex: 0, results: [final("stale")] });
    expect(change.mock.calls).toEqual([["card"], ["guard"]]);
    expect(end.mock.calls).toEqual([[""]]);
  });

  it("cancels immediately on edit, send or unmount, even during a pending stop", () => {
    vi.useFakeTimers();
    const { session, rec, change, end } = recording("Question");
    rec.onresult({ resultIndex: 0, results: [interim("about grips")] });
    session.stop();
    session.cancel();
    session.cancel();
    rec.onerror({ error: "aborted" });
    rec.onend();
    rec.onresult({ resultIndex: 0, results: [final("overwrite")] });
    vi.runAllTimers();
    expect(rec.abort).toHaveBeenCalledOnce();
    expect(change.mock.calls).toEqual([["Question about grips"]]);
    expect(end).not.toHaveBeenCalled();
  });

  it("releases a stalled mobile recognizer when stopping", () => {
    vi.useFakeTimers();
    const { session, rec, end } = recording();
    session.stop();
    vi.runAllTimers();
    rec.onend();
    expect(rec.abort).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
  });

  it("offers keyboard dictation when microphone access is denied", () => {
    const { rec, end } = recording();
    rec.onerror({ error: "not-allowed" });
    rec.onend();
    expect(end.mock.calls).toEqual([[expect.stringMatching(/keyboard/i)]]);
  });
});
