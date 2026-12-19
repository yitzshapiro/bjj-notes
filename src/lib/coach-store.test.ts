import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { SqlTemplate } from "@neondatabase/serverless";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Exchange } from "./coach-chat";
import { appendExchange, deleteChat, listChats, readChat } from "./coach-store";
import { targetId } from "./training";

// Exercise the production SQL and parameter binding in PostgreSQL WASM.
// Never import the application's database client or use DATABASE_URL.
let db: PGlite;
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", undefined);
});
vi.mock("../db", () => ({
  async sql(strings: TemplateStringsArray, ...values: unknown[]) {
    const { query, params } = new SqlTemplate(strings, values).toParameterizedQuery();
    return (await db.query(query, params)).rows;
  },
}));

beforeAll(async () => {
  db = new PGlite();
  const migrations = new URL("../../drizzle/", import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((name) => /^000[0-7]_.*\.sql$/.test(name))
    .sort()) {
    await db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
}, 30_000);
beforeEach(async () => {
  await db.exec("TRUNCATE training_items CASCADE");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

const email = "student@example.invalid";
const other = "another@example.invalid";
const id = randomUUID();
function turn(question: string): Exchange {
  return {
    id: randomUUID(),
    question,
    provider: "key",
    notes: true,
    results: false,
    response: {
      sources: [
        {
          videoId: "video-01",
          videoName: "Open guard",
          path: ["Teacher", "Open guard"],
          sectionId: null,
          kind: "note",
          startSeconds: 123.45,
          endSeconds: null,
          snippet: "Example correction",
        },
      ],
      lesson: {
        topic: "Guard retention",
        points: [{ source: 1, detail: "Keep the **elbow** close." }],
        cue: "Elbow in",
        drill: "Start in open guard.\nReset after each pass.",
      },
    },
  };
}
const first = turn("What if they pull on my partner's sleeve? 🥋");
const second = turn("What about no-gi?");
const third = turn("How do I drill that?");

describe("coach conversations", () => {
  it("stores the normalized owner digest and round-trips the full discussion across devices", async () => {
    expect(await appendExchange("  STUDENT@Example.invalid ", id, null, first)).toBe("saved");
    expect(await appendExchange(email, id, first.id, second)).toBe("saved");
    const { rows } = await db.query("SELECT kind, data FROM training_items");
    expect(rows).toEqual([
      {
        kind: "coach_chat",
        data: { owner: createHash("sha256").update(email).digest("hex"), turns: [first, second] },
      },
    ]);
    expect(await readChat(email, id)).toEqual({ id, turns: [first, second] });
  });

  it("lists all summaries newest first, exposing only sidebar data and the current revision", async () => {
    await appendExchange(email, id, null, first);
    await db.exec(`
      INSERT INTO training_items(kind, data, updated_at)
      SELECT kind, data, '2020-01-01T00:00:00Z'::timestamptz + n * interval '1 day'
      FROM training_items CROSS JOIN generate_series(1, 125) n
    `);
    await appendExchange(email, id, first.id, second);
    const chats = await listChats(email);
    expect(chats).toHaveLength(126);
    expect(chats[0]).toEqual({
      id,
      title: first.question,
      turnCount: 2,
      lastTurnId: second.id,
      updatedAt: new Date(chats[0].updatedAt).toISOString(),
    });
    expect(chats.at(-1)?.updatedAt).toBe("2020-01-02T00:00:00.000Z");
    expect(chats.every((c, i) => !i || c.updatedAt <= chats[i - 1].updatedAt)).toBe(true);
    expect(JSON.stringify(chats)).not.toContain("Example correction");
  });

  it("replays identical earlier saves without reordering, but rejects changed payloads and parents", async () => {
    await appendExchange(email, id, null, first);
    await appendExchange(email, id, first.id, second);
    await appendExchange(email, id, second.id, third);
    await db.exec("UPDATE training_items SET updated_at = '2020-01-01T00:00:00Z'");
    const before = await listChats(email);
    expect(await appendExchange(email, id, null, first)).toBe("saved");
    expect(await appendExchange(email, id, first.id, second)).toBe("saved");
    expect(await appendExchange(email, id, second.id, third)).toBe("saved");
    expect(await appendExchange(email, id, null, { ...first, notes: false })).toBe("conflict");
    expect(await appendExchange(email, id, first.id, { ...second, response: { sources: [] } })).toBe(
      "conflict",
    );
    expect(await appendExchange(email, id, first.id, third)).toBe("conflict");
    expect(await appendExchange(email, id, third.id, first)).toBe("conflict");
    expect(await appendExchange(email, id, null, second)).toBe("conflict");
    expect(await listChats(email)).toEqual(before);
    expect(await readChat(email, id)).toEqual({ id, turns: [first, second, third] });
  });

  it("accepts one of two different replies to the same parent and preserves the winner", async () => {
    expect(await appendExchange(email, id, first.id, second)).toBe("missing");
    expect(await readChat(email, id)).toBeNull();
    await appendExchange(email, id, null, first);
    const results = await Promise.all([second, third].map((t) => appendExchange(email, id, first.id, t)));
    expect([...results].sort()).toEqual(["conflict", "saved"]);
    const winner = results[0] === "saved" ? second : third;
    expect(await readChat(email, id)).toEqual({ id, turns: [first, winner] });
  });

  it("rejects a stale delete and erases all chat data on a current delete, even with late retries", async () => {
    await appendExchange(email, id, null, first);
    await appendExchange(email, id, first.id, second);
    expect(await deleteChat(email, id, first.id)).toBe("conflict");
    expect(await readChat(email, id)).toEqual({ id, turns: [first, second] });
    expect(await deleteChat(email, id, second.id)).toBe("deleted");
    expect(await deleteChat(email, id, second.id)).toBe("missing");
    expect(await appendExchange(email, id, second.id, third)).toBe("missing");
    expect(await appendExchange(email, id, first.id, second)).toBe("missing");
    expect(await appendExchange(email, id, null, first)).toBe("conflict");
    expect(await readChat(email, id)).toBeNull();
    expect(await listChats(email)).toEqual([]);
    expect((await db.query("SELECT id, kind, data FROM training_items")).rows).toEqual([
      { id, kind: "coach_chat_deleted", data: {} },
    ]);
  });

  it("never exposes, appends to, replaces, or deletes another account's conversation", async () => {
    await appendExchange(email, id, null, first);
    expect(await listChats(other)).toEqual([]);
    expect(await readChat(other, id)).toBeNull();
    expect(await appendExchange(other, id, null, first)).toBe("conflict");
    expect(await appendExchange(other, id, first.id, second)).toBe("missing");
    expect(await deleteChat(other, id, first.id)).toBe("missing");
    expect(await readChat(email, id)).toEqual({ id, turns: [first] });
    await expect(appendExchange("  ", randomUUID(), null, second)).rejects.toThrow("signed-in account");
  });

  it("protects the target ID, other training records and unowned data", async () => {
    expect(await appendExchange(email, targetId.toUpperCase(), null, first)).toBe("conflict");
    expect(await listChats(email)).toEqual([]);
    const unowned = randomUUID();
    const owner = createHash("sha256").update(email).digest("hex");
    await db.query(
      `
      INSERT INTO training_items(id, kind, data) VALUES
        ($1, 'session', $2::jsonb), ($3, 'target', $2::jsonb), ($4, 'coach_chat', $5::jsonb)
    `,
      [id, JSON.stringify({ owner, turns: [first] }), targetId, unowned, JSON.stringify({ turns: [first] })],
    );
    const before = await db.query("SELECT * FROM training_items ORDER BY id");
    for (const reserved of [id, targetId, unowned]) {
      expect(await readChat(email, reserved)).toBeNull();
      expect(await appendExchange(email, reserved, null, first)).toBe("conflict");
      expect(await appendExchange(email, reserved, first.id, second)).toBe("missing");
      expect(await deleteChat(email, reserved, first.id)).toBe("missing");
    }
    expect(await listChats(email)).toEqual([]);
    expect((await db.query("SELECT * FROM training_items ORDER BY id")).rows).toEqual(before.rows);
  });
});
