import { normalizeJapaneseTerms } from "../../scripts/lib/subtitle-terminology";
import glossary from "../../scripts/lib/subtitle-terminology.json";
import type { CaptionSql } from "./caption-store";
import { TAGS } from "./classify";

export type CoachSource = {
  videoId: string;
  videoName: string;
  path: string[];
  startSeconds: number;
  endSeconds: number | null;
  snippet: string;
  kind: "transcript" | "division" | "note";
  sectionId: string | null;
};

// A group is a single search concept. Matching several spellings of the same
// move shouldn't outrank a clip that also explains the opponent's reaction.
const vocabulary = [
  ...TAGS.map((tag) => [tag.label.toLowerCase().replaceAll("–", " ")]),
  ...glossary.map(({ canonical }) => [canonical]),
  ["shoulder crunch", "shoulder crunching"],
  ["sumi gaeshi", "butterfly sweep", "hook sweep", "elevator sweep"],
  ["half guard", "halfguard", "bottom half", "top half"],
  ["octopus guard"], ["k guard"], ["rubber guard"], ["spider guard"], ["lasso guard"],
  ["knee shield", "z guard"], ["knee cut", "knee slice", "knee slicing", "knee cutting", "kneecut"],
  ["side control", "side pin", "side mount"], ["mount", "mounted", "full mount"],
  ["armbar", "arm bar", "juji gatame"], ["triangle", "sankaku", "triangles"],
  ["rear naked", "rnc", "rear naked choke", "rear naked strangle"],
  ["arm triangle", "head and arm choke", "kata gatame"], ["leg lock", "leglock", "leg locks", "leglocks"],
  ["single leg x", "slx", "irimi ashi garami"], ["de la riva", "dlr"],
  ["reverse de la riva", "rdlr"], ["kesa gatame", "scarf hold"], ["body triangle"],
  ["underhook", "under hook", "underhooks", "under hooks"], ["crossface", "cross face", "crossfaced"],
  ["overhook", "over hook", "whizzer"], ["back control", "rear mount", "back mount"],
  ["two on one", "2 on 1"], ["grip fighting", "grip fight"], ["seatbelt", "seat belt"],
  ["off balance", "off balancing", "kuzushi"], ["choke", "strangle", "strangles", "chokes"],
  ["pass", "passing", "passed", "passes"], ["sweep", "sweeping", "swept", "sweeps"],
  ["escape", "escaping", "escapes", "get out"], ["retention", "retain", "recover guard", "reguard"],
  ["defense", "defence", "defending", "defend", "counter", "defenses", "counters"],
  ["flatten", "flattened", "flat", "flattening", "smashed", "flattening out"],
  ["elbow", "elbows"], ["pull", "pulling", "pulls", "pulled"], ["elbow escape", "elbow escapes"],
  ["back take", "back takes", "take the back", "taking the back"], ["back escape", "back escapes"],
  ["arm drag", "arm drags"], ["leg drag", "leg drags"], ["heel hook", "heel hooks", "heelhook"],
  ["guillotine", "guillotines"], ["toreando", "torreando", "bullfighter", "bull fighter"],
  ["guard retention", "retain guard", "retain my guard"], ["guard pass", "guard passing", "pass guard"],
  ["frame", "frames", "framing"], ["post", "posting", "posts"], ["grip", "grips", "gripping"],
];

const aliases = new Map(vocabulary.flatMap((terms) => terms.map((term) => [term, terms] as const)));
const phrases = new RegExp(`\\b(?:${[...aliases.keys()].sort((a, b) => b.length - a.length).join("|")})\\b`, "g");
const filler = new Set(`the and but for how what when where which why should could can cant dont doesnt wont
  they them their theirs him his her she our its from into against over with without while about after before
  having have has getting get gets got keep keeps always never still often every time just that this these
  there then out off anyone someone opponent opponents partner people guy guys during class training rolling
  rolls roll live sparring once help show find need want trying try make doing does did being been going
  stuck losing lose stop prevent avoid work working bjj jiu jitsu jiujitsu nogi video videos clip clips
  learn teach best better improve really also would look please give tips struggle struggling wrong
  play playing use using utilize start starting something recommend recommendations advice
  next last round rounds useful some problem problems advice detail details explain notes`.split(/\s+/));
const context = new Set(`pass sweep escape retention defense flatten frame post grip attack control entry pull
  guard leg arm elbow knee hand head foot hip shoulder back bottom top inside outside position side
  left right open closed high low first second other down forward`.split(/\s+/));

function words(raw: string) {
  return raw.toLowerCase().replace(/[’']s\b/g, "").replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

type Concept = { terms: string[]; weight: number };

function coachTerms(query: string, extraTerms: string[]) {
  const found = new Map<string, Concept>();
  function add(raw: string, suggested: boolean) {
    const text = words(normalizeJapaneseTerms(raw).text).replace(/\bno gi\b/g, "");
    const remember = (terms: string[], known: boolean) => {
      const key = terms[0];
      if (found.has(key)) return;
      const weight = context.has(key) ? 2 : known ? 6 : 3;
      found.set(key, { terms, weight: suggested ? weight * 0.7 : weight });
    };
    const rest = text.replace(phrases, (match) => {
      remember(aliases.get(match)!, true);
      return " ";
    });
    const tokens = rest.split(/\s+/).filter((term) => term.length >= 3 && term.length <= 36 && !filler.has(term));
    if (suggested && rest === text && tokens.length >= 2) {
      remember([tokens.slice(0, 5).join(" ")], true);
    } else {
      for (const token of tokens) remember([token], false);
    }
  }
  add(query.slice(0, 2000), false);
  for (const hint of extraTerms.slice(0, 6)) add(hint.slice(0, 100), true);
  return [...found.values()].sort((a, b) => b.weight - a.weight).slice(0, 12);
}

function asSearch(terms: Concept[]) {
  return terms.flatMap(({ terms }) => terms.map((phrase) => `"${phrase}"`)).join(" OR ");
}

// Search a bounded pool per anchor, so e.g. hundreds of "half guard" mentions
// can't crowd out the specific "crossface" examples. Only expand the best
// distinct moments, using the (video_id, cue_index) primary key for context.
function transcriptMatches(sql: CaptionSql, anchors: string[], allTerms: string, secondary: string) {
  return sql`
    WITH searches AS (
      SELECT websearch_to_tsquery('simple', value) AS anchor
      FROM jsonb_array_elements_text(${JSON.stringify(anchors)}::jsonb)
    ), hits AS (
      SELECT anchor, candidate.*,
        ts_rank(candidate.search_vector, websearch_to_tsquery('simple', ${allTerms})) +
        CASE WHEN candidate.search_vector @@ websearch_to_tsquery('simple', ${secondary || allTerms})
          THEN 1 ELSE 0 END AS relevance
      FROM searches
      CROSS JOIN LATERAL (
        SELECT c.video_id, c.cue_index, c.start_seconds, c.search_vector
        FROM video_caption_cues c
        JOIN drive_items v ON v.id = c.video_id
        WHERE c.search_vector @@ anchor AND v.item_type = 'video' AND v.deleted_at IS NULL
        LIMIT 2000
      ) candidate
    ), moments AS (
      SELECT DISTINCT ON (anchor, video_id, floor(start_seconds / 40)) *
      FROM hits
      ORDER BY anchor, video_id, floor(start_seconds / 40), relevance DESC, cue_index
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY anchor ORDER BY relevance DESC, cue_index, video_id) AS result
      FROM moments
    ), selected AS (
      SELECT DISTINCT video_id, cue_index, start_seconds FROM ranked WHERE result <= 36
    )
    SELECT v.id AS "videoId", v.name AS "videoName", v.path,
      passage.start_at AS "startSeconds", passage.end_at AS "endSeconds",
      passage.snippet, 'transcript' AS kind, section.id AS "sectionId"
    FROM selected h
    JOIN drive_items v ON v.id = h.video_id
    LEFT JOIN LATERAL (
      SELECT s.id, s.end_seconds FROM video_sections s
      WHERE s.video_id = h.video_id AND s.start_seconds <= h.start_seconds
      ORDER BY s.start_seconds DESC LIMIT 1
    ) section ON section.end_seconds IS NULL OR section.end_seconds > h.start_seconds
    CROSS JOIN LATERAL (
      SELECT min(c.start_seconds) AS start_at, max(c.end_seconds) AS end_at,
        left(string_agg(c.text, ' ' ORDER BY c.cue_index), 1200) AS snippet
      FROM video_caption_cues c
      WHERE c.video_id = h.video_id AND c.cue_index BETWEEN h.cue_index - 3 AND h.cue_index + 10
        AND c.start_seconds BETWEEN h.start_seconds - 14 AND h.start_seconds + 38
    ) passage
  `;
}

function divisionMatches(sql: CaptionSql, anchors: string, allTerms: string) {
  return sql`
    WITH divisions AS (
      SELECT s.id, s.video_id, s.start_seconds, s.end_seconds, s.label,
        string_agg(t.label, ', ' ORDER BY t.label) AS tags
      FROM video_sections s
      LEFT JOIN section_tags st ON st.section_id = s.id
      LEFT JOIN tags t ON t.id = st.tag_id
      GROUP BY s.id
    ), indexed AS (
      SELECT *, setweight(to_tsvector('simple', label), 'A') ||
        setweight(to_tsvector('simple', coalesce(tags, '')), 'C') AS terms
      FROM divisions
    )
    SELECT v.id AS "videoId", v.name AS "videoName", v.path,
      s.start_seconds AS "startSeconds", s.end_seconds AS "endSeconds",
      concat_ws(' · ', s.label, s.tags) AS snippet, 'division' AS kind, s.id AS "sectionId"
    FROM indexed s JOIN drive_items v ON v.id = s.video_id
    WHERE s.terms @@ websearch_to_tsquery('simple', ${anchors})
      AND v.item_type = 'video' AND v.deleted_at IS NULL
    ORDER BY ts_rank(s.terms, websearch_to_tsquery('simple', ${allTerms})) DESC, v.id, s.start_seconds
    LIMIT 36
  `;
}

function noteMatches(sql: CaptionSql, anchors: string) {
  return sql`
    WITH notes AS (
      SELECT video_id, timestamp_seconds, body, updated_at FROM timestamped_notes
      UNION ALL
      SELECT video_id, NULL, body, updated_at FROM running_notes
    ), matches AS (
      SELECT v.id, v.name, v.path, n.timestamp_seconds, n.body, q.terms
      FROM notes n JOIN drive_items v ON v.id = n.video_id
      CROSS JOIN (SELECT websearch_to_tsquery('simple', ${anchors}) AS terms) q
      WHERE v.item_type = 'video' AND v.deleted_at IS NULL AND to_tsvector('simple', n.body) @@ q.terms
      ORDER BY n.updated_at DESC LIMIT 20
    )
    SELECT id AS "videoId", name AS "videoName", path, coalesce(timestamp_seconds, 0) AS "startSeconds",
      NULL AS "endSeconds", 'note' AS kind, NULL AS "sectionId",
      CASE WHEN timestamp_seconds IS NULL THEN 'Whole-video note · ' ELSE '' END ||
        left(ts_headline('simple', body, terms, 'StartSel="", StopSel="", MinWords=30, MaxWords=100'), 800) AS snippet
    FROM matches
  `;
}

function chooseSources(rows: CoachSource[], concepts: Concept[], query: string) {
  const question = words(query);
  const noGi = /\bno ?gi\b/.test(question);
  const defensive = /\b(defen[cs]e|defend|stop|prevent|escape|escaping|get out|stuck|counter|getting passed)\b/.test(question);
  function score(source: CoachSource) {
    const snippet = ` ${words(source.snippet)} `;
    const path = ` ${words(source.path.join(" "))} `;
    let result = source.kind === "transcript" ? 1 : source.kind === "note" ? 0.8 : 0;
    for (const { terms, weight } of concepts) {
      const match = terms.find((t) => snippet.includes(` ${t} `));
      if (match) {
        result += weight;
        if (snippet.lastIndexOf(` ${match} `) > snippet.indexOf(` ${match} `)) result += 0.35;
      }
      if (terms.some((t) => path.includes(` ${t} `))) result += weight * 0.4;
    }
    if (defensive && /\b(retention|escapes?|defen[cs]e|counters?)\b/.test(path)) result += 2;
    if (/\bbottom half\b/.test(question) && snippet.includes(" top half ") && !snippet.includes(" bottom half ")) result -= 2;
    if (noGi && /\b(lapel|sleeve|collar grip)\b/.test(snippet)) result *= 0.4;
    return result;
  }
  const ranked = rows.map((source) => ({ source, score: score(source) }))
    .sort((a, b) => b.score - a.score || a.source.videoId.localeCompare(b.source.videoId)
      || a.source.startSeconds - b.source.startSeconds);
  const selected: CoachSource[] = [];
  // Prefer one strong example per video before revisiting the same lesson.
  // Preserve a relevant personal note even if it accompanies the exact clip.
  for (const perVideo of [1, 2]) {
    for (const { source } of ranked) {
      if (selected.includes(source)) continue;
      const same = selected.filter((item) => item.videoId === source.videoId &&
        (item.kind === "note") === (source.kind === "note"));
      if (same.length >= perVideo || same.some((item) => Math.abs(item.startSeconds - source.startSeconds) < 45
        || (item.sectionId && item.sectionId === source.sectionId && item.kind !== source.kind))) continue;
      if (source.kind !== "transcript" && selected.filter((item) => item.kind === source.kind).length >= 2) continue;
      selected.push(source);
      if (selected.length === 8) break;
    }
    if (selected.length === 8) break;
  }
  // With a popular topic, dozens of near-tied spoken matches can otherwise
  // bury the student's own correction even when it uses the exact same terms.
  if (selected.length === 8 && !selected.some((source) => source.kind === "note")) {
    const note = ranked.find((row) => row.source.kind === "note");
    if (note && note.score >= ranked[0].score * 0.7) selected[7] = note.source;
  }
  return selected;
}

export async function searchCoachLibrary(sql: CaptionSql, query: string, includeNotes: boolean, extraTerms: string[] = []) {
  const concepts = coachTerms(query, extraTerms);
  if (!concepts.length) return [];
  const primary = concepts.filter((term) => concepts[0].weight < 4 || term.weight >= 4).slice(0, 4);
  const anchors = asSearch(primary);
  const allTerms = asSearch(concepts);
  const results = await Promise.all([
    transcriptMatches(sql, primary.map((term) => asSearch([term])), allTerms, asSearch(concepts.slice(primary.length))),
    divisionMatches(sql, anchors, allTerms),
    includeNotes ? noteMatches(sql, anchors) : [],
  ]);
  return chooseSources(results.flat() as CoachSource[], concepts, query);
}

export async function findCoachSources(query: string, includeNotes: boolean, extraTerms: string[] = []): Promise<CoachSource[]> {
  const { sql } = await import("../db");
  return searchCoachLibrary(sql, query, includeNotes, extraTerms);
}
