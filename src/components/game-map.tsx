"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowDownRight, Check, ChevronRight, CircleHelp, ExternalLink, GitFork, Pencil,
  Play, Plus, Search, Trash2, X,
} from "lucide-react";

import { api, type DivisionSearch, type GameEntry } from "@/lib/client-api";
import { formatDuration } from "@/lib/format";
import {
  branchPath, branchSchema, branchSearch, buildGameMap, clipFromDivision,
  journalResults, MAX_BRANCH_CLIPS, MAX_BRANCH_LINKS, parentChoices, videoHost,
  type Branch, type BranchClip, type GameNode,
} from "@/lib/game-map";
import { distinctDays, GAME_STATUS_HINT, GAME_STATUS_LABEL } from "@/lib/game-status";
import { useTrainingItems } from "@/lib/training-client";
import styles from "./game-map.module.css";

function ClipLink({ clip }: { clip: BranchClip }) {
  return (
    <Link className={styles.clip} prefetch={false} href={{
      pathname: `/library/${encodeURIComponent(clip.videoId)}`,
      query: { name: clip.name, t: clip.startSeconds },
    }}>
      <span className="time-chip"><Play size={12} />{formatDuration(clip.startSeconds)}</span>
      <span>
        <strong>{clip.label}</strong>
        <small>{[clip.source, clip.name].filter(Boolean).join(" · ")}</small>
      </span>
    </Link>
  );
}

function ClipPicker({
  clips, change,
}: {
  clips: BranchClip[];
  change: (clips: BranchClip[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<DivisionSearch | null>(null);
  const [failed, setFailed] = useState(false);
  const term = query.trim();
  const full = clips.length >= MAX_BRANCH_CLIPS;

  const search = (text: string, start = 0) => {
    setQuery(text);
    if (term === text.trim() && start === offset) return;
    setOffset(start);
    setResult(null);
    setFailed(false);
  };

  useEffect(() => {
    if (term.length < 2) return;
    let stale = false;
    const timer = setTimeout(() => {
      api.searchDivisions({ q: term, limit: 5, offset }).then(
        (payload) => { if (!stale) setResult(payload); },
        () => { if (!stale) setFailed(true); },
      );
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [term, offset]);

  return (
    <div className={styles.stack}>
      <label className={styles.field}>
        Library clips
        <input type="search" className="text-input" placeholder="Search divisions or videos"
          maxLength={200} value={query} onChange={(e) => search(e.target.value)} />
      </label>
      {full && <small>Remove a clip to add another.</small>}
      {term.length >= 2 && (
        <div className={styles.results}>
          {failed ? <span role="alert">Search failed. Try changing the search.</span>
            : !result ? <span role="status">Searching…</span>
            : !result.total ? <span role="status">No matching divisions.</span> : null}
          {result?.divisions.map((division) => {
            const clip = clipFromDivision(division);
            const added = clips.some((c) => c.videoId === clip.videoId && c.startSeconds === clip.startSeconds);
            return (
              <button key={division.id} type="button" disabled={added || full}
                onClick={() => change([...clips, clip])}>
                {added ? <Check size={15} /> : <Plus size={15} />}
                <span>
                  <strong>{clip.label} · {formatDuration(clip.startSeconds)}</strong>
                  <small>{[clip.source, clip.name].filter(Boolean).join(" · ")}</small>
                </span>
              </button>
            );
          })}
          {result && result.total > result.limit && (
            <div className={styles.row}>
              <button type="button" className="text-button" disabled={!offset}
                onClick={() => search(query, Math.max(0, offset - result.limit))}>Previous</button>
              <small>{offset + 1}–{offset + result.divisions.length} of {result.total}</small>
              <button type="button" className="text-button" disabled={offset + result.limit >= result.total}
                onClick={() => search(query, offset + result.limit)}>Next</button>
            </div>
          )}
        </div>
      )}
      {clips.map((clip, index) => (
        <div className={styles.row} key={index}>
          <span className={styles.grow}>
            <strong>{clip.label} · {formatDuration(clip.startSeconds)}</strong>
            <small>{clip.source || clip.name}</small>
          </span>
          <button type="button" className="icon-button" aria-label={`Remove ${clip.label}`}
            onClick={() => change(clips.filter((_, i) => i !== index))}><X size={16} /></button>
        </div>
      ))}
    </div>
  );
}

type Draft = { id: string; data: Branch; isNew?: boolean };
function BranchEditor({
  draft, nodes, entries, onSave, onRemove, onClose,
}: {
  draft: Draft;
  nodes: Map<string, GameNode>;
  entries: GameEntry[];
  onSave: (data: Branch) => Promise<void>;
  onRemove: () => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState(draft.data);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const entry = entries.find((item) => item.id === data.entryId);
  const parents = parentChoices(nodes, draft.id);
  const hasChildren = draft.id && nodes.get(draft.id)?.children.length;
  const gap = !entry && !data.response.trim();
  const checked = branchSchema.safeParse({ ...data, links: data.links.filter((link) => link.trim()) });

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const update = (changes: Partial<Branch>) => {
    setData({ ...data, ...changes });
    setMessage("");
    setConfirm(false);
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setBusy(false);
      setMessage(error instanceof Error ? error.message : "Your map could not be updated.");
    }
  };

  return (
    <dialog className={styles.dialog} ref={dialog} aria-labelledby="branch-editor-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <div className={styles.bar}>
        <h3 id="branch-editor-title">
          {draft.isNew ? "Add" : "Edit"} {data.parentId ? "reaction" : "starting position"}
        </h3>
        <button type="button" className="icon-button" aria-label="Close editor" disabled={busy}
          onClick={onClose}><X size={17} /></button>
      </div>
      <fieldset className={styles.fields} disabled={busy}>
        {parents.length > 0 && (
          <label className={styles.field}>
            Where in your game?
            <select className="select-input" value={data.parentId ?? ""}
              onChange={(e) => update({ parentId: e.target.value || null })}>
              <option value="">New starting position</option>
              {parents.map(({ id, data, entry }) => (
                <option key={id} value={id}>
                  After {[data.reaction, data.response || entry?.label].filter(Boolean).join(" → ")}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={styles.field}>
          {data.parentId ? "What do they do?" : "Where do you start?"}
          <input className="text-input" value={data.reaction} maxLength={120}
            placeholder={data.parentId ? "They stand up" : "Closed guard, bottom"}
            onChange={(e) => update({ reaction: e.target.value })} />
        </label>
        {(entries.length > 0 || data.entryId) && (
          <label className={styles.field}>
            Link a technique from My Game
            <select className="select-input" value={data.entryId ?? ""}
              onChange={(e) => update({ entryId: e.target.value || null })}>
              <option value="">No linked technique</option>
              {data.entryId && !entry && <option value={data.entryId}>Removed from My Game</option>}
              {entries.map((item) => (
                <option key={item.id} value={item.id}>{item.label} · {item.video.name}</option>
              ))}
            </select>
          </label>
        )}
        <label className={styles.field}>
          My response
          <input className="text-input" value={data.response} maxLength={240}
            placeholder={entry?.label || "Optional · Leave empty to mark a gap"}
            onChange={(e) => update({ response: e.target.value })} />
        </label>
        <div className={styles.pair}>
          <label className={styles.field}>
            My notes
            <textarea className="text-area" value={data.note} maxLength={2000}
              placeholder="What worked or got stuck?"
              onChange={(e) => update({ note: e.target.value })} />
          </label>
          <label className={styles.field}>
            Coach’s correction
            <textarea className="text-area" value={data.correction} maxLength={1000}
              placeholder="One detail to remember"
              onChange={(e) => update({ correction: e.target.value })} />
          </label>
        </div>
        <ClipPicker clips={data.clips} change={(clips) => update({ clips })} />
        {data.links.map((link, index) => (
          <div className={styles.row} key={index}>
            <input className={`text-input ${styles.grow}`} type="url" value={link} maxLength={2048}
              aria-label={`External video ${index + 1}`} placeholder="https://…"
              onChange={(e) => update({ links: data.links.map((url, i) => i === index ? e.target.value : url) })} />
            <button type="button" className="icon-button" aria-label={`Remove video ${index + 1}`}
              onClick={() => update({ links: data.links.filter((_, i) => i !== index) })}>
              <X size={16} />
            </button>
          </div>
        ))}
        {data.links.length < MAX_BRANCH_LINKS && (
          <button type="button" className={`text-button ${styles.addLink}`}
            onClick={() => update({ links: [...data.links, ""] })}>
            <Plus size={15} /> Add external video
          </button>
        )}
      </fieldset>
      <div className={styles.footer}>
        {message && <span role="alert" className={styles.error}>{message}</span>}
        {confirm ? (
          <>
            <span>Delete “{draft.data.reaction}” and its notes? Your techniques will stay in My Game.</span>
            <div className={styles.row}>
              <button type="button" className="button button--ghost" disabled={busy}
                onClick={() => setConfirm(false)}>Keep it</button>
              <button type="button" className="button button--secondary" disabled={busy}
                onClick={() => void run(onRemove)}>Delete</button>
            </div>
          </>
        ) : (
          <>
            {!checked.success && data.reaction.trim() && (
              <span className={styles.error} role="alert">{checked.error.issues[0].message}</span>
            )}
            {Boolean(hasChildren) && <small>To delete this branch, move its reactions to another position first.</small>}
            <div className={styles.bar}>
              {!draft.isNew && !hasChildren ? (
                <button type="button" className="icon-button icon-button--danger"
                  aria-label="Delete from map" disabled={busy} onClick={() => setConfirm(true)}>
                  <Trash2 size={16} />
                </button>
              ) : <span />}
              <div className={styles.row}>
                <button type="button" className="button button--ghost" disabled={busy} onClick={onClose}>
                  Cancel
                </button>
                <button type="button" className="button button--primary" disabled={busy || !checked.success}
                  onClick={() => checked.success && void run(() => onSave(checked.data))}>
                  {busy ? "Saving…" : gap ? "Save gap" : "Save to map"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

function Status({ node }: { node: GameNode }) {
  if (node.gap) return <span className="badge badge--star"><CircleHelp size={12} />Gap</span>;
  if (!node.status) return null;
  return (
    <span className={`status-pill status-pill--${node.status}`} title={GAME_STATUS_HINT[node.status]}>
      {GAME_STATUS_LABEL[node.status]}
    </span>
  );
}

function Consistency({ entry }: { entry: GameEntry }) {
  const days = distinctDays(entry.hits);
  const sessions = useTrainingItems("session");
  const { worked, tried } = journalResults(entry.id, sessions.items.map((item) => item.data));
  return (
    <div>
      <small>{days ? `Landed against resistance on ${days} ${days === 1 ? "day" : "days"}`
        : "No hits against resistance yet"}</small>
      {tried > 0 && (
        <small>Journal · Worked in {worked} of {tried} {tried === 1 ? "session" : "sessions"} with an attempt</small>
      )}
    </div>
  );
}

function Decision({
  node, path, select, edit, add,
}: {
  node: GameNode;
  path: GameNode[];
  select: (id: string) => void;
  edit: () => void;
  add: () => void;
}) {
  const { data, entry } = node;
  return (
    <div className={styles.decision}>
      <div className={styles.current}>
        <div className={styles.bar}>
          <span className="eyebrow">{data.parentId ? "Their reaction" : "Starting position"}</span>
          <button type="button" className="text-button" onClick={edit}><Pencil size={13} />Edit</button>
        </div>
        <h3>{data.reaction}</h3>
        <div className={styles.row}>
          <ArrowDownRight size={16} />
          <strong className={styles.grow}>{data.response || entry?.label || "No answer yet"}</strong>
          <Status node={node} />
        </div>
        {entry && (
          <>
            <Consistency entry={entry} />
            <ClipLink clip={clipFromDivision(entry)} />
          </>
        )}
        {data.entryId && !entry && <small>Technique removed from My Game. Edit to relink it.</small>}
        {data.note && <p><strong>My notes</strong>{data.note}</p>}
        {data.correction && <p><strong>Coach’s correction</strong>{data.correction}</p>}
        {data.clips.map((clip, i) => <ClipLink key={i} clip={clip} />)}
        {data.links.map((link, i) => {
          const host = videoHost(link);
          return host && (
            <a className={styles.external} key={i} href={link} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} />Video {i + 1} · {host}
            </a>
          );
        })}
        <Link className="button button--secondary" prefetch={false} href={branchSearch(path)}>
          <Search size={14} />{node.gap ? "Ask Coach about this gap" : "Find clips with Coach"}
        </Link>
      </div>
      <div className={styles.reactions}>
        <div className={styles.bar}>
          <strong>Counters &amp; follow-ups</strong>
          <button type="button" className="text-button" onClick={add}>
            <Plus size={15} />Add reaction
          </button>
        </div>
        {node.children.length === 0 && (
          <button type="button" className={styles.empty} onClick={add}>
            <GitFork size={19} />
            <strong>What do they do next?</strong>
            Add a reaction even if you don’t have an answer yet.
          </button>
        )}
        {node.children.map((child) => (
          <button key={child.id} type="button" className={styles.choice} onClick={() => select(child.id)}>
            <span className={styles.grow}>
              <strong>{child.data.reaction}</strong>
              <small>{child.data.response || child.entry?.label || "No answer yet"}</small>
            </span>
            <Status node={child} />
            <ChevronRight size={16} />
          </button>
        ))}
      </div>
    </div>
  );
}

export function GameMap({ entries }: { entries: GameEntry[] }) {
  const { items, loading, error, save, remove } = useTrainingItems("branch");
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showGaps, setShowGaps] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const { nodes, roots, gaps, unmapped } = buildGameMap(items, entries);
  const current = (selected && nodes.get(selected)) || roots[0];
  const path = current ? branchPath(nodes, current) : [];

  const select = (id: string | null) => {
    setSelected(id);
    setShowGaps(false);
    requestAnimationFrame(() => {
      const area = panel.current;
      if (!area || !area.childElementCount) return;
      area.focus({ preventScroll: true });
      if (area.getBoundingClientRect().top < 64) area.scrollIntoView({ block: "start" });
    });
  };
  const add = (parentId: string | null, entryId: string | null = null) => {
    setDraft({ id: crypto.randomUUID(), isNew: true, data: {
      parentId, entryId, reaction: "", response: "", note: "", correction: "", clips: [], links: [],
    } });
  };

  return (
    <section className={styles.map} aria-label="Game map">
      <div className={styles.bar}>
        <div className={styles.row}>
          <GitFork size={18} /><h2>Game map</h2>
          {gaps.length > 0 && (
            <button type="button" className={`badge badge--star ${styles.gaps}`}
              aria-expanded={showGaps} onClick={() => setShowGaps(!showGaps)}>
              {gaps.length} {gaps.length === 1 ? "gap" : "gaps"}
            </button>
          )}
        </div>
        <button type="button" className="button button--secondary" disabled={loading}
          onClick={() => add(null)}><Plus size={15} />Add position</button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {loading && <small role="status">Loading your map…</small>}
      {showGaps && gaps.length > 0 && (
        <div className={styles.row}>
          {gaps.map((gap) => (
            <button type="button" className="focus-chip" key={gap.id} onClick={() => select(gap.id)}>
              <CircleHelp size={14} />
              {branchPath(nodes, gap).map((point) => point.data.reaction).join(" → ")}
            </button>
          ))}
        </div>
      )}
      {!loading && !current && !error && (
        <p>Start with a position you get to often. Add a response for each way your partner reacts,
          or save the ones that still catch you as gaps.</p>
      )}
      {roots.length > 1 && (
        <div className={styles.row} role="group" aria-label="Starting positions">
          {roots.map((root) => (
            <button key={root.id} type="button" className="focus-chip"
              aria-pressed={path[0]?.id === root.id} onClick={() => select(root.id)}>
              {root.data.reaction}
            </button>
          ))}
        </div>
      )}
      <div className={styles.panel} ref={panel} tabIndex={-1} aria-label={current?.data.reaction}>
        {path.length > 1 && (
          <nav className={styles.path} aria-label="Current path">
            {path.map((point, i) => (
              <span key={point.id}>
                {i > 0 && <ChevronRight size={13} />}
                {point.id === current.id ? <strong aria-current="step">{point.data.reaction}</strong>
                  : <button type="button" className="text-button" onClick={() => select(point.id)}>
                    {point.data.reaction}
                  </button>}
              </span>
            ))}
          </nav>
        )}
        {current && (
          <Decision node={current} path={path} select={select}
            edit={() => setDraft({ id: current.id, data: current.data })}
            add={() => add(current.id)} />
        )}
      </div>
      {!loading && unmapped.length > 0 && (
        <label className={styles.unmapped}>
          <span>From My Game</span>
          <select className="select-input" value="" onChange={(e) => add(current?.id ?? null, e.target.value)}>
            <option value="" disabled>Add a technique · {unmapped.length} unmapped</option>
            {unmapped.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.label} · {entry.video.name}</option>
            ))}
          </select>
        </label>
      )}
      {draft && (
        <BranchEditor draft={draft} nodes={nodes} entries={entries} onClose={() => setDraft(null)}
          onSave={async (data) => {
            const id = await save(data, draft.id);
            setDraft(null);
            select(id);
          }}
          onRemove={async () => {
            if (draft.isNew) return;
            await remove(draft.id);
            setDraft(null);
            select(draft.data.parentId);
          }} />
      )}
    </section>
  );
}
