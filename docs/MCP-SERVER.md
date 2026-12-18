# The RT MCP server and the Builder

The Relational Tech MCP server (`mcp.relationaltechproject.org/mcp`, repo
`The-Relational-Technology-Project/rt-mcp-server`, hosted on Railway, deploys
from `main`) is how builders who work in their own tools (Claude Code,
Cursor, Lovable, a chat window) reach the commons. As of server v0.7.0 it
also reaches into the Builder's own backend, so those builders get what
Builder users get: the principles and practices the Builder's AI builds by,
live civic data, prompt seeds, and the community build day wall.

This doc is the Builder-side half of that. The server's README has the
tool-by-tool reference.

## What the Builder publishes for the server

### `/knowledge/*.md` — principles, practice, frames

`scripts/export-builder-knowledge.mjs` renders four markdown documents from
`src/knowledge/` into `public/knowledge/` (and `index.json`). It runs as
`prebuild`, so every Vercel deploy regenerates them; `npm run knowledge`
runs it by hand. The generated files are committed too, so the dev server
and the MCP server's fallback both have them.

| File | Source |
|---|---|
| `builder-principles.md` | `formatPrinciplesForPrompt()` in `src/knowledge/rtp-principles.ts` — the exact block the Builder's system prompt opens with |
| `builder-practice.md` | `BUILDER_PRACTICE_MD` in `src/knowledge/builder-practice.ts` — the Builder's working practices with no stack in them (core loop first, seed one neighbor, relational mechanics, easy for a neighbor, personality from the place, working with the person) |
| `builder-repo-norms.md` | `REPO_NORMS_MD` in `src/knowledge/repo-norms.ts`: what a repo for a neighborhood tool carries (README, `.reltech.yml`, license, no personal data, opt-in ways to be found, `.mcp.json`). The Builder does all of it on export and connect; this is the same set for a builder's own AI to apply. `repo-norms.test.ts` holds its manifest example to what `generateManifest` writes |
| `builder-frames.md` | `FRAMES` in `src/knowledge/frames.ts` — civic media, practice-first, relational, microgrants, deliberative |

The server reads these live (10-minute cache) as the `rtp://builder/*`
resources and the `get-builder-guidance` tool. Edit the sources, never the
generated files. `builder-practice.ts` is the one hand-written source: when
the system prompt in `context-builder.ts` learns a new practice worth
carrying outside the Builder, add it there too.

### `commons-bridge` — the Builder's door for outside tools

`supabase/functions/commons-bridge/index.ts`, deployed to the Builder
project with `verify_jwt: false` (see CLAUDE.md for the Management API
command). No account needed; the room key is the credential for the wall.

| Action | What it does |
|---|---|
| `wall` `{event_code}` | One event's demo wall (via `event_showcase_for`), plus the presentation link |
| `share` `{event_code, project_name, builder_name?, one_liner?, demo_url?, screenshot?, contact_label?, contact_value?, email?, via}` | Pins a project to the wall with the service role: no `owner_id`, no deck, `submitted_via` = `mcp`, `email`, or `host` (the Event Admin page's form). A re-share with the same email and project name replaces the card. |
| `share` with no `event_code` (or `OPEN`) | The open wall. Needs `email`. The card waits in `open_wall_pending`, a confirmation link is mailed, and `GET ?confirm=<token>` pins it and redirects to `/show/OPEN`. At most three waiting links per address per day. |
| `room` `{key}` | Everything an outside tool needs to work inside one place. The key is an event code or a studio slug. Returns the room (name, kind, live, place, studio), its wall, its event shelf, and the studio library the key opens. |
| `offer` `{key, kind, title, summary?, body?, url?, builder_name?, contact?, remix_of?, offer_to_commons?}` | Offers an example, tool, recipe, prompt, or story to a studio's shelf. Inserts a `pending`, studio-private `studio_library_items` row with no `created_by`, tagged `via:mcp`, so it shows in Studio admin → Library → "Offered by members" beside members' own offers. Any key that reaches the studio can offer, a bare slug included: an offer is a gift in, not a look in. |
| `studio_item` `{key, id}` | One studio library item in full, under the same access rule as `room` |
| `civic_endpoints` `{city?}` | Active rows from `city_data_endpoints` through the anon-callable `public_city_data_endpoints()` RPC |
| `seeds` `{query?, limit?}` / `seed` `{share_slug}` | Shared prompts (`prompts.is_shared`), with `?prompt=<slug>` links back into the Builder |
| `POST ?inbound=resend` | The build day inbox (below) |

Per-IP rate limit of 20 requests an hour per warm isolate. Screenshots land
in the public `studio-library` bucket under `event-wall/`, like Share Live's.

### The open-door migration

`supabase/migrations/20261014090000_event_wall_open_door.sql`:

- `event_showcase.owner_id` and `deck_url` become nullable; `submitted_via`
  (`builder` | `mcp` | `email` | `host`, default `builder`; `host` added by
  `20261014120000_event_wall_host_door.sql`) and `submitter_email`
  (service-role only, never granted to clients) are added
- a partial unique index keeps one card per outside builder per project
  per event
- `event_showcase_for()` returns `submitted_via` so the shelf, the show
  page, and the admin page can say "built with their own tools" and skip
  the Slides link
- `public_city_data_endpoints()` lets anyone read the active civic endpoints

Both migrations are applied to production (Oct 14, 2026). The UI treats a
missing `submitted_via` as the Builder's own door.

## Rooms: a build day is a small studio

As of server v0.10.0 a connection can start inside one place:
`mcp.relationaltechproject.org/s/<key>/mcp`. The key is a build day's event
code or a studio's slug, and the `room` action above is what the server
asks. A host or Studio Admin hands out one URL; there is no second server
to run.

This works because an event already carries what a studio carries: a wall
(`event_showcase`), a shelf (`event_shelf_items`), a place
(`event_codes.location`), keepers (`event_admins`), a gallery address
(`/gallery?shelf=event:CODE`), and optionally the studio it belongs to
(`event_codes.studio_slug`). So every build day is a mini studio from the
moment its code exists, and a place that wants to keep going already has
its seeded wall and shelf.

**Growing a build day into a studio** is one steward act: Steward, Events,
"make a studio" on the event's row. `promote_event_to_studio()` does it in
one transaction: a `studio_settings` row carrying the studio's name and
place, the event's admins seated as Studio Admins, everyone who joined
seated as a member, the event shelf copied onto the studio shelf (tagged
`from:CODE`), and `studio_slug` set on the code. The wall and the code stay
where they are, so nothing has to move, and the studio gets its own MCP
address (`/s/<slug>/mcp`) beside the event's. A grown studio's identity
lives on the Builder backend, not in the KB project's `studios` table,
because neither that table nor the builtins can be written at runtime
(`listAllStudios` reads all three). There is no un-promote; composting a
studio is still done by hand.

**Who sees a studio's private shelf from outside the Builder.** Whoever
holds a live event code that names the studio. That is the rule at the
door already: `claim_studio_intent` approves a key holder into a gated
studio. A lapsed or archived code, or a bare studio slug, gets only items
a Studio Admin has shared (`visibility = 'shared'`), unless the studio is
open. Pending offers never leave.

Two things every key carries, whatever the shelf's door: the studio's
principles, and the right to offer. A studio's slug address
(`/s/<slug>/mcp`) is therefore the one to hand to builders outside it:
they build by the studio's principles and the commons, and what they
offer waits for a Studio Admin, while the private shelf stays with
members. Worth knowing: a code with no expiry is
a standing key to that studio's library for any AI tool, not only for
making an account. Give studio codes an expiry, or archive them when the
day is over.

A room that is no longer live can still be read (the gallery outlives the
event) but takes no new cards.

## Two doors, one room

Relational Builder and the MCP server are two interfaces onto the same
build day or studio. What each door does to the room:

| | In Relational Builder | Through the MCP server |
|---|---|---|
| Arrive | join link, `?studio=`, `/gallery?shelf=…` | `/s/<key>/mcp` |
| Read the wall and shelf | the gallery | `get-studio`, `get-studio-item` |
| Put a build on the wall | Share Live → pin | `share-build` |
| Offer something to the studio's shelf | Share → "Share it to the studio's gallery" | `offer-to-studio` |
| Repo norms | written on export and connect | `get-repo-norms` |

Approval follows what is being added, not which door it came through. A
wall card goes up at once: the room key is the trust, and a host can take
a card down. A shelf offer always waits for a Studio Admin, and an outside
offer sits in the same "Offered by members" list. There is no account
behind it, so the attribution carries the builder's name and, only if
they offered one, a way to write back.

Hosts get both doors in one place: the Event Admin page and the Studio
Admin page show the room's MCP address (`RoomMcpAddress`,
`roomMcpUrl()` in `src/project/mcp-config.ts`) beside the Builder's links.
The Studio Admin page says plainly what a slug address carries
(principles, what was shared, offers in) and points to a build day's
address for the full shelf.

A studio can keep repo norms of its own: tag a library item `repo-norms`
and `get-repo-norms` serves it after the network's norms on that studio's
room connections.

## The open wall

A builder with their own tools and no build day had nowhere light to put a
build: only the steward-reviewed contribution queue. The open wall is a
standing room for that, code `OPEN`
(`supabase/migrations/20261215090000_open_wall_and_rooms.sql`).

- It is an `event_codes` row, so `/show/OPEN`, `event_showcase_for`, and
  the gallery shelf all work unchanged. Every signed-in builder has the
  shelf in the gallery switcher (`OPEN_WALL_CODE` in
  `src/cloud/event-showcase.ts`).
- The row is **inactive**, and a check constraint keeps it that way: an
  active code vouches for an account at the door, and this one must never
  be a way in.
- Nobody holds a key to it, so the builder's own inbox is the key. The
  server's `share-build` tool sends the card with an email; the bridge
  mails a link; the card goes up when the link is opened. The address is
  stored as `submitter_email` (service role only) and never shown.
- A card carries a way to reach its builder only when they offered one.
  That contact is the whole of "connections between builders" for now:
  the wall introduces, it does not host. The confirmed address is what a
  later double opt-in introduction would be mailed to.
- Removing a card: a steward deletes the `event_showcase` row (dashboard,
  for now; the Event Admin page works for whoever is made an admin of
  `OPEN`).

## What leaves the Builder with the code: `.mcp.json`

`src/project/mcp-config.ts`. A source zip (Publish → Download, and
"download my codebase") carries a `.mcp.json` naming this server, and so
does a repo at the moment it is first connected (written into the
workspace beside the README, an ordinary file from then on). Claude Code,
Cursor, and other MCP-aware tools read it and offer the server, so someone
who graduates from the Builder to their own setup stays on the same
ground. A project's own `.mcp.json` is never replaced, built-site zips do
not carry one, and repos connected before this existed are left alone
(adding a file would land a commit nobody asked for).

## Asking once

The server's instructions and its `relational-builder-stance` prompt carry
one rule to every client: when something works, ask once whether the
builder wants to share it, nearest place first (their room's wall, the
open wall, then the commons), and take no for an answer. The server cannot
push; this sentence in the builder's own AI is the only nudge there is, so
it is kept to one.

## Finding each other: `connect:` and `find-builders`

The opt-in to be reachable lives in the builder's own repo: a `connect:`
block in `.reltech.yml` (manifest spec v3, in the watcher repo) with a
`reach` (an email or a link), and optionally a name, what they are glad to
hear about, and what they are open to. The network watcher reads it on
each scan, shows it on the projects page, and publishes the whole
directory as `updates.relationaltechproject.org/projects.json`, where it
also carries a manifest's `place:` point. The server's `find-builders`
reads that file: people who asked to be reachable come first with their
contact, everyone else is a link to a public repo and nothing more, and
open wall cards that carry a contact are listed beside them.

No profiles, no relayed messages, no double opt-in mail: the builder
published the contact themselves, for this purpose, and deleting the
block takes it down at the next scan. `REPO_NORMS_MD` teaches the block
to a builder's AI and tells it to read the `reach` back before writing.

In the Builder the same block is written by a dialog: the project menu's
**Be reachable by other builders** (`ConnectDialog`, `src/project/connect.ts`).
It is kept on `lineage.connect`, reaches the repo through `generateManifest`
(or is written into the repo's own `.reltech.yml` when it brought one), is
never filled in from the account, and is dropped by `remix_project()` so a
copy never carries the original builder's contact. Its rules mirror the
watcher's `parse_connect`; change one and change the other.

## The build day inbox (email → wall)

Builders who would rather not wire an MCP server can email their build.
Resend receives the mail and posts an `email.received` webhook to
`commons-bridge?inbound=resend`; the function reads the full email through
Resend's receiving API, finds the room, and pins the card.

What the function reads from an email:

- **Event code:** a plus address (`wall+BUILDJAM@…`), then any uppercase
  token in the subject or the first lines of the body that matches a live
  event code. No live code → a reply explaining what to put in the subject.
- **Project name:** the subject with the code stripped.
- **One-liner:** the first body line that is not a link.
- **Demo link:** the first `http(s)` URL in the body.
- **Picture:** the first image attachment under 4MB.
- **Builder:** the From name; the From address is kept as `submitter_email`.

It always replies: either "it's on the wall" (with the link, and what to
re-send to fill in a card missing its link or picture) or "which build day
is this for?". A re-sent email with the same subject replaces the card.

### Setting it up (one time, in Resend)

1. **Receiving domain.** In Resend, add receiving to `relationalbuilder.org`
   (or a subdomain such as `wall.relationalbuilder.org`) and publish the MX
   record it gives you. Sending from `hello@relationalbuilder.org` already
   works, so only the MX record is new.
2. **Webhook.** Add a webhook for the `email.received` event pointing at
   `https://<project>.supabase.co/functions/v1/commons-bridge?inbound=resend`.
   Copy its signing secret (`whsec_…`).
3. **Secret.** Set `RESEND_WEBHOOK_SECRET` on the Builder project (Management
   API `POST /v1/projects/<ref>/secrets`, or the dashboard). Until it is
   set the inbound path answers 503 and nothing is pinned. `RESEND_API_KEY`
   is already shared across functions. Optional: `WALL_FROM_EMAIL` to reply
   from a different sender.
4. **The slide.** Put the address and the rule on the build day slide:
   "Email it to wall@relationalbuilder.org with the event code in the
   subject: `BUILDJAM: your project's name`. A line about it, a link, and a
   screenshot make the card."

Any address at the receiving domain works (`wall@`, `buildday@`,
`wall+CODE@`); the function only cares about the code.

## What this adds up to at a build day

Four doors onto one wall, all presenting from `/show/CODE` in the order
things were shared:

1. **Relational Builder in the browser:** Share Live → pin (the deck plus the
   card).
2. **Your own AI tool with the MCP server:** the `build-day` prompt sets the
   stance, shows the room, pulls live civic data, and ends with
   `share-to-build-day-wall` (the card, no deck).
3. **The host, from the Event Admin page:** "Add a build made with other
   tools" — the builder tells the host (in person, or by emailing them),
   the host types the card in. No setup, a person in the loop, works for
   every event host. This is the default for builders with their own tools;
   the doors below are for rooms that want it unattended.
4. **Email, unattended:** the code in the subject, a link, a screenshot (the
   card, no deck). Needs the one-time Resend setup above.

Cards without a deck present as a full-screen card (picture, name, line,
builder) or, when there is a live link, as the live app.

## Other things the server now carries from here

- **Prompt seeds** (`search-prompt-seeds`, `get-prompt-seed`): every shared
  prompt in the Builder is now findable from any tool, credited, with a
  link back. Sharing a prompt in the Builder is how a seed enters the
  library.
- **Civic data** (`find-civic-data-endpoints`): the same `city_data_endpoints`
  rows the Builder injects into context, with the fetch recipe generated
  apps use.
- **The Builder's stance** (`relational-builder-stance` prompt,
  `get-builder-guidance` tool): a builder in Claude Code can start a session
  the way a Builder session starts.
