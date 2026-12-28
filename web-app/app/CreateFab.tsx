'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

// The single entry point to posting on the web: a floating "+" in the corner,
// on every page. Tapping it opens a tiny menu — create a post (photo / video /
// music) or sell a beat. Both destinations gate behind sign-in themselves, so
// this stays dumb and always available. Hidden where you're already creating
// or signing in, so it never sits on top of its own flow.
export default function CreateFab() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (pathname === '/create' || pathname?.startsWith('/login')) return null;

  return (
    <div className={`cfab${open ? ' open' : ''}`} ref={ref}>
      {open && (
        <div className="cfab-menu" role="menu">
          <Link className="cfab-item" href="/create" role="menuitem">
            <span className="cfab-ic">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="4.5" /><path d="M12 8.5v7M8.5 12h7" strokeLinecap="round" /></svg>
            </span>
            <span className="cfab-tx"><b>Create a post</b><i>Photo, video or music</i></span>
          </Link>
          <Link className="cfab-item" href="/sell" role="menuitem">
            <span className="cfab-ic">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 9h18M4.5 9 6 4.5A2 2 0 0 1 7.9 3h8.2a2 2 0 0 1 1.9 1.5L19.5 9M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M9 13a3 3 0 0 0 6 0" /></svg>
            </span>
            <span className="cfab-tx"><b>Sell a beat</b><i>List in your shop</i></span>
          </Link>
        </div>
      )}
      <button
        className="cfab-btn"
        type="button"
        aria-label={open ? 'Close create menu' : 'Create'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </button>
    </div>
  );
}
