# Architecture

## Overview

BJJ Notes is a local-first-in-usage, server-backed Next.js application. The browser provides the responsive library, video, and note-taking experience; the Next.js server keeps Google and Neon credentials out of browser code; Google Drive remains the source of truth for media and hierarchy; and Neon Postgres stores durable study state.

```text
Browser on localhost or HTTPS via Caddy
        │ session requests, library actions, notes, progress
        ▼
Next.js server + Auth.js
        ├── Google OAuth identity and read-only Drive API
        ├── Optional OpenAI coaching using ChatGPT plan access or an API key
        └── Drizzle ORM → Neon Postgres
```

Next.js runs locally or in the single-user VPS container. Google and Neon remain external services.

## Responsibilities

### Browser UI

- Shows the Drive folder tree without changing its names or nesting.
- Plays the selected video and restores saved progress.
- Lists the last year of watch history, grouped by when each video was watched.
- Applies playback-speed and skip shortcuts, keeping the chosen speed across videos.
- Captures timestamped notes at a playback position and free-form running notes.
- Applies reusable division labels to video sections and exposes starred/current-focus state.
- Searches every division in the library and filters it by position, phase, and technique.
- Maintains My Game and logs each occasion a technique lands.
- Requests Markdown or JSON exports.

The browser should never receive the Google client secret, Neon connection string, refresh token, or raw database access.

### Next.js server

- Completes the Google OAuth flow through Auth.js.
- Enforces the single-email allowlist at sign-in and authentication on private routes.
- Refreshes Google access tokens when needed.
- Calls Google Drive with the read-only scope.
- Validates mutations and reads/writes the app's state through Drizzle.
- Streams or proxies video reads when authenticated Drive access is required.

### Google Drive

Google Drive owns the video files and canonical folder structure. `DRIVE_ROOT_FOLDER_ID` is the only library entry point. Sync walks descendants of that folder, retains exact names and parent relationships, indexes folders and `video/*` files, and ignores unrelated files.

The OAuth permission is `drive.readonly`. BJJ Notes does not have authorization to reorganize the library or modify any Drive item.

### Neon Postgres

Neon holds durable app state and a synchronized Drive metadata index. Drizzle migrations define these tables:

| Table | Responsibility |
| --- | --- |
| `drive_items` | Folder/video metadata, exact path, parent, ordering, media metadata, and sync/deletion timestamps. |
| `video_progress` | Playback position, known duration, completion, and last-watched time. |
| `timestamped_notes` | Notes tied to a playback time within a video. |
| `running_notes` | One free-form running note document per video. |
| `division_presets` | Reusable section labels, optional colors, and ordering. |
| `video_sections` | Per-video labeled time ranges with starred and focused state. |
| `tags` | The position/phase/technique vocabulary, addressed by a unique slug. |
| `section_tags` | Which tags apply to which division, with the source and confidence. |
| `game_entries` | Techniques claimed into My Game, one per division. |
| `game_hits` | Dated occasions a technique worked, with the context it worked in. |
| `game_plans` | Named routes through the library, addressed by a unique slug. |
| `plan_stages` | Ordered stages within a plan, each with an intent and optional mat test. |
| `plan_steps` | The divisions one stage drills, each with a role and sort order. |

App-owned video records reference `drive_items`. Deleting a video record cascades to its progress, notes, and sections; a deleted division preset leaves its video section intact and clears only the preset reference.

A plan step references a division through `section_id`, which is nullable and clears rather than cascades. Each step also stores its own `video_id`, `label`, and `start_seconds`, so re-importing or deleting divisions can never silently delete a plan — a step whose link is broken still resolves a deep link from its own columns. Plans are addressed by slug in the UI; because `id` is a uuid column, a lookup only compares against it when the path segment is actually a uuid.

Plans deliberately store no practice state. Reps stay on `video_sections`, so a plan, the focus board, and the study panel all read and write the same counter.

## Watch history

History is a read-only projection of `video_progress`; it introduces no tables of its own. The one-year cutoff is applied as a `WHERE` clause on `last_watched_at` and never as a delete, so the listing shrinks while resume positions are preserved indefinitely.

Bucketing lives in `src/lib/history.ts` as pure functions over `Date`, because the failure modes are all boundary conditions: a watch ten minutes before midnight belongs to yesterday rather than to a rolling 24-hour window, a watch four days ago belongs to "Earlier this week" even when the week crossed a month boundary, and a month label needs its year only once it leaves the current one. Those cases are covered by unit tests rather than checked by eye.

`groupHistory` preserves the order it receives rather than sorting, so the SQL `ORDER BY last_watched_at DESC` remains the single definition of ordering.

## Playback controls

Speed stepping, skip distance, and the key-to-action mapping live in `src/lib/playback-rate.ts` as pure functions, so the rules that are easy to get subtly wrong — where a step lands from an off-scale rate, which chords must be ignored, which elements count as typing targets — are unit-tested without a DOM.

Two details are deliberate. Speed steps to the next rate strictly above or below the current one rather than snapping to the nearest and then stepping, so slowing down from an off-scale 1.1× reaches 1× instead of overshooting to 0.75×. And the handler calls `preventDefault()` on the arrow keys, because a focused `<video controls>` element seeks 5 seconds natively and would otherwise compound with the app's 10-second step.

The selected rate is persisted in `localStorage` and re-applied on `loadedmetadata`, since a seek that calls `video.load()` resets `playbackRate` to 1.

## My Game and evidence

Three records of a technique coexist deliberately, because they answer different questions. `video_sections.practice_count` counts drilling. `plan_steps` records what you intend to learn. `game_entries` plus `game_hits` records what you are trying to land and when it worked.

Hits are stored as rows rather than a counter so the history stays interrogable. A counter cannot distinguish four hits in one round from four hits across a month, and that distinction is the entire signal — so `src/lib/game-status.ts` derives status from *distinct local calendar days*, excluding drilling contexts. Status is therefore evidence, not a label, and cannot be inflated in a single session. This is the same principle a belt-requirements view would need, and the hit log is the data it would read.

`game_entries.section_id` is unique and nullable: unique so a division cannot be claimed twice, nullable so re-importing divisions clears the link rather than deleting the entry. Deleting an entry cascades to its hits.

## Division tagging

Tagging is a projection of data the library already has, not a new source of truth. `src/lib/classify.ts` is a pure function from a division's label and Drive path to a list of `{ slug, confidence }`, which makes the rules unit-testable without a database and keeps the vocabulary in one place for both the seeder and the UI.

Label matches score above folder matches because a folder describes a whole instructional while a label describes one division; agreement between the two scores highest. Rules are conservative by design — an ambiguous division is left untagged, since a missing tag is a gap search can work around and a wrong tag removes a division from the results it belongs in.

`section_tags.source` separates generated rows from hand corrections. Re-running the classifier deletes and rewrites only `auto` rows, so improving the rules never costs manual work. Tag filters in the browser are AND-ed: asking for `open-guard` and `sweep` returns divisions carrying both, which is the only useful default at this library size.

## Library synchronization and hierarchy

The Drive root and every discovered descendant are normalized into metadata records. The local tree is then constructed from parent IDs rather than by parsing or rewriting names:

1. Load the configured root.
2. Discover descendant folders and video files.
3. Preserve every item's exact Drive name and parent relationship.
4. Build an in-memory tree from those relationships.
5. Sort deterministically for a stable UI while keeping the underlying names unchanged.

Folders appear before videos, and names use natural numeric ordering so `Lesson 2` precedes `Lesson 10`. A deterministic ID tie-breaker handles duplicate names. Items not reachable from the configured root do not enter the visible library.

Sync is metadata-only. The database does not store video bytes, and a synchronization never writes to Drive.

## Authentication and authorization

### App access

The authorization layers are intentionally separate:

1. Google authenticates the account and grants Drive read-only consent.
2. The Auth.js `signIn` callback compares the verified Google email with `ALLOWED_GOOGLE_EMAIL`.
3. Private pages and server operations require an authenticated session.
4. Drive operations remain limited by both Google's read-only scope and the account's existing Drive permissions.

An empty allowlist fails closed. The OAuth flow requests offline access so the server can refresh short-lived access tokens; refresh failure should return the user to sign-in rather than exposing credentials or silently bypassing Drive checks.

### Optional ChatGPT connection

The [desktop helper](../scripts/connect-coach.ts) opens one SSH channel to the [container receiver](../scripts/coach-vps.ts). The receiver creates or reuses the VPS installation ID, selects a registration and issues a one-use nonce. The desktop completes OAuth with PKCE on a temporary loopback port. After approval, it sends the fresh session on the same SSH channel through standard input. There is no web endpoint for importing tokens.

The receiver verifies the signed ID token, nonce, registration and access to the model catalog before saving. The VPS owns refreshes. Next.js and the receiver share the same per-owner account file under `BJJ_COACH_DIR`, with exclusive locking and atomic file replacement. The browser gets account labels and status only. See [setup and storage](../README.md#personal-vps).

## State and write behavior

The application writes only app-owned state to Neon. Playback updates should be throttled or saved at meaningful events such as pause, seek completion, or page exit rather than on every video frame. Text changes should use reactive, debounced saves with visible saving/saved/error feedback so desktop and mobile use do not depend on form submission.

Drive sync and app-state mutations are separate operations. A Drive rename or move becomes visible after synchronization; it must not discard notes because app state keys use the stable Drive file ID.

## Exports

Exports are pure projections of one video's state:

- `combined` includes progress, sections, timestamped notes, and running notes;
- `timestamped` includes only time-linked notes and video identity/path; and
- `running` includes only the running note and video identity/path.

Markdown favors human reading. JSON retains structured IDs, seconds, flags, and paths for backups or later tooling. Timestamped notes are sorted by time with an ID tie-breaker, making repeated exports stable. Generating an export does not mutate Neon or Drive.

## Trust boundaries and privacy

| Boundary | Sensitive data | Control |
| --- | --- | --- |
| Browser ↔ Next.js server | Session and personal notes | HTTPS on the VPS, authenticated routes, validated payloads, same-origin requests. |
| Desktop helper ↔ personal VPS | Selected ChatGPT session | Verified SSH host, private stdin pipe, restricted Docker volume. |
| Next.js server ↔ OpenAI | Selected excerpts, questions and optional journal content | Server-side credentials, explicit AI actions, no video uploads. |
| Next.js server ↔ Google | Access/refresh tokens and video content | Server-only tokens, exact OAuth callback, read-only scope. |
| Next.js server ↔ Neon | Notes, progress, Drive metadata | Server-only TLS connection string and migrations. |
| Server environment | OAuth secret, Auth.js secret, database credentials | Private environment files, OS account protection, secret rotation. |

The app is single-user by design, but local-only operation does not remove the need for authorization. Every server operation must continue to validate the session; the email allowlist must remain configured; and exports should be treated as personal data once downloaded.

