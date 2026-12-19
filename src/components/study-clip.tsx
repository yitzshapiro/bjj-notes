"use client";

import { Play } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { request } from "@/lib/client-api";
import { formatDuration } from "@/lib/format";
import type { Target } from "@/lib/training";
import type { CoachResponse } from "@/lib/coach";
import { Clip } from "./film-room";
import s from "./training.module.css";

export function clipHref(clip: { videoId: string; startSeconds: number }) {
  return `/library/${encodeURIComponent(clip.videoId)}?t=${clip.startSeconds}`;
}

export function StudyClip({ clip }: { clip: Target["clips"][number] }) {
  const player = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className={s.preview}>
      {clip.detail && <p>{clip.detail}</p>}
      <button type="button" aria-expanded={open} className={s.play} onClick={() => setOpen(!open)}>
        <Play size={14} />
        <span>{formatDuration(clip.startSeconds)}</span>
        {clip.videoName}
      </button>
      {open && (
        <>
          <Clip
            playerRef={player}
            videoId={clip.videoId}
            start={clip.startSeconds}
            label={clip.videoName}
            stop={clip.endSeconds && clip.endSeconds > clip.startSeconds ? clip.endSeconds : undefined}
          />
          <Link className={s.link} href={clipHref(clip)}>
            Open in study player
          </Link>
        </>
      )}
    </div>
  );
}

/** The dashboard never consumes AI quota or includes private notes. */
export function RelatedClips({ topic }: { topic: string }) {
  const [matches, setMatches] = useState<CoachResponse["sources"]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request<CoachResponse>("/api/coach", {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({
        action: "lesson",
        provider: "library",
        question: topic,
        includeNotes: false,
        context: "",
      }),
    })
      .then((data) => {
        if (!controller.signal.aborted) setMatches(data.sources.slice(0, 2));
      })
      .catch(() => {
        /* The full search is still available. */
      });
    return () => controller.abort();
  }, [topic]);
  if (!matches.length) return null;
  return (
    <div className={s.stack}>
      <span className={s.caption}>Related clips · {topic}</span>
      {matches.map((clip, i) => (
        <StudyClip key={i} clip={clip} />
      ))}
    </div>
  );
}
