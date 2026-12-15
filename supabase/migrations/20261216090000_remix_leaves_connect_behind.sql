-- A remix leaves the original builder's contact behind (Dec 16 2026).
--
-- lineage.connect is how a builder says other builders may write to them
-- (project/connect.ts; it becomes the connect: block in .reltech.yml).
-- It is one person's public word about themselves, so a copy must not
-- carry it: the remixer opts in for themselves or not at all. Same
-- function as 20261210090000, with connect added to what is dropped.

CREATE OR REPLACE FUNCTION public.remix_project(p_actor uuid, p_source uuid, p_name text, p_note text, p_welcome text)
 RETURNS TABLE(remix_id uuid, project_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    (coalesce(src.lineage, '{"source": null}'::jsonb) - 'cloud' - 'place' - 'placeSkipped' - 'profileSeed' - 'connect')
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
$function$;
