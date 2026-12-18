import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db, sql } from "@/db";
import { trainingItems } from "@/db/schema";
import { apiError, AuthRequiredError, requireAuth } from "@/lib/auth-guard";
import { comparisonSchema, quizSchema } from "@/lib/film-room";
import { branchSchema } from "@/lib/game-map";
import { hitIds, sessionSchema, targetId, targetSchema } from "@/lib/training";
import { parseJson, ValidationError } from "@/lib/validation";

type Context = { params: Promise<{ kind: string }> };
const schemas = {
  session: sessionSchema,
  quiz: quizSchema,
  comparison: comparisonSchema,
  branch: branchSchema,
  target: targetSchema,
};
const headers = { "Cache-Control": "private, no-store" };

async function authorize(context: Context, request?: Request) {
  await requireAuth();
  if (request && !request.headers.get("content-type")?.startsWith("application/json")) {
    throw new ValidationError("Expected a JSON request.");
  }
  const { kind } = await context.params;
  if (!Object.hasOwn(schemas, kind)) throw new ValidationError("Unknown training record.");
  return kind as keyof typeof schemas;
}

function failure(e: unknown) {
  if (e instanceof ValidationError || e instanceof SyntaxError || e instanceof AuthRequiredError)
    return apiError(e);
  // Never log queries containing private journal text.
  return NextResponse.json(
    { error: "Training data unavailable. Check the database and training migration." },
    { status: 503 },
  );
}

export async function GET(_request: Request, context: Context) {
  try {
    const kind = await authorize(context);
    const items = await db
      .select()
      .from(trainingItems)
      .where(eq(trainingItems.kind, kind))
      .orderBy(desc(trainingItems.updatedAt));
    return NextResponse.json(items, { headers });
  } catch (e) {
    return failure(e);
  }
}

export async function PUT(request: Request, context: Context) {
  try {
    const kind = await authorize(context, request);
    const { id, data } = parseJson(z.strictObject({ id: z.uuid(), data: z.unknown() }), await request.json());
    if ((kind === "target") !== (id === targetId)) throw new ValidationError("Invalid training record ID.");
    if (kind === "session") {
      const session = parseJson(sessionSchema, data);
      const ids = hitIds(session);
      // One statement makes the journal and its linked hits atomic. A retry of
      // the same draft can never write a second event or replay an undone hit.
      const [saved] = await sql`
        WITH eligible AS (
          SELECT e.id FROM game_entries e JOIN drive_items d ON d.id = e.video_id
          WHERE d.deleted_at IS NULL AND e.id = ANY(${ids}::uuid[])
        ), inserted AS (
          INSERT INTO training_items (id, kind, data)
          SELECT ${id}, 'session', ${JSON.stringify(session)}::jsonb
          WHERE (SELECT count(*) FROM eligible) = ${ids.length}
          ON CONFLICT (id) DO NOTHING RETURNING *
        ), hits AS (
          INSERT INTO game_hits (entry_id, hit_at, context, training_item_id)
          SELECT e.id, ${session.trainedAt}::timestamptz, ${session.context}, inserted.id
          FROM eligible e CROSS JOIN inserted
        )
        SELECT id, data, updated_at AS "updatedAt" FROM inserted
        UNION ALL
        SELECT id, data, updated_at AS "updatedAt" FROM training_items
        WHERE id=${id} AND kind='session' AND data=${JSON.stringify(session)}::jsonb`;
      if (!saved)
        return NextResponse.json(
          {
            error:
              "This session changed or a technique is no longer in My Game. Refresh and check the links.",
          },
          { status: 409 },
        );
      return NextResponse.json(saved, { headers });
    }
    const parsed = parseJson(schemas[kind] as z.ZodType, data);
    const [saved] = await db
      .insert(trainingItems)
      .values({ kind, data: parsed, id })
      .onConflictDoUpdate({
        target: trainingItems.id,
        set: { data: parsed, updatedAt: new Date() },
        setWhere: eq(trainingItems.kind, kind),
      })
      .returning();
    if (!saved) throw new ValidationError("Record type mismatch.");
    return NextResponse.json(saved, { headers });
  } catch (e) {
    return failure(e);
  }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const kind = await authorize(context, request);
    const { id } = parseJson(z.strictObject({ id: z.uuid() }), await request.json());
    await db.delete(trainingItems).where(and(eq(trainingItems.kind, kind), eq(trainingItems.id, id)));
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    return failure(e);
  }
}
