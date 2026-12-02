# Laybell 1.1.7 — release notes

Supersedes **1.1.6** (submitted to both stores 2026-11-29). Pure JS/TS — **no new native
module, no money code, no new SQL**. Cut from `feature/smooth-profile-tabs` (merge to `dev`
before building).

iOS build **28**, Android **versionCode 25** (nominal — EAS remote auto-increment assigns the
real numbers at build time).

## What's New (store-facing)

- **See who's into it** — when someone you follow likes or reposts a post, their photo now
  appears on it. Tap it to reply right there, or tap the count to see everyone who engaged.
- **Smoother profile** — switching between Posts, Music, Reposts and Videos on a profile now
  glides instead of jumping.
- Performance and stability improvements.

## What's in it (since 1.1.6)

- `feat(social-proof)` — people you follow who liked or reposted a post show as a cycling
  avatar bubble on the feed (bottom-left) and on vertical reels (bottom-right, under the
  3-dots). Swipe to dismiss (persisted), tap for an **inline reply sheet** (quick-reaction
  emoji + a heart that likes the post), and **+N** opens the full likes list with followed
  users pinned to the top. Client-side in `lib/socialProof.ts` — **no SQL, no RLS change**.
  Shared `components/SocialReplySheet.tsx` powers the feed and reels identically.
- `feat(profile)` — **pin-the-header + slide the sub-tab content** on both profiles (reverses
  1.1.6's scroll-with-grid): the Posts/Music/Reposts/Videos tab switch tracks the finger and
  glides.
- `chore(jobs)` — the Laybell Jobs scaffold landed in the repo but is **parked behind
  `JOBS_ENABLED=false`** and **does NOT ship** in this build (schema un-run, UI unreachable).

## Pre-submit gates

- 🧹 app typecheck **0** — verified.
- 💰 money: **no money code in this release** — social-proof is likes + DMs only; Laybell Jobs
  is flag-off and money-free. No money review required.
- 🗄️ schema: **no new SQL** for this release (social-proof is client-side; `jobs.sql` stays
  un-run while Jobs is parked). ⚠️ **CARRYOVER:** `supabase/sql/post_privacy.sql` is STILL not
  in prod (open since 1.1.5 — privacy toggles a no-op) — additive/idempotent/money-free, run it
  (owner auth needed; a prod-DDL safety check blocks the automated run).
- 🚀 deploy-drift: no edge-function changes this release.

## Store submission (owner)

- Merge `feature/smooth-profile-tabs` → `dev`.
- Builds: `eas build -p all --profile production`.
- iOS: `eas submit -p ios --profile production --latest` → App Store Connect → create the
  **1.1.7** version, carry the Midnight set-B screenshots, and **swap in the CORRECTED
  app-preview video** (`marketing/store-preview/laybell-store-preview-ios-886x1920.mp4` — the
  live 1.1.5/1.1.6 preview has letterbox bands + square-corner bleed), paste the What's New
  above, **Submit for Review**. No new IAPs.
- Android: `eas submit -p android --profile production --latest` → **draft** on the production
  track (vc25) → add `<en-US>` What's New → send for review.
- ⚠️ Android **Foreground-service-permissions** declaration is still **overdue** — resolve it
  this cycle.
- After live: bump §0.0 of `docs/LAUNCH_CHECKLIST.md` to 1.1.7.
