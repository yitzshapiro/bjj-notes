"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Brain,
  Columns2,
  Check,
  ChevronDown,
  Clock3,
  Download,
  FileText,
  Gauge,
  ListVideo,
  LoaderCircle,
  Pencil,
  Plus,
  Save,
  RotateCcw,
  RotateCw,
  Settings2,
  Star,
  Swords,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  ApiError,
  DivisionPreset,
  StudySection,
  TimestampNote,
  VideoProgress,
} from "@/lib/client-api";
import { formatDay, formatDuration, formatFocusAge, formatPercent } from "@/lib/format";
import {
  clampTime,
  DEFAULT_RATE,
  formatRate,
  isTypingTarget,
  loadStoredRate,
  matchShortcut,
  PLAYBACK_RATES,
  SKIP_SECONDS,
  stepRate,
  storeRate,
} from "@/lib/playback-rate";
import type { BreadcrumbFolder } from "@/lib/drive";
import { clampStudySeek, readStudySeek } from "@/lib/study-seek";
import captionStyles from "./study-captions.module.css";
import { AppHeader } from "./app-header";
import { ErrorState, LoadingState, ProgressBar } from "./ui";

type Panel = "timestamps" | "running" | "sections";
type SaveState = "idle" | "saving" | "saved" | "error";

const emptyProgress: VideoProgress = {
  positionSeconds: 0,
  durationSeconds: 0,
  completed: false,
  starred: false,
};

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === "idle") return null;
  return (
    <span className={`save-indicator save-indicator--${state}`} role="status">
      {state === "saving" ? (
        <LoaderCircle className="spin" size={12} />
      ) : state === "saved" ? (
        <Check size={12} />
      ) : (
        <X size={12} />
      )}
      {state === "saving" ? "Saving" : state === "saved" ? "Saved" : "Not saved"}
    </span>
  );
}

function TimestampRow({
  note,
  onSeek,
  onSave,
  onDelete,
}: {
  note: TimestampNote;
  onSeek: () => void;
  onSave: (body: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(note.body);
  const [saving, setSaving] = useState(false);

  return (
    <article className="timestamp-note">
      <button
        className="time-chip"
        type="button"
        onClick={onSeek}
        aria-label={`Jump to ${formatDuration(note.timestampSeconds)}`}
      >
        <Clock3 size={12} /> {formatDuration(note.timestampSeconds)}
      </button>
      {editing ? (
        <textarea
          className="text-area text-area--compact"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={3}
          autoFocus
        />
      ) : (
        <p>{note.body}</p>
      )}
      <div className="timestamp-note__actions">
        {editing ? (
          <button
            className="text-button"
            type="button"
            disabled={saving || !body.trim()}
            onClick={async () => {
              setSaving(true);
              await onSave(body.trim());
              setSaving(false);
              setEditing(false);
            }}
          >
            <Save size={13} /> Save
          </button>
        ) : (
          <button
            className="icon-button icon-button--small"
            type="button"
            onClick={() => setEditing(true)}
            aria-label="Edit note"
          >
            <Pencil size={13} />
          </button>
        )}
        <button
          className="icon-button icon-button--small icon-button--danger"
          type="button"
          onClick={() => void onDelete()}
          aria-label="Delete note"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </article>
  );
}

function PresetManager({
  presets,
  onClose,
  onChange,
}: {
  presets: DivisionPreset[];
  onClose: () => void;
  onChange: (presets: DivisionPreset[]) => void;
}) {
  const [label, setLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const add = async () => {
    if (!label.trim()) return;
    setBusyId("new");
    try {
      const created = await api.savePreset({ label: label.trim() });
      onChange([...presets, created]);
      setLabel("");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="preset-title">
        <div className="modal-card__header">
          <h2 id="preset-title">Division presets</h2>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close presets">
            <X size={17} />
          </button>
        </div>
        <p className="muted">
          Create the divisions you use across instructionals. You can add more detail to each section
          after applying one.
        </p>
        <div className="inline-add">
          <label>
            <span className="sr-only">Preset label</span>
            <input
              className="text-input"
              placeholder="e.g. Entries"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void add();
              }}
            />
          </label>
          <button
            className="button button--primary"
            type="button"
            disabled={!label.trim() || busyId === "new"}
            onClick={() => void add()}
          >
            <Plus size={15} /> Add
          </button>
        </div>
        <div className="preset-list">
          {presets.map((preset) => (
            <div className="preset-row" key={preset.id}>
              <input
                className="text-input"
                defaultValue={preset.label}
                aria-label={`Rename ${preset.label}`}
                onBlur={async (event) => {
                  const next = event.target.value.trim();
                  if (!next || next === preset.label) return;
                  setBusyId(preset.id);
                  const updated = await api.savePreset({ ...preset, label: next });
                  onChange(presets.map((item) => (item.id === preset.id ? updated : item)));
                  setBusyId(null);
                }}
              />
              <button
                className="icon-button icon-button--bordered icon-button--danger"
                type="button"
                disabled={busyId === preset.id}
                onClick={async () => {
                  setBusyId(preset.id);
                  await api.deletePreset(preset.id);
                  onChange(presets.filter((item) => item.id !== preset.id));
                  setBusyId(null);
                }}
                aria-label={`Delete ${preset.label}`}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          {!presets.length ? (
            <div className="mini-empty">No presets yet. Add your first reusable division above.</div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function sectionDetail(section: StudySection) {
  if (section.focused) return formatFocusAge(section.focusAddedAt);
  if (section.lastPracticedAt) return `Practiced ${formatDay(section.lastPracticedAt)}`;
  if (section.endSeconds != null) return `to ${formatDuration(section.endSeconds)}`;
  return null;
}

export function StudyClient({
  videoId,
  initialName,
  initialDuration,
  initialSeek = 0,
  trail = [],
  playbackToken,
  streamVersion,
}: {
  videoId: string;
  initialName: string;
  initialDuration: number;
  initialSeek?: number;
  trail?: BreadcrumbFolder[];
  playbackToken: string;
  streamVersion: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The server's historical default is zero even when t is absent. Read the
  // URL's presence directly so an explicit t=0 can override a saved position.
  const deepLinkTime = readStudySeek(searchParams.get("t"), initialSeek > 0 ? initialSeek : undefined);
  const videoRef = useRef<HTMLVideoElement>(null);
  const captionTrackRef = useRef<HTMLTrackElement>(null);
  const lastSavedPosition = useRef(0);
  const lastUiUpdateAt = useRef(0);
  const pendingResumePosition = useRef<number | null>(null);
  const pendingSeekPosition = useRef<number | null>(null);
  const pendingDeepLink = useRef<number | null>(deepLinkTime);
  const explicitPositionRequested = useRef(deepLinkTime !== null);
  const progressSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runningSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [title, setTitle] = useState(initialName || "Instructional video");
  const [progress, setProgress] = useState<VideoProgress>(() => ({
    ...emptyProgress,
    durationSeconds: initialDuration,
  }));
  const [notes, setNotes] = useState<TimestampNote[]>([]);
  const [runningNote, setRunningNote] = useState("");
  const [sections, setSections] = useState<StudySection[]>([]);
  const [presets, setPresets] = useState<DivisionPreset[]>([]);
  const [activePanel, setActivePanel] = useState<Panel>("timestamps");
  const [newNote, setNewNote] = useState("");
  const [sectionOpen, setSectionOpen] = useState(false);
  const [presetManagerOpen, setPresetManagerOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [sectionLabel, setSectionLabel] = useState("");
  const [sectionPresetId, setSectionPresetId] = useState("");
  const [sectionStart, setSectionStart] = useState(0);
  const [sectionEnd, setSectionEnd] = useState<number | "">("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progressFailed, setProgressFailed] = useState(false);
  const [noteFailed, setNoteFailed] = useState(false);
  const [runningSaveState, setRunningSaveState] = useState<SaveState>("idle");
  const [mediaBusy, setMediaBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [hasCaptions, setHasCaptions] = useState(false);
  const [captionVersion, setCaptionVersion] = useState<string | null>(null);
  const [rate, setRate] = useState(DEFAULT_RATE);
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const [cue, setCue] = useState<{ id: number; icon: "faster" | "slower" | "back" | "forward"; text: string } | null>(
    null,
  );
  const cueTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const restorePlaybackPosition = useCallback((video: HTMLVideoElement) => {
    if (explicitPositionRequested.current) return;
    const target = pendingResumePosition.current;
    if (target == null || target <= 0 || !Number.isFinite(video.duration)) return;
    pendingResumePosition.current = null;
    if (target < video.duration - 5 && video.currentTime < 1) video.currentTime = target;
  }, []);

  useEffect(() => {
    pendingDeepLink.current = deepLinkTime;
    pendingResumePosition.current = null;
    pendingSeekPosition.current = null;
    explicitPositionRequested.current = deepLinkTime !== null;
    const video = videoRef.current;
    if (deepLinkTime !== null && video?.readyState) {
      video.currentTime = clampStudySeek(deepLinkTime, video.duration);
      pendingDeepLink.current = null;
    }
  }, [deepLinkTime, videoId]);

  const activateCaptionTrack = useCallback(() => {
    const video = videoRef.current;
    const selected = captionTrackRef.current?.track;
    if (!video || !selected) return;
    // A source file can carry an embedded text track as well as our corrected
    // track. Only the current external track should render native captions.
    for (const track of video.textTracks) {
      // eslint-disable-next-line react-hooks/immutability -- Native TextTrack selection is an imperative browser API.
      if (track !== selected) track.mode = "disabled";
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadData() {
      setLoading(true);
      setError(null);
      try {
        const [bundle, presetItems] = await Promise.all([
          api.video(videoId),
          api.presets().catch(() => []),
        ]);
        if (cancelled) return;
        setTitle(bundle.video?.name || initialName || "Instructional video");
        const nextProgress = {
          ...emptyProgress,
          ...(bundle.progress ?? {}),
        };
        if (!nextProgress.durationSeconds) nextProgress.durationSeconds = initialDuration;
        setProgress(explicitPositionRequested.current ? {
          ...nextProgress,
          positionSeconds: pendingDeepLink.current ?? videoRef.current?.currentTime ?? nextProgress.positionSeconds,
        } : nextProgress);
        lastSavedPosition.current = nextProgress.positionSeconds;
        // A division deep link takes precedence over the saved resume point.
        if (!explicitPositionRequested.current) {
          pendingResumePosition.current = nextProgress.positionSeconds;
          if (videoRef.current?.readyState) restorePlaybackPosition(videoRef.current);
        }
        setNotes(Array.isArray(bundle.notes) ? bundle.notes : []);
        setRunningNote(bundle.runningNote?.body ?? "");
        setSections(Array.isArray(bundle.sections) ? bundle.sections : []);
        setPresets(Array.isArray(presetItems) ? presetItems : []);
        setHasCaptions(Boolean(bundle.hasCaptions));
        setCaptionVersion(bundle.captionVersion ?? null);
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) router.replace("/");
        else
          setError(
            caught instanceof Error ? caught.message : "This study workspace could not be loaded.",
          );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadData();
    return () => {
      cancelled = true;
    };
  }, [initialDuration, initialName, refreshKey, restorePlaybackPosition, router, videoId]);

  useEffect(
    () => () => {
      if (progressSaveTimer.current) clearTimeout(progressSaveTimer.current);
      if (runningSaveTimer.current) clearTimeout(runningSaveTimer.current);
    },
    [],
  );

  /**
   * Playback position saves on a timer while the video runs, so success is
   * silent — a "Saved" badge every fifteen seconds is noise about work the user
   * never asked for. A failure still surfaces, because that one costs you your
   * place in a two-hour video.
   */
  const saveProgress = useCallback(
    async (next: Partial<VideoProgress>) => {
      try {
        const saved = await api.saveProgress(videoId, next);
        setProgress((current) => ({ ...current, ...next, ...saved }));
        setProgressFailed(false);
      } catch {
        setProgressFailed(true);
      }
    },
    [videoId],
  );

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const next = {
      positionSeconds: video.currentTime,
      durationSeconds: Number.isFinite(video.duration) ? video.duration : progress.durationSeconds,
    };
    const now = performance.now();
    if (now - lastUiUpdateAt.current >= 750 || video.paused) {
      lastUiUpdateAt.current = now;
      setProgress((current) => ({ ...current, ...next }));
    }
    if (Math.abs(video.currentTime - lastSavedPosition.current) >= 15) {
      lastSavedPosition.current = video.currentTime;
      if (progressSaveTimer.current) clearTimeout(progressSaveTimer.current);
      progressSaveTimer.current = setTimeout(() => void saveProgress(next), 750);
    }
  };

  const seek = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = clampStudySeek(seconds, video.duration);
    explicitPositionRequested.current = true;
    pendingDeepLink.current = null;
    pendingResumePosition.current = null;
    pendingSeekPosition.current = target;
    setMediaBusy(true);
    if (!video.readyState) {
      pendingResumePosition.current = target;
      video.load();
      return;
    }
    video.currentTime = target;
    void video.play().catch(() => undefined);
  };

  /** Brief centred readout so a shortcut visibly did something. */
  const showCue = useCallback((icon: "faster" | "slower" | "back" | "forward", text: string) => {
    setCue({ id: Date.now(), icon, text });
    if (cueTimer.current) clearTimeout(cueTimer.current);
    cueTimer.current = setTimeout(() => setCue(null), 900);
  }, []);

  const applyRate = useCallback(
    (next: number, announce = true) => {
      const video = videoRef.current;
      if (video) video.playbackRate = next;
      setRate(next);
      storeRate(next);
      if (announce) showCue(next > rate ? "faster" : "slower", formatRate(next));
    },
    [rate, showCue],
  );

  /** Nudge from wherever playback is now, without the seek()/autoplay behaviour. */
  const skipBy = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = clampTime(video.currentTime + seconds, video.duration);
  }, []);

  // Restore the speed chosen on a previous video. This has to run after mount
  // rather than as a lazy initial value — the server render cannot read
  // localStorage, and returning a different value during hydration would
  // mismatch the rendered "1×".
  useEffect(() => {
    const stored = loadStoredRate();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRate(stored);
    if (videoRef.current) videoRef.current.playbackRate = stored;
  }, []);

  useEffect(
    () => () => {
      if (cueTimer.current) clearTimeout(cueTimer.current);
    },
    [],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (presetManagerOpen) return;
      if (isTypingTarget(event.target as HTMLElement | null)) return;

      const action = matchShortcut(event);
      if (!action) return;
      // Stops the native <video> arrow seek from firing on top of ours.
      event.preventDefault();

      if (action.type === "rate") {
        applyRate(stepRate(rate, action.direction));
        return;
      }
      if (action.type === "skip") {
        skipBy(action.seconds);
        showCue(action.seconds < 0 ? "back" : "forward", `${Math.abs(action.seconds)}s`);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applyRate, presetManagerOpen, rate, showCue, skipBy]);

  const addNote = async () => {
    if (!newNote.trim()) return;
    setNoteFailed(false);
    try {
      const note = await api.saveNote(videoId, {
        timestampSeconds: videoRef.current?.currentTime ?? progress.positionSeconds,
        body: newNote.trim(),
      });
      setNotes((current) =>
        [...current, note].sort((a, b) => a.timestampSeconds - b.timestampSeconds),
      );
      setNewNote("");
      // The note appearing in the list below is the confirmation; a badge would
      // only repeat what the user can already see.
    } catch {
      setNoteFailed(true);
    }
  };

  const changeRunningNote = (body: string) => {
    setRunningNote(body);
    setRunningSaveState("saving");
    if (runningSaveTimer.current) clearTimeout(runningSaveTimer.current);
    runningSaveTimer.current = setTimeout(async () => {
      try {
        await api.saveRunningNote(videoId, body);
        setRunningSaveState("saved");
      } catch {
        setRunningSaveState("error");
      }
    }, 700);
  };

  const createSection = async () => {
    const preset = presets.find((item) => item.id === sectionPresetId);
    const label = sectionLabel.trim() || preset?.label;
    if (!label) return;
    const saved = await api.saveSection(videoId, {
      label,
      presetId: preset?.id ?? null,
      startSeconds: sectionStart,
      endSeconds: sectionEnd === "" ? null : sectionEnd,
      starred: false,
      focused: false,
    });
    setSections((current) =>
      [...current, saved].sort((a, b) => a.startSeconds - b.startSeconds),
    );
    setSectionOpen(false);
    setSectionLabel("");
    setSectionPresetId("");
    setSectionStart(videoRef.current?.currentTime ?? 0);
    setSectionEnd("");
  };

  const toggleSectionInGame = async (section: StudySection) => {
    const inGame = Boolean(section.gameEntryId);
    // Optimistic: the button is on the mat-side of the app and should feel instant.
    setSections((current) =>
      current.map((item) =>
        item.id === section.id ? { ...item, gameEntryId: inGame ? null : "pending" } : item,
      ),
    );
    try {
      if (inGame) {
        await api.removeFromGame(section.id);
      } else {
        const { entry } = await api.addToGame(section.id);
        setSections((current) =>
          current.map((item) => (item.id === section.id ? { ...item, gameEntryId: entry.id } : item)),
        );
      }
    } catch {
      setSections((current) =>
        current.map((item) =>
          item.id === section.id ? { ...item, gameEntryId: section.gameEntryId ?? null } : item,
        ),
      );
    }
  };

  const updateSection = async (
    section: StudySection,
    change: { starred?: boolean; focused?: boolean; markPracticed?: boolean },
  ) => {
    const optimistic = {
      ...section,
      ...change,
      ...(change.markPracticed
        ? { focused: false, practiceCount: section.practiceCount + 1, lastPracticedAt: new Date().toISOString() }
        : {}),
    };
    setSections((current) => current.map((item) => (item.id === section.id ? optimistic : item)));
    try {
      const saved = await api.saveSection(videoId, { id: section.id, ...change });
      // Merge rather than replace: the write response has no gameEntryId, and
      // overwriting the row would drop the My Game badge until a reload.
      setSections((current) =>
        current.map((item) => (item.id === section.id ? { ...item, ...saved } : item)),
      );
    } catch {
      setSections((current) => current.map((item) => (item.id === section.id ? section : item)));
    }
  };

  const duration = progress.durationSeconds || 0;
  const progressRatio = duration ? progress.positionSeconds / duration : 0;
  const sortedNotes = useMemo(
    () => [...notes].sort((a, b) => a.timestampSeconds - b.timestampSeconds),
    [notes],
  );
  const focusedSections = sections.filter((section) => section.focused);

  return (
    <div className="app-page study-page">
      <AppHeader
        compact
        title={title}
        trailing={
          <div className="export-control">
            <button
              className="button button--secondary"
              type="button"
              onClick={() => setExportOpen((value) => !value)}
              aria-expanded={exportOpen}
            >
              <Download size={15} />
              <span className="desktop-only">Export</span>
              <ChevronDown size={13} />
            </button>
            {exportOpen ? (
              <div className="export-menu">
                <strong>Export together</strong>
                <a href={`/api/export?videoId=${encodeURIComponent(videoId)}&format=markdown`}>
                  <FileText size={14} /> Markdown
                </a>
                <a href={`/api/export?videoId=${encodeURIComponent(videoId)}&format=json`}>
                  <FileText size={14} /> JSON
                </a>
                <strong>Export separately</strong>
                <a
                  href={`/api/export?videoId=${encodeURIComponent(videoId)}&format=timestamped-markdown`}
                >
                  Timestamped notes
                </a>
                <a href={`/api/export?videoId=${encodeURIComponent(videoId)}&format=running-text`}>
                  Running note
                </a>
              </div>
            ) : null}
          </div>
        }
      />
      <main className="study-layout">
        <section className="video-workspace">
          <nav className="study-breadcrumb" aria-label="Location">
            <Link className="study-breadcrumb__back" href="/library" aria-label="Back to the library">
              <ArrowLeft size={14} />
            </Link>
            {/* The root folder is what /library already shows, so it links there
                rather than repeating itself as a folder query. */}
            {trail.map((folder) => (
              <span className="study-breadcrumb__crumb" key={folder.id}>
                <Link href={folder.isRoot ? "/library" : `/library?folder=${encodeURIComponent(folder.id)}`}>
                  {folder.name}
                </Link>
                <span aria-hidden="true">/</span>
              </span>
            ))}
            <span className="study-breadcrumb__current" aria-current="page" title={title}>
              {title}
            </span>
          </nav>

          <div className="video-frame">
            <video
              key={videoId}
              ref={videoRef}
              className={captionStyles.video}
              controls
              playsInline
              preload="auto"
              src={`/api/videos/${encodeURIComponent(videoId)}/stream?token=${encodeURIComponent(playbackToken)}&v=${encodeURIComponent(streamVersion)}`}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                // A same-video navigation can refresh the stream token after
                // the URL effect sought the old media source. Keep the URL
                // authoritative through that metadata reload as well.
                const target = pendingSeekPosition.current ?? pendingDeepLink.current ??
                  (explicitPositionRequested.current ? deepLinkTime : null);
                if (target !== null) {
                  pendingDeepLink.current = null;
                  pendingResumePosition.current = null;
                  video.currentTime = clampStudySeek(target, video.duration);
                } else {
                  restorePlaybackPosition(video);
                }
                // A seek can call video.load(), which resets playbackRate to 1.
                video.playbackRate = rate;
                activateCaptionTrack();
                setProgress((current) => ({
                  ...current,
                  positionSeconds: video.currentTime,
                  durationSeconds: Number.isFinite(video.duration)
                    ? video.duration
                    : current.durationSeconds,
                }));
              }}
              onSeeking={() => setMediaBusy(true)}
              onSeeked={(event) => {
                const shouldPlay = pendingSeekPosition.current != null;
                pendingSeekPosition.current = null;
                setMediaBusy(false);
                if (shouldPlay) void event.currentTarget.play().catch(() => undefined);
              }}
              onWaiting={() => setMediaBusy(true)}
              onCanPlay={() => {
                if (pendingSeekPosition.current == null) setMediaBusy(false);
              }}
              onTimeUpdate={handleTimeUpdate}
              onPause={() => {
                if (progressSaveTimer.current) clearTimeout(progressSaveTimer.current);
                const positionSeconds = videoRef.current?.currentTime ?? progress.positionSeconds;
                lastSavedPosition.current = positionSeconds;
                setProgress((current) => ({ ...current, positionSeconds }));
                void saveProgress({
                  positionSeconds,
                  durationSeconds: videoRef.current?.duration || progress.durationSeconds,
                });
              }}
              onEnded={() =>
                void saveProgress({
                  positionSeconds: videoRef.current?.duration || progress.durationSeconds,
                  durationSeconds: videoRef.current?.duration || progress.durationSeconds,
                  completed: true,
                })
              }
            >
              {hasCaptions ? (
                <track
                  key={`${videoId}:${captionVersion ?? "available"}:${refreshKey}`}
                  ref={captionTrackRef}
                  default
                  kind="captions"
                  label="English"
                  srcLang="en"
                  src={`/api/videos/${encodeURIComponent(videoId)}/captions?v=${encodeURIComponent(captionVersion ?? "normalized-v1")}&refresh=${refreshKey}`}
                  onLoad={activateCaptionTrack}
                />
              ) : null}
              Your browser does not support HTML video.
            </video>
            {mediaBusy ? (
              <div className="video-buffering" role="status">
                <LoaderCircle className="spin" size={16} /> Loading video…
              </div>
            ) : null}
            {cue ? (
              <div className="video-cue" key={cue.id} aria-hidden="true">
                {cue.icon === "back" ? <RotateCcw size={20} /> : null}
                {cue.icon === "forward" ? <RotateCw size={20} /> : null}
                {cue.icon === "faster" || cue.icon === "slower" ? <Gauge size={20} /> : null}
                <strong>{cue.text}</strong>
              </div>
            ) : null}
          </div>

          <div className="player-bar">
            <div className="player-bar__group">
              <button
                className="icon-button icon-button--bordered"
                type="button"
                title={`Back ${SKIP_SECONDS} seconds (left arrow)`}
                aria-label={`Skip back ${SKIP_SECONDS} seconds`}
                onClick={() => {
                  skipBy(-SKIP_SECONDS);
                  showCue("back", `${SKIP_SECONDS}s`);
                }}
              >
                <RotateCcw size={16} />
              </button>
              <button
                className="icon-button icon-button--bordered"
                type="button"
                title={`Forward ${SKIP_SECONDS} seconds (right arrow)`}
                aria-label={`Skip forward ${SKIP_SECONDS} seconds`}
                onClick={() => {
                  skipBy(SKIP_SECONDS);
                  showCue("forward", `${SKIP_SECONDS}s`);
                }}
              >
                <RotateCw size={16} />
              </button>
            </div>

            <div className="player-bar__group speed-control">
              <button
                className={`button button--secondary ${rate !== DEFAULT_RATE ? "is-active" : ""}`}
                type="button"
                aria-haspopup="listbox"
                aria-expanded={rateMenuOpen}
                title="Playback speed (shift + . faster, shift + , slower)"
                onClick={() => setRateMenuOpen((value) => !value)}
              >
                <Gauge size={15} />
                {formatRate(rate)}
                <ChevronDown size={13} />
              </button>
              {rateMenuOpen ? (
                <>
                  <div
                    className="speed-menu__scrim"
                    role="presentation"
                    onClick={() => setRateMenuOpen(false)}
                  />
                  <ul className="speed-menu" role="listbox" aria-label="Playback speed">
                    {PLAYBACK_RATES.map((option) => (
                      <li key={option}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={option === rate}
                          className={option === rate ? "is-active" : ""}
                          onClick={() => {
                            applyRate(option, false);
                            setRateMenuOpen(false);
                          }}
                        >
                          {formatRate(option)}
                          {option === rate ? <Check size={13} /> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>

            <div className="player-bar__group">
              <button className="text-button" type="button" title="Make a decision quiz at this moment"
                onClick={() => router.push(`/train?tab=review&video=${encodeURIComponent(videoId)}&t=${videoRef.current?.currentTime ?? progress.positionSeconds}`)}>
                <Brain size={15} /> Quiz here
              </button>
              <button className="text-button" type="button" title="Compare this moment with a roll"
                onClick={() => router.push(`/train?tab=review&compare=1&video=${encodeURIComponent(videoId)}&t=${videoRef.current?.currentTime ?? progress.positionSeconds}`)}>
                <Columns2 size={15} /> Compare
              </button>
            </div>
            <div className="player-hints desktop-only" aria-hidden="true">
              <span><kbd>←</kbd><kbd>→</kbd> 10s</span>
              <span><kbd>shift</kbd>+<kbd>,</kbd> slower</span>
              <span><kbd>shift</kbd>+<kbd>.</kbd> faster</span>
            </div>
          </div>

          <div className="video-meta-card">
            <div className="video-title-row">
              <div>
                <h1>{title}</h1>
                <p className="meta-line">
                  <span>{formatPercent(progressRatio)} watched</span>
                  <span className="dot">·</span>
                  <span>{sections.length} divisions</span>
                  <span className="dot">·</span>
                  <span>{notes.length} notes</span>
                </p>
              </div>
              <button
                className={`icon-button icon-button--bordered ${progress.starred ? "is-starred" : ""}`}
                type="button"
                aria-label={progress.starred ? "Remove video from starred" : "Star video"}
                aria-pressed={progress.starred}
                onClick={() => void saveProgress({ starred: !progress.starred })}
              >
                <Star size={17} fill={progress.starred ? "currentColor" : "none"} />
              </button>
            </div>

            <div className="playback-progress">
              <div>
                <span>{formatDuration(progress.positionSeconds)}</span>
                {progressFailed ? (
                  <span className="save-indicator save-indicator--error" role="status">
                    <X size={12} />
                    Position not saved
                  </span>
                ) : null}
                <span>{formatDuration(duration)}</span>
              </div>
              <ProgressBar value={progressRatio} label={`${formatPercent(progressRatio)} watched`} />
            </div>

            {focusedSections.length ? (
              <div className="focus-list">
                <div className="focus-list__head">
                  <Target size={14} /> In focus
                </div>
                <div className="focus-list__items">
                  {focusedSections.map((section) => (
                    <button
                      key={section.id}
                      className="focus-chip"
                      type="button"
                      onClick={() => seek(section.startSeconds)}
                    >
                      {section.label} · {formatDuration(section.startSeconds)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </section>

        <aside className="study-panel">
          <div className="panel-tabs" role="tablist" aria-label="Study tools">
            <button
              type="button"
              role="tab"
              aria-selected={activePanel === "timestamps"}
              className={activePanel === "timestamps" ? "is-active" : ""}
              onClick={() => setActivePanel("timestamps")}
            >
              <span>Time notes</span>
              <small>{notes.length}</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activePanel === "running"}
              className={activePanel === "running" ? "is-active" : ""}
              onClick={() => setActivePanel("running")}
            >
              <span>Running</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activePanel === "sections"}
              className={activePanel === "sections" ? "is-active" : ""}
              onClick={() => setActivePanel("sections")}
            >
              <span>Divisions</span>
              <small>{sections.length}</small>
            </button>
          </div>

          <div className="panel-content">
            {loading ? <LoadingState label="Loading notes and divisions…" /> : null}
            {!loading && error ? (
              <ErrorState message={error} onRetry={() => setRefreshKey((value) => value + 1)} />
            ) : null}

            {!loading && !error && activePanel === "timestamps" ? (
              <section aria-labelledby="timestamps-title">
                <div className="panel-heading">
                  <h2 id="timestamps-title">Timestamped notes</h2>
                  <span className="current-time">{formatDuration(progress.positionSeconds)}</span>
                </div>
                <div className="note-composer">
                  <textarea
                    className="text-area"
                    value={newNote}
                    onChange={(event) => setNewNote(event.target.value)}
                    placeholder="What happened here? Add a detail, cue, or question…"
                    rows={4}
                  />
                  <button
                    className="button button--primary button--full"
                    type="button"
                    disabled={!newNote.trim()}
                    onClick={() => void addNote()}
                  >
                    <Plus size={15} /> Add at {formatDuration(progress.positionSeconds)}
                  </button>
                  {noteFailed ? (
                    <p className="composer-error" role="alert">
                      That note could not be saved. Check your connection and add it again.
                    </p>
                  ) : null}
                </div>
                <div className="timestamp-list">
                  {sortedNotes.map((note) => (
                    <TimestampRow
                      key={note.id}
                      note={note}
                      onSeek={() => seek(note.timestampSeconds)}
                      onSave={async (body) => {
                        const saved = await api.saveNote(videoId, { ...note, body });
                        setNotes((current) =>
                          current.map((item) => (item.id === note.id ? saved : item)),
                        );
                      }}
                      onDelete={async () => {
                        await api.deleteNote(videoId, note.id);
                        setNotes((current) => current.filter((item) => item.id !== note.id));
                      }}
                    />
                  ))}
                  {!notes.length ? (
                    <div className="mini-empty">
                      <Clock3 size={19} />
                      <strong>No timestamped notes yet</strong>
                      <span>Pause anywhere and capture the detail you want to remember.</span>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {!loading && !error && activePanel === "running" ? (
              <section className="running-panel" aria-labelledby="running-title">
                <div className="panel-heading">
                  <h2 id="running-title">Running note</h2>
                  <SaveIndicator state={runningSaveState} />
                </div>
                <p className="panel-description">
                  Use this for themes, questions, and takeaways that aren’t tied to one moment.
                </p>
                <textarea
                  className="text-area running-note"
                  value={runningNote}
                  onChange={(event) => changeRunningNote(event.target.value)}
                  placeholder="Start your running notes…"
                  aria-label="Running notes"
                />
              </section>
            ) : null}

            {!loading && !error && activePanel === "sections" ? (
              <section aria-labelledby="sections-title">
                <div className="panel-heading">
                  <h2 id="sections-title">Divisions</h2>
                  <button
                    className="icon-button"
                    type="button"
                    onClick={() => setPresetManagerOpen(true)}
                    aria-label="Manage division presets"
                  >
                    <Settings2 size={16} />
                  </button>
                </div>
                <p className="panel-description">
                  Mark techniques and chapters, then star them or add them to this week’s focus.
                </p>
                <button
                  className="button button--secondary button--full"
                  type="button"
                  onClick={() => {
                    setSectionStart(videoRef.current?.currentTime ?? progress.positionSeconds);
                    setSectionOpen((value) => !value);
                  }}
                >
                  <Plus size={15} /> Add division at {formatDuration(progress.positionSeconds)}
                </button>

                {sectionOpen ? (
                  <div className="section-composer">
                    <label>
                      <span>Preset</span>
                      <select
                        className="select-input"
                        value={sectionPresetId}
                        onChange={(event) => {
                          setSectionPresetId(event.target.value);
                          const preset = presets.find((item) => item.id === event.target.value);
                          if (preset && !sectionLabel) setSectionLabel(preset.label);
                        }}
                      >
                        <option value="">No preset</option>
                        {presets.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Label</span>
                      <input
                        className="text-input"
                        value={sectionLabel}
                        onChange={(event) => setSectionLabel(event.target.value)}
                        placeholder="e.g. Knee-cut entry"
                      />
                    </label>
                    <div className="time-inputs">
                      <label>
                        <span>Start (seconds)</span>
                        <input
                          className="text-input"
                          type="number"
                          min="0"
                          step="1"
                          value={sectionStart}
                          onChange={(event) => setSectionStart(Number(event.target.value))}
                        />
                      </label>
                      <label>
                        <span>End (optional)</span>
                        <input
                          className="text-input"
                          type="number"
                          min={sectionStart}
                          step="1"
                          value={sectionEnd}
                          onChange={(event) =>
                            setSectionEnd(event.target.value ? Number(event.target.value) : "")
                          }
                        />
                      </label>
                    </div>
                    <div className="composer-actions">
                      <button
                        className="button button--ghost"
                        type="button"
                        onClick={() => setSectionOpen(false)}
                      >
                        Cancel
                      </button>
                      <button
                        className="button button--primary"
                        type="button"
                        disabled={!sectionLabel.trim() && !sectionPresetId}
                        onClick={() => void createSection()}
                      >
                        Add division
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="section-list">
                  {sections.map((section) => {
                    const detail = sectionDetail(section);
                    return (
                      <article
                        className={`division-row ${section.focused ? "is-focused" : ""}`}
                        key={section.id}
                      >
                        <button
                          className="division-row__main"
                          type="button"
                          onClick={() => seek(section.startSeconds)}
                        >
                          <span className="time-chip">{formatDuration(section.startSeconds)}</span>
                          <span className="division-row__text">
                            <strong title={section.label}>{section.label}</strong>
                            {detail ? <small>{detail}</small> : null}
                          </span>
                        </button>
                        <div className="division-row__actions">
                          {section.practiceCount > 0 ? (
                            <span className="badge" title={`Practiced ${section.practiceCount} times`}>
                              ×{section.practiceCount}
                            </span>
                          ) : null}
                          <button
                            className={`icon-button icon-button--small ${section.gameEntryId ? "is-in-game" : ""}`}
                            type="button"
                            aria-label={
                              section.gameEntryId
                                ? `Remove ${section.label} from My Game`
                                : `Add ${section.label} to My Game`
                            }
                            aria-pressed={Boolean(section.gameEntryId)}
                            title={section.gameEntryId ? "In My Game — click to remove" : "Add to My Game"}
                            onClick={() => void toggleSectionInGame(section)}
                          >
                            <Swords size={14} />
                          </button>
                          <button
                            className={`icon-button icon-button--small ${section.starred ? "is-starred" : ""}`}
                            type="button"
                            aria-label={section.starred ? "Unstar division" : "Star division"}
                            aria-pressed={section.starred}
                            onClick={() => void updateSection(section, { starred: !section.starred })}
                          >
                            <Star size={14} fill={section.starred ? "currentColor" : "none"} />
                          </button>
                          <button
                            className={`icon-button icon-button--small ${section.focused ? "is-focused" : ""}`}
                            type="button"
                            aria-label={
                              section.focused ? "Remove from this week’s focus" : "Add to this week’s focus"
                            }
                            aria-pressed={section.focused}
                            title={section.focused ? "Remove from focus" : "Add to focus"}
                            onClick={() => void updateSection(section, { focused: !section.focused })}
                          >
                            <Target size={14} />
                          </button>
                          <button
                            className="icon-button icon-button--small"
                            type="button"
                            aria-label={`Mark ${section.label} practiced`}
                            title="Mark practiced"
                            onClick={() => void updateSection(section, { markPracticed: true })}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            className="icon-button icon-button--small icon-button--danger"
                            type="button"
                            aria-label="Delete division"
                            onClick={async () => {
                              await api.deleteSection(videoId, section.id);
                              setSections((current) =>
                                current.filter((item) => item.id !== section.id),
                              );
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  {!sections.length ? (
                    <div className="mini-empty">
                      <ListVideo size={19} />
                      <strong>No divisions yet</strong>
                      <span>Create a chapter at the current playback position.</span>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        </aside>
      </main>
      {presetManagerOpen ? (
        <PresetManager
          presets={presets}
          onClose={() => setPresetManagerOpen(false)}
          onChange={setPresets}
        />
      ) : null}
    </div>
  );
}
