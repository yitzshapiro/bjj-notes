# BJJ Notes

BJJ Notes is a private, single-user video study notebook for a Google Drive library. It mirrors one configured Drive folder without renaming or flattening it, remembers playback progress in Neon Postgres, and keeps timestamped notes, running notes, divisions, and focused/starred sections beside each video.

Run it locally or on your own single-user VPS with Docker Compose and Caddy. The same Google email allowlist applies in both setups.

## What it does

- Opens **Train** after sign-in with a class objective, a training journal, a library coach and video review.
- Links a personal decision map to My Game and tracks outcomes in positional rounds, rolling and competition.
- Signs in with Google OAuth and rejects every account except one configured email address.
- Requests Google Drive read-only access.
- Mirrors the exact folder and video names beneath one configured parent folder.
- Saves playback position, completion state, timestamped notes, running notes, division presets, and starred/focused video sections in Neon.
- Tags every division by position, phase, and technique, and makes the whole library searchable.
- Groups divisions into **game plans**: ordered stages that form a route through the library toward one skill.
- Tracks **My Game** — the techniques you are trying to land, and every dated occasion they worked.
- Plays video with study-oriented keyboard shortcuts and a persistent speed control.
- Keeps a watch history of the last year, grouped by when you watched.
- Exports timestamped notes, running notes, or both as Markdown or JSON.
- Supports desktop and mobile layouts.

BJJ Notes does not upload, rename, move, edit, or delete anything in Google Drive. The Drive folder remains the source of truth for the video hierarchy; Neon stores app state and a metadata index.

## Training

Existing installations need [migration 0007](drizzle/0007_training.sql) before using the updated app. Check the configured database before running `pnpm db:migrate`. The migration creates training records and links hits to their journal session. Existing hits are preserved. No video reimport or retranscription is required.

1. **Today** shows a pinned objective first, then recurring problems, Focus or an available plan step. Edit the cue and mat test to fit class. Tap an outcome after training to prefill the journal.
2. **Coach** opens a conversation at `/coach`. Type or dictate a question about a round. With AI enabled, the reply streams in as Markdown. Tap a timestamp to see its source, play the clip or compare it with your roll. Use the goal button to put the cue, drill and linked clips on **Today**. Library-only mode finds clips without AI.
3. **Journal** accepts text, keyboard dictation or browser speech recognition where available. Review suggested outcomes, adjust the date and context, and optionally link each result to My Game. AI analysis runs only when requested. Saving a session records one hit for each linked technique that worked. Deleting a session removes its linked hits. Undoing a hit in My Game leaves the journal as written.
4. **Review** pauses a clip at a decision. Predict the response, reveal it and grade yourself. Four starter questions appear when the associated files match unique library titles. Choose **Quiz here** or **Compare** in the study player to use the current timestamp. **Side by side** pairs a Drive instructional with a Drive or device recording. Local media stays on the device and must be selected again when reopening the comparison.
5. **My Game** includes a map. Add a position, then a branch for each partner reaction. Attach a technique, timestamped lessons, external HTTPS links or a correction. Unanswered branches become gaps that can be opened in Coach.

Trends cover the latest 12 sessions against resistance. Each topic counts once per session. A success takes precedence over a miss, and a miss takes precedence over no opportunity. Drilling is excluded. These are self-reported session outcomes, not a count of individual attempts.

### Asking Coach

Describe a position and what your partner did, for example “They keep pulling their elbow out of my shoulder crunch.” Tap a suggestion to edit it before sending. Follow up in the same chat or use **New chat** to start over. The square button stops a reply. Draft answers cannot be saved as goals.

Coach reopens your most recently updated conversation. Sign in with the same Google account on another device and open **Chats** to search by the first question, pick up a thread or delete it. The current conversation checks for changes when you return to the tab. Opening a question from Training or Journal starts a fresh chat.

Wait for **Saved to Chats** before switching devices. If a save fails, **Retry save** keeps the answer without asking Coach again. If a different device has already replied or deleted the chat, you can save just your new question and answer as a separate conversation.

The app stores completed exchanges, library search results, source excerpts (including matching notes when enabled), provider IDs and context choices in the existing `training_items` table. No further migration is needed after 0007. Drafts and unfinished replies stay out of history. Earlier tab-only conversations cannot be recovered after refresh. Confirming deletion clears the conversation and account association, leaving an empty record with the random chat ID to block delayed saves. Drive videos, separately saved goals and original notes are unaffected.

### Home screen

The web app manifest launches **Training** and includes shortcuts to **Coach** and the journal. The favicon and Apple, Android and maskable launcher icons come from [the belt illustration](public/icons/belt.svg). Run `pnpm exec tsx scripts/generate-icons.ts` after editing the illustration. Google sign-in, Drive playback and coaching need a connection.

### OpenAI connection

Library search works without an AI provider. Google sign-in still controls access to your app and Drive. Eligible ChatGPT accounts can authorize coaching against their plan without an API key, new Google redirect, or OpenAI client secret.

#### Personal VPS

1. Deploy the updated Docker image containing the ChatGPT receiver **and** the Compose file. The existing `bjj-deploy` script pulls from Git, so the changes must be on the VPS checkout's upstream branch first. Keep the same Compose project name to reuse the volume.
2. Open Terminal in this project on your Mac with dependencies installed (`pnpm install`). Replace `user@your-vps` with your SSH login or alias. The host key must already be trusted in `known_hosts`, and your login must be able to run `docker exec` on the `bjj-notes` container. For a custom port, use an SSH alias.

   ```sh
   pnpm coach:connect user@your-vps
   ```

   If you normally use `ssh -i`, put `-i` or `--identity` and the same key path before the host. This example checks SSH, Docker and the deployed receiver without opening a browser or starting OAuth, then connects.

   ```sh
   pnpm coach:connect -i ~/.ssh/your_key user@your-vps --check
   pnpm coach:connect -i ~/.ssh/your_key user@your-vps
   ```

3. Answer any OpenSSH password, key passphrase or keyboard-interactive prompts in Terminal. In the browser, verify the server name, choose **Continue with ChatGPT** and approve your account and workspace. Keep Terminal open until it confirms the connection. The helper handles the temporary callback on `127.0.0.1` on your Mac.
4. Reload the hosted app. Open **Coach**, then **Coach settings** and select **Use plan** if the plan isn't already in use.

Run the connection command again to reconnect the active account. For a particular account, append `--account 1` using the number shown in Coach settings. Use `--new` to add another account. Both computers need outbound access to OpenAI.

If an older image blocks access to `/app/scripts`, replace `--check` with `--repair-permissions` to repair the running container and connect in one SSH session. This optional step runs a separate command as container root. It changes only the root-owned scripts directory from `0444` to `0555` after checking the receiver. The receiver itself remains read-only and runs as the app user. The repair lasts until the container is replaced. Rebuild with the corrected Dockerfile for a permanent fix. If the receiver is missing, deploy the image containing it.

The helper follows [OpenAI’s self-hosted VM guidance](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms). It sends one newly approved session over SSH. Only proceed with a server and administrators you trust. The VPS refreshes tokens and keeps them with its installation ID in the private `coach_data` volume under `/var/lib/bjj-notes/coach`, scoped to the configured Google email. Ordinary container rebuilds retain the volume. Removing it (for example with `docker compose down -v`) loses the connection. Protect any volume backups as credentials.

#### Local installation

If the app runs on the same computer as the browser, open `http://localhost:3000` and choose **Coach → Coach settings → Continue with ChatGPT**. For [local OAuth](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), the running Next.js process must be reachable on `127.0.0.1` at the same port. The account file lives under `~/.config/bjj-notes/`, scoped to the working directory and configured Google email.

#### Account controls and data sharing

Choose **Disconnect** in Coach settings to revoke the session and clear its saved tokens. If revocation can't be confirmed, check [ChatGPT settings](https://chatgpt.com/settings/usage). Signing out of Google leaves the ChatGPT connection in place.

To use separate API billing, set `OPENAI_API_KEY` in the server environment, restart the app and select **Use API key** in Coach settings. Failed ChatGPT requests never switch to a paid key. The API key path defaults to `gpt-5.4-mini`. Set `OPENAI_MODEL` to override it. The ChatGPT path uses the requested model when visible or the first visible model in the account catalog.

Coach sends the question, matching text excerpts, titles, course names and up to three previous exchanges in the chat to OpenAI when you request a lesson. **Context** lets you include matching video notes and results from the last four sessions. Changing provider or turning an option off stops earlier exchanges that used that context from being included. Journal analysis sends the note you choose to analyze. Responses requests set `store: false`. No Drive video or personal recording goes to OpenAI. Browser dictation may use the browser vendor’s speech service. The library-only search and automatic clip suggestions use the app database without an AI call.

## Prerequisites

- Node.js 20 or newer
- pnpm 10 (the repository pins the expected version in `package.json`)
- A Neon account and database
- A Google Cloud project owned by the Google account that will use BJJ Notes
- A Google Drive parent folder containing the video library

## Local setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Create a Neon project and copy its pooled/serverless Postgres connection string. See [Neon database setup](#neon-database-setup).

3. Enable the Google Drive API and create a Google OAuth Web application client. Register this local callback exactly:

   ```text
   http://localhost:3000/api/auth/callback/google
   ```

   The complete walkthrough is in [docs/google-oauth-setup.md](docs/google-oauth-setup.md).

4. Copy `.env.example` to `.env.local`, then replace every placeholder:

   ```bash
   cp .env.example .env.local
   ```

5. Apply the checked-in database migrations:

   ```bash
   pnpm db:migrate
   ```

6. Start the app locally and open `http://localhost:3000`:

   ```bash
   pnpm dev
   ```

7. Sign in with the exact account in `ALLOWED_GOOGLE_EMAIL`, then sync the library. An account with any other email is denied even if it can complete Google's OAuth screen.

## Neon database setup

1. In the [Neon console](https://console.neon.tech/), create a project and database. A free development project is sufficient for a personal library.
2. In the project's **Connect** panel, select the database and copy the pooled connection string. It normally ends with `?sslmode=require`.
3. Put that entire string in `DATABASE_URL` in `.env.local`. Do not commit it.
4. Run `pnpm db:migrate` once and whenever new checked-in migrations are added.

`pnpm db:generate` is for developers changing `src/db/schema.ts`; it generates a migration for review. It is not needed for an ordinary first-time setup.

Neon stores:

- the Drive metadata needed to rebuild the library tree;
- current playback position and completion status;
- timestamped and running notes;
- reusable division presets;
- video sections, including starred and current-focus state;
- the tag vocabulary and which tags apply to which division;
- game plans, their stages, and the divisions each stage drills; and
- My Game entries and the dated hits logged against them.

Video bytes remain in Google Drive and are not copied into Postgres.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon pooled/serverless Postgres connection string. |
| `AUTH_SECRET` | Random secret used to protect the local Auth.js session. Generate one with `openssl rand -base64 32`. |
| `AUTH_GOOGLE_ID` | OAuth Web application client ID from Google Cloud. |
| `AUTH_GOOGLE_SECRET` | OAuth Web application client secret from Google Cloud. |
| `ALLOWED_GOOGLE_EMAIL` | The one Google account allowed to sign in. Comparison is case-insensitive. |
| `DRIVE_ROOT_FOLDER_ID` | ID of the parent Drive folder mirrored by BJJ Notes. |
| `BJJ_COACH_DIR` | Compose sets this to private storage in the named volume. Leave unset locally. |
| `OPENAI_API_KEY` | Optional server-side key for separately billed coaching. |
| `OPENAI_MODEL` | Optional model preference. |

Restart the local app after changing environment variables.

## Finding the parent folder ID

Open the intended parent folder in Google Drive. Its URL looks like:

```text
https://drive.google.com/drive/folders/1ExampleFolderIdHere
```

Copy only the value after `/folders/` into `DRIVE_ROOT_FOLDER_ID`. The signed-in account must be able to read that folder and its descendants.

Only descendants of this root are shown. Folder and video names are kept verbatim, and the tree uses the same nesting as Drive. Non-video files are ignored.

## Player shortcuts

The study player is built for reviewing technique, where the useful controls are
speed and short jumps rather than scrubbing.

| Key | Action |
| --- | --- |
| `→` | Skip forward 10 seconds |
| `←` | Skip back 10 seconds |
| `Shift` + `.` | Next speed up |
| `Shift` + `,` | Next speed down |

Speeds step through 0.25× to 3× and stop at each end rather than wrapping. The
chosen speed is remembered across videos, and the same steps are available from
the speed button next to the player for pointer and touch use.

Shortcuts are ignored while the cursor is in a note field or a dialog is open, so
typing a comma in a running note never changes playback speed. The arrow keys
replace the browser's own 5-second seek so the step is a predictable 10 seconds
wherever focus happens to be.

## History

`/history` lists every video opened in the last year, most recent first and
grouped under **Today**, **Yesterday**, **Earlier this week**, **Earlier this
month**, and then by month. Each row resumes where playback stopped, and shows
how much is left, how many divisions the video has, and how many notes you took
on it. Filters narrow the list to in-progress, completed, or starred.

The one-year limit applies to the **listing only**. Progress older than a year
stays in `video_progress`, so an old resume position is never lost by opening
this page — it simply is not shown.

Grouping is by local calendar day rather than elapsed hours, so something watched
at 23:50 reads as "Yesterday" at 00:10 rather than "Today", and recency takes
priority over the calendar: a video watched four days ago stays under "Earlier
this week" even when those four days crossed into a new month.

## My Game

A game plan is what you intend to learn. **My Game** is what you have claimed —
the techniques you are actively trying to land. The journal can record their
outcomes alongside your notes from the rest of the class.

Add any division to your game from the Divisions browser or from a plan, then
mark it every time it lands. Each hit is stored as a dated event with a context
(drilling, positional, live rolling, or competition) rather than as a counter,
because the useful question is not "how many times" but "how often, and how
recently".

Status is derived from that history, never set by hand:

| Status | Earned by |
| --- | --- |
| Untested | In your game, not yet landed against resistance |
| Landing | Landed on 1 separate day |
| Working | Landed on 3 separate days |
| Core | Landed on 6 separate days |

Two rules make the status mean something. **Distinct days count, not raw hits** —
landing something four times in one good round is one day of evidence, and a
status you can inflate in a single session proves nothing. And **drilling
repetitions are excluded**, since the whole point is whether it survives
resistance. Marking a division practiced (the check button) still tracks drilling
separately on the division itself.

## Division tags

Every division is filed under three kinds of tag — a **position** (closed guard,
half guard, leg entanglement…), a **phase** of the exchange (entry, sweep,
submission, escape, retention…), and where relevant a named **technique**
(triangle, kimura, heel hook…). The `/divisions` page searches across all of
them, so a technique can be found without remembering which volume it was in.

Tags are assigned by the rules in [`src/lib/classify.ts`](src/lib/classify.ts),
which reads two signals with different weights:

| Signal | Confidence | Why |
| --- | --- | --- |
| The division label | 0.9 | Specific to that one division. |
| The Drive folder it sits under | 0.6 | Tells you the subject of the whole instructional, but is broad. |
| Both agree | 0.95 | Treated as near-certain. |

Anything below `0.7` renders as a dashed chip — a reasonable inference from the
instructional rather than something read off the label. The rules are
deliberately conservative: an ambiguous division is left untagged, because a
missing tag is a gap you can still search around while a wrong tag hides a
division for good.

Run the classifier after syncing or importing divisions:

```bash
pnpm tag:divisions
```

That prints coverage and per-tag counts without writing. Add `--apply` to save:

```bash
pnpm tag:divisions --apply
```

A re-run replaces only the rows the classifier owns (`source = 'auto'`), so tags
corrected by hand are never overwritten. Editing the rules in `classify.ts` and
re-running is the intended way to improve coverage; `pnpm test` covers the rules
that are easy to get subtly wrong.

## Game plans

A game plan is a named route through the library: ordered stages, each holding
divisions that already exist in `video_sections`. Stages carry an intent and an
optional mat test; each division is tagged with a role (`entry`, `control`,
`attack`, `recovery`, or `concept`) so theory is visibly separate from what you
drill.

Plans do not store reps of their own. A step points at the division it drills, so
`video_sections.practice_count` remains the single record of what was trained and
the focus board stays in sync — marking a step practiced on a plan is the same
write as marking it practiced anywhere else.

One plan ships with the app. **In Guard → Immediate Attack** is seven stages and
51 divisions, built on the premise that guard is a position you arrive in —
swept, stuffed on a shot, out of a scramble, or off a pull — and attack from
immediately. It draws on *New Wave Open Guard* Vol. 1–2, *Go Further Faster*
Closed Guard, Open Guard and Guard Retention, *No-Gi Half Guard*, and *Enter the
System: Triangles*. Seed it after the library has been synced:

```bash
pnpm seed:guard-plan
```

That prints the plan without writing. Add `--apply` to save it, then open
`/plans/guard-attack-system`:

```bash
pnpm seed:guard-plan --apply
```

The seeder resolves every step against an existing division by video name and
start time. If a division is missing or ambiguous it fails with the list of
unresolved steps rather than writing a partial plan, and re-running replaces the
plan without touching practice counts.

## Exports

Each video's notes can be exported in either format:

- **Markdown (`.md`)** — readable headings, Drive path, progress, sections, timestamped notes, and/or running notes.
- **JSON (`.json`)** — structured data suitable for backup or another tool.

For either format, choose a combined export or export only timestamped notes or only running notes. Exporting downloads a copy; it does not remove or alter the state in Neon.

## Commands

For automatic SRT generation with **Deepgram Nova-3**, see
[subtitle setup, resume instructions, and runtime/cost estimates](docs/subtitles.md).
`pnpm subtitles:estimate` previews the saved library without downloading media or
calling Deepgram; `pnpm subtitles:generate` performs the standalone transcription job.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Run BJJ Notes locally. |
| `pnpm test` | Run unit tests once. |
| `pnpm typecheck` | Check TypeScript without producing build files. |
| `pnpm lint` | Run the code-quality checks. |
| `pnpm build` | Create a production build of the website. |
| `pnpm build:coach-vps` | Bundle the VPS session receiver after the website build. Docker runs this automatically. |
| `pnpm coach:connect --help` | Show the desktop sign-in options for a personal VPS. |
| `pnpm db:generate` | Generate a migration after an intentional schema change. |
| `pnpm db:migrate` | Apply checked-in migrations to `DATABASE_URL`. |
| `pnpm tag:divisions` | Preview the division tagging; add `--apply` to write it. |
| `pnpm seed:guard-plan` | Preview the built-in guard game plan; add `--apply` to write it. |

## Privacy and security

- Keep `.env.local` local and never commit OAuth credentials, `AUTH_SECRET`, or the Neon connection string.
- Use a unique `AUTH_SECRET` for each installation.
- Keep `ALLOWED_GOOGLE_EMAIL` set. An empty allowlist denies all sign-ins rather than opening the app.
- Google access tokens are kept in the encrypted/signed Auth.js session flow and are used server-side. Do not expose them in browser-visible logs or exports.
- The OAuth scope is `drive.readonly`; the app cannot change Drive contents through this authorization.
- Notes may contain private training information. Neon is remote storage, so protect the Neon account with MFA and rotate the database password if the connection string is exposed.
- Keep the VPS `.env` and ChatGPT account directory private. Never paste the contents into support messages.

See [docs/architecture.md](docs/architecture.md) for the data flow and trust boundaries.
