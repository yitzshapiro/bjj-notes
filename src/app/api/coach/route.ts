import { NextResponse } from "next/server";
import { requireAuth, AuthRequiredError } from "@/lib/auth-guard";
import { coachRequest } from "@/lib/coach";
import { credentials, describeFailure, extractSession, teach } from "@/lib/coach-provider";
import { findCoachSources } from "@/lib/coach-search";

export const maxDuration = 90;
const headers = { "Cache-Control": "private, no-store" };
export async function POST(request: Request) {
  try {
    await requireAuth();
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      return new NextResponse(null, { status: 415 });
    const parsed = coachRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json({ error: "Check the text length and connection." }, { status: 400 });
    const input = parsed.data;
    if (input.action === "journal") {
      try {
        return NextResponse.json(
          await extractSession(await credentials(input.provider), input.notes, request.signal),
          { headers },
        );
      } catch (e) {
        return NextResponse.json({ error: describeFailure(e) }, { status: 502 });
      }
    }
    const sources = await findCoachSources(input.question, input.includeNotes);
    if (!sources.length || input.provider === "library") return NextResponse.json({ sources }, { headers });
    try {
      const lesson = await teach(
        await credentials(input.provider),
        input.question,
        input.context,
        sources,
        request.signal,
      );
      return NextResponse.json(
        {
          sources,
          lesson,
          notice: lesson
            ? undefined
            : "These clips may be relevant, but there wasn’t enough evidence for a lesson.",
        },
        { headers },
      );
    } catch (e) {
      return NextResponse.json({ sources, notice: describeFailure(e) }, { headers });
    }
  } catch (e) {
    const unauthorized = e instanceof AuthRequiredError;
    return NextResponse.json(
      {
        error: unauthorized
          ? "Sign in again."
          : "Library search is unavailable. Check the database and caption index.",
      },
      { status: unauthorized ? 401 : 503 },
    );
  }
}
