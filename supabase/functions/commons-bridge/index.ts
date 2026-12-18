/**
 * Supabase Edge Function: commons-bridge — the Builder's door for builders
 * who brought their own tools.
 *
 * The RT MCP server (mcp.relationaltechproject.org, repo rt-mcp-server)
 * puts the commons in front of any AI tool. This function is what it calls
 * for the parts that live in the Builder's backend rather than the commons:
 * a build day's demo wall, the live civic-data endpoints, and the shared
 * prompt seeds. It is also where the build day inbox lands: Resend posts
 * each received email here and the email becomes a wall entry.
 *
 * Nothing here needs a Builder account. The room key (event code) is the
 * credential for the wall, exactly as it is at the door.
 *
 * POST JSON (no auth, per-IP rate limited):
 *   { action: "wall", event_code }
 *     → { event: { code, name }, wall_url, entries: [...] }
 *   { action: "share", event_code, project_name, builder_name?, one_liner?,
 *     demo_url?, screenshot? (image data URL), contact_label?,
 *     contact_value?, email?, via?: "mcp" | "email" | "host" }
 *     → { ok, wall_url, entry: { id } }   (replaces the same builder's
 *       earlier card for the same project when an email was given)
 *     With no event_code (or OPEN) the card is for the open wall: an email
 *     is required, the card waits, and a link mailed to that address pins
 *     it → { ok, pending: true, wall_url }
 *   { action: "room", key }
 *     → { room, wall_url, gallery_url, wall, shelf, library }
 *     A key is an event code or a studio slug. See "Rooms" below.
 *   { action: "offer", key, kind, title, summary?, body?, url?,
 *     builder_name?, contact?, remix_of?, offer_to_commons? }
 *     → { ok, studio, item: { id } }
 *     Offers something to a studio's shelf. It lands `pending`, exactly
 *     like a member's offer in the Builder, and a Studio Admin decides.
 *     Needs a key that opens the studio's shelf (see "Rooms").
 *   { action: "studio_item", key, id }
 *     → { item }   (one library item in full, same access rule as `room`)
 *   { action: "civic_endpoints", city? }
 *     → { endpoints: [{ slug, city, kind, mcp_url, notes }] }
 *   { action: "seeds", query?, limit? }
 *     → { seeds: [{ title, excerpt, share_slug, author_name, updated_at, url }] }
 *   { action: "seed", share_slug }
 *     → { seed: { title, body, share_slug, author_name, updated_at, url } }
 *
 * GET ?confirm=<token>
 *   The link in an open-wall confirmation email. Pins the waiting card and
 *   redirects to the wall.
 *
 * POST ?inbound=resend  (Resend webhook, Svix-signed; event email.received)
 *   The email's subject carries the event code and the project name
 *   ("BUILDJAM: Fog Line Phone Tree"; a plus-address wall+BUILDJAM@… works
 *   too). First line of the body is the one-liner, the first link is the
 *   demo, the first image attachment is the picture, the sender is the
 *   builder. A confirmation (or a plain-words "here's what was missing")
 *   goes back by email.
 *
 * Deploy: see CLAUDE.md (Management API, verify_jwt false)
 * Secrets:
 *   RESEND_API_KEY         — shared; reads received mail, sends replies
 *   RESEND_WEBHOOK_SECRET  — the receiving webhook's signing secret
 *                            (whsec_…); inbound fails closed without it
 *   SITE_URL               — optional, default https://relationalbuilder.org
 *   WALL_FROM_EMAIL        — optional reply sender, default
 *                            "Relational Builder <hello@relationalbuilder.org>"
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const RATE_LIMIT_PER_HOUR = 20;
const ipCounts = new Map<string, { hour: string; count: number }>();

const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const SCREENSHOT_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function svc(): Record<string, string> {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

function rest(path: string): string {
  return `${Deno.env.get('SUPABASE_URL')}/rest/v1${path}`;
}

function siteUrl(): string {
  return (Deno.env.get('SITE_URL') ?? 'https://relationalbuilder.org').replace(/\/$/, '');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function cap(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function cleanUrl(v: unknown): string | null {
  const s = cap(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function cleanEmail(v: unknown): string | null {
  const s = cap(v, 200)?.toLowerCase() ?? null;
  return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

// ── Events ───────────────────────────────────────────────────────────

interface LiveEvent { code: string; name: string }

/** The event behind a room key, if the key still opens the door */
async function liveEvent(code: string): Promise<LiveEvent | null> {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,24}$/.test(c)) return null;
  const res = await fetch(
    rest(`/event_codes?select=code,name,active,expires_at,archived_at&code=eq.${encodeURIComponent(c)}&limit=1`),
    { headers: svc() },
  );
  if (!res.ok) return null;
  const rows = (await res.json()) as { code: string; name: string; active: boolean; expires_at: string | null; archived_at: string | null }[];
  const ev = rows[0];
  if (!ev || !ev.active || ev.archived_at) return null;
  if (ev.expires_at && new Date(ev.expires_at).getTime() < Date.now()) return null;
  return { code: ev.code, name: ev.name };
}

function wallUrl(code: string): string {
  return `${siteUrl()}/show/${encodeURIComponent(code)}`;
}

async function wallEntries(code: string): Promise<unknown[]> {
  const res = await fetch(rest('/rpc/event_showcase_for'), {
    method: 'POST',
    headers: svc(),
    body: JSON.stringify({ p_code: code }),
  });
  if (!res.ok) return [];
  const rows = (await res.json()) as Record<string, unknown>[];
  // owner_id is an account id — nothing an outside reader needs
  return rows.map(row => {
    const { owner_id, ...rest } = row;
    void owner_id;
    return rest;
  });
}

// ── Sharing to the wall ──────────────────────────────────────────────

interface ShareInput {
  eventCode: string;
  projectName: string;
  builderName: string | null;
  oneLiner: string | null;
  demoUrl: string | null;
  screenshot: { bytes: Uint8Array; mime: string } | null;
  /** A picture already hosted (an open-wall card, confirmed later) */
  screenshotUrl?: string | null;
  contactLabel: string | null;
  contactValue: string | null;
  email: string | null;
  via: 'mcp' | 'email' | 'host';
}

async function hostScreenshot(shot: { bytes: Uint8Array; mime: string }): Promise<string | null> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const path = `event-wall/${crypto.randomUUID()}.${SCREENSHOT_EXT[shot.mime]}`;
  try {
    const up = await fetch(`${supabaseUrl}/storage/v1/object/studio-library/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        'Content-Type': shot.mime,
        'cache-control': 'max-age=31536000, immutable',
      },
      body: shot.bytes.buffer as ArrayBuffer,
    });
    if (!up.ok) return null;
    return `${supabaseUrl}/storage/v1/object/public/studio-library/${path}`;
  } catch {
    return null;
  }
}

function decodeDataUrl(v: unknown): { bytes: Uint8Array; mime: string } | null | 'bad' {
  if (v == null || v === '') return null;
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(String(v));
  if (!m) return 'bad';
  try {
    const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
    if (bytes.length > MAX_SCREENSHOT_BYTES) return 'bad';
    return { bytes, mime: m[1] };
  } catch {
    return 'bad';
  }
}

async function shareToWall(ev: LiveEvent, input: ShareInput): Promise<{ id: string }> {
  const screenshotUrl = input.screenshotUrl ?? (input.screenshot ? await hostScreenshot(input.screenshot) : null);

  // A re-sent entry replaces the earlier card (same door as Share Live:
  // delete, then insert; the partial unique index backs it up)
  if (input.email) {
    await fetch(
      rest(
        `/event_showcase?event_code=eq.${encodeURIComponent(ev.code)}` +
          `&owner_id=is.null&submitter_email=eq.${encodeURIComponent(input.email)}` +
          `&project_name=eq.${encodeURIComponent(input.projectName)}`,
      ),
      { method: 'DELETE', headers: svc() },
    );
  }

  const res = await fetch(rest('/event_showcase?select=id'), {
    method: 'POST',
    headers: { ...svc(), Prefer: 'return=representation' },
    body: JSON.stringify({
      event_code: ev.code,
      event_name: ev.name,
      owner_id: null,
      project_id: null,
      builder_name: input.builderName,
      project_name: input.projectName,
      one_liner: input.oneLiner,
      screenshot_url: screenshotUrl,
      deck_url: null,
      demo_url: input.demoUrl,
      contact_label: input.contactLabel,
      contact_value: input.contactValue,
      submitted_via: input.via,
      submitter_email: input.email,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Could not pin to the wall (${res.status}) ${detail.slice(0, 200)}`);
  }
  const rows = (await res.json()) as { id: string }[];
  return { id: rows[0]?.id ?? '' };
}

// ── Rooms ────────────────────────────────────────────────────────────
//
// A room is what an outside tool works inside: a build day (an event code)
// or a studio (a slug). The RT MCP server serves a URL per room, so a host
// or a Studio Admin hands out one address and everything a builder's AI
// reaches for is already about that place.
//
// A build day is a small studio already: a wall (event_showcase), a shelf
// (event_shelf_items), a place (event_codes.location), keepers
// (event_admins), a gallery address. When it names a studio
// (event_codes.studio_slug) the room is that studio's, and its library
// comes along.
//
// Who sees a studio's private shelf: whoever holds a LIVE event code that
// names the studio. That is the rule at the door already (claim_studio_intent
// approves a key holder into a gated studio). A lapsed code, or a bare
// studio slug, sees only what a Studio Admin has shared (visibility
// 'shared'), unless the studio is open. Pending offers never leave.
//
// Two things every key carries, whatever the shelf's door: the studio's
// principles (what it builds by is not a secret, and an outside tool can't
// build by them unread), and the right to offer. An offer is a gift in,
// not a look in: it lands pending and a Studio Admin decides.

/** The open wall: a standing room nobody holds a key to (see the migration) */
const OPEN_WALL = 'OPEN';

interface EventRow {
  code: string;
  name: string;
  active: boolean;
  expires_at: string | null;
  archived_at: string | null;
  event_date: string | null;
  studio_slug: string | null;
  studio_label: string | null;
  location: { label?: string } | null;
}

async function eventRow(key: string): Promise<EventRow | null> {
  const c = key.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,24}$/.test(c)) return null;
  const res = await fetch(
    rest(`/event_codes?select=code,name,active,expires_at,archived_at,event_date,studio_slug,studio_label,location&code=eq.${encodeURIComponent(c)}&limit=1`),
    { headers: svc() },
  );
  if (!res.ok) return null;
  return ((await res.json()) as EventRow[])[0] ?? null;
}

function isLive(ev: EventRow): boolean {
  if (!ev.active || ev.archived_at) return false;
  return !(ev.expires_at && new Date(ev.expires_at).getTime() < Date.now());
}

interface StudioRef { slug: string; label: string; access: 'open' | 'gated' }

/** A studio the Builder backend knows: by its settings, its members, or its shelf */
async function studioRef(slug: string, labelHint?: string | null): Promise<StudioRef | null> {
  const s = slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(s)) return null;
  const q = encodeURIComponent(s);
  const [settings, member, item] = await Promise.all([
    fetch(rest(`/studio_settings?select=access,label&studio_slug=eq.${q}&limit=1`), { headers: svc() }).then(r => (r.ok ? r.json() : [])),
    fetch(rest(`/studio_memberships?select=studio_label&studio_slug=eq.${q}&limit=1`), { headers: svc() }).then(r => (r.ok ? r.json() : [])),
    fetch(rest(`/studio_library_items?select=id&studio_slug=eq.${q}&limit=1`), { headers: svc() }).then(r => (r.ok ? r.json() : [])),
  ]) as [{ access: string; label: string | null }[], { studio_label: string }[], { id: string }[]];
  if (!settings[0] && !member[0] && !item[0] && !labelHint) return null;
  return {
    slug: s,
    label: labelHint || settings[0]?.label || member[0]?.studio_label || s,
    access: settings[0]?.access === 'gated' ? 'gated' : 'open',
  };
}

const ITEM_COLUMNS = 'id,kind,title,summary,body,url,attribution,tags,image_url,visibility';

interface LibraryItem {
  id: string; kind: string; title: string; summary: string | null; body: string | null;
  url: string | null; attribution: string | null; tags: string[]; image_url: string | null; visibility: string;
}

async function libraryItems(studio: StudioRef, full: boolean, id?: string): Promise<LibraryItem[]> {
  let path = `/studio_library_items?select=${ITEM_COLUMNS}&studio_slug=eq.${encodeURIComponent(studio.slug)}&status=eq.approved&order=sort_order.asc,created_at.asc&limit=300`;
  if (!full) path += '&or=(visibility.eq.shared,kind.eq.principle)';
  if (id) path += `&id=eq.${encodeURIComponent(id)}`;
  const res = await fetch(rest(path), { headers: svc() });
  return res.ok ? ((await res.json()) as LibraryItem[]) : [];
}

interface ResolvedRoom {
  ev: EventRow | null;
  studio: StudioRef | null;
  /** The whole studio shelf, or only what an admin shared */
  fullLibrary: boolean;
}

async function resolveRoom(key: string): Promise<ResolvedRoom | null> {
  const ev = await eventRow(key);
  if (ev) {
    const studio = ev.studio_slug ? await studioRef(ev.studio_slug, ev.studio_label) : null;
    return { ev, studio, fullLibrary: Boolean(studio) && (isLive(ev) || studio!.access === 'open') };
  }
  const studio = await studioRef(key);
  if (!studio) return null;
  return { ev: null, studio, fullLibrary: studio.access === 'open' };
}

async function shelfItems(code: string): Promise<unknown[]> {
  const res = await fetch(rest('/rpc/event_shelf_items_for'), {
    method: 'POST',
    headers: svc(),
    body: JSON.stringify({ p_code: code }),
  });
  return res.ok ? ((await res.json()) as unknown[]) : [];
}

async function describeRoom(key: string): Promise<Record<string, unknown> | null> {
  const r = await resolveRoom(key);
  if (!r) return null;
  const { ev, studio } = r;
  const open = ev?.code === OPEN_WALL;
  const live = ev ? isLive(ev) : false;
  const items = studio ? await libraryItems(studio, r.fullLibrary) : [];
  const [wall, shelf] = ev ? await Promise.all([wallEntries(ev.code), shelfItems(ev.code)]) : [[], []];
  return {
    room: {
      key: ev ? ev.code : studio!.slug,
      kind: open ? 'open' : ev ? 'event' : 'studio',
      name: ev ? ev.name : studio!.label,
      // A lapsed room can still be read (the gallery outlives the day);
      // only a live one, or the open wall, takes new cards
      live,
      takes_cards: live || open,
      // Anyone who reaches a studio can offer to its shelf, private or
      // not; a Studio Admin decides what joins
      takes_offers: Boolean(studio),
      event_date: ev?.event_date ?? null,
      place: ev?.location?.label ?? null,
      studio: studio ? { slug: studio.slug, label: studio.label, access: studio.access } : null,
    },
    wall_url: ev ? wallUrl(ev.code) : null,
    gallery_url: `${siteUrl()}/gallery?shelf=${encodeURIComponent(ev ? `event:${ev.code}` : studio!.slug)}`,
    wall,
    shelf,
    library: studio
      ? {
          // 'studio' = the private shelf too; 'shared' = only what an admin shared
          sees: r.fullLibrary ? 'studio' : 'shared',
          // Principles ride whole, as they do in the Builder's own prompt
          principles: items.filter(i => i.kind === 'principle').map(i => ({ id: i.id, title: i.title, summary: i.summary, body: i.body })),
          items: items.filter(i => i.kind !== 'principle').map(i => ({ id: i.id, kind: i.kind, title: i.title, summary: i.summary, url: i.url, attribution: i.attribution, tags: i.tags })),
        }
      : null,
  };
}

// ── Offers to a studio's shelf ───────────────────────────────────────
//
// The same on-ramp as the Builder's "Share it to the studio's gallery":
// a pending, studio-private row that waits in the Studio Admin's "Offered
// by members" list. Nothing reaches a shelf, a prompt, or another builder
// until an admin approves it. There is no account behind an outside
// offer, so created_by is null and the attribution says who and how.

const OFFER_KINDS = ['example', 'story', 'prompt', 'tool', 'recipe'];

interface OfferInput {
  kind: string; title: string; summary: string | null; body: string | null; url: string | null;
  builderName: string | null; contact: string | null; remixOf: string | null; offerToCommons: boolean;
}

async function offerToStudio(studio: StudioRef, o: OfferInput): Promise<{ id: string }> {
  const slug = encodeURIComponent(studio.slug);
  let remixOf: string | null = null;
  if (o.remixOf && /^[0-9a-f-]{36}$/i.test(o.remixOf)) {
    const hit = await fetch(rest(`/studio_library_items?select=id&studio_slug=eq.${slug}&id=eq.${o.remixOf}&limit=1`), { headers: svc() })
      .then(r => (r.ok ? r.json() : [])) as { id: string }[];
    remixOf = hit[0]?.id ?? null;
  }
  // Offering the same thing again replaces the waiting offer
  await fetch(
    rest(`/studio_library_items?studio_slug=eq.${slug}&status=eq.pending&created_by=is.null&title=eq.${encodeURIComponent(o.title)}`),
    { method: 'DELETE', headers: svc() },
  );
  const who = [o.builderName, o.contact ? `(${o.contact})` : null].filter(Boolean).join(' ');
  const res = await fetch(rest('/studio_library_items?select=id'), {
    method: 'POST',
    headers: { ...svc(), Prefer: 'return=representation' },
    body: JSON.stringify({
      studio_slug: studio.slug,
      kind: o.kind,
      title: o.title,
      summary: o.summary,
      body: o.body,
      url: o.url,
      attribution: `${who || 'A builder'}, offered from their own tools`,
      tags: ['via:mcp'],
      visibility: 'studio',
      status: 'pending',
      created_by: null,
      remix_of: remixOf,
      offer_to_commons: o.offerToCommons,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Could not file the offer (${res.status}) ${detail.slice(0, 200)}`);
  }
  return { id: ((await res.json()) as { id: string }[])[0]?.id ?? '' };
}

// ── The open wall ────────────────────────────────────────────────────

const PENDING_DAYS = 7;
const OPEN_MAILS_PER_DAY = 3;

async function parkOpenCard(input: ShareInput): Promise<void> {
  const screenshotUrl = input.screenshot ? await hostScreenshot(input.screenshot) : null;
  const card = { ...input, screenshot: null, screenshotUrl };
  // One waiting card per person per project: the newest replaces the rest
  await fetch(
    rest(`/open_wall_pending?email=eq.${encodeURIComponent(input.email!)}&card->>projectName=eq.${encodeURIComponent(input.projectName)}`),
    { method: 'DELETE', headers: svc() },
  );
  const res = await fetch(rest('/open_wall_pending?select=token'), {
    method: 'POST',
    headers: { ...svc(), Prefer: 'return=representation' },
    body: JSON.stringify({ email: input.email, card }),
  });
  if (!res.ok) throw new Error(`Could not hold the card (${res.status})`);
  const token = ((await res.json()) as { token: string }[])[0]?.token;
  const link = `${Deno.env.get('SUPABASE_URL')}/functions/v1/commons-bridge?confirm=${token}`;
  await sendMail(
    input.email!,
    `Put "${input.projectName}" on the open wall?`,
    `<p>Someone, most likely you through your AI tool, asked to share <strong>${esc(input.projectName)}</strong>${input.builderName ? ` by ${esc(input.builderName)}` : ''} on the open wall: the public wall of things people have built for their neighborhoods with their own tools.</p>
${input.oneLiner ? `<p>The card will say: "${esc(input.oneLiner)}"</p>` : ''}
${input.contactValue ? `<p>It will show this way to reach you: ${esc(input.contactLabel ?? 'Contact')}: ${esc(input.contactValue)}</p>` : '<p>It will not show a way to reach you. Your email address is never shown.</p>'}
<p><a href="${link}"><strong>Yes, put it on the wall</strong></a></p>
<p>If this wasn't you, do nothing and nothing is shared. The link works for ${PENDING_DAYS} days.</p>`,
  );
}

async function confirmOpenCard(token: string): Promise<Response> {
  const wall = wallUrl(OPEN_WALL);
  const gone = () => new Response('That link has already been used or has lapsed. Share the build again from your AI tool to get a new one.', { status: 410, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!/^[0-9a-f-]{36}$/i.test(token)) return gone();
  // Taking the row is the confirmation: a second click finds nothing
  const res = await fetch(rest(`/open_wall_pending?token=eq.${token}&select=email,card,created_at`), {
    method: 'DELETE',
    headers: { ...svc(), Prefer: 'return=representation' },
  });
  const row = res.ok ? ((await res.json()) as { email: string; card: ShareInput; created_at: string }[])[0] : undefined;
  if (!row) return gone();
  if (Date.now() - new Date(row.created_at).getTime() > PENDING_DAYS * 86400_000) return gone();
  const ev = await eventRow(OPEN_WALL);
  if (!ev) return gone();
  await shareToWall({ code: ev.code, name: ev.name }, { ...row.card, eventCode: ev.code, email: row.email, screenshot: null });
  return new Response(null, { status: 302, headers: { ...CORS, Location: wall } });
}

// ── Civic data + seeds ───────────────────────────────────────────────

async function civicEndpoints(city: string | null): Promise<unknown[]> {
  const res = await fetch(rest('/rpc/public_city_data_endpoints'), {
    method: 'POST',
    headers: svc(),
    body: '{}',
  });
  if (!res.ok) return [];
  const rows = (await res.json()) as { city: string; slug: string }[];
  if (!city) return rows;
  const needle = city.toLowerCase();
  return rows.filter(r => r.city.toLowerCase().includes(needle) || r.slug.includes(needle.replace(/[^a-z0-9]+/g, '-')));
}

const SEED_COLUMNS = 'title, body, share_slug, author_name, updated_at';

function seedUrl(slug: string): string {
  return `${siteUrl()}/?prompt=${encodeURIComponent(slug)}`;
}

async function listSeeds(query: string | null, limit: number): Promise<unknown[]> {
  let path = `/prompts?select=${encodeURIComponent(SEED_COLUMNS)}&is_shared=eq.true&share_slug=not.is.null&order=updated_at.desc&limit=${limit}`;
  if (query) {
    const q = query.replace(/[%,()]/g, ' ').trim();
    if (q) path += `&or=(title.ilike.*${encodeURIComponent(q)}*,body.ilike.*${encodeURIComponent(q)}*)`;
  }
  const res = await fetch(rest(path), { headers: svc() });
  if (!res.ok) return [];
  const rows = (await res.json()) as { title: string; body: string; share_slug: string; author_name: string | null; updated_at: string }[];
  return rows.map(r => ({
    title: r.title,
    excerpt: r.body.length > 400 ? `${r.body.slice(0, 400).trimEnd()}…` : r.body,
    share_slug: r.share_slug,
    author_name: r.author_name,
    updated_at: r.updated_at,
    url: seedUrl(r.share_slug),
  }));
}

async function getSeed(slug: string): Promise<unknown | null> {
  const res = await fetch(
    rest(`/prompts?select=${encodeURIComponent(SEED_COLUMNS)}&is_shared=eq.true&share_slug=eq.${encodeURIComponent(slug)}&limit=1`),
    { headers: svc() },
  );
  if (!res.ok) return null;
  const rows = (await res.json()) as { share_slug: string }[];
  return rows[0] ? { ...rows[0], url: seedUrl(rows[0].share_slug) } : null;
}

// ── The build day inbox (Resend → here) ──────────────────────────────

/** Svix signature check, the scheme Resend signs webhooks with: HMAC-SHA256
 *  over `${id}.${timestamp}.${body}` keyed by the base64 secret after
 *  `whsec_`, compared against each `v1,<sig>` in the header. */
async function verifySvix(req: Request, rawBody: string, secret: string): Promise<boolean> {
  const id = req.headers.get('svix-id') ?? '';
  const ts = req.headers.get('svix-timestamp') ?? '';
  const sigHeader = req.headers.get('svix-signature') ?? '';
  if (!id || !ts || !sigHeader) return false;
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 5 * 60) return false;
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${rawBody}`));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return sigHeader.split(' ').some(part => {
    const [version, sig] = part.split(',');
    return version === 'v1' && sig === expected;
  });
}

interface ReceivedEmail {
  from: string;
  subject: string;
  text: string;
  to: string[];
  attachments: { id: string; content_type: string; size?: number }[];
}

async function fetchReceivedEmail(emailId: string, resendKey: string): Promise<ReceivedEmail | null> {
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${resendKey}` },
  });
  if (!res.ok) return null;
  const e = (await res.json()) as Record<string, unknown>;
  const text = typeof e.text === 'string' && e.text.trim()
    ? e.text
    : typeof e.html === 'string'
      ? e.html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
      : '';
  return {
    from: String(e.from ?? ''),
    subject: String(e.subject ?? ''),
    text,
    to: Array.isArray(e.to) ? e.to.map(String) : [],
    attachments: Array.isArray(e.attachments) ? (e.attachments as ReceivedEmail['attachments']) : [],
  };
}

async function fetchFirstImage(emailId: string, resendKey: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments`, {
    headers: { Authorization: `Bearer ${resendKey}` },
  });
  if (!res.ok) return null;
  const list = (await res.json()) as { data?: { content_type: string; download_url: string; size?: number }[] };
  const pick = (list.data ?? []).find(a => SCREENSHOT_EXT[a.content_type] && (a.size ?? 0) <= MAX_SCREENSHOT_BYTES);
  if (!pick) return null;
  const dl = await fetch(pick.download_url);
  if (!dl.ok) return null;
  const bytes = new Uint8Array(await dl.arrayBuffer());
  if (bytes.length > MAX_SCREENSHOT_BYTES) return null;
  return { bytes, mime: pick.content_type };
}

function parseFrom(from: string): { name: string | null; email: string | null } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  if (m) return { name: m[1].trim() || null, email: cleanEmail(m[2]) };
  return { name: null, email: cleanEmail(from) };
}

/** Candidate room keys in the order a person would put them: a plus
 *  address, then the subject, then the body's first lines. */
function codeCandidates(email: ReceivedEmail): string[] {
  const out: string[] = [];
  for (const addr of email.to) {
    const m = /\+([A-Za-z0-9]{3,24})@/.exec(addr);
    if (m) out.push(m[1].toUpperCase());
  }
  const pool = `${email.subject}\n${email.text.slice(0, 600)}`;
  for (const m of pool.matchAll(/\b([A-Z][A-Z0-9]{2,23})\b/g)) out.push(m[1]);
  return [...new Set(out)];
}

function stripCode(s: string, code: string): string {
  return s
    .replace(new RegExp(`\\b${code}\\b`, 'i'), '')
    .replace(/^\s*[:\-–—|]+\s*/, '')
    .replace(/\s*[:\-–—|]+\s*$/, '')
    .replace(/^\s*(re|fwd?):\s*/i, '')
    .trim();
}

async function sendMail(to: string, subject: string, html: string): Promise<void> {
  const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
  if (!resendKey) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: Deno.env.get('WALL_FROM_EMAIL') ?? 'Relational Builder <hello@relationalbuilder.org>',
      to: [to],
      subject,
      html,
    }),
  }).catch(() => {});
}

async function handleInbound(req: Request): Promise<Response> {
  const secret = Deno.env.get('RESEND_WEBHOOK_SECRET') ?? '';
  const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
  if (!secret || !resendKey) return json({ error: 'Inbox not configured' }, 503);
  const raw = await req.text();
  if (!(await verifySvix(req, raw, secret))) return json({ error: 'Bad signature' }, 401);

  let payload: { type?: string; data?: { email_id?: string } } = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: 'Bad payload' }, 400);
  }
  // Other event types (delivered, bounced…) are acknowledged, not acted on
  if (payload.type !== 'email.received' || !payload.data?.email_id) return json({ ok: true, ignored: true });

  const email = await fetchReceivedEmail(payload.data.email_id, resendKey);
  if (!email) return json({ error: 'Could not read the email' }, 502);
  const sender = parseFrom(email.from);
  if (!sender.email) return json({ ok: true, ignored: 'no sender' });

  // Which room?
  let ev: LiveEvent | null = null;
  let code = '';
  for (const c of codeCandidates(email)) {
    ev = await liveEvent(c);
    if (ev) { code = c; break; }
  }
  if (!ev) {
    await sendMail(
      sender.email,
      "Which build day is this for?",
      `<p>Thanks for sending your build. We couldn't find a live event code in your email, so it isn't on a wall yet.</p>
<p>Reply with the room's code in the subject line, like <strong>BUILDJAM: ${esc(email.subject || 'Your project name')}</strong>. The code is on the slide and the QR card at your build day.</p>
<p>Everything else is optional: a one-line description as the first line, a link to your live tool, and a screenshot attached.</p>`,
    );
    return json({ ok: true, replied: 'no_code' });
  }

  const lines = email.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const projectName = cap(stripCode(email.subject, code), 120) ?? 'Untitled build';
  const urlMatch = /https?:\/\/[^\s<>"')\]]+/.exec(email.text);
  const demoUrl = urlMatch ? cleanUrl(urlMatch[0]) : null;
  const oneLiner = cap(lines.find(l => !/^https?:\/\//.test(l) && !/^(>|--|on .* wrote:)/i.test(l)) ?? '', 200);
  const screenshot = email.attachments.length ? await fetchFirstImage(payload.data.email_id, resendKey) : null;

  try {
    await shareToWall(ev, {
      eventCode: ev.code,
      projectName,
      builderName: sender.name,
      oneLiner,
      demoUrl,
      screenshot,
      contactLabel: null,
      contactValue: null,
      email: sender.email,
      via: 'email',
    });
  } catch (err) {
    await sendMail(
      sender.email,
      `Couldn't pin "${projectName}" to the wall`,
      `<p>Something went wrong on our side pinning your build to the ${esc(ev.name)} wall. Please try once more in a minute, or show it to a host in the room.</p>`,
    );
    return json({ error: err instanceof Error ? err.message : 'share failed' }, 500);
  }

  const missing: string[] = [];
  if (!demoUrl) missing.push('a link to your live tool');
  if (!screenshot) missing.push('a screenshot attached');
  await sendMail(
    sender.email,
    `"${projectName}" is on the ${ev.name} wall`,
    `<p><strong>${esc(projectName)}</strong> is pinned to the <a href="${wallUrl(ev.code)}">${esc(ev.name)} wall</a>${sender.name ? `, credited to ${esc(sender.name)}` : ''}.</p>
${missing.length ? `<p>To fill in the card, send the same subject line again with ${esc(missing.join(' and '))} — the new email replaces the old card.</p>` : ''}
<p>If you'd like your build to live on past today, the commons would love it: ask your AI to help you contribute it through the Relational Tech MCP server, or write to humans@relationaltechproject.org.</p>`,
  );
  return json({ ok: true, entry_for: ev.code });
}

// ── Router ───────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const confirm = url.searchParams.get('confirm');
  if (req.method === 'GET' && confirm) {
    try {
      return await confirmOpenCard(confirm);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : 'confirm failed' }, 500);
    }
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  if (url.searchParams.get('inbound') === 'resend') {
    try {
      return await handleInbound(req);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : 'inbound failed' }, 500);
    }
  }

  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const hour = new Date().toISOString().slice(0, 13);
    const bucket = ipCounts.get(ip);
    if (bucket && bucket.hour === hour && bucket.count >= RATE_LIMIT_PER_HOUR) {
      return json({ error: 'Too many requests — try again in a bit' }, 429);
    }
    ipCounts.set(ip, { hour, count: bucket?.hour === hour ? bucket.count + 1 : 1 });

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? '');

    if (action === 'civic_endpoints') {
      return json({ endpoints: await civicEndpoints(cap(body.city, 80)) });
    }

    if (action === 'seeds') {
      const limit = Math.min(Math.max(Number(body.limit) || 12, 1), 40);
      return json({ seeds: await listSeeds(cap(body.query, 200), limit) });
    }

    if (action === 'seed') {
      const slug = cap(body.share_slug, 80);
      if (!slug) return json({ error: 'share_slug is required' }, 400);
      const seed = await getSeed(slug);
      return seed ? json({ seed }) : json({ error: 'No shared prompt with that slug' }, 404);
    }

    if (action === 'room') {
      const key = cap(body.key, 40);
      if (!key) return json({ error: 'key is required' }, 400);
      const room = await describeRoom(key);
      return room ? json(room) : json({ error: 'No build day or studio goes by that key.' }, 404);
    }

    if (action === 'offer') {
      const key = cap(body.key, 40);
      const title = cap(body.title, 160);
      const kind = String(body.kind ?? '');
      if (!key || !title) return json({ error: 'key and title are required' }, 400);
      if (!OFFER_KINDS.includes(kind)) return json({ error: `kind must be one of: ${OFFER_KINDS.join(', ')}` }, 400);
      const r = await resolveRoom(key);
      if (!r) return json({ error: 'No build day or studio goes by that key.' }, 404);
      if (!r.studio) return json({ error: 'This build day does not belong to a studio, so it has no shelf to offer to. Its wall is the place: share the build there.' }, 409);
      const item = await offerToStudio(r.studio, {
        kind,
        title,
        summary: cap(body.summary, 400),
        body: cap(body.body, 20000),
        url: cleanUrl(body.url),
        builderName: cap(body.builder_name, 120),
        contact: cap(body.contact, 200),
        remixOf: cap(body.remix_of, 40),
        offerToCommons: body.offer_to_commons === true,
      });
      return json({ ok: true, studio: r.studio, item });
    }

    if (action === 'studio_item') {
      const key = cap(body.key, 40);
      const id = cap(body.id, 40);
      if (!key || !id || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'key and id are required' }, 400);
      const r = await resolveRoom(key);
      const item = r?.studio ? (await libraryItems(r.studio, r.fullLibrary, id))[0] : undefined;
      return item ? json({ item, studio: r!.studio }) : json({ error: 'No item with that id on a shelf this key opens.' }, 404);
    }

    // The open wall: no room key, so the builder's own inbox is the key
    if (action === 'share' && (!cap(body.event_code, 24) || cap(body.event_code, 24)!.toUpperCase() === OPEN_WALL)) {
      const projectName = cap(body.project_name, 120);
      if (!projectName) return json({ error: 'project_name is required' }, 400);
      const email = cleanEmail(body.email);
      if (!email) return json({ error: 'The open wall needs the builder\'s email: a link sent there is what puts the card up. It is never shown.' }, 400);
      if (!Deno.env.get('RESEND_API_KEY')) return json({ error: 'The open wall cannot send confirmation mail right now.' }, 503);
      // A confirmation is mail to an address we were only told about: keep
      // this from becoming a way to fill a stranger's inbox
      const since = new Date(Date.now() - 86400_000).toISOString();
      const waiting = await fetch(
        rest(`/open_wall_pending?select=token&email=eq.${encodeURIComponent(email)}&created_at=gte.${encodeURIComponent(since)}`),
        { headers: svc() },
      ).then(r => (r.ok ? r.json() : [])) as unknown[];
      if (waiting.length >= OPEN_MAILS_PER_DAY) {
        return json({ error: 'A confirmation link is already waiting in that inbox. Open it, or try again tomorrow.' }, 429);
      }
      const screenshot = decodeDataUrl(body.screenshot);
      if (screenshot === 'bad') return json({ error: 'screenshot must be a png/jpeg/webp/gif data URL under 4MB' }, 400);
      await parkOpenCard({
        eventCode: OPEN_WALL,
        projectName,
        builderName: cap(body.builder_name, 120),
        oneLiner: cap(body.one_liner, 200),
        demoUrl: cleanUrl(body.demo_url),
        screenshot,
        contactLabel: cap(body.contact_label, 40),
        contactValue: cap(body.contact_value, 200),
        email,
        via: 'mcp',
      });
      return json({ ok: true, pending: true, event: { code: OPEN_WALL, name: 'The open wall' }, wall_url: wallUrl(OPEN_WALL) });
    }

    if (action === 'wall' || action === 'share') {
      const code = cap(body.event_code, 24) ?? '';
      const ev = await liveEvent(code);
      if (!ev) return json({ error: 'That event code is not live. Check the code on the room\'s slide or QR card.' }, 404);

      if (action === 'wall') {
        return json({ event: { code: ev.code, name: ev.name }, wall_url: wallUrl(ev.code), entries: await wallEntries(ev.code) });
      }

      const projectName = cap(body.project_name, 120);
      if (!projectName) return json({ error: 'project_name is required' }, 400);
      const screenshot = decodeDataUrl(body.screenshot);
      if (screenshot === 'bad') return json({ error: 'screenshot must be a png/jpeg/webp/gif data URL under 4MB' }, 400);
      // 'host' is the Event Admin page typing a card in for a builder
      const via = body.via === 'email' ? 'email' : body.via === 'host' ? 'host' : 'mcp';
      const entry = await shareToWall(ev, {
        eventCode: ev.code,
        projectName,
        builderName: cap(body.builder_name, 120),
        oneLiner: cap(body.one_liner, 200),
        demoUrl: cleanUrl(body.demo_url),
        screenshot,
        contactLabel: cap(body.contact_label, 40),
        contactValue: cap(body.contact_value, 200),
        email: cleanEmail(body.email),
        via,
      });
      return json({ ok: true, event: { code: ev.code, name: ev.name }, wall_url: wallUrl(ev.code), entry });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Request failed' }, 500);
  }
});
