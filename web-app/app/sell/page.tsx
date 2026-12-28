'use client';
// ─────────────────────────────────────────────────────────────────────────────
// "List your beats" — authenticated web upload that creates a real shop_listings
// row straight from the site (mirrors the mobile app's listing creation).
//
// ⚠️ MONEY SURFACE — PENDING MONEY-REVIEW BEFORE DEPLOY. This page lets a signed-in
// user CREATE sellable inventory. It never moves money itself (the sale, fee split,
// delivery and payouts all run through the existing app/web Stripe + order triggers),
// but it is a write path into the shop, so it must be money-reviewed before it ships.
// The web app auto-deploys on `dev` push — keep this on a feature branch until reviewed.
//
// Security model it relies on (all already enforced server-side):
//  • RLS "Sellers create listings": insert requires auth.uid() = user_id AND the user
//    has a public.shops row. Opening a shop requires profiles.age >= 18.
//  • Storage: public cover/preview go to the `shop` bucket, the private deliverable to
//    `shop-files`; both insert policies require the first path segment = auth.uid().
//  • Path convention <uid>/<listing_id>/<file> — the delivery policy keys off the
//    listing id being the 2nd segment, so we generate the id up front.
//  • $10,000 price cap, title ≤120, description ≤2000 are DB check constraints too.
// ─────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { browserSb } from '@/lib/supabaseBrowser';

const CATEGORIES = [
  ['beat', 'Beat'], ['song', 'Song'], ['sample_pack', 'Sample pack'],
  ['preset', 'Preset'], ['service', 'Service'], ['other', 'Digital good'],
] as const;

const MAX_PRICE = 10000; // dollars — mirrors the $10,000 DB cap (1,000,000 cents)
const COVER_MAX = 15 * 1024 * 1024;   // 15MB image
const PREVIEW_MAX = 30 * 1024 * 1024; // 30MB audio preview
const BEAT_MAX = 100 * 1024 * 1024;   // 100MB deliverable

// cents from a dollar string, or null if it isn't a valid non-negative amount
function toCents(s: string): number | null {
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
const extOf = (f: File, fallback: string) =>
  (f.name.split('.').pop() || fallback).toLowerCase().replace(/[^a-z0-9]/g, '') || fallback;

export default function SellPage() {
  const sb = browserSb();
  const router = useRouter();

  const [checked, setChecked] = useState(false);
  const [uid, setUid] = useState<string | null>(null);
  const [hasShop, setHasShop] = useState(false);

  // listing fields
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('beat');
  const [genre, setGenre] = useState('');
  const [description, setDescription] = useState('');

  // deal types
  const [sell, setSell] = useState(true);
  const [sellPrice, setSellPrice] = useState('');
  const [lease, setLease] = useState(false);
  const [leasePrice, setLeasePrice] = useState('');
  const [free, setFree] = useState(false);
  const [freeRequiresFollow, setFreeRequiresFollow] = useState(false);

  // files
  const [cover, setCover] = useState<File | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<File | null>(null);
  const [beat, setBeat] = useState<File | null>(null);

  // shop onboarding (only when the user has no shop yet)
  const [shopName, setShopName] = useState('');
  const [agree, setAgree] = useState(false);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const coverInput = useRef<HTMLInputElement | null>(null);

  // auth-gate + shop lookup (mirrors app/create/page.tsx)
  useEffect(() => {
    let alive = true;
    (async () => {
      const { data } = await sb.auth.getSession();
      if (!alive) return;
      if (!data.session) { router.replace('/login?next=/sell'); return; }
      const id = data.session.user.id;
      setUid(id);
      const { data: shop } = await sb.from('shops').select('user_id').eq('user_id', id).maybeSingle();
      if (!alive) return;
      setHasShop(!!shop);
      setChecked(true);
    })();
    return () => { alive = false; };
  }, [sb, router]);

  useEffect(() => {
    if (!cover) { setCoverUrl(null); return; }
    const u = URL.createObjectURL(cover);
    setCoverUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [cover]);

  async function pickCover(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    if (!f.type.startsWith('image/')) return setErr('Cover must be an image (JPG, PNG or WebP).');
    if (f.size > COVER_MAX) return setErr('Cover image is too large (max 15MB).');
    setErr(null);
    // Copy the bytes into memory NOW, before the <img> preview reads this File. A disk-backed
    // File read by both the preview and the upload at once deadlocks the upload in Chromium.
    try { setCover(new File([await f.arrayBuffer()], f.name, { type: f.type })); }
    catch { setCover(f); }
  }
  function pickPreview(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    if (!f.type.startsWith('audio/')) return setErr('Preview must be an audio file.');
    if (f.size > PREVIEW_MAX) return setErr('Preview is too large (max 30MB).');
    setErr(null); setPreview(f);
  }
  function pickBeat(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) return;
    // deliverable may be audio or a zip (sample pack / stems)
    const ok = f.type.startsWith('audio/') || /zip|octet-stream/.test(f.type) || /\.(wav|mp3|aiff?|zip|flac|m4a)$/i.test(f.name);
    if (!ok) return setErr('Beat file should be audio (WAV/MP3/FLAC) or a ZIP.');
    if (f.size > BEAT_MAX) return setErr('Beat file is too large (max 100MB).');
    setErr(null); setBeat(f);
  }

  function validate(): string | null {
    if (!title.trim()) return 'Give your listing a title.';
    if (!cover) return 'Add a cover image.';
    if (!beat) return 'Add the beat file buyers will receive.';
    if (!sell && !lease && !free) return 'Turn on at least one way to get it: Sell, Lease or Free.';
    if (sell) {
      const c = toCents(sellPrice);
      if (c === null || c <= 0) return 'Enter a valid Sell price.';
      if (c > MAX_PRICE * 100) return `Sell price can’t exceed $${MAX_PRICE.toLocaleString()}.`;
    }
    if (lease) {
      const c = toCents(leasePrice);
      if (c === null || c <= 0) return 'Enter a valid Lease price.';
      if (c > MAX_PRICE * 100) return `Lease price can’t exceed $${MAX_PRICE.toLocaleString()}.`;
    }
    if (!hasShop && !agree) return 'Please confirm you’re 18+ and accept the seller terms.';
    if (!hasShop && !shopName.trim()) return 'Name your shop.';
    return null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const v = validate();
    if (v) { setErr(v); return; }
    setBusy(true); setErr(null);
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) { router.replace('/login?next=/sell'); return; }
      const id = session.user.id;

      // 1) Ensure the seller has a shop (RLS requires age >= 18 to open one).
      if (!hasShop) {
        const { error: shopErr } = await sb.from('shops').insert({
          user_id: id, name: shopName.trim(), is_open: true, accepted_terms_at: new Date().toISOString(),
        });
        if (shopErr) {
          throw new Error(
            /row-level security|policy/i.test(shopErr.message)
              ? 'To sell, you must be 18 or older. Set your date of birth in the Laybell app, then try again.'
              : shopErr.message
          );
        }
        setHasShop(true);
      }

      // 2) Generate the listing id up front so file paths match the delivery policy.
      const listingId = crypto.randomUUID();

      // 3) Upload public cover + preview to the `shop` bucket.
      const coverPath = `${id}/${listingId}/cover.${extOf(cover!, 'jpg')}`;
      // Upload an in-memory copy, never the original File the preview <img> is still displaying.
      const coverBody = new Blob([await cover!.arrayBuffer()], { type: cover!.type });
      const cu = await sb.storage.from('shop').upload(coverPath, coverBody, { contentType: cover!.type, upsert: false });
      if (cu.error) throw cu.error;
      const cover_url = sb.storage.from('shop').getPublicUrl(coverPath).data.publicUrl;

      let preview_url: string | null = null;
      if (preview) {
        const previewPath = `${id}/${listingId}/preview.${extOf(preview, 'mp3')}`;
        const pu = await sb.storage.from('shop').upload(previewPath, preview, { contentType: preview.type, upsert: false });
        if (pu.error) throw pu.error;
        preview_url = sb.storage.from('shop').getPublicUrl(previewPath).data.publicUrl;
      }

      // 4) Upload the private deliverable to `shop-files` (store the PATH, never a URL).
      const safeName = beat!.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80) || `beat.${extOf(beat!, 'wav')}`;
      const file_path = `${id}/${listingId}/${safeName}`;
      const bu = await sb.storage.from('shop-files').upload(file_path, beat!, { contentType: beat!.type || 'application/octet-stream', upsert: false });
      if (bu.error) throw bu.error;

      // 5) Mirror the legacy single-axis columns to the primary paid deal (sell > lease > free),
      //    so old clients still read a sensible price/license.
      const sellCents = sell ? (toCents(sellPrice) ?? 0) : 0;
      const leaseCents = lease ? (toCents(leasePrice) ?? 0) : 0;
      let license: 'exclusive' | 'nonexclusive' | 'free' = 'free';
      let price_cents = 0;
      if (sell) { license = 'exclusive'; price_cents = sellCents; }
      else if (lease) { license = 'nonexclusive'; price_cents = leaseCents; }

      // 6) Insert the listing.
      const { error: insErr } = await sb.from('shop_listings').insert({
        id: listingId,
        user_id: id,
        title: title.trim(),
        description: description.trim() || null,
        category,
        genre: genre.trim() || null,
        currency: 'USD',
        license,
        price_cents,
        sell_enabled: sell, sell_price_cents: sellCents,
        lease_enabled: lease, lease_price_cents: leaseCents,
        free_enabled: free, free_requires_follow: free ? freeRequiresFollow : false,
        cover_url, preview_url, file_path,
        status: 'active',
      });
      if (insErr) throw insErr;

      router.replace(`/listing/${listingId}`);
    } catch (e: any) {
      setErr(e?.message || 'Could not publish your listing. Please try again.');
      setBusy(false);
    }
  }

  if (!checked) return <main className="create"><div className="feed-empty">Loading…</div></main>;

  const row: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 16, textAlign: 'left' };
  const label: React.CSSProperties = { fontWeight: 700, fontSize: 14 };
  const input: React.CSSProperties = { padding: '11px 13px', borderRadius: 10, border: '1px solid var(--line, #2a2a2a)', background: 'var(--surface, #141414)', color: 'inherit', fontSize: 15 };

  return (
    <main className="create">
      <h1>List your beats</h1>
      <p className="cnote" style={{ marginTop: -4 }}>Upload once. Buyers get the files the second they purchase.</p>
      <form onSubmit={submit}>
        {/* Cover */}
        {coverUrl ? (
          <div className="cprev">
            <img src={coverUrl} alt="Cover preview" />
            <button type="button" className="icon-btn rm" onClick={() => { setCover(null); if (coverInput.current) coverInput.current.value = ''; }} aria-label="Remove cover">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </div>
        ) : (
          <label className="cpick">
            <input ref={coverInput} type="file" accept="image/*" hidden onChange={pickCover} />
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="9" r="1.6" /><path d="m4 18 5-5 4 3 3-3 4 4" /></svg>
            <b>Add cover art</b><span>JPG, PNG or WebP · up to 15MB</span>
          </label>
        )}

        <div style={row}>
          <span style={label}>Title</span>
          <input style={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Midnight Drive — dark trap" maxLength={120} />
        </div>

        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ ...row, flex: 1 }}>
            <span style={label}>Type</span>
            <select style={input} value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div style={{ ...row, flex: 1 }}>
            <span style={label}>Genre <span style={{ fontWeight: 400, opacity: .6 }}>(optional)</span></span>
            <input style={input} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="Trap, R&B, Drill…" maxLength={40} />
          </div>
        </div>

        <div style={row}>
          <span style={label}>Description <span style={{ fontWeight: 400, opacity: .6 }}>(optional)</span></span>
          <textarea style={{ ...input, minHeight: 80, resize: 'vertical' }} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="BPM, key, mood, usage notes…" maxLength={2000} />
        </div>

        {/* Deal types */}
        <div style={{ ...row, gap: 10 }}>
          <span style={label}>How can people get it?</span>

          <DealToggle on={sell} setOn={setSell} name="Sell" sub="Exclusive — full rights, one buyer">
            {sell && <PriceInput value={sellPrice} onChange={setSellPrice} input={input} />}
          </DealToggle>

          <DealToggle on={lease} setOn={setLease} name="Lease" sub="Non-exclusive — resell to many">
            {lease && <PriceInput value={leasePrice} onChange={setLeasePrice} input={input} />}
          </DealToggle>

          <DealToggle on={free} setOn={setFree} name="Free" sub="Give it away to grow your fanbase">
            {free && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, marginTop: 6 }}>
                  <input type="checkbox" checked={freeRequiresFollow} onChange={(e) => setFreeRequiresFollow(e.target.checked)} />
                  Require a follow before the free download unlocks
                </label>
                {(sell || lease) && !freeRequiresFollow && (
                  <p style={{ fontSize: 13, color: 'var(--accent,#F26522)', marginTop: 8, lineHeight: 1.4 }}>
                    Heads up: with Free on and no follow required, anyone can download this for $0 — even while it’s for sale. Require a follow, or turn Free off, to protect your paid version.
                  </p>
                )}
              </>
            )}
          </DealToggle>
        </div>

        {/* Preview (optional) + beat file (required) */}
        <div style={row}>
          <span style={label}>Preview clip <span style={{ fontWeight: 400, opacity: .6 }}>(optional, recommended)</span></span>
          <input style={input} type="file" accept="audio/*" onChange={pickPreview} />
          {preview && <span style={{ fontSize: 13, opacity: .7 }}>🎧 {preview.name}</span>}
        </div>

        <div style={row}>
          <span style={label}>Beat file buyers receive</span>
          <input style={input} type="file" accept="audio/*,.wav,.mp3,.flac,.aiff,.m4a,.zip" onChange={pickBeat} />
          {beat && <span style={{ fontSize: 13, opacity: .7 }}>📦 {beat.name} — stays private until someone buys</span>}
        </div>

        {/* Shop onboarding (only if the user has no shop yet) */}
        {!hasShop && (
          <div style={{ ...row, gap: 10, padding: 14, border: '1px solid var(--line,#2a2a2a)', borderRadius: 12 }}>
            <span style={label}>First listing — open your shop</span>
            <input style={input} value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder="Shop name (e.g. your producer name)" maxLength={60} />
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13.5, lineHeight: 1.4 }}>
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} style={{ marginTop: 3 }} />
              I’m 18 or older and I accept the Laybell seller terms. I own or control the rights to what I upload.
            </label>
          </div>
        )}

        <p className="cnote">Laybell’s fee is 30% on paid sales, so you keep 70%. You set your prices; buyers pay, files deliver instantly, and your earnings land in your wallet.</p>
        {err ? <div className="authmsg err">{err}</div> : null}
        <button className="btn btn-primary submit" type="submit" disabled={busy}>{busy ? 'Publishing…' : 'Publish listing'}</button>
      </form>
    </main>
  );
}

function DealToggle({ on, setOn, name, sub, children }: { on: boolean; setOn: (v: boolean) => void; name: string; sub: string; children?: React.ReactNode }) {
  return (
    <div style={{ padding: 12, border: `1px solid ${on ? 'var(--accent,#F26522)' : 'var(--line,#2a2a2a)'}`, borderRadius: 12, transition: 'border-color .15s' }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span style={{ fontWeight: 700 }}>{name}</span>
        <span style={{ fontSize: 13, opacity: .65 }}>{sub}</span>
      </label>
      {children}
    </div>
  );
}

function PriceInput({ value, onChange, input }: { value: string; onChange: (v: string) => void; input: React.CSSProperties }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
      <span style={{ opacity: .7 }}>$</span>
      <input style={{ ...input, width: 140 }} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0.00" />
      <span style={{ fontSize: 13, opacity: .6 }}>USD</span>
    </div>
  );
}
