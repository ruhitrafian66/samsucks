// One short status line at the bottom of the screen, above whatever screen is showing.
import { h, setText } from '../util/dom.js';

let el = null;
let timer = 0;

// ms = 0 keeps the line up until the next call.
export function toast(text, ms = 4000) {
  if (!el) el = h('div', 'toast', document.body);
  setText(el, text);
  el.classList.add('show');
  clearTimeout(timer);
  if (ms) timer = setTimeout(() => el.classList.remove('show'), ms);
}
