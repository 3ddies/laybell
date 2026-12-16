# Post-launch backlog — optional, deliberately deferred

Things that are **not** launch blockers and were consciously pushed past v1.0. Each entry says
why it was safe to defer, so a future reader can tell a real decision from an oversight.

**This file is for OPTIONAL work.** Anything that must happen belongs in
`LAUNCH_CHECKLIST.md` §0.0, not here.

🩺 **Run the weekly health check** before planning any update:
`npx supabase db query --linked -f supabase/sql/_HEALTH_CHECK.sql`
It watches outcomes rather than job status, because every serious problem this project has hit
was silent. It also carries the two dated commitments nothing else will remind anyone of.

📦 **Every update should carry improvements, not only fixes** (owner, 2026-08-24). There is no
OTA, so a release costs a full build and a store review — shipping one that fixes a single bug
wastes the cycle. When a fix opens a file, pull forward whatever else in this list touches the
same file or subsystem, and say plainly what was bundled. **Bundle adjacent work, not risky
work** — `app/reel/[id].tsx:830-836` records what happened last time that line was crossed.

**Ordered by priority, highest first.** Items 1–3 are the case for shipping 1.0.1 promptly;
everything from 5 down can wait for a quiet week.

| # | Item | Why it waits |
|---|---|---|
| 1 | In-app Community Guidelines are stale | free to fix, but knowingly wrong today |
| 2 | Deleted account leaves the app glitchy | this is what moderation looks like |
| 3 | iOS Google sign-in — close the loop | working via a server-side skip that disables replay protection |
| 4 | Android 16 KB memory page sizes | bypassed at submission; device population is growing |
| 5 | Warn before deleting with a positive balance | becomes real the first time a creator earns |
| 6 | `payoutsAvailable()` is dead code | a documented control that does not exist |
| 7 | Reels overlay glitch | cosmetic, and the area has bitten before |
| 8 | Native Google sign-in on Android | the browser flow works |
| 9 | iPad / Apple Watch | untested surface |
| 10 | `LAYBELL` trademark | nice-to-have |
| 12 | Encrypt the session at rest (SecureStore) | companion PKCE fix already shipped in code; this half needs a native module + a device-tested migration |

---

## 1. ✅ FIXED BY THE 1.0.1 BUILD — the in-app Community Guidelines were stale
*Created 2026-08-21 by the Stripe-driven policy change. Needs a rebuild, so it cannot ship
before 1.0.1.*

`app/community-guidelines.tsx` does `import community from '../lib/legal/community.json'` —
**bundled at build time.** Build 4 is approved and staged on both stores, so the shipped app
shows users the OLD text saying *"tasteful and artistic nudity is allowed"*, while
`laybell.app/community` — the version Stripe read and Laybell attested to — says nudity is
prohibited and non-monetizable.

**The risk is a user relying on what the app told them**, posting in good faith, and being
moderated under a stricter rule they never saw. Low volume at launch, and such content would
likely have been moderated anyway under the 13+ rating, but it is a knowingly wrong state.

**The fix is free** — the JSON is already correct in the repo, so 1.0.1 picks it up with no code
change at all. It just needs a build.

*(A remote-fetched legal screen would prevent this class of drift entirely, and is worth
considering while touching this — the web pages already regenerate on push.)*

---

## 2. ✅ DONE IN 1.0.1 — a deleted account now signs out cleanly
*Found 2026-08-21 the hard way — the owner was signed in when their test account was deleted
server-side. Needs a rebuild.*

The Supabase JWT stays valid until it expires, so the client keeps a working session for a user
that no longer exists. Every query returns empty and the UI renders a broken shell rather than
logging the person out.

**This is not an edge case — it is what moderation looks like.** The Community Guidelines say
repeat violators are terminated, and every one of them signed in at the time gets this instead
of a clear "your account has been removed" screen.

**The fix:** treat "authenticated but no profile row" as a signed-out state — on a profile fetch
returning nothing for a live session, sign out and route to login with an explanation.
`app/_layout.tsx` already guards accounts *flagged* for deletion; this is the same idea one step
later, for accounts already gone.

**Workaround meanwhile:** sign out and back in, or reinstall.

---

## 3. iOS Google sign-in — working via a server-side skip; close the loop
*Broken and fixed 2026-08-21. No longer user-facing, so this is hygiene rather than urgency.*

Tapping **Continue with Google** returned `Passed nonce and nonce in id_token should either both
exist or not.` `lib/socialAuth.ts:79` calls `signInWithIdToken({ provider: 'google', token:
idToken })` with **no nonce**, while `@react-native-google-signin` on iOS mints an id_token that
contains one.

✅ **Unblocked by enabling the nonce-check skip on the Supabase Google provider** — server-side,
applied to the already-shipped build, verified working.

**Why it still belongs here.** The skip disables a real protection: the nonce binds a token to
the request that asked for it, which is what stops a captured token being replayed. The
remaining bar is high — a validly signed, unexpired token carrying Laybell's own audience — but
the three steps below let the check be turned back **on**.

**1. Make the fallback actually work (3 lines, and the robust half).** The browser flow
underneath is fine; the native branch never reaches it because it returns the error:

```ts
if (idToken) {
  const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: idToken });
  if (!error) return {};
  // Native path failed (nonce mismatch, provider config, anything) — the web
  // flow below still works, so fall through rather than dead-ending the user.
}
```

✅ **DONE in 1.0.1** — the native branch now falls through to the browser flow on any failure
instead of returning the error.

**2. Handle the nonce properly.** 🚫 **BLOCKED — not achievable on the current library.**
Investigated 2026-08-26: **custom nonce support is a PAID feature** of
`@react-native-google-signin`. The installed free build (v16.1.2) contains **no nonce code at
all** — the only occurrence of the word in the whole package is a README line advertising it
under the paid tier. So the raw-nonce/SHA-256 approach cannot be implemented as written.

Three ways forward, none urgent now that the fallback works:
- **Buy the paid tier** of `@react-native-google-signin`.
- **Drop the native sheet** and use the browser OAuth flow on iOS too — Supabase handles the
  nonce itself there. Costs the native look, removes the whole problem.
- **Leave it.** The remaining exposure is a validly signed, unexpired token carrying Laybell's
  own audience being replayed. A high bar, and the trade Supabase offers for exactly this case.

**3. Turn the skip back OFF** — only possible after 2 above, so it stays on for now. That is a
**decision, not an oversight**: it is recorded here so nobody finds the toggle later and assumes
it was forgotten.

✅ **`socialAuth.ts` Apple path — checked 2026-08-26, no bug there.**
`AppleAuthentication.signInAsync` embeds a nonce only when one is passed in its options, and
none is — so neither side carries one and Supabase is satisfied. Google's SDK mints one unasked,
which is the entire difference. Commented in place, including the warning that adding a nonce to
those options later would break it exactly as Google broke. There is deliberately no fallback on
the Apple branch either: it is native-only on iOS, so there is nothing to fall through to.

### Two lessons worth keeping
- **A native-first path with a working fallback must fail INTO the fallback.** Returning the
  error instead of falling through turned a recoverable hiccup into a launch defect.
- **Try a console toggle before a rebuild.** Twice on 2026-08-21 a server-side setting fixed
  what looked like it needed a new binary — this, and the earlier `redirect_uri` registration.

---

## 3b. ✅ DONE IN 1.0.1 — TEST_FORCE_TIER removed, replaced by STAFF_TIER
*Found 2026-08-21. Blocked server-side the same day; the real fix needs a rebuild.*

`lib/badges.ts:628` still carries a block marked **"TEMP TESTING OVERRIDE — REMOVE BEFORE
RELEASE"**, and it is compiled into build 4:

```ts
const TEST_FORCE_TIER: Record<string, Tier> = {
  observer: 'diamond',
  rachaelhall: 'gold',
};
```

`evaluateBadges()` matches it on **username, not user id**, and short-circuits the normal
recompute — so whoever holds one of those names is handed the tier. The fresh-start reset
deleted both accounts and thereby **freed the names**, turning a testing shortcut into a
claimable privilege: `observer` grants Diamond, and Diamond gates creating communities.

✅ **Blocked server-side** by `supabase/sql/reserved_usernames.sql` — a small reserved-name
table plus a trigger, effective immediately on the shipped build. Proven by exercise:
attempting the rename raises `username_unavailable`.

**The 1.0.1 fix solves two problems at once.** Rename the map to a staff list, drop the test
names, and put `laybell` and `3ddie` in it. That removes the exploit *and* gives the official
accounts their Diamond honestly — today it comes from a badge titled "Log in 90 days in a row",
which is the only permanent diamond the shipped catalog has. See
`supabase/sql/_OWNER_official_accounts.sql`, which includes the revert block.

---

## 3c. ✅ DONE IN 1.0.1 — the badge freeze now preserves tier, not just rows
*Found 2026-08-21. Affects paying subscribers, not just the owner. Needs a rebuild.*

The freeze is sold as: *"while frozen, lapse-driven drops are skipped entirely — held badges
**and the tier/points they carry** survive with no maintenance"* (`lib/badges.ts:685`).

Only the first half is true. `:687` skips lapse-driven **deletes** while frozen, so the rows
stay in `user_badges`. But the point rollup at `:707` counts only
`isPerm(r) || qKeys.has(r.badge_key)` — a frozen row that no longer qualifies **scores zero**.

**So a Premium+ subscriber who stops posting keeps their badge rows and still loses tier**,
which is precisely what the feature promises will not happen. Confirmed in production: two
accounts holding nine badge rows each computed `gold`, because only the two catalogue-permanent
ones counted (8 + 4 = 12, and diamond needs 16).

**The fix:** include frozen rows in `heldKeys`, not just spare them from deletion — i.e. add
`|| frozen` to that filter so the freeze covers scoring as well as retention.

**Fix this in the same change as 3b** — both live in `evaluateBadges()`, and 3b's staff map
also removes the owner's need for the temporary bridge in
`supabase/sql/_OWNER_diamond_bridge_6mo.sql`.

---

## 3d. Hide the `laybellreview` account — but never delete it
*Owner's decision 2026-08-24: do it after Play approves, not before.*

`laybellreview` exists only so Apple and Google reviewers can sign in. It should not be visible
to real users, but it must **never be deleted** — both stores hold its credentials permanently
in their review settings, so removing it means the next submission fails at the login screen
before a reviewer sees anything.

**Hiding is one flag:** `update public.profiles set hidden = true where lower(username) =
'laybellreview';` The restrictive policies in `account_hidden.sql` then remove its posts,
stories and playlists from every surface server-side, and its profile page is blocked.

🚨 **THE TRAP: hidden accounts cannot comment or DM.** `components/Comments.tsx:248` refuses
outright with an alert. The review notes promise reporting on "every post, profile, comment and
message", so a reviewer on a hidden account meets a dead feature and reasonably reads it as
broken.

**Therefore: UNHIDE BEFORE EVERY STORE SUBMISSION.** Not just the next one — every one. This is
the kind of flag that gets set once and silently fails a review eight months later.

⏳ **Timing:** not while a review is in flight. Play was still reviewing on 2026-08-24, which is
exactly why this was deferred rather than done immediately.

---

## G. Audio race family — 3 of 5 fixed in 1.0.1, 2 left deliberately
*Verified against current code 2026-08-26 before anything was touched. The source list was from
2026-07-16 and one of its own entries had already gone stale and cost three reverts, so every
claim was re-checked rather than trusted.*

**All five were real.** Three are fixed:

- ✅ **The player closed itself mid-queue.** `appendFromLoader` returned `false` when a fetch was
  already in flight — indistinguishable from "the loader is dry" — and `advanceOrEnd` read that
  as the end of the queue and called `endQueue()`. A track finishing during a pre-extension
  fetch shut the player while more songs were already arriving, and the late loader then
  appended into a dead queue. Callers now **join** the in-flight promise.
  **This is the one a listener would actually notice.**
- ✅ **A skip during a load reverted itself.** `advanceTo` nulls `pendingStartIndexRef` to mean
  "the user moved on", but `startQueue` carried on and ran its own `TrackPlayer.skip(startIndex)`
  anyway, yanking them back. That skip is now conditional on the latch still being its own. The
  token guards cannot cover this: `advanceTo` deliberately does not bump `playTokenRef`, because
  two of those guards reset the engine queue that `advanceTo` needs to skip within.
- ✅ **No epoch guard in `appendFromLoader`.** It mutated `queueRef` after an await without
  checking the queue was still the same one. Now guarded on `playTokenRef` and re-checked after
  the second await — **and `advanceOrEnd` guards on it too**, so a rebuilt queue is not mistaken
  for a dry loader and does not close a player a fresh `play()` just opened.

**Left alone, deliberately:**
- `advanceTo` swallowing a rejected `skip()` while leaving `isBuffering` true. Real, but the only
  path that reaches it (`next`) awaits the engine add first, so it is narrow.
- The near-end comment-hold pause having no fallback if JS misses the window. The most
  timing-dependent of the five, and the likeliest to be made worse by a fix.

**Still open from the same list, untouched:** the three `PostMusicContext` ambient issues
(same-song host transfer aborting an in-flight `replace()`, stream accrual crediting the wrong
song during handoffs, `ambientPlayingRef` desyncing after provider-internal stops) and the two
reels leftovers (`FeedGateCard` mount-only `onArm`, feed-mode switch keeping the old gate timer).

---

## 4. ✅ FIXED IN 1.0.1 — Android 16 KB memory page sizes
*Flagged by Play at submission 2026-08-21, bypassed with "Proceed anyway". Diagnosed and fixed
2026-08-27 by inspecting the submitted binary — no device required.*

**It was one library out of forty.** The build-4 AAB was downloaded from EAS and every `.so` in
it had its ELF `PT_LOAD` alignment read directly. On both 64-bit ABIs (`arm64-v8a`, `x86_64`)
**39 of 40 libraries were already aligned to 16384**, and exactly one was not:

    *** librtmpdroid.so    align=4096 (4K)

`librtmpdroid.so` came from `video.api:rtmpdroid:1.2.1-packed`, pulled in by
`@api.video/react-native-livestream` — **the phone-RTMP engine that was already switched off**.
`lib/rtmp.ts` had `RTMP_LIVE_ENABLED = false` since it hard-crashed iOS, so the whole library
was dead weight that shipped anyway.

There was no version to upgrade to: `rtmpdroid`'s last release was **January 2024**,
`android-live-stream`'s was October 2024, and we were already on the newest
`@api.video/react-native-livestream` (2.0.2). Upstream is not coming back.

**So the library was removed.** It also took `plugins/withHaishinKitSwiftFix.js` with it — the
plugin that forced `-Onone` on the HaishinKit pod because the *Swift 6.2 optimizer itself*
crashed compiling it. `app/live/go-live.tsx` needed **no code changes**: every call site already
handled the disabled case. External-encoder RTMP (OBS, `mode === 'rtmp'`) never touched this
engine and is unaffected.

⚠️ **Unverified until a build runs.** The reasoning is tight — one `.so`, from one Gradle
dependency, in one npm package, now gone — but the alignment claim is only *proven* by
re-running the ELF check on the next AAB. **Do that before submitting.** The script is
`elfalign.mjs`; point it at `base/lib/arm64-v8a` from the unzipped bundle.

*(A deobfuscation-file warning was also raised and ignored — it only affects crash-report
readability. Worth attaching in a future build for better triage.)*

*(A deobfuscation-file warning was also raised and ignored — it only affects crash-report
readability. Worth attaching in a future build for better triage.)*

---

## 5. ✅ DONE IN 1.0.1 — warn before deleting an account with a positive balance
*Deferred 2026-08-21 by the owner. Product change, needs a rebuild.*

A user who deletes with unspent credits or unwithdrawn earnings leaves that money in an
**unclaimable anonymised ledger account**. Nothing is lost by the ledger — the entries survive
and it still balances — but the person cannot reach it afterwards.

That is correct accounting rather than a bug: deleting the entries would unbalance the ledger,
which `fix_ledger_blocks_deletion.sql` deliberately refuses to do. The gap is that the app says
nothing about it.

**The fix:** before the delete confirmation, read the balance and refuse or warn while
`available_cents > 0`. The deletion sheet already has a two-step confirm, so this is one more
branch on an existing screen.

**Safe to defer because** nobody has real earnings pre-launch and the money is stranded rather
than destroyed — but it becomes real the first time a creator with a balance deletes.

---

## 6. ✅ DONE IN 1.0.1 — payoutsAvailable() deleted; the real gate was already there
*Found 2026-08-21 while auditing Phase 2. Needs a rebuild.*

`lib/wallet.ts:126` defines `payoutsAvailable()`, and `LAUNCH_CHECKLIST.md` calls it "the kill
switch for the payout RAIL" in four separate places. **Nothing calls it.** The Transfer button at
`app/wallet.tsx:206` is gated on `total <= 0` and nothing else, so the rail is always on and the
switch controls nothing.

Survivable at launch only because Stripe going live is server-side and earnings sit on a 14-day
hold. But **a documented safety control that does not exist is worse than no control, because it
gets trusted.** Either gate the Transfer button on it, or delete the function and its four
references so nobody plans around a switch that was never wired.

---

## 7. The reels overlay glitch (landscape pager)
*Deferred 2026-08-13 by the owner. Cosmetic, needs a rebuild.*

Mid-swipe in the landscape reels pager, the outgoing post's caption and song card linger over
the incoming video for a few frames, with the video's left edge briefly unfilled. Diagnosed at
46.9s of the Android recording.

**Cause:** `app/reel/[id].tsx:822` layers one overlay bar *on top of* the pager rather than
inside its items — deliberately, so bottom touches cannot reach the FlatList — and its identity
updates on settle (`:1053`). Same JS on iOS; a slower device just holds the window open longer,
which is the whole of "Android is worse than iOS".

🚫 **Read `:830-836` before touching this.** A previous change in this exact area froze the pager
mid-scroll between two posts, and that was itself the reported glitch.

**The fix, if ever wanted:** fade the overlay's contents while `overlayDraggingRef.current` is
true. Additive; touches neither the pager nor the video pipeline.

---

## 8. Native Google sign-in on Android — CUT FROM 1.0.1, and the stated fix is wrong
*Deferred 2026-08-13. Re-examined 2026-08-27; the premise did not survive.*

`android.googleServicesFile` is unset, so the build has no `default_web_client_id` and native
Google sign-in falls through to the browser. **The browser flow works and is verified**, so this
is polish, not function.

🛑 **"Just set `android.googleServicesFile`" is not a real fix.** Reading the library's own
config plugin (`node_modules/@react-native-google-signin/google-signin/plugin/build/withGoogleSignIn.js`)
shows it has two mutually exclusive modes:

- **With options** — what `app.json` uses today, `{ iosUrlScheme }` — runs
  `withGoogleSignInWithoutFirebase`, which applies **iOS changes only**. It does nothing on
  Android, and no `android.googleServicesFile` value will make it.
- **Without options** — the bare plugin string — runs the Firebase path, applying
  `AndroidConfig.GoogleServices.*` **and** `IOSConfig.Google.withGoogleServicesFile`.

So getting the Android half means switching the whole integration to Firebase mode, which needs
a `google-services.json` **and** a `GoogleService-Info.plist`, and drops the explicit
`iosUrlScheme` in favour of one derived from the plist. **That reworks the iOS sign-in path that
is currently live and working in production** — to gain a faster sign-in on Android that we
cannot test this cycle (no Android device, and an emulator cannot exercise a Play-signed SHA-1
flow anyway).

Bad trade. **Cut from 1.0.1.** The `1a3e1e3` fall-through fix already made the browser fallback
reliable, which is what Android users get and what they have always got.

*Worth checking before anyone tries again:* the non-Firebase Android flow does not actually need
`google-services.json` at all — it needs `webClientId` (already passed in `configure()`) plus an
Android OAuth client whose SHA-1 matches Play app signing. **That is console work, not code**,
and it may be all that was ever missing.

⚠️ **The Android OAuth client will be gone by then — expect to recreate it.** Google flagged
`Android client 1` (`…qjpa…`, created 2026-08-09) as inactive on 2026-08-26 and gives 30 days
before deleting it. That is correct and harmless: nothing references it. `socialAuth.ts` uses
only the **web** client (`…k3lr…`, the ID-token audience) and the **iOS** client (`…qmqp…`), and
Android's browser fallback uses the web one — so the Android client has never been called, which
is precisely why it lapsed.

Recreating it is a two-minute job: APIs & Services → Credentials → Create OAuth client ID →
Android, package `com.laybell.app`, with the **Play app-signing SHA-1** (`07:4F:FE:52…`, already
confirmed matching on 2026-08-13). There is also a 30-day restore window after deletion.

*Unaffected by any of this: the `firebase-adminsdk` and `revenuecat-play` service accounts, and
the Firebase browser API key. They are not OAuth clients — `revenuecat-play` in particular is
load-bearing for Play billing and is fine.*

---

## 9. iPad and Apple Watch
Screenshots exist for iPad in App Store Connect but the app was never tested there. Either test
it or drop iPad from the supported device families in a future version.

---

## 10. Trademark — `LAYBELL` wordmark
Filing spec is ready in `LAUNCH_CHECKLIST.md` (Class 9, Intent to Use, ~$350). Preliminary
clearance looked clear. Nice-to-have; the ™ is already shown in-app.

---

## 11. Explore previews — more motion, without a bill that grows with users

**Owner, 2026-09-14:** liked 1.0.2's video previews better than the moving stills, but not at a
cost that multiplies as users grow. 1.0.3 ships with the stills; the options are parked here.

**Why video previews cost money at all:** Cloudflare Stream bills every second of video it
delivers — including what the player downloads ahead of what is on screen — rounded up to
4-second chunks. Thumbnail images are not billed, which is why the stills cost $0.

**Considered and dropped for 1.0.3 — 5–10 seconds of real video, then back to stills** (fresh
each time a tile comes into view and each time you land on Explore): roughly 10 billed seconds
per preview. At ~30 previews a day per active user, that is about $0.15 per user per month:

| Active users | Monthly cost (estimate) |
|---|---|
| 1,000 | ~$150 |
| 10,000 | ~$1,500 |
| 100,000 | ~$15,000 |

Heavy Explore users could double these.

**Options for a future update:**
1. **Livelier stills — $0 at any scale.** Six to eight frames instead of four, on a quicker
   rhythm, so a tile reads closer to video. Frames are Cloudflare thumbnails (unbilled, ~60 KB
   each at tile size). Only `components/PreviewStills.tsx` and `lib/previewFrames.ts` change
   (tests: `scripts/tests/test-previewframes.mjs`). Watch users' data use, and the first load of
   a frame Cloudflare hasn't generated yet (~1–2 s).
2. **Cached 5-second clips — real video, cost grows slowly.** Each post gets a 5-second
   Cloudflare clip with its MP4 download enabled. A phone downloads it once and replays it from
   its own cache (expo-video `useCaching`), so replays, scroll-backs and return visits are free;
   only a preview someone has never seen costs anything (~5 s, about $1 per 12,000 first views).
   Needs server work: a clip for every new post plus a backfill of existing ones, deleting the
   clip with its post, and teaching `stream-sweep`/`stream-reap` that clips are not orphans.
   More in `docs/RELEASE_NOTES_1.0.3.md` ("Not built — near-free real video loops").

Whichever is picked, keep 1.0.3's rules: nothing plays behind a covered screen or while the
phone sits idle, and a preview player that finishes must unload its video, not just pause —
a paused player can keep downloading, and that download is billed.

---

## 12. Encrypt the session at rest — move it from AsyncStorage to SecureStore
*From the 2026-12-15 account-security audit (owner asked to verify there was no way for others
to reach accounts). The audit came back clean on the dangerous things — no service-role key in
the bundle, no token/password logging, no tokens in URLs, REST calls use a Bearer header over
HTTPS — and the one real remote vector was closed in code (see below). This is the remaining
defence-in-depth item.*

✅ **COMPANION FIX ALREADY DONE IN CODE (ships in the next build):** `lib/supabase.ts` now sets
`flowType: 'pkce'`. The OAuth + email (confirm/recovery) callbacks come back over the custom
scheme `laybell://auth-callback`, which another installed app — Android especially — can
register and intercept; under the old implicit flow that callback carried `access_token` +
`refresh_token` in the URL, so an interceptor got a full session. PKCE sends a one-time `?code=`
whose verifier never leaves this install, so an intercepted code is useless. `handleAuthLink`
and `signInWithGoogleWeb` already call `exchangeCodeForSession`, so no other code changed. It
only affects builds made from here on (the flow shape is chosen by the client that *requests*
the link), so shipped 1.1.x builds keep working. One behaviour change: a reset/confirm link must
be opened on the **same device** it was requested from.

**This item (still open): the refresh token sits in plaintext `AsyncStorage`.** It is a bearer
credential — whoever reads it controls the account until it is revoked. On a normal phone the OS
sandbox protects it; the real exposure is **rooted/jailbroken devices, malware with filesystem
access, and device backups**. The fix is the iOS Keychain / Android Keystore via
`expo-secure-store`.

**Why it is NOT rushed in now (a decision, not an oversight):**
- `expo-secure-store` is a **native module** → owner yes + a rebuild (no OTA). Metro cannot
  bundle an optional-but-missing native `require`, so there is no safe "wire it un-installed"
  half-step — it is installed-and-wired or not at all.
- SecureStore caps a value at ~2 KB and a Supabase session is bigger → needs a **chunking**
  adapter.
- The migration from the existing AsyncStorage session **must be device-tested on both
  platforms** or it force-logs-out every user on the update — and with no OTA that mistake is
  frozen into a build. Not a thing to ship untested while attention is elsewhere.

**Recipe when a build is being prepped (bundle it with a build that already touches auth):**
1. `npx expo install expo-secure-store`.
2. New `lib/secureSessionStorage.ts` — a `{ getItem, setItem, removeItem }` adapter that:
   - splits a value over ~2 000 bytes across numbered keys (`<key>.0`, `<key>.1`, …) plus a tiny
     count record, and reassembles on read;
   - **migrates on read:** if SecureStore has nothing for a key but `AsyncStorage` does, read it
     from AsyncStorage, write it into SecureStore, delete the AsyncStorage copy, and return it —
     so existing users are NOT logged out;
   - removes every chunk on `removeItem` (so sign-out leaves nothing behind).
3. In `lib/supabase.ts` set `storage: secureSessionStorage` (keep the AsyncStorage import for the
   migration read).
4. **Device-test on iOS AND Android:** fresh login survives a restart; an **existing** user
   upgrading from an AsyncStorage build stays logged in; reset/confirm links still work;
   sign-out clears all chunks.
