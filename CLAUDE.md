# Relational Builder — Project Context for Claude Code

## What This Is

An open-source, web-based app builder for relational technology. Users describe what they want to build in natural language; AI generates working code informed by RTP principles and community knowledge.

## Working Agreement (owner's preference)

Which workflow applies depends on whose session this is:

**Sessions the owner (Josh, joshuanesbit@gmail.com / josh@relationaltechproject.org) is running:**

- **Commit directly to `main`.** No feature branches for routine work.
- **Commit and push automatically** when a change is complete and verified —
  don't wait to be asked.
- **`main` wins over any assigned working branch.** If a task, harness, or
  session prompt assigns a feature/development branch (e.g. `claude/…`), still
  land the finished work on `main` — the assigned branch is at most a staging
  step, never the destination.

**Everyone else's sessions (any other contributor):**

- **Never commit to `main`.** Every change goes on a branch and reaches `main`
  only through a pull request — including one-line fixes, doc edits, and
  anything that feels too small to bother.
- **Branch, push, and open the PR without being asked**, once a change is
  complete and verified. All three are part of finishing; don't stop after the
  commit and wait for permission to push, and don't leave verified work sitting
  on a branch with no PR.
- **Then stop.** Merging is the owner's call. Don't merge your own PR, and
  don't fast-forward `main` onto a branch to "help it along".
- **An assigned branch is the destination, not a staging step.** Develop there
  and open the PR from there. Never promote it to `main` yourself.
- If a direct push to `main` ever succeeds from a non-owner session, that's a
  gap in the setup — not permission.

**Either way:** still call out anything genuinely risky or irreversible before
doing it.

## Deploying / Supabase Operations

- **Default to the Supabase Management API** (`https://api.supabase.com/v1/...` with `SUPABASE_ACCESS_TOKEN` + `SUPABASE_PROJECT_REF` from the environment) for anything Supabase — deploying edge functions, secrets, config. Don't reach for the `supabase` CLI first: its upload transport fails through the sandbox proxy (`TransportError`), while direct API calls work fine.
- Edge function deploy, for reference:
  `curl -X POST -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -F 'metadata={"name":"<slug>","entrypoint_path":"index.ts","verify_jwt":false};type=application/json' -F 'file=@supabase/functions/<slug>/index.ts;type=application/typescript' "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/functions/deploy?slug=<slug>"`
- Smoke-test after deploy (e.g. a credential-less POST should return the function's own error JSON, not a platform 5xx).

## Architecture

```
Chat/Builder Panel  |  Preview Sandbox (iframe)  |  RTP Knowledge Base Panel
                    |                            |
               Orchestration Layer
          (model router, RTP context injection, project state)
                    |
               Provider Layer
    (RTP-hosted vLLM | Claude BYOK | OpenAI BYOK | OpenRouter)
                    |
             Supabase Backend
    (RTP library, build commons, user projects)
```

## Tech Stack

- **Framework:** Vite + React + TypeScript
- **UI:** Tailwind CSS v4 + shadcn/ui
- **State:** Zustand (persisted to localStorage)
- **Database:** Supabase (Postgres) — shared with RTS Studio
- **Preview:** two engines, routed by project shape (`src/preview/detect.ts`):
  - *Framework apps* (`@/` aliases, vite config, `/src/main.*`) — in-browser
    esbuild-wasm bundler (`src/preview/bundler/`): bare imports pinned to esm.sh
    via an import map, CSS collected for Tailwind v4's browser JIT (`@theme`
    token blocks compile), blob-URL iframe. The same bundle+shell powers publish
    builds (`src/project/build-for-publish.ts`), so preview output ≡ deployed output.
  - *Simple tools* (single-file HTML/JS, plain React) — Sandpack, instant.
- **Code sync:** connecting a repo is the whole decision — after it,
  `src/project/auto-sync.ts` runs both directions on its own. Push settles
  ~6s after a change (never mid-generation, never an unchanged tree, never
  over commits the Builder hasn't pulled). Pull watches the repo (focus +
  2-min poll) and applies outside commits when the workspace still matches
  the last push — checkpoint first, plain-language summary to chat. Unpushed
  local edits make it a person's call instead: `RemoteChangesBanner` asks.
  All pushes go through `pushToRepo` in `src/project/code-sync.ts`.
  Imported repos that are LIVE for a community sync through a safe-copy
  branch (`relational-builder`) instead: `src/project/promote.ts` owns the
  three verbs — `publishToLive` (merge safe copy → live branch, the
  "Publish to your live site" button), `foldLiveChanges` (merge live →
  safe copy automatically when clean; collisions raise `liveConflict` and
  wait for a person), and `resetSafeCopyToLive` (the escape hatch).
- **Models:** Three-tier provider system
  - Tier 1: RTP-hosted open-source model (free default, no API key)
  - Tier 2: BYOK cloud models (Claude, OpenAI, OpenRouter)
  - Local: Ollama / LM Studio / any OpenAI-compatible server on the person's
    machine or a box in the room (`createLocalProvider`, keyless, URL set in
    Settings); see `docs/LOCAL-MODEL.md`
  - Tier 3: RTP-subsidized cloud access (for workshops/pilots)
- **Regional mode:** a profile setting (`profiles.region_mode`, mirrored in
  `src/store/region-store.ts`) that decides where the apps a person builds
  live. `src/regions/regions.ts` owns it: EU mode ranks EU-run services first
  in the Services tab and Publish (every catalog entry and deploy target
  carries a `ServiceHome`), rewrites Google Fonts → Bunny Fonts in every
  preview and publish, adds the EU hosts (`deploy-bunny.ts`, `deploy-codeberg.ts`),
  and injects a prompt block. It covers the apps, not the Builder; the gaps
  and their ranking are in `docs/REGIONAL-MODE.md`; the self-hosted EU
  backend runbook is `docs/POCKETBASE-ON-HETZNER.md`. Keep the doc and the
  prompt block in step when either changes.

## Key Directories

- `src/providers/` — LLM provider abstraction (types, OpenAI-compatible, Claude, registry)
- `src/store/` — Zustand stores (provider config, chat state, project state)
- `src/project/` — Virtual file system, code extractor, publish builds.
  Two upload doors besides photos: `references.ts` (PDF/docx/md/txt the AI
  *reads* — text extracted in the browser, kept in `src/store/references-store.ts`,
  never a project file, so never previewed/published/exported; formatted into the
  prompt by `src/knowledge/references-prompt.ts`) and `data-files.ts` (JSON/GeoJSON/CSV
  the app *uses* — written under `/data/`, shipped with the app; large ones appear in
  the prompt as a one-line shape description with a never-re-output rule, see
  `snapshot-split.ts`)
- Remixing a shared project: `src/project/remix-project.ts` +
  `RemixProjectDialog` (under the project's name). Anyone invited to a
  project can take their own copy (code, chat, reference docs; no backend,
  hosting, repo, keys, place). The copy is made by
  `supabase/functions/remix-project/`, never the client, because the
  owner's notice is part of the act: `remix_project()` (service role only)
  writes the copy and its `project_remixes` record together, then the owner
  is emailed. Not `remix.ts`, which forks a public GitHub repo
- `src/preview/` — preview engines: kind detection, esbuild-wasm bundler, inspector
- Community hosting's own-address door: a builder points a domain their
  community owns at a hosted site (`src/components/SiteAddressCard.tsx`).
  `middleware.ts` catches any hostname that isn't the Builder's and hands it
  to the `site` function via `api/_site-proxy.ts` (shared with `/s/`);
  `supabase/functions/site-domains/` looks names up, registers them on the
  Vercel project, and reads DNS back; `src/project/domain-dns.ts` turns
  those facts into provider-specific steps and a per-row diagnosis. RB never
  holds a domain or takes a payment; see `docs/CUSTOM-DOMAINS.md`
- `src/kit/` — the RB component kit: shadcn-aligned sources (`files/` mirrors a
  generated project's `/src`) merged under the project VFS at bundle time and
  materialized into exports/repos via `withKitFiles()`. The theme contract lives
  in `src/kit/theme.ts` and is embedded into the system prompt — change either
  and prompt, preview, and exported scaffolds all follow
- `src/router.ts` — the app's addresses (`/`, `/gallery`, `/projects`, `/new`,
  …). `useUIStore.setView` writes the URL; `initRouting()` adopts it on boot
  and follows back/forward. Deep links need the SPA fallback rewrite in
  `vercel.json`. `#privacy` / `#contact` stay hash pages, above the app shell
- `src/knowledge/` — Supabase client, RTP principles, context builder, queries.
  `build-day.ts` is the community build day journey (frame, scripted plan,
  featured gallery card, `/buildday`); see `docs/BUILD-DAY-JOURNEY.md`.
  `studio-brief.ts` is the network partner's "design your studio" journey
  (frame, scripted plan, `/studiobrief`, the opt-in share to Josh via
  `src/report/studio-brief-share.ts`); see `docs/STUDIO-BRIEF-JOURNEY.md`
  `builder-practice.ts` holds the Builder's practices written for other
  tools; `scripts/export-builder-knowledge.mjs` renders it, the principles,
  and the frames to `public/knowledge/*.md` (prebuild) for the RT MCP server.
  `supabase/functions/commons-bridge/` is the server's door into the
  Builder (build day wall, civic endpoints, seeds, the build day inbox,
  rooms, the open wall) — see `docs/MCP-SERVER.md`. A room is one build day
  or studio, served at its own MCP address (`/s/<key>/mcp`); a live event
  code opens its studio's private shelf to outside tools, a slug alone only
  what was shared. The open wall (event code `OPEN`, kept inactive by a
  check constraint) takes builds that belong to no event, confirmed by
  email. Outside offers to a studio's shelf land `pending` in the Studio
  Admin's list like members' own. `src/project/mcp-config.ts` puts a
  `.mcp.json` naming the server in source zips and newly connected repos,
  and gives each room its MCP address (shown on the Event Admin and Studio
  Admin pages). `repo-norms.ts` is what a repo carries, exported for the
  server's `get-repo-norms`
- `src/knowledge/geo.ts` — places for the commons: the location shape every
  gallery item can carry (`metadata.location` on commons rows, a `location`
  column on studio items and event codes), distance math, and the browser
  geocoder behind the gallery's **Nearby** filter (`src/store/nearby-store.ts`
  remembers where a person measures from). `scripts/geotag/` is the tagging
  pipeline (`places.json` is the curated truth; geocode, then apply); see
  `docs/GEO-COMMONS.md`. A location can carry a **catchment** (the area it
  serves: a radius or boundary rings); the gallery's **Serves here** toggle
  reads it. `src/project/place.ts` gives a project its own place
  (`lineage.place`, set in the Place dialog): a prompt block, and, only when
  the builder opts in, a `place:` block in `.reltech.yml` plus `place.json`
  in the repo and beside the published site, for a public map of
  place-based software; see `docs/PLACE-AS-PLATFORM.md`
- `src/project/connect.ts` — being reachable by other builders: the
  `connect:` block in `.reltech.yml` (`lineage.connect`, set in the project
  menu's `ConnectDialog`, never defaulted, never inherited by a remix). The
  watcher lists it and the MCP server's `find-builders` reads it; the
  validation mirrors the watcher's `parse_connect`
- `src/components/` — React components (UI lives here)
- `src/components/Chat/` — Chat interface (panel, messages, input, code blocks)
- `src/components/ui/` — shadcn/ui primitives (don't edit directly)

## Design Principles

- **Open and accessible:** Default experience works with zero config — no API key, no signup
- **RTP-aware:** AI context includes the five RTP core principles and relevant knowledge base content
- **Model-agnostic:** Provider layer supports any OpenAI-compatible endpoint
- **Commons loop:** Built apps can be published back to the community library

## Provider Abstraction (inspired by Dyad, Apache 2.0)

Every provider implements `LLMProvider` interface from `src/providers/types.ts`:
- `isConfigured()` — whether provider has required config
- `getModels()` — list available models
- `chat(messages, model, callbacks, signal)` — streaming chat completion

## Conventions

- Use `@/` path alias for imports from `src/`
- Use shadcn/ui components for all UI (add via `npx shadcn@latest add <component>`)
- Keep stores thin — business logic in dedicated modules, not in store actions
- TypeScript strict mode — no `any` types without justification
