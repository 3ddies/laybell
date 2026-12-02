-- ════════════════════════════════════════════════════════════════════════════
-- LAYBELL JOBS — schema (Phase A: structure only, NO money movement).
-- Run in the Supabase Dashboard → SQL Editor. Idempotent; safe to re-run.
--
-- This file is DELIBERATELY money-free. A job here is just a row people can
-- browse (and later accept/submit). Escrow, funding, and payouts move value
-- against the ledger (supabase/sql/ledger.sql) and ship in a SEPARATE file
-- (jobs_money.sql) that runs only AFTER an adversarial money review — see
-- docs/LAYBELL_JOBS_DESIGN.md §3/§8. Nothing in this file calls ledger_post or
-- touches a cent.
--
-- EASILY REVERTABLE: everything here is additive and new. To pull the whole
-- feature: set JOBS_ENABLED=false in lib/featureFlags.ts (hides the UI), and run
-- the ROLLBACK block at the bottom of this file to drop the tables.
-- ════════════════════════════════════════════════════════════════════════════


-- ─── 1) Pools ───────────────────────────────────────────────────────────────
-- A funding pool a job draws its reward from. Money-free here: a pool is just a
-- declared bucket with a cap. The escrow/payout file will debit remaining_cents
-- against the ledger; for now these columns are bookkeeping only.
create table if not exists public.job_pools (
  id              uuid primary key default gen_random_uuid(),
  -- Which of the four funding models this pool represents (design §4).
  source          text not null check (source in ('platform', 'brand', 'user', 'post_revenue')),
  -- Funder for brand/user pools; null for the platform pool.
  funder_user_id  uuid references auth.users(id) on delete set null,
  total_cents     bigint not null default 0 check (total_cents >= 0),
  remaining_cents bigint not null default 0 check (remaining_cents >= 0),
  -- Hard ceiling so a pool can never pay out more than this, ever.
  cap_cents       bigint check (cap_cents is null or cap_cents >= 0),
  label           text,
  created_at      timestamptz not null default now()
);


-- ─── 2) Jobs ────────────────────────────────────────────────────────────────
-- A posted task. `category` replaces the dropped archetype: it's a soft browse
-- filter, not a gate (jobs are open to all). `spec` holds the structured
-- deliverable criteria (what counts as done) for later verification.
create table if not exists public.jobs (
  id            uuid primary key default gen_random_uuid(),
  pool_id       uuid references public.job_pools(id) on delete set null,
  -- Who posted it. Null = platform/curated for now (no open user posting yet).
  posted_by     uuid references auth.users(id) on delete set null,
  category      text not null default 'general'
                  check (category in ('music', 'video', 'promo', 'design', 'writing', 'general')),
  title         text not null,
  description   text not null default '',
  spec          jsonb not null default '{}'::jsonb,
  -- The advertised reward. Integer CENTS (never floats — same rule as the ledger).
  reward_cents  bigint not null default 0 check (reward_cents >= 0),
  -- How many workers can be paid for this job.
  slots         int not null default 1 check (slots >= 1),
  slots_filled  int not null default 0 check (slots_filled >= 0),
  deadline      timestamptz,
  -- Human/structured note on how completion is checked (verification lands with
  -- the accept/submit increment).
  verification  text not null default '',
  -- 'pending_funding' = a user created it but hasn't funded the reward into
  -- escrow yet, so it is NOT live/takeable. Only a FUNDED job becomes 'open'
  -- (that flip happens in the reviewed money file — escrow-before-work, design §3).
  status        text not null default 'open'
                  check (status in ('draft', 'pending_funding', 'open', 'closed', 'archived')),
  created_at    timestamptz not null default now()
);

create index if not exists jobs_open_idx on public.jobs (created_at desc) where status = 'open';
create index if not exists jobs_category_idx on public.jobs (category) where status = 'open';


-- ─── 3) Assignments ─────────────────────────────────────────────────────────
-- A worker takes a job. Created in a LATER increment via an accept_job RPC that
-- checks slots atomically; defined now so the schema is whole and droppable as a
-- unit. `payout_tx_id` stays null until the (reviewed) money file pays it.
create table if not exists public.job_assignments (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references public.jobs(id) on delete cascade,
  worker_id     uuid not null references auth.users(id) on delete cascade,
  status        text not null default 'accepted'
                  check (status in ('accepted', 'submitted', 'verified', 'paid', 'rejected')),
  deliverable   jsonb,
  submitted_at  timestamptz,
  verified_at   timestamptz,
  -- → ledger_transactions(id), set only by the reviewed payout path. No FK here
  -- so this schema file never has to know about the ledger.
  payout_tx_id  uuid,
  created_at    timestamptz not null default now(),
  -- One take per user per job.
  unique (job_id, worker_id)
);

create index if not exists job_assignments_worker_idx on public.job_assignments (worker_id, created_at desc);
create index if not exists job_assignments_job_idx on public.job_assignments (job_id);


-- ─── 4) RLS ─────────────────────────────────────────────────────────────────
alter table public.job_pools       enable row level security;
alter table public.jobs            enable row level security;
alter table public.job_assignments enable row level security;

-- Pools are internal bookkeeping — no client read/write. Service role bypasses.
-- (No policies = deny all for anon/authenticated.)

-- Jobs: any signed-in user can browse OPEN jobs, and always sees their OWN jobs
-- (any status) so a creator can see a draft they just posted. Direct writes stay
-- blocked — creation goes through create_job() below, which sets posted_by +
-- status server-side so a client can't self-publish an unfunded job to 'open'.
drop policy if exists "Signed-in users read open jobs" on public.jobs;
drop policy if exists "Read open or own jobs" on public.jobs;
create policy "Read open or own jobs"
  on public.jobs for select
  to authenticated
  using (status = 'open' or posted_by = auth.uid());

-- Assignments: a worker sees and manages only their own. Insert/update will move
-- to an RPC in the accept/submit increment; a tight owner policy is correct now.
drop policy if exists "Workers read own assignments" on public.job_assignments;
create policy "Workers read own assignments"
  on public.job_assignments for select
  to authenticated
  using (worker_id = auth.uid());


-- ─── 4b) Create a job (MONEY-FREE) ──────────────────────────────────────────
-- The only write path for a user. It does NOT move money or publish the job — it
-- saves a 'pending_funding' DRAFT with the author stamped server-side. A job only
-- becomes 'open' (live/takeable) once it's funded into escrow, which is a
-- SEPARATE reviewed step (jobs_money.sql). Bounds every text field so a client
-- can't post a novel or an empty title.
create or replace function public.create_job(
  p_category     text,
  p_title        text,
  p_description  text default '',
  p_reward_cents bigint default 0,
  p_slots        int default 1,
  p_verification text default '',
  p_deadline     timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'must be signed in to create a job';
  end if;
  if coalesce(btrim(p_title), '') = '' then
    raise exception 'a job needs a title';
  end if;
  if p_category not in ('music', 'video', 'promo', 'design', 'writing', 'general') then
    raise exception 'invalid category %', p_category;
  end if;
  if p_reward_cents is null or p_reward_cents < 0 then
    raise exception 'reward must be zero or more cents';
  end if;
  if p_slots is null or p_slots < 1 then
    raise exception 'a job needs at least one slot';
  end if;

  insert into public.jobs
    (posted_by, category, title, description, reward_cents, slots, verification, deadline, status)
  values
    (auth.uid(), p_category, left(btrim(p_title), 120), left(coalesce(p_description, ''), 2000),
     p_reward_cents, p_slots, left(coalesce(p_verification, ''), 500), p_deadline, 'pending_funding')
  returning id into v_id;

  return v_id;
end $$;

grant execute on function public.create_job(text, text, text, bigint, int, text, timestamptz) to authenticated;


-- ─── 5) Seed — a few sample OPEN jobs so the feed has something to show ──────
-- Money-free previews (reward_cents is just a displayed number until the escrow
-- file exists). Guarded so re-running doesn't pile up duplicates.
insert into public.jobs (category, title, description, reward_cents, slots, verification, status)
select * from (values
  ('video', 'Make a 15s clip with this week''s featured sound',
    'Post a short video using the featured sound. Public, 10s+, on-theme.',
    500::bigint, 50, 'Auto: post exists, uses the sound, public, ≥10s.', 'open'),
  ('music', 'Produce an original 30s Afro-trap beat',
    'Upload an original beat (30s+). No samples you don''t own.',
    2500::bigint, 10, 'Manual review of the uploaded beat.', 'open'),
  ('promo', 'Shout out a Laybell artist you love',
    'Make a post hyping another Laybell creator. Genuine, not spammy.',
    300::bigint, 100, 'Auto: public post tagging another creator.', 'open'),
  ('design', 'Design a cover for the weekly playlist',
    'Submit a 1:1 cover image for the editorial playlist.',
    1500::bigint, 5, 'Manual review of the submitted artwork.', 'open')
) as v(category, title, description, reward_cents, slots, verification, status)
where not exists (select 1 from public.jobs where title = v.title);


-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK — removes Laybell Jobs' schema entirely. (Also set JOBS_ENABLED=false
-- in lib/featureFlags.ts to hide the UI in the build.)
--   drop function if exists public.create_job(text, text, text, bigint, int, text, timestamptz);
--   drop table if exists public.job_assignments;
--   drop table if exists public.jobs;
--   drop table if exists public.job_pools;
-- ════════════════════════════════════════════════════════════════════════════
