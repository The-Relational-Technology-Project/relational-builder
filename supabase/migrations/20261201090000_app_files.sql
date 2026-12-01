-- Community Cloud files: recordings, photos and PDFs an app's neighbors add.
--
-- Documents are JSON capped at 32KB, which is right for a signup and wrong
-- for a three-minute voice recording: apps were cutting audio into dozens of
-- base64 documents and stitching them back together on play. Files get
-- their own door: the bytes live in a private storage bucket, one row here
-- says whose they are and who may hear them, and the app-data function
-- hands out short-lived links after checking that.
--
-- Access: RLS on, no policies — service role (app-data edge function) only,
-- same as every other Community Cloud table. The bucket is private too.

create table if not exists public.app_files (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.cloud_apps (id) on delete cascade,
  name text,
  content_type text not null,
  bytes bigint not null,
  visibility text not null default 'public' check (visibility in ('public', 'members')),
  member_id uuid references public.app_members (id) on delete set null,
  member_name text,
  created_at timestamptz not null default now()
);

create index if not exists app_files_app_idx
  on public.app_files (app_id, created_at desc);

alter table public.app_files enable row level security;

insert into storage.buckets (id, name, public, file_size_limit)
values ('app-files', 'app-files', false, 10485760)
on conflict (id) do nothing;

-- Files count against the same storage pool as documents.

create or replace function public.cloud_apps_overview(p_owner_email text)
returns table (
  app_id uuid,
  name text,
  app_key text,
  created_at timestamptz,
  doc_count bigint,
  bytes bigint,
  member_count bigint
)
language sql
security definer
set search_path = public
as $$
  select
    a.id,
    a.name,
    a.app_key,
    a.created_at,
    (select count(*) from app_documents d where d.app_id = a.id),
    coalesce((select sum(pg_column_size(d.data))::bigint from app_documents d where d.app_id = a.id), 0)
      + coalesce((select sum(f.bytes)::bigint from app_files f where f.app_id = a.id), 0),
    (select count(*) from app_members m where m.app_id = a.id)
  from cloud_apps a
  where lower(a.owner_email) = lower(p_owner_email)
  order by a.created_at asc;
$$;

create or replace function public.cloud_app_bytes(p_app_id uuid)
returns bigint
language sql
security definer
set search_path = public
as $$
  select
    coalesce((select sum(pg_column_size(d.data))::bigint from app_documents d where d.app_id = p_app_id), 0)
    + coalesce((select sum(f.bytes)::bigint from app_files f where f.app_id = p_app_id), 0);
$$;

create or replace function public.cloud_builder_bytes(p_app_id uuid)
returns bigint
language sql
security definer
set search_path = public
as $$
  with mine as (
    select a.id from cloud_apps a
    where lower(a.owner_email) = (
      select lower(owner_email) from cloud_apps where id = p_app_id
    )
  )
  select
    coalesce((select sum(pg_column_size(d.data))::bigint from app_documents d where d.app_id in (select id from mine)), 0)
    + coalesce((select sum(f.bytes)::bigint from app_files f where f.app_id in (select id from mine)), 0);
$$;
