-- Community plan, November 2026: a daily token budget beside the weekly one.
--
-- The weekly pool (20M, Monday 00:00 UTC) stays. A daily budget (5M,
-- resetting at midnight UTC) sits inside it so a heavy day pauses until
-- tomorrow instead of spending the whole week by Tuesday, and so builders
-- get a signal about what a day of building costs. Existing per-member
-- overrides keep their ratio: a member on a doubled week gets a doubled day.
-- For a workshop day, raise one member's daily_token_budget and set it back
-- afterwards.

alter table public.community_members
  add column if not exists daily_token_budget bigint not null default 5000000;

update public.community_members
set daily_token_budget = weekly_token_budget / 4
where weekly_token_budget <> 20000000;

comment on column public.community_members.daily_token_budget is
  'All token traffic (input, output, cache writes, cache reads) allowed per UTC day, inside the weekly budget. Default 5M; per-member overrides welcome.';
