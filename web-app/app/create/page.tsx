'use client';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { browserSb } from '@/lib/supabaseBrowser';

// Post anything from the web: photo, video or music. Mirrors the mobile
// composer's data contract (app/(tabs)/post.tsx) so a web post is a first-class
// post everywhere.
//  • photo / music → upload to the public `posts` Storage bucket, insert a row.
//  • video → Cloudflare Stream via the existing edge functions (stream-direct-
//    upload mints a one-time URL; stream-status hands back the HLS + poster).
//    The Cloudflare token never touches the client — same as the app.
// Auth-gated: creating is a write-path, so a signed-out visitor is sent to login.

type Kind = 'image' | 'video' | 'audio';

// Per-kind size caps (MB). The video cap matches Cloudflare's 200 MB direct-
// upload POST limit — bigger/longer videos upload best from the app, which
// compresses and stages them.
const MAX = { image: 15, cover: 15, audio: 60, video: 200 } as const;
const mb = (n: number) => n * 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const extOf = (f: File, fallback: string) =>
  (f.name.split('.').pop() || fallback).toLowerCase().replace(/[^a-z0-9]/g, '') || fallback;

function probeImage(f: File): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    const u = URL.createObjectURL(f);
    img.onload = () => { resolve((img.naturalWidth / Math.max(1, img.naturalHeight)).toFixed(4)); URL.revokeObjectURL(u); };
    img.onerror = () => { resolve('1'); URL.revokeObjectURL(u); };
    img.src = u;
  });
}
function probeVideo(f: File): Promise<{ duration: number | null; aspect: string }> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    const u = URL.createObjectURL(f);
    v.onloadedmetadata = () => {
      const d = v.duration;
      const a = v.videoWidth / Math.max(1, v.videoHeight);
      URL.revokeObjectURL(u);
      resolve({ duration: Number.isFinite(d) && d > 0 ? Math.round(d) : null, aspect: (a > 0 ? a : 0.5625).toFixed(4) });
    };
    v.onerror = () => { URL.revokeObjectURL(u); resolve({ duration: null, aspect: '0.5625' }); };
    v.src = u;
  });
}
function probeAudioDuration(f: File): Promise<number | null> {
  return new Promise((resolve) => {
    const a = document.createElement('audio');
    a.preload = 'metadata';
    const u = URL.createObjectURL(f);
    a.onloadedmetadata = () => { const d = a.duration; URL.revokeObjectURL(u); resolve(Number.isFinite(d) && d > 0 ? Math.round(d) : null); };
    a.onerror = () => { URL.revokeObjectURL(u); resolve(null); };
    a.src = u;
  });
}

// POST the file straight to the Cloudflare one-time upload URL, with progress.
function uploadToCloudflare(uploadURL: string, file: File, onProgress: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadURL, true);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Video upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Video upload failed — check your connection.'));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

const KINDS: [Kind, string][] = [['image', 'Photo'], ['video', 'Video'], ['audio', 'Music']];
const PICK_TEXT: Record<Kind, [string, string]> = {
  image: ['Choose a photo', 'JPG, PNG or WebP · up to 15MB'],
  video: ['Choose a video', 'MP4 or MOV · up to 200MB'],
  audio: ['Choose an audio file', 'MP3, WAV or M4A · up to 60MB'],
};

export default function CreatePage() {
  const sb = browserSb();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [uid, setUid] = useState<string | null>(null);

  const [kind, setKind] = useState<Kind>('image');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [isPublic, setIsPublic] = useState(true);

  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [pct, setPct] = useState(0); // video file-upload fraction (0..1)
  const [err, setErr] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const coverRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    sb.auth.getSession().then(({ data }) => {
      if (!data.session) { router.replace('/login?next=/create'); return; }
      setUid(data.session.user.id);
      setChecked(true);
    });
  }, [sb, router]);

  // Photo/video show a live preview; audio shows a filename chip instead.
  useEffect(() => {
    if (!file || kind === 'audio') { setPreviewUrl(null); return; }
    const u = URL.createObjectURL(file); setPreviewUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file, kind]);
  useEffect(() => {
    if (!cover) { setCoverUrl(null); return; }
    const u = URL.createObjectURL(cover); setCoverUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [cover]);

  function switchKind(k: Kind) {
    if (busy || k === kind) return;
    setKind(k); setFile(null); setCover(null); setErr(null);
    if (fileRef.current) fileRef.current.value = '';
    if (coverRef.current) coverRef.current.value = '';
  }

  async function pickMain(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    const okType =
      kind === 'image' ? f.type.startsWith('image/') :
      kind === 'video' ? f.type.startsWith('video/') :
      f.type.startsWith('audio/');
    if (!okType) { setErr(`Please choose a ${kind === 'audio' ? 'music' : kind} file.`); return; }
    if (f.size > mb(MAX[kind])) {
      setErr(`That file is too large (max ${MAX[kind]}MB${kind === 'video' ? ' for web — trim it or post from the app' : ''}).`);
      return;
    }
    setErr(null);
    // Pull the bytes into memory NOW, before the preview (<img>/<audio>) ever reads
    // this File. A File straight from an <input> is disk-backed, and reading it from
    // two places at once — the preview element and the upload — stalls or deadlocks
    // the upload in Chromium. Reading it here, while nothing else holds it, is fast
    // and uncontended; everything downstream then works off the in-memory copy.
    // (Video is skipped: it can be 200MB and streams straight to Cloudflare.)
    if (kind === 'video') { setFile(f); return; }
    try { setFile(new File([await f.arrayBuffer()], f.name, { type: f.type })); }
    catch { setFile(f); }
  }
  async function pickCover(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) { setErr('Cover art must be an image.'); return; }
    if (f.size > mb(MAX.cover)) { setErr(`Cover art is too large (max ${MAX.cover}MB).`); return; }
    setErr(null);
    // In-memory copy up front (see pickMain) so the cover preview and its upload
    // never read the same disk-backed File at once.
    try { setCover(new File([await f.arrayBuffer()], f.name, { type: f.type })); }
    catch { setCover(f); }
  }

  async function uploadToPosts(f: File, ext: string, mime: string): Promise<string> {
    const path = `${uid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    // Upload an in-memory COPY of the bytes, never the original File. A File taken
    // straight from an <input> is disk-backed; reading it as the upload body while
    // the on-screen preview (<img>/<audio>) reads the SAME File deadlocks the upload
    // in Chromium — it hangs forever with no error. A fresh Blob from its bytes has
    // independent backing, so the two concurrent reads never contend.
    const body = new Blob([await f.arrayBuffer()], { type: mime });
    const { error } = await sb.storage.from('posts').upload(path, body, { contentType: mime, upsert: false });
    if (error) throw error;
    return sb.storage.from('posts').getPublicUrl(path).data.publicUrl;
  }

  // Insert, degrading gracefully if an optional column isn't in the deployed
  // schema yet (same safety the app's composer uses) — the post still lands.
  async function insertPost(row: Record<string, any>): Promise<string> {
    let { data, error } = await sb.from('posts').insert(row).select('id').single();
    if (error && /cover_url|thumbnail_url|video_hls_url|duration_seconds|genre|video_uid|video_status/i.test(error.message ?? '')) {
      for (const k of ['cover_url', 'thumbnail_url', 'video_hls_url', 'duration_seconds', 'genre']) delete row[k];
      ({ data, error } = await sb.from('posts').insert(row).select('id').single());
    }
    if (error) throw error;
    return (data as { id: string }).id;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || busy || !uid) return;
    setBusy(true); setErr(null); setPct(0);
    try {
      if (kind === 'image') {
        setPhase('Uploading photo…');
        // Probe BEFORE the upload — never concurrently. Decoding the File in an <img>
        // while the SAME File is being read as the upload's fetch body deadlocks the
        // upload in Chromium (it hangs forever, no error). The probe is a few ms, so
        // sequencing it first is effectively free. Same rule in the audio branch.
        const aspect = await probeImage(file);
        const url = await uploadToPosts(file, extOf(file, 'jpg'), file.type || 'image/jpeg');
        const id = await insertPost({ user_id: uid, type: 'image', media_url: url, caption: caption.trim(), is_public: isPublic, aspect_ratio: aspect });
        router.replace(`/p/${id}`);
        return;
      }

      if (kind === 'audio') {
        setPhase('Uploading music…');
        // Probe BEFORE upload, not concurrently (see the image branch note): a
        // concurrent File read deadlocks the upload fetch in Chromium.
        const duration = await probeAudioDuration(file);
        const mediaUrl = await uploadToPosts(file, extOf(file, 'mp3'), file.type || 'audio/mpeg');
        let cover_url: string | null = null;
        if (cover) { setPhase('Uploading cover art…'); cover_url = await uploadToPosts(cover, extOf(cover, 'jpg'), cover.type || 'image/jpeg'); }
        const row: Record<string, any> = { user_id: uid, type: 'audio', media_url: mediaUrl, caption: caption.trim(), is_public: isPublic };
        if (duration) row.duration_seconds = duration;
        if (cover_url) row.cover_url = cover_url;
        const id = await insertPost(row);
        router.replace(`/p/${id}`);
        return;
      }

      // ── video → Cloudflare Stream ────────────────────────────────────────
      setPhase('Starting upload…');
      const { duration, aspect } = await probeVideo(file);
      const maxDurationSeconds = duration ? Math.min(700, duration + 30) : undefined;
      const { data: mint, error: mintErr } = await sb.functions.invoke('stream-direct-upload', { body: { maxDurationSeconds } });
      const mintData = mint as { uploadURL?: string; uid?: string; error?: string } | null;
      if (mintErr || !mintData?.uploadURL || !mintData?.uid) {
        throw new Error(
          mintData?.error === 'premium_plus_required'
            ? 'Videos longer than ~11 minutes need Premium+ — post this one from the app.'
            : 'Could not start the video upload. Please try again in a moment.',
        );
      }
      const { uploadURL, uid: videoUid } = mintData as { uploadURL: string; uid: string };

      setPhase('Uploading video…');
      await uploadToCloudflare(uploadURL, file, setPct);

      // Cloudflare hands back a playback URL within seconds of the upload — poll
      // for it, then save the post as `processing` (it's playable as soon as the
      // manifest resolves; the poster shows until the first frame decodes).
      setPhase('Processing…'); setPct(1);
      let hls: string | null = null;
      let poster: string | null = null;
      const hlsStart = Date.now();
      while (Date.now() - hlsStart < 90_000) {
        const { data } = await sb.functions.invoke('stream-status', { body: { uid: videoUid } });
        const s = data as { state?: string; hls?: string; poster?: string } | null;
        if (s?.state === 'error') throw new Error('Video processing failed on the server.');
        if (s?.hls) { hls = s.hls; poster = s.poster ?? null; break; }
        await sleep(2500);
      }
      if (!hls) throw new Error('The video is taking longer than expected to process. Please try again shortly.');

      const row: Record<string, any> = {
        user_id: uid, type: 'video', media_url: hls, caption: caption.trim(), is_public: isPublic,
        aspect_ratio: aspect, video_uid: videoUid, video_status: 'processing', video_hls_url: hls,
      };
      if (poster) row.thumbnail_url = poster;
      if (duration) row.duration_seconds = duration;
      const id = await insertPost(row);

      // Flip to `ready` once Cloudflare finishes encoding (short clips: seconds).
      // Bounded so the page never hangs; a longer encode heals server-side.
      setPhase('Finishing up…');
      const readyStart = Date.now();
      while (Date.now() - readyStart < 240_000) {
        const { data } = await sb.functions.invoke('stream-status', { body: { uid: videoUid } });
        const s = data as { ready?: boolean; state?: string } | null;
        if (s?.ready) { await sb.from('posts').update({ video_status: 'ready' }).eq('id', id); break; }
        if (s?.state === 'error') break;
        await sleep(4000);
      }
      router.replace(`/p/${id}`);
    } catch (e: any) {
      setErr(e?.message || 'Could not post. Please try again.');
      setBusy(false); setPhase(null);
    }
  }

  if (!checked) return <main className="create"><div className="feed-empty">Loading…</div></main>;

  const uploadingVideo = kind === 'video' && phase === 'Uploading video…';

  return (
    <main className="create">
      <h1>Create a post</h1>

      <div className="ctype" role="tablist" aria-label="Post type">
        {KINDS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            className={`ctype-tab${kind === k ? ' on' : ''}`}
            onClick={() => switchKind(k)}
            disabled={busy}
          >
            {label}
          </button>
        ))}
      </div>

      <form onSubmit={submit}>
        {/* Main media: preview (photo/video), filename chip (audio), or picker. */}
        {kind !== 'audio' && previewUrl ? (
          <div className="cprev">
            {kind === 'video'
              ? <video src={previewUrl} controls playsInline />
              : <img src={previewUrl} alt="Preview" />}
            {!busy && (
              <button type="button" className="icon-btn rm" onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ''; }} aria-label="Remove">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            )}
          </div>
        ) : kind === 'audio' && file ? (
          <div className="cfile">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M9 18V6l10-2v12" /><circle cx="6" cy="18" r="2.8" fill="currentColor" /><circle cx="16" cy="16" r="2.8" fill="currentColor" /></svg>
            <span className="cfile-name">{file.name}</span>
            {!busy && (
              <button type="button" className="icon-btn" onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ''; }} aria-label="Remove">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            )}
          </div>
        ) : (
          <label className="cpick">
            <input ref={fileRef} type="file" accept={kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*'} hidden onChange={pickMain} />
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              {kind === 'image' ? (
                <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="9" r="1.6" /><path d="m4 18 5-5 4 3 3-3 4 4" /></>
              ) : kind === 'video' ? (
                <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m10 9 5 3-5 3z" fill="currentColor" /></>
              ) : (
                <><path d="M9 18V6l10-2v12" /><circle cx="6" cy="18" r="2.6" fill="currentColor" /><circle cx="16" cy="16" r="2.6" fill="currentColor" /></>
              )}
            </svg>
            <b>{PICK_TEXT[kind][0]}</b><span>{PICK_TEXT[kind][1]}</span>
          </label>
        )}

        {/* Optional cover art for music. */}
        {kind === 'audio' && (
          <label className="ccover">
            <input ref={coverRef} type="file" accept="image/*" hidden onChange={pickCover} disabled={busy} />
            {coverUrl
              ? <img src={coverUrl} alt="Cover art" />
              : <span className="ccover-ph"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="9" r="1.6" /><path d="m4 18 5-5 4 3 3-3 4 4" /></svg></span>}
            <span>{coverUrl ? 'Change cover art' : 'Add cover art (optional)'}</span>
          </label>
        )}

        <textarea className="ccap" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Write a caption…" maxLength={2200} disabled={busy} />

        <label className="ctoggle">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} disabled={busy} />
          <span>{isPublic ? 'Public — anyone can see this' : 'Friends only'}</span>
        </label>

        {busy && phase ? (
          <div className="cprog" role="status" aria-live="polite">
            <div className="cprog-track"><div className={`cprog-bar${uploadingVideo ? '' : ' indet'}`} style={uploadingVideo ? { width: `${Math.round(pct * 100)}%` } : undefined} /></div>
            <span>{phase}{uploadingVideo ? ` ${Math.round(pct * 100)}%` : ''}</span>
          </div>
        ) : null}

        {err ? <div className="authmsg err">{err}</div> : null}

        <button className="btn btn-primary submit" type="submit" disabled={!file || busy}>{busy ? 'Posting…' : 'Share'}</button>
        <p className="cnote">
          {isPublic ? 'Posts publicly to your profile.' : 'Shared with your friends only.'}
          {kind === 'video' ? ' Long or large videos upload best from the app.' : ''}
        </p>
      </form>
    </main>
  );
}
