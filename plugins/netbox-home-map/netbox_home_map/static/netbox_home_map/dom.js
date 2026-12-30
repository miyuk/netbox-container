// DOM helpers. Everything is built with createElement / textContent / setAttribute, never from markup: the page
// shows text that people typed into NetBox.

const SVG_NS = 'http://www.w3.org/2000/svg';

function apply(el, attrs, children) {
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    else if (key === 'data') for (const [k, v] of Object.entries(value)) { if (v !== null && v !== undefined) el.dataset[k] = String(v); }
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'value' && 'value' in el) el.value = value;
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** h('a', {class: 'x', href, onclick}, 'text', child, [children]) */
export const h = (tag, attrs, ...children) => apply(document.createElement(tag), attrs, children);

/** The same for SVG elements. */
export const s = (tag, attrs, ...children) => apply(document.createElementNS(SVG_NS, tag), attrs, children);

/** A 16px glyph from the sprite in templates/netbox_home_map/sprite.html. */
export function icon(name, cls = '') {
  return s('svg', { class: `g ${cls}`.trim(), 'aria-hidden': 'true', focusable: 'false' }, s('use', { href: `#nhm-${name}` }));
}

/** Replace the children of `el`, keeping keyboard focus on the element with the same data-fk key. */
export function swap(el, ...children) {
  const active = document.activeElement;
  const key = active && el.contains(active) ? active.dataset?.fk : null;
  const scroll = el.scrollTop;
  el.replaceChildren(...children.flat(Infinity).filter(Boolean));
  el.scrollTop = scroll;
  if (key) el.querySelector(`[data-fk="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
