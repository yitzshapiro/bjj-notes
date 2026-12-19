"use client";

import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Film,
  LoaderCircle,
  Pin,
  Play,
  RotateCcw,
  Target,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { api, thumbnailUrl } from "@/lib/client-api";
import type { CoachSource } from "@/lib/coach-search";
import { formatDuration } from "@/lib/format";
import { Clip } from "./film-room";
import s from "./coach-sources.module.css";

type SourceProps = {
  sources: CoachSource[];
  cited: number[];
  active: number | null;
  onSelect: (source: number | null) => void;
  onPin?: (source: number) => Promise<void>;
};

const kind = { transcript: "Transcript", note: "Your note", division: "Division" };

function titleFor(clip: CoachSource) {
  const title = clip.videoName.replace(/(?:\.(?:mp4|mkv|mov|avi|m4v|webm))+$/i, "");
  // A number alone is common in multi-volume instructionals.
  const volume = title.match(/^(?:vol(?:ume)?\.?\s*)?(\d+)$/i);
  const series = clip.path.at(-2);
  if (volume && series) return `${series} · Vol. ${volume[1]}`;
  const instructor = clip.path.length > 2 ? clip.path[1] : "";
  const name =
    instructor && title.startsWith(instructor + " ")
      ? title.slice(instructor.length).replace(/^\s*[-–]?\s*/, "")
      : title;
  return name || clip.videoName;
}

function motion(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

function Preview({ videoId }: { videoId: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={s.preview} aria-hidden="true">
      {failed ? (
        <Film size={19} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- Keep this authenticated Drive thumbnail on the user's origin.
        <img
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          referrerPolicy="no-referrer"
          src={thumbnailUrl(videoId)}
          alt=""
          onError={() => setFailed(true)}
        />
      )}
      <span>
        <Play size={11} fill="currentColor" />
      </span>
    </span>
  );
}

function Excerpt({ clip }: { clip: CoachSource }) {
  const [full, setFull] = useState(false);
  const id = useId();
  const text = clip.snippet.trim();
  const shortened = text.length > 205;
  const preview = text.slice(0, 200).replace(/\s+\S*$/, "");
  if (!text) return null;
  return (
    <div className={s.excerpt}>
      <span className={s.category}>{kind[clip.kind]}</span>
      <p id={id}>{shortened && !full ? preview + "…" : text}</p>
      {shortened && (
        <button
          type="button"
          className={s.disclosure}
          aria-controls={id}
          aria-expanded={full}
          onClick={() => setFull(!full)}
        >
          {full ? "Show less" : "Read full excerpt"}
        </button>
      )}
    </div>
  );
}

/** Source numbers are the original, one-based indexes in this particular reply.
 * Reordering the previews must not change the targets of the inline citations. */
export function CoachSources({ sources, cited, active, onSelect, onPin }: SourceProps) {
  const viewId = useId();
  const railId = useId();
  const rail = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const playRequest = useRef<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [arrows, setArrows] = useState({ left: false, right: false });
  const [pending, setPending] = useState<{ source: number; action: "focus" | "pin" } | null>(null);
  const [focused, setFocused] = useState<string[]>([]);
  const [pinned, setPinned] = useState<number | null>(null);
  const [error, setError] = useState<{ source: number; message: string } | null>(null);
  const all = sources.map((_, index) => index + 1);
  const referenced = [...new Set(cited)].filter((n) => all.includes(n));
  const primary = referenced.length ? referenced : all.slice(0, 3);
  const extra = all.filter((n) => !primary.includes(n));
  const selectedExtra = active !== null && extra.includes(active);
  const more = extra.length - (selectedExtra ? 1 : 0);
  const shown = expanded ? [...primary, ...extra] : selectedExtra ? [...primary, active] : primary;
  const clip = active === null ? undefined : sources[active - 1];
  const id = clip?.sectionId;
  const stop = clip && clip.endSeconds && clip.endSeconds > clip.startSeconds ? clip.endSeconds : undefined;

  useEffect(() => {
    const track = rail.current;
    if (!track) return;
    const measure = () => {
      const left = track.scrollLeft > 1;
      const right = track.scrollWidth - track.clientWidth - track.scrollLeft > 1;
      setArrows((before) => (before.left === left && before.right === right ? before : { left, right }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    track.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      track.removeEventListener("scroll", measure);
    };
  }, [shown.length]);

  useEffect(() => {
    if (playRequest.current !== active) playRequest.current = null;
    if (active === null) return;
    const selected = rail.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]');
    const track = rail.current;
    if (track && selected) {
      const item = selected.getBoundingClientRect();
      const viewport = track.getBoundingClientRect();
      if (item.left < viewport.left || item.right > viewport.right) {
        track.scrollBy({ left: item.left - viewport.left, behavior: motion() });
      }
    }
    const panel = detail.current;
    if (panel) {
      const scrollArea = panel.closest("[data-chat-scroll]");
      const oversized = panel.offsetHeight > (scrollArea?.clientHeight ?? window.innerHeight) - 32;
      panel.scrollIntoView({ block: oversized ? "start" : "nearest", inline: "nearest", behavior: motion() });
    }
  }, [active]);

  function step(direction: number) {
    const track = rail.current;
    if (!track || track.children.length < 2) return;
    const width =
      track.children[1].getBoundingClientRect().left - track.children[0].getBoundingClientRect().left;
    track.scrollBy({ left: direction * width, behavior: motion() });
  }

  function toggleMatches() {
    setExpanded(!expanded);
    // Show the first new match immediately, including when the rail was full.
    requestAnimationFrame(() => {
      const track = rail.current;
      const target = expanded
        ? (track?.querySelector('[aria-expanded="true"]') ?? track?.firstElementChild)
        : track?.children[primary.length];
      if (track && target) {
        track.scrollBy({
          left: target.getBoundingClientRect().left - track.getBoundingClientRect().left,
          behavior: motion(),
        });
      }
    });
  }

  async function save(action: "focus" | "pin") {
    if (!clip || active === null || pending) return;
    setPending({ source: active, action });
    setError(null);
    try {
      if (action === "focus" && id) {
        await api.saveSection(clip.videoId, { id, focused: true });
        setFocused((previous) => [...previous, id]);
      } else if (action === "pin" && onPin) {
        await onPin(active);
        setPinned(active);
      }
    } catch {
      setError({
        source: active,
        message:
          action === "focus"
            ? "Couldn’t add this division to Focus. Try again."
            : "Couldn’t save this clip for your next class. Try again.",
      });
    } finally {
      setPending(null);
    }
  }

  if (!sources.length) return null;
  return (
    <section className={s.sources} aria-label="Video sources">
      <div className={s.heading}>
        <span className={s.label}>
          <Film size={14} /> Sources
        </span>
        {(more > 0 || expanded) && (
          <button
            type="button"
            className={s.more}
            aria-expanded={expanded}
            aria-controls={railId}
            onClick={toggleMatches}
          >
            {expanded ? "Show fewer" : `${more} more`}
            <ChevronDown size={13} />
          </button>
        )}
        {(arrows.left || arrows.right) && (
          <div className={s.nav}>
            <button
              type="button"
              aria-label="Previous clips"
              disabled={!arrows.left}
              onClick={() => step(-1)}
            >
              <ChevronLeft size={15} />
            </button>
            <button type="button" aria-label="Next clips" disabled={!arrows.right} onClick={() => step(1)}>
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>
      <div className={s.rail} id={railId} ref={rail}>
        {shown.map((n) => {
          const source = sources[n - 1];
          const name = titleFor(source);
          const selected = n === active;
          const time = formatDuration(source.startSeconds);
          return (
            <button
              key={n}
              type="button"
              className={s.card}
              aria-expanded={selected}
              aria-label={`${selected ? "Close" : "Play"} source ${n}, ${name} at ${time}`}
              aria-controls={selected ? viewId : undefined}
              title={source.path.join(" / ")}
              onClick={() => {
                playRequest.current = selected ? null : n;
                onSelect(playRequest.current);
              }}
            >
              <Preview key={source.videoId} videoId={source.videoId} />
              <span className={s.description}>
                <span className={s.meta}>
                  <span className={s.number}>{n}</span>
                  <span className={s.time}>{time}</span>
                  <span className={s.author}>
                    {source.path.length > 2 ? source.path[1] : kind[source.kind]}
                  </span>
                </span>
                <span className={s.title}>{name}</span>
              </span>
            </button>
          );
        })}
      </div>
      {clip && active !== null && (
        <div id={viewId} ref={detail} className={s.detail} role="region" aria-label={`Source ${active}`}>
          <div className={s.headline}>
            <span className={s.number}>{active}</span>
            <div className={s.identity}>
              <strong>{titleFor(clip)}</strong>
              <span title={clip.path.join(" / ")}>{clip.path.slice(1, -1).join(" / ")}</span>
            </div>
            <button
              className="icon-button icon-button--small"
              type="button"
              aria-label="Close source"
              onClick={() => onSelect(null)}
            >
              <X size={16} />
            </button>
          </div>
          <div className={s.content}>
            <div className={s.player}>
              <Clip
                key={active}
                playerRef={player}
                videoId={clip.videoId}
                start={clip.startSeconds}
                label={clip.videoName}
                stop={stop}
                onDuration={() => {
                  // Inline citations open silently. A play request can still be
                  // blocked by the browser, so native controls remain available.
                  if (playRequest.current === active) {
                    playRequest.current = null;
                    void player.current?.play().catch(() => {});
                  }
                }}
              />
              <button
                className={s.replay}
                type="button"
                onClick={() => {
                  const video = player.current;
                  if (!video?.readyState) return;
                  video.currentTime = clip.startSeconds;
                  void video.play().catch(() => {});
                }}
              >
                <RotateCcw size={12} /> Replay · {formatDuration(clip.startSeconds)}
                {stop ? " – " + formatDuration(stop) : ""}
              </button>
            </div>
            <Excerpt key={active} clip={clip} />
          </div>
          <div className={s.actions}>
            <Link
              prefetch={false}
              href={`/library/${encodeURIComponent(clip.videoId)}?t=${clip.startSeconds}`}
            >
              <BookOpen size={14} /> Study player
            </Link>
            <Link
              prefetch={false}
              href={`/train?tab=review&compare=1&video=${encodeURIComponent(clip.videoId)}&t=${clip.startSeconds}`}
            >
              <Columns2 size={14} /> Compare with roll
            </Link>
            {id && (
              <button
                type="button"
                disabled={!!pending || focused.includes(id)}
                onClick={() => void save("focus")}
              >
                {pending?.source === active && pending.action === "focus" ? (
                  <LoaderCircle className="spin" size={14} />
                ) : focused.includes(id) ? (
                  <Check size={14} />
                ) : (
                  <Target size={14} />
                )}
                {focused.includes(id) ? "In Focus" : "Add division to Focus"}
              </button>
            )}
            {onPin && (
              <button
                type="button"
                className={s.pin}
                disabled={!!pending || pinned === active}
                onClick={() => void save("pin")}
              >
                {pending?.source === active && pending.action === "pin" ? (
                  <LoaderCircle className="spin" size={14} />
                ) : pinned === active ? (
                  <Check size={14} />
                ) : (
                  <Pin size={14} />
                )}
                {pinned === active ? "Saved for class" : "Train this clip"}
              </button>
            )}
          </div>
          {error?.source === active && (
            <span className={s.error} role="alert">
              {error.message}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
