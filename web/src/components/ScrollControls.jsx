// ScrollControls — floating scroll buttons shown on every page, tucked under
// the page scrollbar at the bottom-right corner.
//
// The app scrolls inside <main> (see Layout), not the window, so this watches
// that element. It gives:
//   • Up / Down buttons — one click moves most of a screen; press and hold to
//     keep scrolling. For anyone whose mouse wheel isn't working.
//   • A "back to top" button that slides in once you've scrolled down a bit.
// Everything hides itself on pages short enough not to scroll.

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronUp, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

const STEP = 0.8;            // share of the visible height moved per click
const HOLD_DELAY_MS = 280;   // pressing longer than this starts hold-to-scroll
const HOLD_SPEED = 900;      // px per second while held

export function ScrollControls({ targetRef }) {
  const [pos, setPos] = useState({ scrollable: false, atTop: true, atBottom: false, far: false });
  const hold = useRef({ timer: null, raf: 0, held: false });

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return undefined;
    const read = () => {
      const max = el.scrollHeight - el.clientHeight;
      const next = { scrollable: max > 4, atTop: el.scrollTop <= 1, atBottom: el.scrollTop >= max - 1, far: el.scrollTop > 300 };
      setPos((p) => (p.scrollable === next.scrollable && p.atTop === next.atTop && p.atBottom === next.atBottom && p.far === next.far ? p : next));
    };
    read();
    el.addEventListener('scroll', read, { passive: true });
    window.addEventListener('resize', read);
    // Pages grow as their data loads, with no scroll/resize event — re-check now and then.
    const tick = setInterval(read, 500);
    return () => {
      el.removeEventListener('scroll', read);
      window.removeEventListener('resize', read);
      clearInterval(tick);
    };
  }, [targetRef]);

  const stopHold = () => {
    const h = hold.current;
    if (h.timer) { clearTimeout(h.timer); h.timer = null; }
    if (h.raf) { cancelAnimationFrame(h.raf); h.raf = 0; }
  };
  const cancelHold = () => { stopHold(); hold.current.held = false; };
  // A release anywhere (even off the button) ends hold-to-scroll; so does unmounting.
  useEffect(() => {
    window.addEventListener('pointerup', stopHold);
    window.addEventListener('blur', cancelHold);
    return () => {
      window.removeEventListener('pointerup', stopHold);
      window.removeEventListener('blur', cancelHold);
      stopHold();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startHold = (dir) => {
    stopHold();
    const h = hold.current;
    h.held = false;
    h.timer = setTimeout(() => {
      h.timer = null;
      h.held = true;
      let last = performance.now();
      const frame = (now) => {
        const el = targetRef.current;
        if (!el) { h.raf = 0; return; }
        el.scrollTop += dir * HOLD_SPEED * Math.min(0.05, (now - last) / 1000);
        last = now;
        h.raf = requestAnimationFrame(frame);
      };
      h.raf = requestAnimationFrame(frame);
    }, HOLD_DELAY_MS);
  };
  // A plain click moves one step; after a hold the scrolling is already done.
  const step = (dir) => {
    const h = hold.current;
    if (h.held) { h.held = false; return; }
    const el = targetRef.current;
    if (el) el.scrollBy({ top: dir * el.clientHeight * STEP, behavior: 'smooth' });
  };
  const toTop = () => targetRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

  const arrow = (dir, Icon, label, off) => (
    <button
      type="button"
      aria-label={label}
      aria-disabled={off}
      title={off ? label : `${label} — hold to keep scrolling`}
      onPointerDown={(e) => { if (e.button === 0 && !off) startHold(dir); }}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      onClick={() => { if (off) hold.current.held = false; else step(dir); }}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        'grid h-8 w-8 touch-none select-none place-items-center rounded-full text-white transition duration-200',
        off ? 'cursor-default opacity-40' : 'hover:bg-white/25 active:scale-90 active:bg-white/35',
      )}
    >
      <Icon size={19} strokeWidth={2.75} />
    </button>
  );

  const showTop = pos.scrollable && pos.far;
  return (
    <div
      aria-hidden={!pos.scrollable}
      className={cn(
        'pointer-events-none fixed bottom-2 right-1 z-40 flex flex-col items-center gap-2 transition-opacity duration-300',
        pos.scrollable ? 'opacity-100' : 'opacity-0',
      )}
    >
      {/* Back to top — appears once you've scrolled down */}
      <button
        type="button"
        onClick={toTop}
        aria-label="Back to top"
        title="Back to top"
        tabIndex={showTop ? 0 : -1}
        className={cn(
          'group relative grid h-10 w-10 place-items-center rounded-full',
          'bg-gradient-to-br from-blue-500 to-indigo-600 text-white',
          'shadow-lg shadow-indigo-500/40 ring-1 ring-white/25',
          'transition-all duration-300 ease-out hover:-translate-y-0.5 hover:shadow-xl hover:shadow-indigo-500/50 active:scale-90',
          showTop ? 'pointer-events-auto translate-y-0 opacity-100' : 'translate-y-3 opacity-0',
        )}
      >
        {/* soft pulsing halo for a bit of life */}
        <span className="absolute inset-0 rounded-full bg-indigo-400/30 opacity-0 transition group-hover:animate-ping group-hover:opacity-100" />
        <ArrowUp size={19} strokeWidth={2.5} className="relative transition-transform duration-300 group-hover:-translate-y-0.5" />
      </button>

      {/* Up / Down — sits right under the page scrollbar */}
      <div
        className={cn(
          'flex flex-col items-center gap-0.5 rounded-full p-1',
          'bg-gradient-to-b from-blue-500 to-indigo-600 shadow-lg shadow-indigo-500/40 ring-1 ring-white/25',
          pos.scrollable && 'pointer-events-auto',
        )}
      >
        {arrow(-1, ChevronUp, 'Scroll up', pos.atTop)}
        <span className="h-px w-4 bg-white/30" />
        {arrow(1, ChevronDown, 'Scroll down', pos.atBottom)}
      </div>
    </div>
  );
}
