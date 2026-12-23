/**
 * Pure windowing math for virtualized fixed-height media lists.
 * Keeps DOM node count ~12-24 rows regardless of whether there are 50 or 5,000+ items.
 */
export function computeVisibleRange({
  scrollTop = 0,
  viewportHeight = 400,
  itemCount = 0,
  rowHeight = 68,
  overscan = 5,
}) {
  if (itemCount <= 0 || rowHeight <= 0) {
    return { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 };
  }

  const safeScroll = Math.max(0, scrollTop);
  const safeHeight = Math.max(rowHeight, viewportHeight);
  const totalHeight = itemCount * rowHeight;

  const rawStart = Math.floor(safeScroll / rowHeight) - overscan;
  const rawEnd = Math.ceil((safeScroll + safeHeight) / rowHeight) + overscan;

  const startIndex = Math.max(0, Math.min(itemCount, rawStart));
  const endIndex = Math.max(startIndex, Math.min(itemCount, rawEnd));

  return {
    startIndex,
    endIndex,
    offsetTop: startIndex * rowHeight,
    totalHeight,
  };
}
