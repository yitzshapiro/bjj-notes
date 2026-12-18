import { describe, expect, it } from "vitest";

import type { GameEntry } from "./client-api";
import {
  branchPath, branchSchema, branchSearch, buildGameMap, clipFromDivision, MAX_BRANCH_CLIPS,
  MAX_BRANCH_LINKS, parentChoices, videoHost, journalResults, type Branch,
} from "./game-map";

const root = "9ceaae89-5b89-4847-ac5d-9d77bb332b30";
const left = "9ceaae89-5b89-4847-ac5d-9d77bb332b31";
const right = "9ceaae89-5b89-4847-ac5d-9d77bb332b32";
const leaf = "9ceaae89-5b89-4847-ac5d-9d77bb332b33";
const entry: GameEntry = {
  id: "f99f3de0-160a-4317-9796-52d2f8576968",
  label: "Two on one", videoId: "test_id-1", startSeconds: 3179, sectionId: null, note: null,
  video: { id: "test_id-1", name: "Connection.mp4", path: ["Root", "Instructor", "Open Guard", "Connection.mp4"] },
  practiceCount: 0, focused: false, starred: false, addedAt: "2026-01-01",
  hits: [{ id: "hit", context: "positional", hitAt: "2026-06-12", entryId: "entry", note: null }],
};

function item(id: string, parentId: string | null, changes: Partial<Branch> = {}) {
  const data: Branch = {
    parentId, reaction: "Bottom guard", response: "", entryId: null,
    links: [], note: "", correction: "", clips: [], ...changes,
  };
  return { id, data };
}

describe("game map", () => {
  it("allows a starting position with no entries, including a gap with coaching notes", () => {
    const position = item(root, null, { correction: "  Find a grip  ", note: "After a scramble" });
    const branch = branchSchema.parse(position.data);
    expect(branch.correction).toBe("Find a grip");
    const map = buildGameMap([position], []);
    expect(map.roots).toHaveLength(1);
    expect(map.gaps).toEqual(map.roots);
  });

  it("follows both reactions, shows only genuine gaps and prevents moving under a descendant", () => {
    const map = buildGameMap([
      item(leaf, left, { reaction: "They post & retreat?" }),
      item(right, root, { response: "Close guard" }),
      item(root, null, { entryId: entry.id }),
      item(left, root, { reaction: "They stand", response: "Sit up" }),
    ], [entry, { ...entry, id: "unmapped" }]);
    expect(map.roots[0].children.map(({ id }) => id)).toEqual([right, left]);
    expect(map.roots[0].status).toBe("landing");
    expect(map.gaps.map(({ id }) => id)).toEqual([leaf]);
    expect(map.unmapped.map(({ id }) => id)).toEqual(["unmapped"]);
    expect(parentChoices(map.nodes, left).map(({ id }) => id)).toEqual([right, root]);
    expect(parentChoices(map.nodes, root)).toHaveLength(0);
    const path = branchPath(map.nodes, map.nodes.get(leaf)!);
    expect(path.map(({ id }) => id)).toEqual([root, left, leaf]);
    const href = new URL(branchSearch(path), "https://example.com");
    expect(href.pathname).toBe("/train");
    expect(href.searchParams.get("ask")).toBe("Bottom guard → Two on one → They stand → They post & retreat?");
  });

  it("keeps the map navigable after a deleted parent, technique or circular update", () => {
    const orphan = item(leaf, right, { entryId: entry.id, note: "Keep this" });
    const map = buildGameMap([item(root, left), item(left, root), orphan, item("self", "self")], []);
    expect(map.roots).toHaveLength(3);
    expect(branchPath(map.nodes, map.nodes.get(root)!)).toHaveLength(2);
    expect(map.nodes.get(leaf)?.data).toMatchObject({ parentId: null, note: "Keep this" });
    expect(map.nodes.get(leaf)?.gap).toBe(true);
    expect(orphan.data.parentId).toBe(right);
  });

  it("counts only linked journal sessions with attempts against resistance", () => {
    const live = { trainedAt: "2026-06-12T09:00:00Z", notes: "", context: "live" as const };
    const hit = { topic: "Two on one", entryId: entry.id, outcome: "hit" as const };
    expect(journalResults(entry.id, [
      { ...live, observations: [hit, hit, { ...hit, outcome: "missed" }] },
      { ...live, observations: [{ ...hit, outcome: "missed" }] },
      { ...live, observations: [{ ...hit, outcome: "absent" }] },
      { ...live, observations: [{ ...hit, entryId: null }] },
      { ...live, observations: [hit], context: "drilling" },
    ])).toEqual({ tried: 2, worked: 1 });
  });

  it("keeps playable timestamps, source attribution and video links without copying hit data", () => {
    const clip = clipFromDivision(entry);
    const source = "https://video.example.com/watch?v=123&t=8";
    const branch = item(root, null, { clips: [clip], links: [source] });
    expect(branchSchema.parse(branch.data).clips).toEqual([{
      videoId: "test_id-1", name: "Connection.mp4", label: "Two on one",
      source: "Instructor · Open Guard", startSeconds: 3179,
    }]);
    expect(videoHost(source)).toBe("video.example.com");
  });

  it.each([
    "javascript:alert(1)", "data:text/plain,test", "http://video.example.com",
    "https://user:pass@video.example.com", "//video.example.com", "https:///bad",
    "https://video.example.com\\other", "https://x.\ny", "https://x.invalid:99999",
  ])("refuses unsafe or malformed video URLs (%s)", (link) => {
    expect(videoHost(link)).toBeNull();
    expect(branchSchema.safeParse(item(root, null, { links: [link] }).data).success).toBe(false);
  });

  it("rejects empty reactions, invalid ids, bad clip data and excessive attachments", () => {
    const valid = item(root, null).data;
    const clip = clipFromDivision(entry);
    for (const changes of [
      { reaction: "  " }, { entryId: "bad" }, { parentId: "wrong" }, { extra: true },
      { clips: [{ ...clip, startSeconds: -1 }] }, { clips: [{ ...clip, videoId: "../../test" }] },
      { clips: Array(MAX_BRANCH_CLIPS + 1).fill(clip) },
      { links: Array(MAX_BRANCH_LINKS + 1).fill("https://video.example.com") },
    ]) {
      expect(branchSchema.safeParse({ ...valid, ...changes }).success).toBe(false);
    }
  });
});
