-- A build day can grow into a studio (Dec 15 2026).
--
-- Every build day is already a small studio: a wall, a shelf, a place, its
-- own admins, an address. When a place wants to keep going, the steward
-- promotes it. Nothing is rebuilt: the event keeps its code and its wall,
-- and gains a studio that starts with what the room already made.
--
-- Until now a studio's identity lived either in the KB project's `studios`
-- table (seeded by migration there) or in the Builder repo's
-- BUILTIN_STUDIOS (code). Neither can be written at runtime, so a promoted
-- studio carries its identity here, on its settings row. A KB row or a
-- builtin with the same slug still wins field by field.

alter table public.studio_settings
  add column if not exists label text,
  add column if not exists description text,
  add column if not exists tagline text,
  add column if not exists color text,
  add column if not exists appended_principles text,
  add column if not exists location jsonb,
  add column if not exists origin_event_code text;

-- One transaction: the studio row, its admins, its first members, its
-- shelf, and the event code pointing at it. Service role only (the steward
-- calls it through admin-requests).
create or replace function public.promote_event_to_studio(
  p_code text,
  p_slug text,
  p_label text,
  p_access text default 'open',
  p_description text default null,
  p_by text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  ev public.event_codes%rowtype;
  v_slug text := lower(trim(p_slug));
  v_label text := trim(p_label);
  v_admins int := 0;
  v_members int := 0;
  v_items int := 0;
  v_waiting text[];
begin
  select * into ev from public.event_codes where upper(code) = upper(trim(p_code));
  if not found then
    return jsonb_build_object('error', 'No event with that code');
  end if;
  if upper(ev.code) = 'OPEN' then
    return jsonb_build_object('error', 'The open wall belongs to no place, so it cannot become a studio');
  end if;
  if ev.studio_slug is not null then
    return jsonb_build_object('error', 'This event already belongs to a studio');
  end if;
  if v_slug !~ '^[a-z0-9][a-z0-9-]{1,39}$' then
    return jsonb_build_object('error', 'A studio address is 2 to 40 lowercase letters, numbers, or dashes');
  end if;
  if v_label = '' or v_label is null then
    return jsonb_build_object('error', 'The studio needs a name');
  end if;
  if p_access not in ('open', 'gated') then
    return jsonb_build_object('error', 'The door is open or gated');
  end if;
  -- An address that is already a studio (here, in the KB, or in code), or
  -- that would read as an event code at the MCP door
  if v_slug in ('rt', 'thread', 'bloom', 'responsive-cities', 'radically-rural', 'open')
     or exists (select 1 from public.studio_settings where studio_slug = v_slug)
     or exists (select 1 from public.studio_memberships where studio_slug = v_slug)
     or exists (select 1 from public.studio_library_items where studio_slug = v_slug)
     or exists (select 1 from public.event_codes where upper(code) = upper(v_slug)) then
    return jsonb_build_object('error', 'That studio address is taken');
  end if;

  insert into public.studio_settings
    (studio_slug, access, label, description, location, origin_event_code, updated_by)
  values
    (v_slug, p_access, v_label, nullif(trim(p_description), ''), ev.location, ev.code, p_by);

  -- Event Admins become Studio Admins. One with no Builder account yet
  -- cannot be seated; the steward gets their addresses back.
  with seated as (
    insert into public.studio_memberships
      (user_id, studio_slug, studio_label, display_name, role, status)
    select distinct on (p.id)
      p.id, v_slug, v_label,
      coalesce(nullif(trim(p.display_name), ''), nullif(trim(p.full_name), '')),
      'admin', 'approved'
    from public.event_admins a
    join public.profiles p on lower(p.email) = lower(a.email)
    where upper(a.code) = upper(ev.code)
    on conflict (user_id, studio_slug) do update set role = 'admin', status = 'approved'
    returning 1
  )
  select count(*) into v_admins from seated;

  select array_agg(a.email order by a.email) into v_waiting
  from public.event_admins a
  where upper(a.code) = upper(ev.code)
    and not exists (select 1 from public.profiles p where lower(p.email) = lower(a.email));

  -- Everyone who joined the build day is a member: from here on the code
  -- seats each joiner in the studio, and the people who were in the room
  -- first should not be the only ones left outside.
  with seated as (
    insert into public.studio_memberships
      (user_id, studio_slug, studio_label, display_name, role, status)
    select
      p.id, v_slug, v_label,
      coalesce(nullif(trim(p.display_name), ''), nullif(trim(p.full_name), '')),
      'member', 'approved'
    from public.profiles p
    where upper(p.event_code) = upper(ev.code)
    on conflict (user_id, studio_slug) do nothing
    returning 1
  )
  select count(*) into v_members from seated;

  -- The build day's shelf seeds the studio's. Copies, so the event page
  -- keeps reading its own.
  with copied as (
    insert into public.studio_library_items
      (studio_slug, kind, title, summary, body, url, image_url, attribution,
       tags, visibility, status, sort_order, location)
    select
      v_slug, 'example', s.title, s.summary, s.body,
      coalesce(nullif(s.site_url, ''), nullif(s.repo_url, '')),
      s.image_url, s.attribution,
      coalesce(s.tags, '{}') || array['from:' || ev.code],
      'studio', 'approved', s.sort_order, ev.location
    from public.event_shelf_items s
    where upper(s.event_code) = upper(ev.code)
    order by s.sort_order, s.created_at
    returning 1
  )
  select count(*) into v_items from copied;

  update public.event_codes
    set studio_slug = v_slug, studio_label = v_label
    where code = ev.code;

  return jsonb_build_object(
    'ok', true,
    'studio_slug', v_slug,
    'studio_label', v_label,
    'admins', v_admins,
    'members', v_members,
    'shelf_items', v_items,
    'admins_without_account', coalesce(to_jsonb(v_waiting), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.promote_event_to_studio(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.promote_event_to_studio(text, text, text, text, text, text) to service_role;
