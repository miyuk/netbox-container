// Geometry of the map. layout(model, W) is pure and deterministic: no DOM reads, no stored positions. Everything
// is in diagram units (CSS px at zoom 1); map.js scales and pans the result.
//
//   sections   one per site, stacked: its name, then
//   spine      the site's uplink and router, centred
//   lanes      one box per prefix, packed side by side into as few bands as the width allows
//   edges      router -> bus above the band -> each lane (lower bands by a riser on the left)
//   legs       a device's node in another lane -> its home node
//   wires      cables between the nodes of two devices; a trunk joins the routers of two sites
//   plates     a hypervisor and its guests, boxed together under the host's name

const G = { pitchX: 108, pitchY: 120, nodeW: 100, nodeH: 96, badge: 48, pad: 14, head: 52, tab: 14, gapX: 20, gapY: 40 };

const wideChar = (ch) => ch.codePointAt(0) > 0x2e7f;

/** Estimated width in px: full-width (CJK) characters take `size`, the rest 7/13 of it (0.6 in the mono face). */
export function textWidth(text, size = 13, mono = false) {
  let w = 0;
  for (const ch of String(text)) w += wideChar(ch) ? size : mono ? size * 0.6 : (size * 7) / 13;
  return w;
}

/** Cut to fit `px`, ending with "…" when something was dropped. */
export function fit(text, px, size = 13, mono = false) {
  const s = String(text);
  if (textWidth(s, size, mono) <= px) return s;
  let w = textWidth('…', size, mono);
  let out = '';
  for (const ch of s) {
    const cw = textWidth(ch, size, mono);
    if (w + cw > px) break;
    w += cw;
    out += ch;
  }
  return out + '…';
}

const sum = (list) => list.reduce((a, b) => a + b, 0);

/** An SVG path through right-angled `points` with rounded corners. */
export function route(points, radius = 10) {
  const p = points.filter((q, i) => i === 0 || q[0] !== points[i - 1][0] || q[1] !== points[i - 1][1]);
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [x0, y0] = p[i - 1];
    const [x1, y1] = p[i];
    const [x2, y2] = p[i + 1];
    const r = Math.min(radius, Math.hypot(x1 - x0, y1 - y0) / 2, Math.hypot(x2 - x1, y2 - y1) / 2);
    d += `L${x1 - Math.sign(x1 - x0) * r} ${y1 - Math.sign(y1 - y0) * r}Q${x1} ${y1} ${x1 + Math.sign(x2 - x1) * r} ${y1 + Math.sign(y2 - y1) * r}`;
  }
  const end = p[p.length - 1];
  return p.length > 1 ? `${d}L${end[0]} ${end[1]}` : d;
}

/** The grid cell of every tile of a lane that is `cols` wide. A hypervisor and its guests are kept on one row
 *  where the row is wide enough: a group that the end of a row would cut starts the next row instead, and the
 *  cells it leaves behind are taken by single tiles from further on. */
export function place(tiles, cols) {
  const units = [];
  for (let i = 0; i < tiles.length;) {
    let j = i + 1;
    if (tiles[i].plate) while (j < tiles.length && tiles[j].plate === tiles[i].plate) j++;
    units.push({ from: i, size: j - i, placed: false });
    i = j;
  }
  const cells = new Array(tiles.length);
  let at = 0;
  units.forEach((unit, u) => {
    if (unit.placed) return;
    let left = cols - (at % cols);
    if (unit.size > 1 && left < cols && unit.size > left) {
      for (let v = u + 1; v < units.length && left > 0; v++) {
        if (units[v].placed || units[v].size !== 1) continue;
        cells[units[v].from] = at++;
        units[v].placed = true;
        left--;
      }
      at += left;
    }
    for (let i = 0; i < unit.size; i++) cells[unit.from + i] = at++;
    unit.placed = true;
  });
  return { cells, rows: Math.max(1, Math.ceil(at / cols)) };
}

function layoutSection(model, width, y0) {
  const narrow = width < 600;
  const margin = narrow ? 10 : 24;
  const hero = model.spine;
  const cx = Math.round(width / 2);
  const top = y0 + (hero ? 150 : 52);
  const cell = G.pitchX - G.nodeW;   // the gap between two nodes
  const laneW = (cols) => cols * G.pitchX - cell + 2 * G.pad;
  const laneH = (rows, empty) => (empty ? G.head + 18 : G.head + rows * G.pitchY - (G.pitchY - G.nodeH - G.tab) + G.pad);
  const bare = (from, n) => model.lanes.slice(from, from + n).every((l) => !l.tiles.length);
  const colsFor = (m) => Math.floor((width - 2 * margin - (m - 1) * G.gapX - m * (2 * G.pad - cell)) / G.pitchX);
  const least = model.lanes.map((l) => Math.max(2, Math.min(l.tiles.length, 3)));   // a lane is never a single thin column
  const memo = new Map();
  const rowsAt = (i, cols) => {
    const key = i * 4096 + cols;
    if (!memo.has(key)) memo.set(key, place(model.lanes[i].tiles, cols).rows);
    return memo.get(key);
  };

  // Lanes i..j-1 side by side: the fewest rows whose columns fit the width; null when they cannot share a band.
  const band = (i, j) => {
    const room = colsFor(j - i);
    const mins = least.slice(i, j);
    if (sum(mins) > room) return j - i === 1 ? [Math.max(1, room)] : null;
    for (let rows = 1; ; rows++) {
      const cols = mins.map((min, k) => {
        for (let c = min; c <= room; c++) if (rowsAt(i + k, c) <= rows) return c;
        return Infinity;
      });
      if (sum(cols) <= room) return cols;
    }
  };
  const rowsOf = (i, cols) => Math.max(...cols.map((c, k) => rowsAt(i + k, c)));

  // Split the lanes (in order) into bands so that the diagram is as short as possible; ties go to fewer bands.
  const best = [{ h: 0, bands: 0 }];
  for (let j = 1; j <= model.lanes.length; j++) {
    let pick = null;
    for (let i = 0; i < j; i++) {
      const cols = band(i, j);
      if (!cols) continue;
      const h = best[i].h + (i ? G.gapY : 0) + laneH(rowsOf(i, cols), bare(i, j - i));
      const bands = best[i].bands + 1;
      if (!pick || h < pick.h || (h === pick.h && bands < pick.bands)) pick = { h, bands, from: i, cols };
    }
    best.push(pick);
  }
  const plan = [];
  for (let j = model.lanes.length; j > 0; j = best[j].from) plan.unshift(best[j]);

  const node = (tile, x, y) => {
    const address = tile.extra ? `${tile.ip} +${tile.extra}` : tile.ip;
    return {
      ...tile, x, y, w: G.nodeW, h: G.nodeH, bs: G.badge, bx: x + (G.nodeW - G.badge) / 2, by: y + 6,
      cx: x + G.nodeW / 2, cy: y + 6 + G.badge / 2,
      label: fit(tile.short || tile.name, G.nodeW - 4, 12.5),
      sub: textWidth(address, 10.5, true) <= G.nodeW ? address : fit(tile.ip, G.nodeW, 10.5, true),   // an address is never cut for a "+1"
    };
  };

  let y = top;
  const lanes = [];
  const bands = [];
  plan.forEach((b, bi) => {
    const widths = b.cols.map(laneW);
    let x = Math.round((width - sum(widths) - (b.cols.length - 1) * G.gapX) / 2);
    let bandH = 0;
    b.cols.forEach((cols, k) => {
      const lane = model.lanes[b.from + k];
      const w = widths[k];
      const { cells, rows } = place(lane.tiles, cols);
      const h = laneH(rows, !lane.tiles.length);
      const nodes = lane.tiles.map((tile, i) => node(tile, x + G.pad + (cells[i] % cols) * G.pitchX, y + G.head + G.tab + Math.floor(cells[i] / cols) * G.pitchY));

      const plates = [];
      nodes.forEach((nd, i) => {
        if (!nd.plate) return;
        const open = plates[plates.length - 1];
        if (open && open.plate === nd.plate && nodes[i - 1].plate === nd.plate && cells[i] % cols !== 0 && cells[i - 1] === cells[i] - 1) open.w = nd.x + nd.w + 3 - open.x;
        else plates.push({ x: nd.x - 3, y: nd.y - G.tab, w: nd.w + 6, h: nd.h + G.tab + 3, plate: nd.plate, name: nd.plateLabel });
      });

      const pill = `${lane.count}`;
      const pillW = Math.round(textWidth(pill, 11) + 16);
      const room = w - 2 * G.pad - 30;
      lanes.push({
        id: lane.id, prefixId: lane.prefixId, quiet: lane.quiet, edge: lane.edge, band: bi, x, y, w, h, headH: G.head, cols, rows, name: lane.name, cidr: lane.cidr, count: lane.count,
        title: fit(lane.name, room - pillW - 8, 13.5), sub: fit(lane.sub.filter((part) => part !== lane.name).join('・'), room, 11),
        pill, pillW, empty: lane.tiles.length ? '' : '登録なし', nodes, plates: plates.map((p) => ({ ...p, label: fit(p.name, p.w - 12, 10) })),
      });
      x += w + G.gapX;
      bandH = Math.max(bandH, h);
    });
    bands.push({ y, h: bandH });
    y += bandH + G.gapY;
  });
  if (plan.length) y -= G.gapY;

  let router = null;
  let internet = null;
  const edges = [];
  if (hero) {
    const bs = 56;
    const by = y0 + 58;
    const room = Math.max(48, Math.min(190, width - margin - (cx + bs / 2 + 12)));
    const label = fit(hero.short || hero.name, room, 13.5);
    const sub = fit(hero.ip, room, 11, true);
    const textW = Math.ceil(Math.max(textWidth(label, 13.5), textWidth(sub, 11, true), 48));
    router = {
      ...hero, hero: true, bs, bx: cx - bs / 2, by, cx, cy: by + bs / 2, label, sub,
      x: cx - bs / 2 - 6, y: by - 6, w: bs + 12 + 12 + textW, h: bs + 12,
    };
    if (model.uplink) internet = { cx, cy: y0 + 22, r: 15, y1: y0 + 37, y2: by, label: fit(model.uplink, width / 2 - 40, 11.5) };
    const out = by + bs;
    const riser = Math.round(margin / 2);
    for (const lane of lanes) {
      if (!lane.edge) continue;
      const lx = Math.round(lane.x + lane.w / 2);
      const bus = bands[lane.band].y - 20;
      const points = lane.band === 0
        ? [[cx, out], [cx, bus], [lx, bus], [lx, lane.y]]
        : [[cx, out], [cx, bands[0].y - 20], [riser, bands[0].y - 20], [riser, bus], [lx, bus], [lx, lane.y]];
      edges.push({ laneId: lane.id, d: route(points), dashed: lane.edge === 'dashed', x: lx, y: lane.y });
    }
  }

  const title = { x: margin, y: y0 + 28, text: fit(model.name, hero ? Math.max(60, width / 2 - margin - 60) : width - 2 * margin, 17), count: `${model.count} 件` };
  const bottom = lanes.length ? y : hero ? y0 + 126 : y0 + 52;
  return { id: model.id, title, internet, router, lanes, edges, top: y0, bottom };
}

export function layout(model, W) {
  const width = Math.max(300, Math.floor(W));
  const narrow = width < 600;
  const sections = [];
  let y = narrow ? 4 : 12;
  for (const section of model.sections) {
    sections.push(layoutSection(section, width, y));
    y = sections[sections.length - 1].bottom + 48;
  }

  const nodes = sections.flatMap((s) => [...(s.router ? [s.router] : []), ...s.lanes.flatMap((l) => l.nodes)]);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const curve = (a, b) => {
    const dy = b.cy - a.cy;
    return Math.abs(dy) < 1
      ? `M${a.cx} ${a.cy}Q${(a.cx + b.cx) / 2} ${a.cy - 60} ${b.cx} ${b.cy}`
      : `M${a.cx} ${a.cy}C${a.cx} ${a.cy + dy / 2} ${b.cx} ${b.cy - dy / 2} ${b.cx} ${b.cy}`;
  };
  const legs = nodes.flatMap((n) => {
    const home = n.leg ? byKey.get(n.homeKey) : null;
    return home ? [{ itemKey: n.itemKey, d: curve(home, n) }] : [];
  });
  const homes = new Map(nodes.filter((n) => !n.leg).map((n) => [n.itemKey, n]));
  let trunks = 0;
  const wires = model.cables.flatMap((c) => {
    const [a, b] = [homes.get(c.a), homes.get(c.b)].sort((p, q) => p?.cy - q?.cy || p?.cx - q?.cx);
    if (!a || !b) return [];
    if (!c.trunk || !a.hero || !b.hero) return [{ ...c, trunk: false, d: curve(a, b) }];
    const side = width - (narrow ? 5 : 12) - 4 * trunks++;   // down the right margin, clear of the lanes
    return [{ ...c, d: route([[a.x + a.w, a.cy], [side, a.cy], [side, b.cy], [b.x + b.w, b.cy]]) }];
  });
  return { width, height: Math.max(sections.length ? y - 48 + (narrow ? 12 : 24) : 0, 160), narrow, sections, nodes, legs, wires };
}
