'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { browserSb } from '@/lib/supabaseBrowser';

type Me = { username?: string; avatar_url?: string | null; display_name?: string | null };

// Signed-in top bar: just Home + the avatar. Hovering (or keyboard-focusing) the
// avatar opens the account menu — your profile, Messages, posting (also on the
// "+" FAB), purchases and logout. Clicking the avatar itself goes straight to
// your profile. Keeps the bar uncluttered.
export default function AuthNav() {
  const sb = browserSb();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<'loading' | 'out' | 'in'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    async function load(uid?: string) {
      if (!uid) { if (active) { setState('out'); setMe(null); } return; }
      const { data } = await sb.from('profiles').select('username,avatar_url,display_name').eq('id', uid).maybeSingle();
      if (active) { setMe(data as Me); setState('in'); }
    }
    sb.auth.getSession().then(({ data }) => load(data.session?.user?.id));
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => load(session?.user?.id));
    return () => { active = false; sub.subscription.unsubscribe(); };
  }, [sb]);

  // Close on route change; clear any pending hover-close timer on unmount.
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

  // Esc closes the menu.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (state === 'loading') return null;
  if (state === 'out') return <Link className="navlink" href="/login">Log in</Link>;

  const letter = (me?.display_name || me?.username || '?').charAt(0).toUpperCase();
  const profileHref = me?.username ? `/@${me.username}` : '/home';
  const avatar = me?.avatar_url ? <img src={me.avatar_url} alt="" /> : letter;

  function openNow() {
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
    setOpen(true);
  }
  function closeSoon() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  }

  async function logout() {
    setOpen(false);
    await sb.auth.signOut();
    router.push('/');
  }

  return (
    <>
      <Link className="navlink" href="/home">Home</Link>
      <div
        className="navmenu"
        ref={ref}
        onMouseEnter={openNow}
        onMouseLeave={closeSoon}
        onFocus={openNow}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}
      >
        <Link
          className="navav"
          href={profileHref}
          aria-label={me?.username ? `@${me.username} — your profile` : 'Your profile'}
          title={me?.username ? `@${me.username}` : 'Profile'}
        >
          {avatar}
        </Link>
        {open && (
          <div className="navmenu-pop" role="menu">
            <Link className="navmenu-head" href={profileHref} role="menuitem">
              <span className="navmenu-av">{avatar}</span>
              <span className="navmenu-id">
                <b>{me?.display_name || me?.username || 'Your profile'}</b>
                {me?.username ? <i>@{me.username}</i> : null}
              </span>
            </Link>
            <div className="navmenu-sep" />
            <Link className="navmenu-item" href={profileHref} role="menuitem">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="8.5" r="3.6" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></svg>
              View profile
            </Link>
            <Link className="navmenu-item" href="/messages" role="menuitem">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" strokeLinecap="round" /></svg>
              Messages
            </Link>
            <Link className="navmenu-item" href="/create" role="menuitem">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="4.5" /><path d="M12 8.5v7M8.5 12h7" strokeLinecap="round" /></svg>
              Post
            </Link>
            <Link className="navmenu-item" href="/purchases" role="menuitem">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M6.5 7h11l-1 12.5a1 1 0 0 1-1 .9H8.5a1 1 0 0 1-1-.9L6.5 7Z" /><path d="M9 7a3 3 0 0 1 6 0" /></svg>
              Purchases
            </Link>
            <button className="navmenu-item" type="button" role="menuitem" onClick={logout}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M15 4.5V4a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-.5" /><path d="M9.5 12h11m0 0-3.2-3.2M20.5 12l-3.2 3.2" /></svg>
              Log out
            </button>
          </div>
        )}
      </div>
    </>
  );
}
