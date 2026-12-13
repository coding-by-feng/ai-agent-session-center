// browserPageScripts.ts — the scripts browserInstances.ts runs in a session browser's page (Dec 14 2026), always in
// AASC's own isolated world (PAGE_WORLD): the page's scripts can't see or replace them, and the element refs a
// snapshot hands out (`e12`) live in that world's own map until the page changes.

/** An isolated world id no other AASC code uses. */
export const PAGE_WORLD = 1077

/** At most this many controls per snapshot; the rest is reported as `truncated`. */
export const SNAPSHOT_MAX = 300

export const SNAPSHOT_SCRIPT = `(() => {
  const SEL = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],' +
    '[role=tab],[role=menuitem],[role=switch],[role=combobox],[role=option],[role=textbox],[contenteditable=""],' +
    '[contenteditable=true],[tabindex]:not([tabindex="-1"])';
  const refs = new Map();
  window.__aascRefs = refs;
  const out = [];
  let truncated = false;
  const clean = (t) => String(t || '').replace(/\\s+/g, ' ').trim().slice(0, 100);
  for (const el of document.querySelectorAll(SEL)) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > innerHeight * 3) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none') continue;
    if (out.length >= ${SNAPSHOT_MAX}) { truncated = true; break; }
    const ref = 'e' + (out.length + 1);
    refs.set(ref, el);
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' || tag === 'summary' ? 'button'
      : tag === 'select' ? 'combobox' : tag === 'textarea' ? 'textbox'
      : tag === 'input' ? (type === 'checkbox' || type === 'radio' ? type : ['submit', 'button', 'reset', 'image'].includes(type) ? 'button' : 'textbox')
      : el.isContentEditable ? 'textbox' : 'generic');
    const label = clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) ||
      el.getAttribute('placeholder') || el.getAttribute('title') || el.innerText || el.getAttribute('alt') ||
      (type === 'submit' || type === 'button' ? el.value : '') || el.getAttribute('name'));
    const state = [];
    const password = type === 'password' || /password/i.test(el.getAttribute('autocomplete') || '');
    if (el.disabled) state.push('disabled');
    if (el.checked) state.push('checked');
    if (password) state.push('password');
    let value;
    if ((tag === 'input' || tag === 'textarea') && !password && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'hidden'].includes(type)) value = clean(el.value);
    if (tag === 'select' && el.selectedIndex >= 0) value = clean(el.options[el.selectedIndex].text);
    out.push({ ref, role, name: label, value: value || undefined, state: state.length ? state : undefined });
  }
  return { elements: out, truncated, url: location.href, title: document.title };
})()`

/** Scrolls the element into view and answers its centre, in CSS pixels of the viewport. */
export function locateScript(ref: string): string {
  return `(() => {
    const el = window.__aascRefs && window.__aascRefs.get(${JSON.stringify(ref)});
    if (!el || !el.isConnected) return { missing: true };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`
}

/** Focuses a field for typing; refuses a password field before anything is typed. */
export function focusFieldScript(ref: string, replace: boolean): string {
  return `(() => {
    const el = window.__aascRefs && window.__aascRefs.get(${JSON.stringify(ref)});
    if (!el || !el.isConnected) return { missing: true };
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || /password/i.test(el.getAttribute('autocomplete') || '')) return { password: true };
    const tag = el.tagName.toLowerCase();
    const editable = tag === 'textarea' || el.isContentEditable || (tag === 'input' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'hidden'].includes(type));
    if (!editable) return { notField: true };
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (${replace ? 'true' : 'false'}) {
      if (typeof el.select === 'function') el.select();
      else { const range = document.createRange(); range.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
    }
    return { ok: true };
  })()`
}

/** Is the focused element a password field now (a page could move focus between focus and typing)? */
export const FOCUSED_IS_PASSWORD_SCRIPT = `(() => {
  const el = document.activeElement;
  if (!el) return false;
  const type = (el.getAttribute('type') || '').toLowerCase();
  return type === 'password' || /password/i.test(el.getAttribute('autocomplete') || '');
})()`

export function textScript(maxChars: number): string {
  return `(() => {
    const text = document.body ? document.body.innerText : '';
    return { text: text.slice(0, ${Math.max(0, Math.floor(maxChars))}), truncated: text.length > ${Math.max(0, Math.floor(maxChars))}, url: location.href, title: document.title };
  })()`
}

export const SELECTION_SCRIPT = `String(getSelection ? getSelection() : '')`
