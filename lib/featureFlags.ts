// ─── Feature flags ───────────────────────────────────────────────────────────
// Simple build-time flags for features that are still being shaped and must stay
// easy to pull. Flip one of these to false and its feature's entry points +
// routes go dark. (No OTA on this project, so a flag change reaches users only in
// a build — fine while a feature is dev-only; a server-side kill switch can be
// added when a feature goes live.)

/**
 * Laybell Jobs — the jobs/tasks + money-pool marketplace (see
 * docs/LAYBELL_JOBS_DESIGN.md). Still in development and intentionally isolated:
 * turning this off hides the Settings entry point and the /jobs route, so the
 * whole feature disappears from the app without touching anything else. The
 * backing tables are additive and have a rollback block in supabase/sql/jobs.sql.
 *
 * PARKED 2026-12-01 — must NOT ship in the next update. Kept OFF so no Jobs UI is
 * reachable in a build. Flip back to true to resume work on it.
 */
export const JOBS_ENABLED = false;
