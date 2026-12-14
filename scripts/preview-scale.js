/* Fits the A4 sheet into a preview column narrower than the page. The wrapper stays one page wide and
   scales from its top-left corner, so the scaled sheet lands exactly inside the column; scaling a
   column-wide wrapper from its centre pushed the page off-screen on phones. */
const A4_WIDTH_PX = 794;

function previewScale(columnWidthPx) {
  if (!(columnWidthPx > 0) || columnWidthPx >= A4_WIDTH_PX) return { scale: 1 };
  return {
    scale: columnWidthPx / A4_WIDTH_PX,
    transformOrigin: 'top left',
    wrapperWidthPx: A4_WIDTH_PX,
    outerWidthPx: columnWidthPx,
  };
}

if (typeof module !== 'undefined') module.exports = { previewScale, A4_WIDTH_PX };
