// The map: an SVG drawn from layout(), on a canvas that pans and zooms the way diagram tools do
// (drag to pan, wheel or pinch to zoom, + / - / fit buttons in the bottom-right corner). Nodes are buttons:
// one tab stop, arrow keys move between them, Enter selects.

import { h, s, icon } from './dom.js?v=0.1.0';
import { layout } from './layout.js?v=0.1.0';

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 2;
const GRID = 22;
const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const calm = matchMedia('(prefers-reduced-motion: reduce)');

function pill(cls, x, y, w, text, title) {
  return s('g', { class: cls }, title && s('title', {}, title),
    s('rect', { x, y, width: w, height: 15, rx: 7.5 }),
    s('text', { x: x + w / 2, y: y + 11, 'text-anchor': 'middle' }, text));
}

function nodeEl(n, { selected, visible, focusKey }) {
  const isSel = selected === n.itemKey;
  const dim = !visible(n.itemKey);
  const g = s('g', {
    class: ['node', `fam-${n.family}`, !n.active && 'is-idle', n.leg && 'is-leg', n.hero && 'is-hero', isSel && 'is-selected', dim && 'is-dim'],
    role: 'button', tabindex: focusKey === n.key ? 0 : -1, 'aria-pressed': isSel ? 'true' : 'false',
    'aria-label': [n.name, n.typeLabel, n.realIp || 'IP 未登録', n.statusLabel && `登録上 ${n.statusLabel}`, n.leg && '別セグメントのアドレス', dim && '絞り込み対象外'].filter(Boolean).join('、'),
    data: { id: n.itemKey, key: n.key, fk: `node:${n.key}`, cx: n.cx, cy: n.cy },
  });
  const gs = n.hero ? 30 : 24;
  g.append(
    s('rect', { class: 'n-hit', x: n.x, y: n.y, width: n.w, height: n.h, rx: 12 }),
    s('rect', { class: 'n-ring', x: n.bx - 4, y: n.by - 4, width: n.bs + 8, height: n.bs + 8, rx: n.bs * 0.3 + 4 }),
    s('rect', { class: 'n-badge', x: n.bx, y: n.by, width: n.bs, height: n.bs, rx: n.bs * 0.3 }),
    s('use', { class: 'glyph', href: `#nhm-${n.leg ? 'link' : n.type === 'address' ? 'globe' : n.type}`, x: n.cx - gs / 2, y: n.cy - gs / 2, width: gs, height: gs }),
  );
  if (n.hero) {
    const tx = n.bx + n.bs + 12;
    g.append(s('text', { class: 'n-name', x: tx, y: n.cy - 4 }, n.label), s('text', { class: 'n-sub', x: tx, y: n.cy + 13 }, n.sub));
  } else {
    g.append(
      s('text', { class: 'n-name', x: n.cx, y: n.by + n.bs + 17, 'text-anchor': 'middle' }, n.label),
      s('text', { class: 'n-sub', x: n.cx, y: n.by + n.bs + 31, 'text-anchor': 'middle' }, n.sub));
  }
  if (n.services) g.append(pill('n-svc', n.bx + n.bs - 13, n.by + n.bs - 10, 21, String(n.services), `登録サービス ${n.services} 件`));
  return g;
}

const laneClass = (lane) => ['lane', lane.quiet && 'is-quiet'];

/** A lane's box, with the plates that hold a hypervisor and its guests. */
function laneBox(lane) {
  return s('g', { class: laneClass(lane) },
    s('rect', { class: 'lane-bg', x: lane.x + 0.5, y: lane.y + 0.5, width: lane.w - 1, height: lane.h - 1, rx: 14 }),
    s('path', { class: 'lane-top', d: `M${lane.x + 16} ${lane.y + 1.5}H${lane.x + lane.w - 16}` }),
    lane.plates.map((p) => s('rect', { class: 'plate', x: p.x + 0.5, y: p.y + 0.5, width: p.w - 1, height: p.h - 1, rx: 12 })));
}

/** A lane's heading (a link to the prefix in NetBox) and the names on its plates. */
function laneHead(lane, hrefOf) {
  const px = lane.x + lane.w - 14 - lane.pillW;
  const title = s('text', { class: 'lane-name', x: lane.x + 44, y: lane.y + 24 }, s('title', {}, lane.name), lane.title);
  const href = lane.prefixId === null ? null : hrefOf(lane.prefixId);
  return s('g', { class: laneClass(lane) },
    s('rect', { class: 'lane-chip', x: lane.x + 14, y: lane.y + 13, width: 22, height: 22, rx: 6 }),
    s('use', { class: 'glyph', href: '#nhm-net', x: lane.x + 18, y: lane.y + 17, width: 14, height: 14 }),
    href ? s('a', { href, class: 'lane-link', 'aria-label': `${lane.name} ${lane.cidr} を NetBox で開く`, data: { fk: `lane:${lane.id}` } }, title) : title,
    s('text', { class: 'lane-sub', x: lane.x + 44, y: lane.y + 40 }, lane.sub),
    s('g', { class: 'lane-pill' }, s('title', {}, `登録 ${lane.count} 件`),
      s('rect', { x: px, y: lane.y + 13, width: lane.pillW, height: 18, rx: 9 }),
      s('text', { x: px + lane.pillW / 2, y: lane.y + 26, 'text-anchor': 'middle' }, lane.pill)),
    lane.empty && s('text', { class: 'lane-empty', x: lane.x + 44, y: lane.y + lane.headH + 5 }, lane.empty),
    lane.plates.map((p) => s('text', { class: 'plate-name', x: p.x + 9, y: p.y + 13 }, p.label)));
}

export function createMap(container, { onSelect, hrefOf }) {
  const svg = s('svg', { class: 'map-svg', role: 'group', 'aria-label': 'ネットワークマップ' });
  const stage = s('g', { class: 'stage' });
  svg.append(stage);
  const ctlBtn = (glyph, label, fn) => h('button', { type: 'button', class: 'ctl-btn', title: label, 'aria-label': label, onclick: fn }, icon(glyph));
  const zoomIn = ctlBtn('plus', '拡大', () => zoomBy(1.25));
  const zoomOut = ctlBtn('minus', '縮小', () => zoomBy(0.8));
  const ctl = h('div', { class: 'map-ctl', role: 'group', 'aria-label': 'マップの表示倍率' }, zoomIn, zoomOut, ctlBtn('fit', '全体を表示', () => fitAll()));
  const tip = h('div', { class: 'map-tip', role: 'tooltip', hidden: true });
  container.append(svg, ctl, tip);

  let last = null;                       // {model, ui} of the latest render
  let L = null;                          // the layout on screen
  let view = { k: 1, x: 0, y: 0 };       // diagram -> screen: scale, then translate
  let goal = view;                       // where a running animation will end (otherwise the same as `view`)
  let size = { w: 0, h: 0 };
  let custom = false;                    // the owner has panned or zoomed: keep their view across refreshes
  let fitted = false;                    // 全体を表示 was pressed: keep showing everything, however small
  let restoring = false;                 // paint() is giving focus back: not a move by the owner
  let nodes = new Map();                 // key -> placed node, for the hover card
  let raf = 0;

  // ---- view -------------------------------------------------------------------------------------------------

  /** The layout width and scale that show the most of the diagram, never smaller than `floor`: a wider layout
   *  is shorter, so trying a few widths finds the one that fits the pane best. Ties go to the larger scale. */
  function plan(model, floor) {
    let pick = null;
    for (const f of [1, 1.15, 1.3, 1.5, 1.75, 2, 2.5]) {
      const cand = layout(model, size.w * f);
      const kw = Math.min(1, size.w / cand.width);
      if (pick && kw < floor) break;
      const k = Math.max(Math.min(kw, size.h / cand.height), Math.min(floor, kw));
      const shown = Math.min(1, size.h / (cand.height * k));
      if (!pick || shown > pick.shown + 0.02 || (shown > pick.shown - 0.02 && k > pick.k + 0.01)) pick = { L: cand, k, shown };
    }
    return pick;
  }

  const centred = (k) => {
    const spare = size.h - L.height * k;
    return { k, x: (size.w - L.width * k) / 2, y: spare > 0 ? spare * 0.3 : 0 };
  };

  function clampView(v) {
    const mx = Math.min(120, size.w / 2);
    const my = Math.min(120, size.h / 2);
    return { k: v.k, x: clampNum(v.x, mx - L.width * v.k, size.w - mx), y: clampNum(v.y, my - L.height * v.k, size.h - my) };
  }

  function apply() {
    stage.setAttribute('transform', `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.k.toFixed(4)})`);
    svg.classList.toggle('lod-far', view.k < 0.62);
    const step = GRID * view.k;
    container.style.backgroundSize = `${step}px ${step}px`;
    container.style.backgroundPosition = `${view.x}px ${view.y}px`;
    // Not `disabled`: that would drop the keyboard focus of whoever is pressing the button.
    zoomIn.setAttribute('aria-disabled', String(view.k >= ZOOM_MAX - 0.001));
    zoomOut.setAttribute('aria-disabled', String(view.k <= ZOOM_MIN + 0.001));
  }

  function moveTo(target, animate = true) {
    cancelAnimationFrame(raf);
    hideTip();
    const to = clampView(target);
    goal = to;
    if (!animate || calm.matches) { view = to; apply(); return; }
    const from = view;
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / 180);
      const e = 1 - (1 - p) ** 3;
      view = p < 1 ? { k: from.k + (to.k - from.k) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e } : to;
      apply();
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  /** Zoom by `factor`, keeping the diagram point under (px, py) where it is. */
  function zoomAt(px, py, factor, animate = false) {
    if (!L) return;
    const k = clampNum(goal.k * factor, ZOOM_MIN, ZOOM_MAX);
    custom = true;
    hoverEl = null;   // moving hides the hover card: let the next mouse move bring it back
    moveTo({ k, x: px - (px - goal.x) * (k / goal.k), y: py - (py - goal.y) * (k / goal.k) }, animate);
  }
  const zoomBy = (factor) => zoomAt(size.w / 2, size.h / 2, factor, true);

  function fitAll() {
    if (!last || !size.w) return;
    custom = false;
    fitted = true;
    const p = plan(last.model, 0);
    L = p.L;
    paint();
    moveTo(centred(Math.max(p.k, ZOOM_MIN)));
  }

  // ---- drawing ----------------------------------------------------------------------------------------------

  function paint() {
    const { ui } = last;
    const all = L.nodes;
    nodes = new Map(all.map((n) => [n.key, n]));
    const focused = document.activeElement && svg.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const focusKey = (all.find((n) => `node:${n.key}` === focused) ?? all.find((n) => n.itemKey === ui.selected && !n.leg) ?? all[0])?.key;
    const opts = { selected: ui.selected, visible: ui.visible, focusKey };
    const out = [];
    const heads = [];

    // Boxes first, then the lines between them, then headings and nodes on top.
    for (const sec of L.sections) {
      out.push(s('text', { class: 'site-name', x: sec.title.x, y: sec.title.y }, sec.title.text, s('tspan', { class: 'site-count', dx: 10 }, sec.title.count)));
      if (sec.internet) {
        const i = sec.internet;
        out.push(s('g', { class: 'internet' },
          s('line', { class: 'wire', x1: i.cx, y1: i.y1, x2: i.cx, y2: i.y2 }),
          s('circle', { class: 'cloud', cx: i.cx, cy: i.cy, r: i.r }),
          s('use', { class: 'glyph', href: '#nhm-cloud', x: i.cx - 9, y: i.cy - 9, width: 18, height: 18 }),
          s('text', { class: 'cloud-label', x: i.cx + i.r + 8, y: i.cy + 4 }, i.label)));
      }
      for (const e of sec.edges) out.push(s('path', { class: e.dashed ? 'wire dashed' : 'wire', d: e.d }));
      for (const lane of sec.lanes) out.push(laneBox(lane));
      for (const e of sec.edges) out.push(s('circle', { class: 'port', cx: e.x, cy: e.y, r: 4 }));
      for (const lane of sec.lanes) heads.push(laneHead(lane, hrefOf), ...lane.nodes.map((n) => nodeEl(n, opts)));
      if (sec.router) heads.push(nodeEl(sec.router, opts));
    }
    for (const leg of L.legs) out.push(s('path', { class: ['link', leg.itemKey === ui.selected && 'is-selected', !ui.visible(leg.itemKey) && 'is-dim'], d: leg.d }));
    for (const w of L.wires) {
      const mine = ui.selected === w.a || ui.selected === w.b;
      if (w.trunk || ui.cables || mine) out.push(s('path', { class: ['cable', w.trunk && 'is-trunk', mine && 'is-selected'], d: w.d }));
    }
    out.push(...heads);
    if (!L.sections.length) out.push(s('text', { class: 'lane-empty', x: 24, y: 48 }, '表示できる登録がありません。'));

    stage.replaceChildren(...out);
    if (focused) {
      restoring = true;
      stage.querySelector(`[data-fk="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
      restoring = false;
    }
  }

  function draw() {
    const w = container.clientWidth;
    const hgt = container.clientHeight;
    if (!last || !w || !hgt) return;
    const dx = (w - size.w) / 2;
    const dy = (hgt - size.h) / 2;
    const sameKind = (w < 600) === (size.w < 600);
    size = { w, h: hgt };
    const { model } = last;
    if (custom && L && L.sections.length && sameKind) {   // (a view of the still empty map means nothing)
      L = layout(model, L.width);
      paint();
      moveTo({ k: goal.k, x: goal.x + dx, y: goal.y + dy }, false);   // a resize keeps the same point in the middle
      return;
    }
    if (custom) fitted = false;
    custom = false;
    const p = plan(model, fitted ? 0 : w < 600 ? 0.9 : 0.7);
    L = p.L;
    paint();
    moveTo(centred(Math.max(p.k, ZOOM_MIN)), false);
  }

  // ---- hover card -------------------------------------------------------------------------------------------

  let tipTimer = 0;
  function hideTip() {
    clearTimeout(tipTimer);
    tip.hidden = true;
  }
  function showTip(el) {
    const n = nodes.get(el.dataset.key);
    if (!n) return;
    tip.replaceChildren(...[
      h('strong', {}, n.name),
      h('span', {}, [n.typeLabel, n.statusLabel && `登録上 ${n.statusLabel}`].filter(Boolean).join('・')),
      h('span', { class: 'mono' }, n.realIp ? (n.extra ? `${n.realIp} ほか ${n.extra} 件` : n.realIp) : 'IP 未登録'),
      n.hostName && h('span', {}, `ホスト: ${n.hostName}`),
      n.services > 0 && h('span', {}, `登録サービス ${n.services} 件`),
      n.leg && h('span', {}, '別セグメントのアドレス'),
    ].filter(Boolean));
    tip.hidden = false;
    const box = container.getBoundingClientRect();
    const r = el.querySelector('.n-hit').getBoundingClientRect();
    const left = clampNum(r.left - box.left + r.width / 2 - tip.offsetWidth / 2, 4, Math.max(4, box.width - tip.offsetWidth - 4));
    const below = r.bottom - box.top + 6;
    const top = below + tip.offsetHeight > box.height - 4 ? r.top - box.top - tip.offsetHeight - 6 : below;
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(4, top)}px`;
  }

  const nodeOf = (target) => (target instanceof Element ? target.closest('.node') : null);

  // The card follows whichever was used last: the mouse once it really moves, or the keyboard. A node that is
  // drawn again under a resting pointer does not bring its card back over the one the keyboard is on.
  let hoverEl = null;
  let lastXY = '';
  svg.addEventListener('pointermove', (e) => {
    const xy = `${e.clientX},${e.clientY}`;
    if (xy === lastXY || e.pointerType !== 'mouse') return;
    lastXY = xy;
    const el = pointers.size ? null : nodeOf(e.target);
    if (el === hoverEl) return;
    hoverEl = el;
    hideTip();
    if (el) tipTimer = setTimeout(() => { if (el.isConnected) showTip(el); }, 250);
  });
  svg.addEventListener('pointerleave', () => {
    hoverEl = null;
    hideTip();
  });
  // Focus and key handlers sit on the container: with them on the <svg>, browsers make the drawing itself a tab stop.
  container.addEventListener('focusin', (e) => {
    const el = nodeOf(e.target);
    if (!el || restoring || !el.matches(':focus-visible')) return;
    // Keyboard focus may land on a node that is panned out of sight: bring it in. (Not for the mouse: the diagram
    // would move between press and release.)
    if (view !== goal) moveTo(goal, false);
    const box = container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dx = r.left < box.left ? box.left - r.left + 16 : r.right > box.right ? box.right - r.right - 16 : 0;
    const dy = r.top < box.top ? box.top - r.top + 16 : r.bottom > box.bottom ? box.bottom - r.bottom - 16 : 0;
    if (dx || dy) { custom = true; moveTo({ k: view.k, x: view.x + dx, y: view.y + dy }, false); }
    showTip(el);
  });
  container.addEventListener('focusout', hideTip);

  // ---- pointer: drag pans, two fingers pinch, a still press is a click ---------------------------------------

  const pointers = new Map();
  let drag = null;
  let pinch = null;
  let dragged = false;
  const local = (e) => {
    const box = container.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  svg.addEventListener('dragstart', (e) => e.preventDefault());   // a lane's link must not be dragged off
  svg.addEventListener('pointerdown', (e) => {
    hideTip();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnimationFrame(raf);   // a press stops a running zoom where it is
    goal = view;
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 1) {
      drag = { ...local(e), vx: view.x, vy: view.y };
      dragged = false;
    } else if (pointers.size === 2) {
      drag = null;
      dragged = true;
      pinch = { ...spread(), k: view.k, vx: view.x, vy: view.y };
    }
  });
  svg.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !L) return;
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) { release(e); return; }   // let go outside the map
    pointers.set(e.pointerId, local(e));
    if (pinch && pointers.size === 2) {
      const now = spread();
      const k = clampNum(pinch.k * (now.d / Math.max(1, pinch.d)), ZOOM_MIN, ZOOM_MAX);
      custom = true;
      moveTo({ k, x: now.x - (pinch.x - pinch.vx) * (k / pinch.k), y: now.y - (pinch.y - pinch.vy) * (k / pinch.k) }, false);
    } else if (drag) {
      const p = local(e);
      if (!dragged && Math.hypot(p.x - drag.x, p.y - drag.y) < (e.pointerType === 'mouse' ? 4 : 8)) return;
      if (!dragged) {
        dragged = true;
        svg.setPointerCapture(e.pointerId);
        svg.classList.add('is-panning');
      }
      custom = true;
      moveTo({ k: view.k, x: drag.vx + p.x - drag.x, y: drag.vy + p.y - drag.y }, false);
    }
  });
  const release = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) {
      drag = null;
      svg.classList.remove('is-panning');
    }
  };
  // On the window: a finger may be lifted anywhere, and a missed one would count as the second finger of a pinch.
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  svg.addEventListener('click', (e) => {
    const wasDrag = dragged && e.detail > 0;   // (a click from the keyboard has no count)
    dragged = false;
    if (wasDrag) { e.preventDefault(); return; }   // the end of a drag, even on a link
    if (e.target instanceof Element && e.target.closest('a')) return;
    const el = nodeOf(e.target);
    if (el) onSelect(el.dataset.id);
    else if (last?.ui.selected) onSelect(null);
  });
  svg.addEventListener('dblclick', (e) => {
    if (nodeOf(e.target) || e.target.closest?.('a')) return;
    const p = local(e);
    zoomAt(p.x, p.y, 1.5, true);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e);
    const delta = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    zoomAt(p.x, p.y, Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });

  // ---- keyboard ---------------------------------------------------------------------------------------------

  container.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.25); return; }
    if (e.key === '-') { e.preventDefault(); zoomBy(0.8); return; }
    if (e.key === '0' || e.key === 'f' || e.key === 'F') { e.preventDefault(); fitAll(); return; }
    const el = nodeOf(e.target);
    if (!el) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(el.dataset.id);
      return;
    }
    const list = [...stage.querySelectorAll('.node')].map((node) => ({ el: node, x: Number(node.dataset.cx), y: Number(node.dataset.cy) }))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const i = list.findIndex((p) => p.el === el);
    const here = list[i];
    let next = null;
    if (e.key === 'ArrowRight') next = list[i + 1];
    else if (e.key === 'ArrowLeft') next = list[i - 1];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const rows = list.filter((p) => (p.y - here.y) * dir > 4);
      const nearest = Math.min(...rows.map((p) => Math.abs(p.y - here.y)));
      next = rows.filter((p) => Math.abs(p.y - here.y) <= nearest + 4).sort((a, b) => Math.abs(a.x - here.x) - Math.abs(b.x - here.x))[0];
    } else return;
    e.preventDefault();
    if (next) {
      for (const p of list) p.el.setAttribute('tabindex', p.el === next.el ? '0' : '-1');
      next.el.focus({ focusVisible: true });
    }
  });

  new ResizeObserver(() => {
    if (container.clientWidth !== size.w || container.clientHeight !== size.h) draw();
  }).observe(container);

  return {
    render(model, ui) {
      last = { model, ui };
      draw();
    },
    /** Start over with a view of the whole diagram (after another site was chosen). */
    reset() { custom = false; fitted = false; },
    /** Bring a device's node to the middle of the view. */
    reveal(id) {
      const mine = [...nodes.values()].filter((x) => x.itemKey === id);
      const n = mine.find((x) => !x.leg) ?? mine[0];   // its own node may be in a site that is not shown
      if (!n || !size.w) return;
      const k = Math.max(goal.k, 0.8);
      custom = true;
      moveTo({ k, x: size.w / 2 - n.cx * k, y: size.h / 2 - n.cy * k });
    },
  };
}
