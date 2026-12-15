-- The open wall, and rooms for builders with their own tools (Dec 15 2026).
--
-- Until now a builder working outside the Builder could only share a build
-- to a build day's wall, with the room's event code. Two things change:
--
-- 1. THE OPEN WALL. A standing room, code OPEN, for a build that belongs to
--    no event. It is an event_codes row so the wall machinery (/show/OPEN,
--    event_showcase_for, the gallery shelf) works unchanged, and it is
--    INACTIVE so the code can never be used to request a Builder account
--    (request-account only honours active codes). Nobody holds a key to
--    it, so a card goes up only after its builder confirms by email:
--    commons-bridge parks the card in open_wall_pending, mails a link, and
--    pins it when the link is opened. The confirmed address is also what a
--    later introduction would be sent to, with nothing else kept.
--
-- 2. ROOMS. commons-bridge learns a `room` action that resolves a key (an
--    event code, or a studio slug) to everything an outside tool needs to
--    work inside it: the wall, the event's shelf, the studio it belongs to
--    and that studio's library. That needs no schema; the access rule is
--    in the function (a live event code opens its studio's private shelf,
--    exactly as it vouches for membership at the door; anything else sees
--    only what a Studio Admin has shared).

insert into public.event_codes (code, name, active, created_by)
values ('OPEN', 'The open wall', false, 'open wall (20261215090000)')
on conflict (code) do nothing;

create table if not exists public.open_wall_pending (
  token uuid primary key default gen_random_uuid(),
  email text not null,
  -- The card exactly as shareToWall takes it (screenshot already hosted)
  card jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists open_wall_pending_email_idx
  on public.open_wall_pending (lower(email), created_at desc);

-- Service role only: no client policies.
alter table public.open_wall_pending enable row level security;

-- The open wall's code must never become a way in: an active code vouches
-- for an account at the door. The Steward page's toggle fails on this row
-- instead of quietly opening signups to anyone who types OPEN.
alter table public.event_codes
  drop constraint if exists open_wall_stays_closed;
alter table public.event_codes
  add constraint open_wall_stays_closed check (upper(code) <> 'OPEN' or not active);
