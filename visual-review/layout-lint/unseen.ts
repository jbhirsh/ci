// Words painted in no colour can't be read: a PDF page's text layer lies over the drawing it
// selects. Words a gradient fills (clipped by the element or one around it), or a shadow or an
// outline draws, are seen. The measuring (measure.ts) and the coverage gate's reading
// (inventory.ts) both ask this, so a line the one leaves out isn't asked for by the other.

/** Source of a function, run in the page: are this element's own words painted in no colour? */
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
