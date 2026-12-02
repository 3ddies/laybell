# Laybell Jobs + Archetypes — Design (DRAFT v0.1)

> **Status:** DRAFT for owner review. **No code yet.** This is money-critical —
> nothing here ships until each money path passes an adversarial review
> (`AGENTS.md`: "always review money code before it runs — 2 reviews found 11
> money bugs, 6 could mint money"). Server SQL/functions go **live instantly for
> old builds**, and there's **no OTA** for the JS, so build order + review gates
> matter.
>
> This doc is a blueprint to react to, not a spec to build from yet. Open
> decisions are in §11.

---

## Decisions locked (2026-11-30)

- **Badge archetypes are DEFERRED** (owner call). Forcing a Viewer/Artist choice
  at onboarding is friction + confusing for new users, and most users are both.
  So **§2 is parked.** Jobs will **not** filter by archetype for now — jobs are
  **open to all**, with an optional **category** tag (music / video / promo / …)
  for browsing. Archetypes may return later in a smarter, non-onboarding form.
- **Build Laybell Jobs now, contained + EASILY REVERTABLE:** one feature flag
  (`lib/featureFlags.ts` → `JOBS_ENABLED`), all-new files, a single flag-gated
  entry point, additive SQL with a rollback block. **No money code runs until
  it's reviewed** — the escrow/payout RPCs (§3) ship in a separate, review-gated
  file, not in the schema file.
- **First increment = foundation + a browsable Jobs feed, with NO live money**
  (seeded sample jobs). Accept / submit / verify, then escrow / payout, come in
  later increments, each money path gated by adversarial review.

---

## 0. The one-paragraph version

**Laybell Jobs is a sixth money surface on the existing ledger**
(`supabase/sql/ledger.sql`). A **job** is funded work: a funder puts money into
**escrow**, a user whose **archetype** matches does the work, and on *verified*
completion the escrow releases to the worker's cashable **earnings** (held 14
days) minus a platform fee — then they cash out through the Stripe Connect
payouts that already exist (`lib/payouts.ts`). The **four funding models you want
are just four funding sources** into that one escrow→earnings→payout flow —
exactly the way the ledger already treats Apple IAP / Play / Stripe as
interchangeable funding sources. **Archetypes** (Viewer / Artist) are a new
grouping layer on the existing badge system that decides which jobs + challenges
a user sees.

---

## 1. Why this fits the ledger cleanly (and the one constraint that governs it)

The ledger already has exactly the accounts we need:

| Account kind | Meaning | Role in Jobs |
|---|---|---|
| `credits` | bought with real money, **spend-only, never cashable** | what a user/brand **spends** to fund a job |
| `earnings` | what a creator earned and **can withdraw** (Stripe, after a hold) | what a worker **earns** on completion |
| `platform` | Laybell's own account; fees land here | the fee cut + the platform-pool source |

A job is therefore **structurally identical to a beat sale**: funder spends →
worker earns → platform keeps a cut, all through one balanced `ledger_post`.

**The load-bearing constraint (do not break):** credits are spend-only and
**never** become cash in the spender's hands — that's what keeps Laybell out of
state money-transmitter / stored-value territory (the ledger file calls this out
explicitly). So in Jobs: a funder **SPENDS**, a worker **EARNS**. The same money
must never flow back to the funder as cash. A refund returns **credits**
(spendable), never cash.

The only thing the ledger doesn't already model is **escrow** — holding the
reward between "job funded" and "job completed." That's §3, and it's the single
new primitive.

---

## 2. Archetypes

At onboarding (`app/onboarding.tsx`) the user picks a lean:

- **Viewer** — rewards consumption + curation (reuses badge categories: login,
  likes, music_streaming, curator, comments, community).
- **Artist** — rewards creating (reuses: posts, song features, shop sales, ads/
  patron).
- **Both** — sees both tracks (recommended default; most users are both).

Stored as `profiles.archetype` (`'viewer' | 'artist' | 'both'`), changeable in
Settings. It **steers**, it doesn't gate badges you already earn — it decides:
1. which **challenges** surface (§6),
2. which **jobs** show in the Jobs feed (§5),
3. the badge roadmap shown on `app/badges.tsx` (viewer goals vs artist goals).

No money in this layer — it ships first (Phase 0).

---

## 3. Escrow — the one new ledger primitive

Add a fourth account kind, `escrow` (held funds earmarked for a specific job),
or model it as a dedicated platform sub-position — TBD in build, but the flows
are the same. All movements are balanced `ledger_post` calls, idempotency-keyed
on the job/assignment uuid:

- **Fund** (`job_fund`): funder `credits −R` → `escrow +R`. Reward R is now held.
- **Complete + verify** (`job_payout`): `escrow −R` → worker `earnings +(R−fee)`
  *with `available_at = now()+14d`* → `platform +fee`.
- **Cancel / expire / fail verification** (`job_refund`): `escrow −R` → funder
  `credits +R` (spendable refund, never cash).

Escrow means **money is locked before work starts** — no "promise to pay," no
way to post a job you can't fund, and a worker who completes always has real
money waiting. This is the anti-"rug-pull" guarantee.

---

## 4. The four funding sources (all land in escrow or earnings)

1. **Platform pool** — Laybell's `platform` account funds escrow for platform-run
   jobs/challenges (creator-fund style). **Hard budget cap per period** so it
   can't be drained or gamed (a `job_pools` row with a remaining-balance debit).
2. **Brand / advertiser-funded** — a brand deposits via Stripe `funding` →
   `credits` → escrow. Laybell takes a % cut on payout. Safest policy story.
3. **User marketplace** — a user spends `credits` → escrow to post a bounty.
   Laybell takes a fee. (Credit funding via IAP on mobile / Stripe on web — see
   §7 and the shop precedent.)
4. **Post-revenue share** — *not escrow*: the realized `platform` revenue a post
   generated (ad/Spotlight spend that already settled into `platform`) is shared
   out to the creator as `earnings`, after the revenue is real. This is a
   **challenge payout** (§6), not a job, and is honest/self-funding — but ad
   inventory is ~0 today, so it pays little until that grows.

All four end in the same place: the worker/creator's cashable `earnings`, held,
then Stripe Connect payout. One backbone, four taps.

---

## 5. Laybell Jobs — the marketplace

A **job** = funded work with: `funder`, funding `source`, target `archetype`,
deliverable `spec`, `reward_cents`, `slots` (how many get hired/paid), `deadline`,
and a `verification` method.

- **Discovery:** a TikTok-style vertical feed of jobs filtered to your archetype
  (+ eligibility: badge tier, past completion rate). Reuses the reels/feed
  pager patterns.
- **Flow:** browse → accept/apply (reserves a slot) → do the task → submit
  deliverable → **verify** → escrow releases.
- **Verification is the whole ballgame for fraud.** By job type:
  - *Content bounty* ("post a video using sound X / on theme Y"): verified by the
    post existing + meeting objective criteria (has the sound, is public, min
    length). Human spot-check for larger rewards.
  - *Engagement/performance* ("get N genuine plays"): measured **server-side with
    the same anti-cheat as the music badges** — only genuine, de-duplicated,
    velocity-capped, bot-filtered engagement counts (`badges-feature` learned
    this: only *other* creators' plays, per-song caps). **High risk — gate hard
    or defer.**

**Launch recommendation:** content bounties + creator collabs only. They're the
safe, fraud-resistant, policy-clean core. Engagement-for-pay is the part that
attracts bots and App-Store scrutiny — add later, heavily gated, if at all.

---

## 6. Challenges (archetype-tied)

Recurring, archetype-specific goals that pay from a pool:

- **Viewer** e.g. "Listen to 40 songs from *new* artists this week" → small
  platform-pool reward. (Anti-farm: same rules as the music badge.)
- **Artist** e.g. "This week's post earns a share of the hype/revenue it
  generates" → **post-revenue-share** payout (source #4), paid *after* the
  revenue settles.

"Hype" must be a fraud-resistant metric (genuine, de-duped, velocity-capped,
bot-filtered) — never raw like/view counts, which are trivially farmed and would
mint money. Challenges reuse the badge engine's evaluation cadence.

---

## 7. Apple / Google policy — the make-or-break section

**I am not a lawyer; this flags where you need real legal / Apple review before
launch.** But the shape that passes vs. gets rejected:

- ✅ **Creator earnings/payouts are allowed** — you already do it for shop +
  donations via Stripe Connect. Frame Jobs earnings identically: a creator earned
  money for work/content, and cashes out. This is Patreon/TikTok-creator-payout
  territory, not IAP territory.
- ⚠️ **Funding a job (user/brand pays): the IAP-vs-card boundary is the risk.**
  Apple 3.1.1 can require IAP for "digital content/services consumed in the app."
  The shop already splits this (web Stripe vs. mobile IAP — `beats-iap-plan`,
  `shop_iap.sql`). Jobs funding must follow that precedent **and get confirmed**:
  real-world/promotional work may be card-eligible; purely-digital in-app rewards
  may need IAP.
- 🚫 **Never "get paid to like / follow / watch."** Paid engagement is both a
  rejection magnet (fake-engagement policy) and a fraud sink. Pay for *creating*
  and *delivering*, not for *reacting*.
- ⚠️ **Challenges must be skill-based, not chance.** Frame as "creator rewards,"
  not "cash prizes / sweepstakes / contests" — real-money sweepstakes trip
  gambling rules (Apple 5.3 / state law) and need licensing. No randomness in who
  gets paid.
- 💵 **Tax:** payouts are income → 1099 / reporting thresholds. Stripe Connect
  handles a lot of this; confirm the Express account tax config covers it.

This section, not the code, is the highest launch risk. Worth a short consult
before Phase 2.

---

## 8. Money safety (the "review money code before it runs" rules)

- **Escrow-before-work** — a job can't exist unfunded; the worker is never owed
  money that isn't already held.
- **Ledger discipline, inherited free** — append-only, every tx balances to zero,
  idempotency-keyed on the job/assignment uuid, user accounts can't go negative,
  14-day hold on worker earnings (chargeback window).
- **Caps everywhere** — per-pool remaining balance, per-user daily/weekly payout
  cap, per-challenge total cap. Nothing can be minted or drained past a cap.
- **Anti-fraud first-class** — genuine-engagement-only metrics, dedupe, velocity
  caps, and a manual-review hold on payouts above a threshold.
- **Adversarial review gate** — every money path (`job_fund`, `job_payout`,
  `job_refund`, each challenge payout) gets ≥1 adversarial review *before* it
  runs in prod, logged like the launch money reviews.

---

## 9. Data model (new tables → existing ledger)

- `profiles.archetype` — `'viewer' | 'artist' | 'both'`.
- `job_pools` — a funding pool: `source`, `funder_user_id?`, `total_cents`,
  `remaining_cents`, `cap_cents`, period. (Platform pool = one row with the
  budget cap.)
- `jobs` — `pool_id`, `archetype`, `spec`, `reward_cents`, `slots`,
  `slots_filled`, `deadline`, `verification`, `status`.
- `job_assignments` — `job_id`, `worker_id`, `status`
  (`accepted|submitted|verified|paid|rejected`), `deliverable`, `verified_at`,
  `payout_tx_id` (→ ledger).
- `challenges` — `archetype`, `period`, `goal`, `reward_source`, caps.
- `challenge_entries` — `challenge_id`, `user_id`, `progress`, `paid_tx_id`.
- **All value movement** goes through `ledger_post` (never a direct balance
  write) and is posted by an **edge function with the service role** (clients
  can't post — enforced by the ledger's grants).

---

## 10. Phased build (proposed — each money phase gated by review)

- **Phase 0 — Archetypes (no money).** Onboarding pick + `profiles.archetype` +
  Settings toggle + archetype-split badge roadmap. Safe, ships first, proves the
  framing.
- **Phase 1 — Platform-pool challenges.** Archetype challenges paying from a
  capped platform pool. *First money path* → adversarial review. Small, bounded.
- **Phase 2 — Jobs marketplace (platform + brand funded, content bounties).** The
  TikTok-style job feed, escrow, accept/verify/payout. Review every money path.
- **Phase 3 — User marketplace + post-revenue share.** User-funded bounties
  (IAP/card escrow, the policy-heavy part) + post-revenue challenge payouts.
  Highest complexity + policy risk → last, after Phase 2 is proven.

Each money phase: design → build → **adversarial review** → owner sign-off →
(eventual binary build, since no OTA).

---

## 11. Open decisions (I need your calls)

1. **Archetype:** allow **Both** (recommended), or force a single pick?
2. **Launch job types:** content bounties + collabs only (recommended), or
   include engagement-for-pay (risky) from the start?
3. **Who can post jobs at launch:** platform + vetted brands only (recommended,
   curated), or open the user marketplace immediately?
4. **Platform fee:** what cut does Laybell take on job payouts? (Shop uses
   0.30, dropping to 0.15 on Apple SBP approval — reuse that?)
5. **Platform-pool budget:** a cap you're comfortable funding per week/month for
   Phase 1 challenges? (Determines how generous challenges can be.)
6. **Naming:** "Laybell Jobs" for the marketplace — and do challenges live under
   the same roof, or as a separate "Challenges" surface?

---

*Backbone:* `supabase/sql/ledger.sql` · *Payouts:* `lib/payouts.ts` +
`supabase/functions/stripe-connect` · *Badges:* `lib/badges.ts` · *Onboarding:*
`app/onboarding.tsx`. Related money surfaces to stay consistent with:
`shop_iap.sql`, `donations.sql`, `ads-feature`, `premium-gate-system`.
