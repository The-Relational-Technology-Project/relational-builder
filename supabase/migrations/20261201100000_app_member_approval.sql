-- Community Cloud: "someone lets people in", enforced by the platform.
--
-- 'members' visibility used to mean anyone who signed in with any email. An
-- app could draw an approval screen on top, but the data underneath was one
-- sign-in away. With require_approval on, 'members' documents and files are
-- for people a keeper has let in; everyone else who signs in waits.
--
-- Keepers are named by email on the app. They are always in, they see who is
-- waiting, they let people in, and they can take down what others posted.
-- Apps that don't turn this on behave exactly as before.

alter table public.cloud_apps
  add column if not exists require_approval boolean not null default false,
  add column if not exists keeper_emails text[] not null default '{}';

alter table public.app_members
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text,
  -- What the person said when asking to join (a note, a role): small JSON
  add column if not exists request jsonb,
  add column if not exists request_notified_at timestamptz;
