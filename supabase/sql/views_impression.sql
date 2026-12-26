-- Video view counting — impression-play model (supersedes the watch-time rule in views.sql)
-- Run in the Supabase Dashboard → SQL Editor (or: npx supabase db query --remote --yes -f supabase/sql/views_impression.sql).
--
-- A view is credited when the clip was ON SCREEN and PLAYED for any amount of time (the
-- client credits a play session; see lib/viewTracker.ts). The server enforces the real
-- fairness/anti-fraud caps — the client numbers below are only a mirror to avoid spamming:
--   * No self-views.                                  (unchanged)
--   * Logged-out viewers never count (auth required). (unchanged — not loosened)
--   * HOURLY cap: 2 per viewer per video per rolling hour (refreshes each hour).
--   * DAILY backstop: new accounts (<24h) 4, established (>=24h) 8, per viewer per video
--     per rolling 24h. Account age is server-truth (unspoofable).
--   * DEVICE backstop (anti multi-account): 3 per device per video per hour, 12 per 24h.
-- The `views` table, its indexes, RLS and the bump_view_count trigger are created in
-- views.sql and are reused unchanged; only record_view() changes here.

create or replace function public.record_view(p_post_id uuid, p_device_id text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_created timestamptz;
  v_hour int;
  v_day int;
  v_daycap int;
  v_dev_hour int;
  v_dev_day int;
begin
  if auth.uid() is null then return; end if;              -- logged-out viewers never count

  select user_id into v_owner from public.posts where id = p_post_id;
  if v_owner is null then return; end if;
  if v_owner = auth.uid() then return; end if;            -- no self-views

  -- Housekeeping: drop this viewer's rows for this post older than the 24h window.
  delete from public.views
  where user_id = auth.uid() and post_id = p_post_id
    and created_at < now() - interval '24 hours';

  -- Hourly cap: 2 per viewer per video per rolling hour.
  select count(*) into v_hour
  from public.views
  where user_id = auth.uid() and post_id = p_post_id
    and created_at > now() - interval '1 hour';
  if v_hour >= 2 then return; end if;

  -- Daily backstop, age-gated (new accounts earn fewer; account age is unspoofable).
  select created_at into v_created from auth.users where id = auth.uid();
  if v_created is not null and now() - v_created >= interval '24 hours' then
    v_daycap := 8;
  else
    v_daycap := 4;
  end if;
  select count(*) into v_day
  from public.views
  where user_id = auth.uid() and post_id = p_post_id
    and created_at > now() - interval '24 hours';
  if v_day >= v_daycap then return; end if;

  -- Device backstop: catches one device driving many accounts.
  if p_device_id is not null then
    select count(*) into v_dev_hour
    from public.views
    where device_id = p_device_id and post_id = p_post_id
      and created_at > now() - interval '1 hour';
    if v_dev_hour >= 3 then return; end if;

    select count(*) into v_dev_day
    from public.views
    where device_id = p_device_id and post_id = p_post_id
      and created_at > now() - interval '24 hours';
    if v_dev_day >= 12 then return; end if;
  end if;

  insert into public.views (user_id, post_id, device_id) values (auth.uid(), p_post_id, p_device_id);
end;
$$;

grant execute on function public.record_view(uuid, text) to authenticated;
