import { createHash } from "node:crypto";
import type { ChatSummary, Conversation, Exchange } from "./coach-chat";
import { targetId } from "./training";

let database: Promise<typeof import("../db")> | undefined;
function getDatabase() {
  database ??= import("../db");
  return database;
}

function ownerKey(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) throw new Error("A signed-in account is required.");
  return createHash("sha256").update(normalized).digest("hex");
}

export async function listChats(email: string): Promise<ChatSummary[]> {
  const owner = ownerKey(email);
  const { sql } = await getDatabase();
  const rows = await sql`
    SELECT id, data #>> '{turns,0,question}' AS title, updated_at AS "updatedAt",
      jsonb_array_length(data->'turns') AS "turnCount", data #>> '{turns,-1,id}' AS "lastTurnId"
    FROM training_items
    WHERE kind = 'coach_chat' AND data->>'owner' = ${owner} AND id <> ${targetId}
    ORDER BY updated_at DESC, id DESC
  `;
  return rows.map(({ id, title, updatedAt, turnCount, lastTurnId }) => ({
    id,
    title,
    updatedAt: new Date(updatedAt).toISOString(),
    turnCount,
    lastTurnId,
  }));
}

export async function readChat(email: string, id: string): Promise<Conversation | null> {
  const owner = ownerKey(email);
  const { sql } = await getDatabase();
  const [chat] = await sql`
    SELECT id, data->'turns' AS turns FROM training_items
    WHERE id = ${id} AND kind = 'coach_chat' AND data->>'owner' = ${owner} AND id <> ${targetId}
  `;
  return chat ? { id: chat.id, turns: chat.turns } : null;
}

export async function appendExchange(
  email: string,
  id: string,
  previousTurnId: string | null,
  turn: Exchange,
): Promise<"saved" | "conflict" | "missing"> {
  const owner = ownerKey(email);
  const { sql } = await getDatabase();
  if (previousTurnId === null) {
    // The conflict clause also handles two concurrent initial saves. Only
    // an exact replay can succeed and it does not reorder the sidebar.
    const rows = await sql`
      INSERT INTO training_items AS chat (id, kind, data)
      SELECT ${id}::uuid, 'coach_chat', ${JSON.stringify({ owner, turns: [turn] })}::jsonb
      WHERE ${id}::uuid <> ${targetId}::uuid
      ON CONFLICT (id) DO UPDATE SET updated_at = chat.updated_at
      WHERE chat.kind = 'coach_chat' AND chat.data->>'owner' = excluded.data->>'owner'
        AND chat.data #> '{turns,0}' = excluded.data #> '{turns,0}'
      RETURNING id
    `;
    return rows.length ? "saved" : "conflict";
  }

  // Lock before checking the parent so concurrent devices cannot both win.
  // A retried turn can already be in the middle of a longer conversation.
  const [result] = await sql`
    WITH chat AS (
      SELECT id, data->'turns' AS turns FROM training_items
      WHERE id = ${id} AND kind = 'coach_chat' AND data->>'owner' = ${owner} AND id <> ${targetId}
      FOR UPDATE
    ), incoming AS (
      SELECT ${JSON.stringify(turn)}::jsonb AS payload, ${previousTurnId}::text AS parent
    ), existing AS (
      SELECT item.value = incoming.payload AND item.pos > 1
        AND chat.turns -> (item.pos::int - 2) ->> 'id' = incoming.parent AS replay
      FROM chat CROSS JOIN incoming
      CROSS JOIN LATERAL jsonb_array_elements(chat.turns) WITH ORDINALITY AS item(value, pos)
      WHERE item.value->>'id' = incoming.payload->>'id'
    ), saved AS (
      UPDATE training_items t
      SET data = jsonb_set(t.data, '{turns}', chat.turns || jsonb_build_array(incoming.payload)),
        updated_at = clock_timestamp()
      FROM chat CROSS JOIN incoming
      WHERE t.id = chat.id AND chat.turns -> -1 ->> 'id' = incoming.parent
        AND NOT EXISTS (SELECT 1 FROM existing)
      RETURNING t.id
    )
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM saved) OR EXISTS (SELECT 1 FROM existing WHERE replay) THEN 'saved'
      WHEN EXISTS (SELECT 1 FROM chat) THEN 'conflict'
      ELSE 'missing' END AS status
  `;
  return result.status;
}

export async function deleteChat(
  email: string,
  id: string,
  lastTurnId: string,
): Promise<"deleted" | "conflict" | "missing"> {
  const owner = ownerKey(email);
  const { sql } = await getDatabase();
  // Erase the entire payload, including the owner digest. Reserving only
  // the ID keeps a delayed retry of the first turn from recreating the chat.
  const [result] = await sql`
    WITH chat AS (
      SELECT id, data #>> '{turns,-1,id}' AS last_turn FROM training_items
      WHERE id = ${id} AND kind = 'coach_chat' AND data->>'owner' = ${owner} AND id <> ${targetId}
      FOR UPDATE
    ), removed AS (
      UPDATE training_items t SET kind = 'coach_chat_deleted', data = '{}'::jsonb, updated_at = clock_timestamp()
      FROM chat WHERE t.id = chat.id AND chat.last_turn = ${lastTurnId}
      RETURNING t.id
    )
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM removed) THEN 'deleted'
      WHEN EXISTS (SELECT 1 FROM chat) THEN 'conflict'
      ELSE 'missing' END AS status
  `;
  return result.status;
}
