import { useEffect, useMemo, useRef, useState } from 'react';
import { computeVisibleRange } from '../utils/virtualWindow.js';

const ROW_HEIGHT = 72;
const OVERSCAN = 6;

export function VirtualMediaList({ items, renderRow }) {
  const scrollRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(480);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateSize = () => setViewportHeight(el.clientHeight || 480);
    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // Clamp scrollTop safely when items are removed
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, items.length * ROW_HEIGHT - viewportHeight);
    if (el.scrollTop > maxScroll) {
      el.scrollTop = maxScroll;
      setScrollTop(maxScroll);
    }
  }, [items.length, viewportHeight]);

  const range = useMemo(
    () =>
      computeVisibleRange({
        scrollTop,
        viewportHeight,
        itemCount: items.length,
        rowHeight: ROW_HEIGHT,
        overscan: OVERSCAN,
      }),
    [scrollTop, viewportHeight, items.length]
  );

  const visibleSlice = items.slice(range.startIndex, range.endIndex);

  return (
    <div
      ref={scrollRef}
      className="virtual-scroll"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      role="list"
    >
      <div className="virtual-spacer" style={{ height: `${range.totalHeight}px` }}>
        <div
          className="virtual-window"
          style={{ transform: `translate3d(0, ${range.offsetTop}px, 0)` }}
        >
          {visibleSlice.map((item, idx) => renderRow(item, range.startIndex + idx))}
        </div>
      </div>
    </div>
  );
}
