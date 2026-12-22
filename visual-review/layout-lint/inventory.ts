// What a state's page holds, by role and name (the coverage gate's reading, coverage.ts), and the
// readings `run` took as it captured each state: the capture has the page in that very state, right
// after its steps, so the gate reads it there rather than opening the build and main again (a load
// and its steps each, for every state).

import type { Step } from './capture.ts';
import { UNSEEN } from './unseen.ts';

export type Entry = { role: string; name: string };

/** Run in the page: every accessible role and name, and the page's text, hidden or not. */
export const INVENTORY = `(() => {
  const out = [];
  const unseen = ${UNSEEN};
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const NAMED_BY_TEXT = new Set(['button', 'link', 'option', 'heading', 'radio', 'checkbox', 'tab', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'switch', 'summary']);
  const IMPLICIT = { button: 'button', summary: 'summary', select: 'combobox', textarea: 'textbox', option: 'option', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading' };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r.split(' ')[0];
    const t = el.tagName.toLowerCase();
    if (t === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (t === 'input') { const ty = (el.getAttribute('type') || 'text').toLowerCase(); return ty === 'checkbox' || ty === 'radio' ? ty : ty === 'button' || ty === 'submit' ? 'button' : 'textbox'; }
    return IMPLICIT[t] || (el.hasAttribute('data-dd') ? 'menu' : '');
  };
  const nameOf = (el, role) => {
    const al = el.getAttribute('aria-label');
    if (al) return clean(al);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) return clean(lb.split(' ').map((i) => (document.getElementById(i) || {}).textContent || '').join(' '));
    const t = el.tagName.toLowerCase();
    if (t === 'input' || t === 'textarea' || t === 'select') {
      const l = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      return clean(el.getAttribute('placeholder') || (l && l.textContent) || (el.closest('label') || {}).textContent || el.getAttribute('title'));
    }
    if (NAMED_BY_TEXT.has(role)) return clean(el.textContent) || clean(el.getAttribute('title'));
    return clean(el.getAttribute('data-dd') || el.getAttribute('title'));
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('script,style,template,noscript,svg')) continue;
    const role = roleOf(el);
    if (role) { const name = nameOf(el, role); if (name) out.push({ role, name }); }
    const own = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
    if (own && !unseen(el)) out.push({ role: 'text', name: own });
  }
  return out;
})()`;

/** A reading's key: the page's address, its steps, its size, and whether a step main lacks is skipped. */
export const inventoryKey = (
  address: string,
  steps: readonly Step[],
  width: number,
  height: number,
  lenient = false,
  scheme: 'dark' | 'light' = 'dark',
): string =>
  JSON.stringify(
    scheme === 'dark' ? [address, steps, width, height, lenient] : [address, steps, width, height, lenient, scheme],
  );

/** The readings taken during this process's captures, by key. */
export const taken = new Map<string, Entry[]>();
