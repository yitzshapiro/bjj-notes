import { describe, expect, it, vi } from "vitest";

import type { CaptionSql } from "./caption-store";
import { searchCoachLibrary, type CoachSource } from "./coach-search";

function clip(videoId: string, snippet: string, startSeconds = 0, options: Partial<CoachSource> = {}): CoachSource {
  return {
    videoId, videoName: videoId, path: [videoId], snippet, startSeconds, endSeconds: startSeconds + 35,
    kind: "transcript", sectionId: null, ...options,
  };
}

async function search(query: string, rows: CoachSource[] = [], includeNotes = false, hints: string[] = []) {
  const sql = vi.fn<(parts: TemplateStringsArray, ...params: string[]) => Promise<CoachSource[]>>((parts) => {
    const statement = parts.join("?");
    const kind = statement.includes("video_caption_cues") ? "transcript" :
      statement.includes("timestamped_notes") ? "note" : "division";
    return Promise.resolve(rows.filter((row) => row.kind === kind));
  });
  const sources = await searchCoachLibrary(sql as unknown as CaptionSql, query, includeNotes, hints);
  const statements = sql.mock.calls.map(([strings, ...params]) => ({ query: strings.join("?"), params }));
  return { sources, statements };
}

describe("coach retrieval", () => {
  it("does not run a broad search for a question with no searchable subject", async () => {
    expect(await search("How do I get better?")).toEqual({ sources: [], statements: [] });
  });

  it("maps rolling vocabulary and transcribed Japanese names to bounded phrase searches", async () => {
    const { statements } = await search("How do I stop a knee-cut or a sumi gage?", [], false, ["knee slice", "RNC"]);
    const terms = JSON.parse(statements[0].params[0]) as string[];
    expect(terms).toHaveLength(3);
    expect(terms[0]).toContain('"knee slice"');
    expect(terms[1]).toContain('"sumi gaeshi"');
    expect(terms[1]).toContain('"butterfly sweep"');
    expect(terms[2]).toContain('"rear naked choke"');
    expect(statements[1].query).toContain("section_tags");
    expect(statements[0].query).toContain("search_vector @@");
    expect(statements[0].query).toContain("c.cue_index BETWEEN");
  });

  it("binds all user and model terms, excludes removed videos and never reads notes by default", async () => {
    const { statements } = await search("Guard'; DROP TABLE videos;--", [], false,
      ["armbar", "SLX", "triangle", "other", "knee cut", "half guard", "oversized"]);
    expect(statements).toHaveLength(2);
    for (const { query, params } of statements) {
      expect(query).toContain("deleted_at IS NULL");
      expect(query).toContain("item_type = 'video'");
      expect(query).not.toMatch(/timestamped_notes|running_notes|drop table|armbar/i);
      expect(params.join(" ")).not.toContain("oversized");
    }
    expect(JSON.parse(statements[0].params[0]).length).toBeLessThanOrEqual(4);
  });

  it("prefers the symptom in context, including a named move's synonym, and preserves precise clip boundaries", async () => {
    const introduction = clip("one", "Introducing the shoulder crunch.");
    const specific = clip("two", "With a shoulder crunching grip they can slip the elbow back inside.", 193.33);
    const { sources } = await search("They keep pulling their elbow out of my shoulder crunch", [introduction, specific]);
    expect(sources).toEqual([specific, introduction]);
  });

  it("downgrades gi-specific answers to no-gi questions", async () => {
    const lapel = clip("gi", "Use your lapel grip to defend a knee slice.");
    const noGi = clip("nogi", "Use a frame against the knee cut.");
    expect((await search("Defend the knee cut in no-gi", [lapel, noGi])).sources[0]).toEqual(noGi);
  });

  it("distinguishes guard retention from executing a pass with the same name", async () => {
    const passing = clip("a", "Knee cut technique", 0, { path: ["Passing the Guard"] });
    const retention = clip("b", "Knee slice technique", 0, { path: ["Guard Retention"] });
    expect((await search("How can I stop a knee cut?", [passing, retention])).sources[0]).toEqual(retention);
  });

  it("can surface a tagged division with no corresponding spoken clip", async () => {
    const division = clip("a", "Re-establishing frames · Octopus guard", 1.5,
      { kind: "division", sectionId: "section", endSeconds: null });
    const result = await search("How do I play octopus guard?", [division]);
    expect(result.statements[1].params[0]).toBe('"octopus guard"');
    expect(result.sources).toEqual([division]);
  });

  it("finds the bottom player's specific issue above a generic positional reference", async () => {
    const top = clip("a", "It is easy to flatten someone from top half guard.");
    const bottom = clip("b", "From half guard avoid lying flat on your back.");
    expect((await search("I keep getting flattened from bottom half", [top, bottom])).sources[0]).toEqual(bottom);
  });

  it("keeps a matching personal note with its clip only if requested, suppressing redundant divisions and windows", async () => {
    const transcript = clip("a", "Half guard underhook", 0, { sectionId: "section" });
    const division = clip("a", "Half guard underhook", 0, { kind: "division", sectionId: "section" });
    const note = clip("a", "Try this half guard underhook", 0, { kind: "note", endSeconds: null });
    const nearby = clip("a", "Halfguard under hook", 25);
    const rows = [transcript, note, division, nearby];
    expect((await search("bottom half underhook", rows)).sources).toEqual([transcript]);
    const result = await search("bottom half underhook", rows, true);
    expect(result.statements[2].query).toContain("running_notes");
    expect(result.sources).toEqual([transcript, note]);
  });

  it("limits evidence and leaves room for other videos on a common topic", async () => {
    const rows = Array.from({ length: 14 }, (_, i) => clip(i < 6 ? "a" : String(i), "Half guard", i * 70));
    const { sources } = await search("Half guard", rows);
    expect(sources).toHaveLength(8);
    expect(new Set(sources.map((s) => s.videoId)).size).toBe(8);
    const note = clip("a", "Half guard", 0, { kind: "note", endSeconds: null });
    const withNotes = (await search("Half guard", [...rows, note], true)).sources;
    expect(withNotes).toHaveLength(8);
    expect(withNotes).toContain(note);
  });
});
