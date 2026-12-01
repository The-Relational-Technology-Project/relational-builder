# Community Plan Limits — Strategy & Cost Model

*Written 2026-07-06. Companion to the limit-hit UX shipped the same day
(CommunityBudgetBanner, friendly 429 messages).*

## Where limits live today

*(Updated 2026-09-14: weekly budgets, 10 sites, 10 backends, 20MB sites,
200MB shared Cloud storage. The daily-era analysis below is kept for
the reasoning; the numbers in this section are current.)*

- Every community member gets **20,000,000 tokens per week**, enforced
  server-side in the `llm-proxy` edge function. The week is the **UTC
  calendar week starting Monday 00:00 UTC** — Sunday evening in the
  Americas. Usage is still recorded per UTC day in `community_usage`; the
  gate sums every day since Monday. The exhausted banner and the proxy's
  429 both name the reset in the builder's local day and time. Since
  2026-08-19 this counts **all** token traffic — input, output, cache
  writes, and cache reads. Per-member overrides live in
  `community_members.weekly_token_budget` (the September migration scaled
  every row ×4, so a member on a doubled daily budget is on a doubled
  weekly one: 40M).
  *Why weekly:* the daily cap was rarely hit, but when it was, it was a
  workshop day or a long weekend build — exactly the moments a wall hurts
  most. A weekly pool of the same expected spend absorbs those and gives
  a reset moment people can plan around.
- **Daily budget (added 2026-11-30): 5,000,000 tokens per UTC day**, inside
  the weekly 20M, enforced in the same `llm-proxy` gate
  (`community_members.daily_token_budget`; existing overrides were set to a
  quarter of the member's week). It came back because a builder on a very
  large project could spend most of a week's budget in one day (12M tokens,
  about $37) with no signal until the weekly wall, then be locked out for
  six days. Now a heavy day pauses until midnight UTC. The banner nudges at
  80% of the day, and both the banner and the proxy's 429 name the ways
  on: an own API key, another model in Settings (including a local one),
  and, for big projects with daily changes, using the Builder for design
  and first versions and coding elsewhere through a connected repo. For a
  workshop day, raise the member's `daily_token_budget` and set it back
  after. **A turn under way finishes:** the gate checks before each
  request, so a reply that crosses the budget always completes, and the
  Builder's own follow-ups to that ask (continuations, requested files,
  automatic fixes, sent with `follow_up: true`) pass a spent daily or
  weekly budget for up to 2M more tokens (`FOLLOW_UP_GRACE_TOKENS`). The
  person's next ask is what waits. In-app AI (`app-capabilities`) and voice (`transcribe`) still gate
  on the week only, so a builder's paused day never breaks a live app.
- **Hosting:** 10 live sites per builder (plus 10 unlisted previews), 20MB
  per site, 512KB per file, 150 files — `publish-site`. Sites live as
  text in Postgres with the newest 5 versions kept, so the theoretical
  worst case is ~100MB per site; real neighborhood sites run well under
  a megabyte.
- **Community Cloud:** 10 app backends per builder, 5,000 documents and
  32KB per document each, and **200MB of storage shared across all of a
  builder's backends** (was 100MB per app) — `app-data`, via the
  `cloud_builder_bytes` RPC.
- **Community Cloud files:** recordings, photos and PDFs go through
  `file_put` / `file_url` / `file_delete` on `app-data` instead of being cut
  into 32KB documents. 10MB per file, 2,000 files per backend, counted in the
  same 200MB pool. Bytes sit in the private `app-files` bucket; apps get
  links that last an hour. Files are not part of the daily backups or the
  JSON export yet.
- **Letting people in:** an app can require that a keeper approves each
  person (`cloud_apps.require_approval`, `keeper_emails`; set from the
  `access` block of `cloud-schema.json`, confirmed by the builder). With it
  on, `members` documents and files are for approved people only, enforced
  in `app-data`. Keepers approve from inside the app (`members_list`,
  `member_approve`, `member_remove`) and the builder can from the Cloud
  tab's Neighbors view. Off by default; existing apps are unchanged.
- The client shows a banner at **80% of the week used** (dismissible per
  day) and a persistent one at 100%, both with an "Add your own key" path.
- Usage refreshes after every generation, so the picture is honest.

## The strategy, in one paragraph

Keep the free tier generous and quiet — most builders should never see a
limit. When someone does get close, treat it as a *graduation moment*,
not a wall: explain when the budget resets, that their project
is safe, and that a personal API key (they pay their provider directly)
removes the daily cap. BYOK is the pressure valve that keeps RTP's costs
bounded without ever stranding an engaged builder mid-build.

## Will builders actually hit the budget? (daily-era analysis, 5M/day; the weekly 20M pool is the same expected spend)

Anatomy of a message: the system prompt carries base instructions, RTP
principles, studio frame, profile, commons results, and a project-files
snapshot capped at 120k chars (~30k tokens). A realistic heavy build
message is ~40–60k input tokens; outputs run 5–30k tokens (64k cap).

| Session shape | Messages | Tokens (in + out) | % of daily budget |
|---|---|---|---|
| Light evening (small tool, edits) | ~10 | ~300k | 6% |
| Solid build session | ~15 | ~700k | 14% |
| Marathon (workshop day, big app, auto-fixes) | ~50+ | ~2.5M+ | 50%+ |

**Expectation: hitting the cap should be rare — well under 5% of active
builder-days.** It takes roughly 80–100 heavy messages in one day. The
realistic triggers are workshop days, runaway retry loops (already
bounded: one auto-fix, one continuation), and very large projects where
every message re-sends a 30k-token file snapshot.

## Cost model for ~50 builders

Assumptions: Claude Opus 4.8 default ($5 input / $25 output per MTok),
~3 sessions/builder/week, mix of light and solid sessions
(~$2.50–$7 per session, input-dominated).

- **Per builder:** ~$8–20/week → **~$35–85/month**
- **50 builders:** roughly **$1,700–4,300/month**, midpoint ≈ **$3k/month**

### Levers that change the math (biggest first)

1. **Prompt caching in the llm-proxy** — the project-files snapshot and
   base instructions are re-sent every message; cache reads bill at
   ~0.1×. Realistic input savings of 60–80% → total bill roughly
   **halves**. Highest-leverage engineering task on this list.
   *(Shipped, then upgraded 2026-08-19: the snapshot is now generational —
   a frozen, byte-stable base caches while files edited since its fold
   ride uncached in the per-turn context, so edit turns stop re-writing
   the whole snapshot at the 2× cache-write rate. The conversation
   history carries its own cache breakpoint too. See
   `src/knowledge/snapshot-split.ts` and the llm-proxy's TURN_BREAK
   handling.)*
2. **Sonnet 5 for edits** — first build on Opus 4.8, then steer small
   edits to Sonnet 5 ($3/$15, intro $2/$10 through 2026-08-31): ~40–60%
   cheaper on the long tail of tweaks. Could be a soft default rather
   than a hard switch.
3. **BYOK conversion** — every builder who adds a key after the nudge is
   ~$40–85/month off RTP's bill.
4. **Budget tuning** — 5M/day is generous; even 2M/day would rarely be
   felt but caps worst-case single-day spend at ~$25/builder.

With caching + a Sonnet-for-edits default, the same 50 builders land
closer to **$800–1,500/month**.

## Recommended posture

1. **Encourage BYOK, gently** (shipped): nudge at 80%, clear path at 100%.
2. **Never block mid-thought silently** (shipped): the proxy's words
   now surface verbatim, and name the real reset time (midnight UTC).
2b. **Invite feedback at the moment it's felt** (shipped 2026-08-31): the
   exhausted banner asks whether the project is at a good stage to share,
   whether a bigger weekly budget would help, and offers
   "Send the team a note" — delivered to `humans@relationaltechproject.org`
   via the `contact` function (`topic: 'budget-feedback'`), with the
   builder's email attached only when they tick the opt-in box. Notes are
   durable in `contact_messages` either way.
3. **Next:** prompt caching in the proxy, then a Sonnet-for-edits default.
4. **Watch the data:** `community_usage` already records per-member
   daily tokens — the steward page's "This week" view shows each member
   against their weekly budget, and a monthly look at the distribution
   will show whether 20M/week is right long before anyone complains. Since 2026-07-31 the
   `community-monitor` function watches spend automatically and emails
   the steward at $5, $10, $50 and $100 a day — see [MONITORING.md](./MONITORING.md).
