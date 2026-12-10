-- Remix a project you collaborate on: a copy of your own, and the owner is told.
--
-- A collaborator can already read every file and message in a project, so a
-- copy was always possible by hand. This gives it a door, and the door has a
-- rule: the original's owner hears about every remix. The record below is
-- written in the same transaction as the copy, so a remix made here cannot
-- exist without it; the email is sent by the remix-project function on top.
--
-- What the copy carries: the files (minus .env files), the conversation, the
-- reference documents, and the lineage that says where the project came from.
-- What it leaves behind: the Community Cloud connection, the place, the
-- notepad and story, the members. Repo, hosting and env vars are keyed by
-- project id on each device, so they start empty on their own.

create table if not exists public.project_remixes (
  id uuid primary key default gen_random_uuid(),
  -- "set null", not cascade: the record outlives either project
  source_project_id uuid references public.projects (id) on delete set null,
  source_name text not null,
  source_owner_id uuid references public.profiles (id) on delete set null,
  remix_project_id uuid references public.projects (id) on delete set null,
  remix_name text not null,
  remixer_id uuid references public.profiles (id) on delete set null,
  remixer_email text not null,
  -- The remixer's own words to the owner, if they wrote any
  note text,
  -- When the owner's email went out (null: not sent, the record still stands)
  notified_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists project_remixes_source_idx on public.project_remixes (source_project_id);
create index if not exists project_remixes_remix_idx on public.project_remixes (remix_project_id);

alter table public.project_remixes enable row level security;

-- The original's whole circle can see who remixed it, and the remixer can see
-- their own. Nobody writes here directly: rows come from remix_project().
drop policy if exists "remixes: visible to both circles" on public.project_remixes;
create policy "remixes: visible to both circles" on public.project_remixes
  for select using (
    source_owner_id = auth.uid()
    or remixer_id = auth.uid()
    or (source_project_id is not null and public.is_project_member(source_project_id))
  );

-- The copy itself. Called only by the remix-project edge function (service
-- role), which has already verified who p_actor is. Keeping it off the
-- authenticated role is what makes the owner's notice part of the door.
create or replace function public.remix_project(
  p_actor uuid,
  p_source uuid,
  p_name text,
  p_note text,
  p_welcome text
)
returns table (remix_id uuid, project_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  src public.projects%rowtype;
  actor_email text;
  new_id uuid;
  rec_id uuid;
  final_name text;
  new_files jsonb;
  new_chat jsonb;
  new_lineage jsonb;
begin
  select email into actor_email from public.profiles where id = p_actor;
  if actor_email is null then
    raise exception 'not_signed_in';
  end if;

  select * into src from public.projects where id = p_source;
  if not found then
    raise exception 'not_found';
  end if;

  if src.owner_id <> p_actor and not exists (
    select 1 from public.project_members m
    where m.project_id = p_source
      and (m.user_id = p_actor or lower(m.email) = lower(actor_email))
  ) then
    raise exception 'not_a_member';
  end if;

  final_name := left(coalesce(nullif(btrim(p_name), ''), src.name || ' (remix)'), 120);

  -- .env files point at the original's backend and may hold its keys
  select coalesce(jsonb_agg(f order by ord), '[]'::jsonb) into new_files
  from jsonb_array_elements(coalesce(src.files, '[]'::jsonb)) with ordinality as t(f, ord)
  where not (
    (f ->> 'path') ~ '(^|/)\.env(\.[^/]*)?$'
    and (f ->> 'path') !~ '\.(example|sample|template)$'
  );

  new_chat := coalesce(src.chat, '[]'::jsonb);
  if coalesce(btrim(p_welcome), '') <> '' then
    new_chat := new_chat || jsonb_build_array(jsonb_build_object(
      'id', 'msg-remix-' || replace(gen_random_uuid()::text, '-', ''),
      'role', 'assistant',
      'content', p_welcome,
      'timestamp', floor(extract(epoch from now()) * 1000)::bigint,
      'isSync', true,
      'syncLabel', 'Remixed'
    ));
  end if;

  new_lineage :=
    (coalesce(src.lineage, '{"source": null}'::jsonb) - 'cloud' - 'place' - 'placeSkipped' - 'profileSeed')
    || jsonb_build_object('remixOf', jsonb_build_object(
      'projectId', src.id,
      'name', src.name,
      'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ));

  insert into public.projects (owner_id, name, files, chat, mode, lineage, reference_docs, updated_by)
  values (p_actor, final_name, new_files, new_chat, src.mode, new_lineage, src.reference_docs, p_actor)
  returning id into new_id;

  insert into public.project_remixes (
    source_project_id, source_name, source_owner_id,
    remix_project_id, remix_name, remixer_id, remixer_email, note
  )
  values (
    src.id, src.name, src.owner_id,
    new_id, final_name, p_actor, actor_email, nullif(left(btrim(coalesce(p_note, '')), 600), '')
  )
  returning id into rec_id;

  return query select rec_id, new_id;
end;
$$;

revoke all on function public.remix_project(uuid, uuid, text, text, text) from public;
revoke all on function public.remix_project(uuid, uuid, text, text, text) from anon, authenticated;
grant execute on function public.remix_project(uuid, uuid, text, text, text) to service_role;
