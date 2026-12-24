// Words painted in no color can't be read (a PDF text layer). Gradient-filled (clipped), shadowed
// or outlined words are seen.

/**
 * Source of a function, run in the page: are this element's own words painted in no colour?
 * measure.ts and inventory.ts both ask this, so neither demands a line the other leaves out.
 */
export const UNSEEN = String.raw`(el) => {
  const cs = el.ownerDocument.defaultView.getComputedStyle(el);
  if (!/^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(cs.webkitTextFillColor || cs.color)) return false;
  if (cs.textShadow !== 'none' || parseFloat(cs.webkitTextStrokeWidth)) return false;
  for (let p = el; p; p = p.parentElement) {
    const s = p.ownerDocument.defaultView.getComputedStyle(p);
    if (String(s.webkitBackgroundClip || s.backgroundClip).includes('text')) return false;
  }
  return true;
}`;
