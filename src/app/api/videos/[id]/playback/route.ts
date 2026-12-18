import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { videoCaptions } from "@/db/schema";
import { apiError, requireAuth } from "@/lib/auth-guard";
import { assertActiveVideo } from "@/lib/drive";
import { createPlaybackToken } from "@/lib/playback-token";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAuth();
    const { id } = await context.params;
    const video = await assertActiveVideo(id);
    const version = String(video.driveModifiedAt?.getTime() ?? video.updatedAt.getTime());
    const token = createPlaybackToken({ videoId: id, sizeBytes: video.sizeBytes, version });
    const src = `/api/videos/${encodeURIComponent(id)}/stream?${new URLSearchParams({ token, v: version })}`;
    const captions = await db
      .select({ id: videoCaptions.videoId })
      .from(videoCaptions)
      .where(eq(videoCaptions.videoId, id))
      .limit(1);
    return NextResponse.json(
      { src, hasCaptions: captions.length > 0 },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
