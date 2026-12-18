import { describe, expect, it } from "vitest";
import {
  comparisonSchema, filmsFromLibrary, formatMark, gradeQuiz, nextIntervalDays,
  parseMark, pauseAtDecision, quizSchema, starterQuizzes,
} from "./film-room";

const match = { id: "match", name: "25 Buchecha Match.mp4", folder: "Gordon Ryan / 08 Buchecha" };
const continuation = { ...match, id: "part2", name: "29 Buchecha Match Cont.mp4" };
const retention = {
  id: "lesson", name: "Volume 7 - Toreando Guard Pass Retention, Knee Slice Pass Retention.mp4",
  folder: "John Danaher / Guard Retention",
};
const [quiz] = starterQuizzes([match], []);
const now = Date.parse("2026-11-02T01:13:00Z");

describe("clip selection", () => {
  it("uses the video id and full folder trail without including the root or other Drive metadata", () => {
    const films = filmsFromLibrary({
      id: "library", name: "Instructionals", kind: "folder", parentId: null,
      children: [{
        id: "instructor", name: "Gordon Ryan", kind: "folder", parentId: "library",
        children: [{
          id: "matches", name: "08 Buchecha", kind: "folder", parentId: "instructor",
          children: [{ ...match, kind: "video", children: [], parentId: "matches", progress: 0.2 }],
        }],
      }],
    });
    expect(films).toEqual([match]);
  });

  it("only suggests decisions for unambiguous, present and long-enough sources", () => {
    expect(starterQuizzes([], [])).toHaveLength(0);
    expect(starterQuizzes([match, { ...match, id: "other" }], [])).toHaveLength(0);
    expect(starterQuizzes([{ ...match, durationSeconds: 232 }], [])).toHaveLength(0);
    expect(starterQuizzes([{ ...continuation, durationSeconds: 470 }], [])).toHaveLength(1);
    const starters = starterQuizzes([match, continuation, retention], []);
    expect(starters.map((card) => [card.videoId, card.pauseSeconds])).toEqual([
      ["match", 238], ["part2", 467], ["lesson", 2192], ["part2", 844],
    ]);
    starters.forEach((card) => expect(quizSchema.parse(card)).toEqual(card));
  });

  it("uses the saved version after grading but keeps other decisions in the same video", () => {
    const [first] = starterQuizzes([continuation], []);
    const saved = gradeQuiz(first, true, now);
    expect(starterQuizzes([continuation], [saved]).map((card) => card.starter)).toEqual(["lead"]);
  });
});

describe("spaced review", () => {
  it("stops at the decision, catches a scrub past it and allows playback after reveal", () => {
    let paused = false;
    const video = { currentTime: 237, pause() { paused = true; } };
    pauseAtDecision(video, 238);
    expect(paused).toBe(false);
    video.currentTime = 238;
    pauseAtDecision(video, 238);
    expect(paused).toBe(true);
    video.currentTime = 285;
    pauseAtDecision(video, 238);
    expect(video.currentTime).toBe(238);
    paused = false;
    video.currentTime = 285;
    pauseAtDecision(video);
    expect([paused, video.currentTime]).toEqual([false, 285]);
  });

  it("spaces successful recalls farther apart and caps the interval at 60 days", () => {
    let next = quiz;
    for (const days of [1, 3, 7, 14, 30, 60, 60]) {
      expect(nextIntervalDays(next)).toBe(days);
      next = gradeQuiz(next, true, now);
      expect(Date.parse(next.dueAt!)).toBe(now + days * 86_400_000);
      expect(quizSchema.safeParse(next).success).toBe(true);
    }
  });

  it("schedules a miss ten minutes out and resets the next success to one day", () => {
    const missed = gradeQuiz({ ...quiz, step: 5 }, false, now);
    expect(missed.dueAt).toBe("2026-11-02T01:23:00.000Z");
    expect(nextIntervalDays(missed)).toBe(1);
  });
});

describe("bookmarks", () => {
  it("accepts decimal seconds and video time notation and rounds safely at a minute boundary", () => {
    expect(parseMark("212.5")).toBe(212.5);
    expect(parseMark("01:27:36.4")).toBe(5256.4);
    expect(parseMark("75:30")).toBe(4530);
    expect(parseMark("0:00")).toBe(0);
    expect(formatMark(59.98)).toBe("1:00");
    expect(formatMark(5256.42)).toBe("1:27:36.4");
  });

  it("rejects invalid clock fields, implausible values, and empty or reversed clips", () => {
    for (const value of ["", "1:", "0:60", "1:99:05", "1:2:3:4", "-1", "999999", "1e3"]) {
      expect(parseMark(value)).toBeNull();
    }
    for (const patch of [{ startSeconds: 238 }, { pauseSeconds: 212 }, { answer: " " }, { dueAt: "later" }]) {
      expect(quizSchema.safeParse({ ...quiz, ...patch }).success).toBe(false);
    }
  });

  it("stores a reference or local marker, never a file path or playback URL", () => {
    const pair = {
      instructionId: "demo", instructionAt: 24, rollId: null, rollAt: 3.8, name: "Sunday", feedback: "",
    };
    expect(comparisonSchema.parse(pair)).toEqual(pair);
    expect(comparisonSchema.safeParse({ ...pair, rollId: "drive_id-2" }).success).toBe(true);
    for (const patch of [{ rollId: "file:///local" }, { instructionId: "/api/video" }, { file: "local.mp4" }]) {
      expect(comparisonSchema.safeParse({ ...pair, ...patch }).success).toBe(false);
    }
  });
});
