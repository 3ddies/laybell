import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { getDeviceId } from './deviceId';

// Credits a video VIEW the moment the clip is on screen and actually playing — any
// amount of watch time counts (an autoplay impression that moved even one frame
// forward). This mirrors how short-form platforms count a view: it's shown + it
// played, not "watched N seconds".
//
// Dedupe + fairness (the server, record_view, is the authority — see
// supabase/sql/views_impression.sql — this client layer just avoids spamming the RPC):
//   * One view per PLAY SESSION. A session is a stretch of forward playback; it ends
//     when playback goes idle (scrolled away / paused) for more than SESSION_GAP_MS.
//     So one continuous (or looping) watch counts ONCE; coming back later re-counts.
//   * At most 2 views per post per rolling HOUR (refreshes each hour).
//   * A daily backstop so a left-open loop can't mint views (server age-gates the real
//     daily cap to 4 for brand-new accounts / 8 otherwise; the client caps at the high
//     value and lets the server reject the rest).
// A module singleton so a post's counting combines across every video surface (feed,
// reel, post detail) and persists for a rolling 24h window. Call trackVideoProgress()
// from a Video's onPlaybackStatusUpdate.

const KEY = 'view_impressions_v1';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SESSION_GAP_MS = 4000;      // no forward tick for >4s ⇒ the next one is a new play
const HOURLY_CAP = 2;             // 2 counted views per post per rolling hour
const DAILY_CAP = 8;             // client backstop; server enforces the real (age-gated) cap

type Entry = { hourStart: number; hourCount: number; dayStart: number; dayCount: number };
const state: Record<string, Entry> = {};
const lastTick: Record<string, number> = {};  // epoch ms of the last forward-playback tick
const lastPos: Record<string, number> = {};   // last reported position, for forward deltas

let uid: string | null = null;
let deviceId: string | null = null;
let initStarted = false;

async function init() {
  if (initStarted) return;
  initStarted = true;
  try {
    deviceId = await getDeviceId();
    const { data: { user } } = await supabase.auth.getUser();
    uid = user?.id ?? null;
    if (!uid) return;
    const raw = await AsyncStorage.getItem(`${KEY}_${uid}`);
    if (!raw) return;
    const map = JSON.parse(raw) as Record<string, Entry>;
    const now = Date.now();
    for (const [pid, e] of Object.entries(map)) {
      if (e && now - e.dayStart < WINDOW_MS) state[pid] = e;
    }
  } catch {}
}

function save() {
  if (!uid) return;
  try {
    const now = Date.now();
    const out: Record<string, Entry> = {};
    for (const pid of Object.keys(state)) {
      const e = state[pid];
      if (e && now - e.dayStart < WINDOW_MS) out[pid] = e;
    }
    AsyncStorage.setItem(`${KEY}_${uid}`, JSON.stringify(out)).catch(() => {});
  } catch {}
}

function recordView(postId: string) {
  supabase.rpc('record_view', { p_post_id: postId, p_device_id: deviceId }).then(undefined, () => {});
}

// Feed a video's playback status. Counts a view on the first forward-playing tick of
// each play session, capped per hour and per day. positionMs drives forward-motion
// detection; durationMs is accepted for call-site compatibility and not required.
export function trackVideoProgress(postId: string, positionMs: number, _durationMs?: number) {
  if (!postId) return;
  if (!initStarted) init();

  // Only react to genuine forward playback — ignore pauses (0), rewinds/seeks and the
  // backward jump on loop (<0), and large jumps (seeks).
  const delta = positionMs - (lastPos[postId] ?? positionMs);
  lastPos[postId] = positionMs;
  if (!(delta > 0 && delta < 1500)) return;

  const now = Date.now();
  const newSession = lastTick[postId] == null || now - lastTick[postId] > SESSION_GAP_MS;
  lastTick[postId] = now;
  if (!newSession) return;   // still the same continuous watch → already counted

  let e = state[postId];
  if (!e) { e = { hourStart: now, hourCount: 0, dayStart: now, dayCount: 0 }; state[postId] = e; }
  if (now - e.hourStart >= HOUR_MS) { e.hourStart = now; e.hourCount = 0; }
  if (now - e.dayStart >= WINDOW_MS) { e.dayStart = now; e.dayCount = 0; }

  if (e.hourCount >= HOURLY_CAP || e.dayCount >= DAILY_CAP) return;
  e.hourCount += 1;
  e.dayCount += 1;
  recordView(postId);
  save();
}
