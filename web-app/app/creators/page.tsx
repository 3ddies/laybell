import Link from 'next/link';
import type { Metadata } from 'next';
import { OpenCTA } from '../components';

// Public producer/artist recruitment landing — the destination for paid ads and
// outreach (laybell.app/creators). No auth, no data fetch, so it renders for a
// cold visitor arriving from an ad. CTAs push to the app (OpenCTA → open.html)
// and to /sell for listing on the web.
//
// Honesty guardrails (see marketing/beatmaker-recruitment-2026-12.md): the shop
// fee is 30%, so NO "no fees / keep more / keep 100%" claims. The pitch is
// audience + your own storefront + real payouts + discovery — all true. The fee
// is stated plainly (30% / keep 70%), matching /sell and shop_fee_rate().

export const metadata: Metadata = {
  title: 'For producers & artists — list your beats on Laybell',
  description:
    'Open your own beat shop, sell or lease your catalog, take tips, and get paid out for real — in an app built for people who actually listen.',
  alternates: { canonical: '/creators' },
  openGraph: {
    type: 'website',
    siteName: 'Laybell',
    url: '/creators',
    title: 'Your beats deserve a real home — Laybell',
    description:
      'Open your own shop, sell or lease your catalog, take tips, and get real payouts to your bank. Built for people who actually listen.',
    images: [{ url: '/hero-bg-poster.jpg', width: 1200, height: 630, alt: 'List your beats on Laybell' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Your beats deserve a real home — Laybell',
    description: 'Open your own shop, sell or lease your catalog, take tips, and get real payouts.',
    images: ['/hero-bg-poster.jpg'],
  },
};

const VALUE = [
  {
    title: 'Your own shop',
    desc: 'Sell, lease, or give a beat away free — your call, per listing. Take buy-offers, too.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 9h18M4.5 9 6 4.5A2 2 0 0 1 7.9 3h8.2a2 2 0 0 1 1.9 1.5L19.5 9M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M9 13a3 3 0 0 0 6 0" /></svg>,
  },
  {
    title: 'Real payouts',
    desc: 'Cash out your earnings to your bank with Stripe — real money that lands in your wallet, not points.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="M2.5 9.5h19M6 14.5h4" /></svg>,
  },
  {
    title: 'Tips & donations',
    desc: 'Fans can tip you right on your posts and while you go live.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 21s-7-4.5-9.3-8.3C1.2 10 2.3 6.5 5.5 6c1.9-.3 3.6.8 4.5 2 .9-1.2 2.6-2.3 4.5-2 3.2.5 4.3 4 2.8 6.7C19 16.5 12 21 12 21Z" /></svg>,
  },
  {
    title: 'Your drops spread',
    desc: 'When someone likes your beat, their followers see their face on it — so it travels past your own page.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><circle cx="17.5" cy="7" r="2.4" /><path d="M16 13.2A5.5 5.5 0 0 1 21.5 18.5" /></svg>,
  },
  {
    title: 'Built for listening',
    desc: 'A feed and full-screen reels made for sound — plus communities, playlists, and live.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M9 18V5l10-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="16" cy="16" r="3" /></svg>,
  },
  {
    title: 'Set up in minutes',
    desc: 'Upload once — buyers get the files the second they purchase, delivered automatically.',
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 15V3m0 0L8 7m4-4 4 4" /><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></svg>,
  },
];

const STEPS = [
  { n: '1', t: 'Create your listing', d: 'Add your beat, cover art, and a preview clip.' },
  { n: '2', t: 'Set your terms', d: 'Sell, lease, or free — and your prices. You decide.' },
  { n: '3', t: 'Get paid', d: 'Buyers pay, files deliver instantly, and earnings land in your wallet to cash out.' },
];

export default function CreatorsLanding() {
  return (
    <main>
      {/* Hero */}
      <section className="hm-hero">
        <video className="hm-video" autoPlay muted loop playsInline poster="/hero-bg-poster.jpg" aria-hidden="true">
          <source src="/hero-bg.mp4" type="video/mp4" />
        </video>
        <div className="hm-video-tint" aria-hidden="true" />
        <div className="hm-glow" aria-hidden="true" />
        <div className="wrap hm-hero-inner">
          <span className="hm-kicker hm-rise" style={{ animationDelay: '0s' }}>For producers &amp; artists</span>
          <h1 className="hm-title hm-rise" style={{ animationDelay: '.08s' }}>
            Your beats deserve a <span className="hm-grad">real home.</span>
          </h1>
          <p className="hm-sub hm-rise" style={{ animationDelay: '.16s' }}>
            Open your own shop, sell or lease your catalog, take tips, and get paid out for real —
            in an app built for people who actually listen.
          </p>
          <div className="hm-cta hm-rise" style={{ animationDelay: '.24s' }}>
            <OpenCTA label="Get the app" />
            <Link className="btn btn-ghost" href="/sell">List your beats on the web</Link>
          </div>
        </div>
      </section>

      {/* Why Laybell — the honest value prop */}
      <section className="wrap hm-features">
        <h2 className="hm-h2 hm-center">Everything a producer needs to get heard — and paid</h2>
        <p className="hm-section-sub hm-center">Your storefront, your fans, and real payouts — all in one app.</p>
        <div className="hm-feat-grid">
          {VALUE.map((v) => (
            <div key={v.title} className="hm-feat">
              <span className="hm-feat-ic">{v.icon}</span>
              <b>{v.title}</b>
              <span className="hm-feat-desc">{v.desc}</span>
            </div>
          ))}
        </div>
      </section>

      {/* How it works + the honest fee */}
      <section className="wrap hm-features" style={{ paddingTop: 8 }}>
        <h2 className="hm-h2 hm-center">Open a shop in the time it takes to export a loop</h2>
        <div className="hm-feat-grid">
          {STEPS.map((s) => (
            <div key={s.n} className="hm-feat">
              <span className="hm-feat-ic" style={{ fontFamily: 'var(--f-display)', fontWeight: 800, fontSize: 20 }}>{s.n}</span>
              <b>{s.t}</b>
              <span className="hm-feat-desc">{s.d}</span>
            </div>
          ))}
        </div>
        <p className="hm-section-sub hm-center" style={{ marginTop: 22 }}>
          Laybell’s fee is 30% on paid sales, so you keep 70% — and you always set the prices.
        </p>
      </section>

      {/* Final CTA */}
      <section className="hm-appcta">
        <div className="wrap hm-appcta-inner">
          <div className="hm-appcta-text">
            <h2 className="hm-h2">Get your producer spot</h2>
            <p>Download Laybell, open your shop, and put your catalog where people come to listen.</p>
          </div>
          <OpenCTA label="Get the app" />
        </div>
      </section>
    </main>
  );
}
