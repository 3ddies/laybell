# Laybell 1.1.6 — release notes

Supersedes **1.1.5** (live on both stores). Pure JS/TS — **no new native module**. The
separate web app (`web-app/`) shipped the guest + cart Stripe checkout, web TV pre-roll,
SEO/OG, and the `shop.laybell.app` custom domain on its own Vercel deploy; **this mobile
binary carries the app-facing changes below.**

iOS build **27**, Android **versionCode 24** (EAS remote auto-increment).

## What's New (store-facing)

- **Forgot your password?** Reset it right from the login screen.
- **Clearer shop sales** — sellers now see guest (no-account) beat buyers labelled as "Guest."
- **Smoother profile** — the profile header scrolls naturally with your grid.
- Performance and stability improvements.

## What's in it (since 1.1.5)

- `feat(auth)` — "Forgot password?" on the login screen (reset email + login recovery).
- `feat(shop)` — guest beat buyers shown as **"Guest"** to the seller.
- `fix(profile)` — profile header scrolls with the grid natively (row-0 pattern, no overlay bridge).
- `feat(badges)` — App Sharing pinned to the top of the badges list.
- `fix(beats-iap)` — validate the RevenueCat intent-tag UUID shape in the webhook (money-review LOW #5).
- **Web only (not in this binary):** guest + cart Stripe checkout (clawback + chargeback),
  Laybell TV web pre-roll, site redesign + SEO/OG/JSON-LD, `shop.laybell.app`, web Google sign-in fix.

## Pre-submit gates (this session)

- 🧹 app typecheck **0** — verified.
- 💰 money: beats-IAP deferred fixes + webhook UUID-shape validation, money-reviewed — **no open mint/integrity findings**.
- 🚀 deploy-drift: `supabase functions list` vs repo — **clean** (revenuecat-webhook v35 carries the LOW #5 fix).
- 🗄️ **schema drift FOUND:** `post_privacy.sql` is **NOT** in prod (0/6 posts cols, 0/3 profile cols,
  0/3 fns, 0/3 triggers). The 1.1.5 notes wrongly assumed it was live. The privacy feature
  (hide like/save counts, disable comments) has been a **silent no-op in live 1.1.5 for ~2 weeks**,
  and comments-off is **not enforced server-side**. `supabase/sql/post_privacy.sql` is additive,
  idempotent, money-free, behaviour-preserving → **run it** (owner authorisation needed; a prod
  DDL safety check blocked the automated run).

## Store submission (this session)

- Builds: `eas build -p all --profile production` — **done** (iOS 27 / Android vc24).
- iOS: `eas submit -p ios --profile production --latest` → App Store Connect. Then create the
  **1.1.6** version, keep the staged **set-B** screenshots + app-preview video (verified present),
  paste the What's New above, **Submit for Review**. No new IAPs in this build.
- Android: `eas submit -p android --profile production --latest` → **draft** on the production
  track (vc24). Then add `<en-US>` What's New + send for review (production track was clean —
  only 1.1.5/vc23 completed, nothing pending).
- ✅ **Trader status declaration SUBMITTED** this session (app-level trader = Yes, ToS
  `laybell.app/terms.html`). ⚠️ The **Foreground-service-permissions** declaration is still overdue.
- After live: bump §0.0 of `docs/LAUNCH_CHECKLIST.md` to 1.1.6.
