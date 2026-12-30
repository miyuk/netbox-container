// The page: reads NetBox, then keeps the toolbar, the map and the side panel in step with what is chosen.

import { h, icon, swap } from './dom.js?v=0.1.0';
import { loadInventory, pageOf } from './data.js?v=0.1.0';
import { buildMap, familyCounts, haystack, inUse, tokensOf } from './model.js?v=0.1.0';
import { createMap } from './map.js?v=0.1.0';

const readFlag = (key, fallback) => {
  try { return (localStorage.getItem(`nhm-${key}`) ?? String(Number(fallback))) === '1'; } catch { return fallback; }
};
const writeFlag = (key, on) => {
  try { localStorage.setItem(`nhm-${key}`, on ? '1' : '0'); } catch { /* private window: the choice lasts as long as the page */ }
};

function start(root) {
  const base = root.dataset.base || '/';
  const ui = { site: null, query: '', family: '', selected: null, loose: readFlag('loose', true), empty: readFlag('empty', true), cables: readFlag('cables', false) };
  let inventory = null;
  let problems = [];
  let missing = [];
  let failure = '';        // why the last reload brought nothing new
  let loading = false;
  let sites = [];          // every section there is, whatever is shown
  let model = null;
  let byKey = new Map();
  let hay = new Map();
  let visible = new Set();
  let loadedAt = null;
  const stacked = matchMedia('(max-width: 991px)');   // the panel stands below the map (home-map.css)

  // The address of the page says which site and item are open, so that it can be bookmarked and sent.
  const readAddress = () => {
    const q = new URLSearchParams(location.search);
    ui.site = /^\d+$/.test(q.get('site') ?? '') ? Number(q.get('site')) : null;
    ui.selected = q.get('item');
  };
  const writeAddress = () => {
    const q = new URLSearchParams(location.search);
    for (const [key, value] of [['site', ui.site], ['item', ui.selected]]) { if (value === null) q.delete(key); else q.set(key, value); }
    const text = q.toString();
    history.replaceState(history.state, '', `${location.pathname}${text ? `?${text}` : ''}`);
  };

  // ---- frame --------------------------------------------------------------------------------------------------

  const search = h('input', { type: 'search', class: 'form-control', placeholder: '名前・IP・役割・サービスで検索', 'aria-label': 'マップ内を検索', autocomplete: 'off', spellcheck: 'false' });
  const siteBar = h('div', { class: 'nhm-switch', role: 'group', 'aria-label': '拠点' });
  const toggle = (key, label) => {
    const box = h('input', { type: 'checkbox', class: 'form-check-input', checked: ui[key], onchange: () => { ui[key] = box.checked; writeFlag(key, box.checked); update(); } });
    return h('label', { class: 'nhm-check' }, box, label);
  };
  const reload = h('button', { type: 'button', class: 'btn', onclick: () => load() }, '再読み込み');
  const legend = h('div', { class: 'nhm-legend', role: 'group', 'aria-label': '種類で絞り込む' });
  const notice = h('div', { class: 'alert alert-warning nhm-notice', role: 'alert', hidden: true });
  const stage = h('div', { class: 'nhm-map' });
  const panel = h('aside', { class: 'nhm-panel', 'aria-label': '登録内容' });
  const status = h('p', { class: 'nhm-status', role: 'status' });
  const map = createMap(stage, { onSelect: (key) => { select(key === ui.selected ? null : key); if (ui.selected && stacked.matches) panel.querySelector('.nhm-head').scrollIntoView({ block: 'nearest' }); }, hrefOf: (id) => base + pageOf('prefix', id) });

  let typing = 0;
  const applyQuery = () => { clearTimeout(typing); ui.query = search.value; update(); };
  search.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(applyQuery, 120); });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;   // (that Enter only ends a kana conversion)
    e.preventDefault();
    applyQuery();
    const first = model?.order.find((key) => visible.has(key) && model.shown.has(key));
    if (first && ui.query.trim()) select(first, true);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.selected && e.target !== search) select(null);
  });

  function mount() {
    root.replaceChildren(
      h('div', { class: 'nhm-bar' }, h('h1', { class: 'nhm-title' }, 'ネットワークマップ'), siteBar, search,
        h('div', { class: 'nhm-checks' }, toggle('loose', 'IP のみの登録'), toggle('empty', '空のセグメント'), toggle('cables', '配線')), reload),
      notice, legend, h('div', { class: 'nhm-main' }, stage, panel), status);
  }

  // ---- parts --------------------------------------------------------------------------------------------------

  const pressed = (on) => (on ? 'true' : 'false');

  function drawBar() {
    swap(siteBar, [{ id: null, name: 'すべて' }, ...sites].map((s) => h('button', {
      type: 'button', 'aria-pressed': pressed(ui.site === s.id), data: { fk: `site:${s.id}` },
      onclick: () => { ui.site = s.id; if (ui.selected && !siteHas(ui.selected)) ui.selected = null; map.reset(); update(); },
    }, s.name)));
    siteBar.hidden = sites.length < 2;
    const counts = familyCounts([...model.shown].map((k) => byKey.get(k)));
    swap(legend, counts.map((f) => h('button', {
      type: 'button', class: `nhm-chip fam-${f.id}`, 'aria-pressed': pressed(ui.family === f.id), data: { fk: `fam:${f.id}` },
      onclick: () => { ui.family = ui.family === f.id ? '' : f.id; update(); },
    }, h('span', { class: 'swatch', 'aria-hidden': 'true' }), f.label, h('span', { class: 'n' }, String(f.count)))));
  }
  const siteHas = (key) => buildMap(inventory, { site: ui.site, showLoose: ui.loose, showEmpty: ui.empty }).shown.has(key);

  const typeIcon = (item) => h('span', { class: `nhm-ibadge fam-${item.family}` }, icon(item.type === 'address' ? 'globe' : item.type));
  const itemButton = (item, note) => h('button', { type: 'button', class: 'nhm-item', data: { fk: `item:${item.key}` }, onclick: () => select(item.key, true) },
    typeIcon(item), h('span', { class: 'nhm-item-text' }, h('strong', {}, item.name), h('small', {}, note)));
  const statusBadge = (item) => item.statusLabel && h('span', { class: ['nhm-state', !inUse(item) && 'is-idle'] }, `登録上: ${item.statusLabel}`);

  function drawList() {
    const list = model.order.filter((k) => model.shown.has(k) && visible.has(k)).map((k) => byKey.get(k));
    const filtered = Boolean(ui.query.trim() || ui.family);
    swap(panel,
      h('h2', {}, filtered ? `一致 ${list.length} 件` : `登録 ${list.length} 件`),
      list.length ? h('ul', { class: 'nhm-list' }, list.map((i) => h('li', {}, itemButton(i, [i.typeLabel, i.primaryIp || i.addresses[0]?.ip || 'IP 未登録', !inUse(i) && i.statusLabel].filter(Boolean).join('・')))))
        : h('p', { class: 'nhm-none' }, '条件に合う登録はありません。', filtered && h('button', { type: 'button', class: 'btn btn-link', onclick: clearFilter }, '絞り込みを解除')));
  }

  function clearFilter() {
    ui.query = search.value = '';
    ui.family = '';
    update();
    search.focus();
  }

  function drawDetail(item) {
    const nets = new Map(inventory.prefixes.map((p) => [p.id, p]));
    const siteName = inventory.sites.find((s) => s.id === item.siteId)?.name;
    const host = item.hostKey ? byKey.get(item.hostKey) : null;
    const guests = inventory.items.filter((i) => i.hostKey === item.key).sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
    const row = (label, value) => (value ? [h('dt', {}, label), h('dd', {}, value)] : null);
    const part = (title, list) => list.length > 0 && [h('h3', {}, title), h('ul', { class: 'nhm-list' }, list)];
    swap(panel,
      h('button', { type: 'button', class: 'nhm-back', data: { fk: 'back' }, onclick: () => select(null) }, icon('back'), '一覧'),
      h('div', { class: 'nhm-head' }, typeIcon(item), h('div', {}, h('h2', {}, item.name), h('p', {}, item.typeLabel)), statusBadge(item)),
      h('p', {}, h('a', { class: 'btn btn-primary', href: base + pageOf(item.kind, item.id), data: { fk: 'open' } }, 'NetBox で開く')),
      item.description && h('p', { class: 'nhm-desc' }, item.description),
      part('IP アドレス', item.addresses.map((a) => {
        const net = nets.get(a.prefixId);
        return h('li', { class: 'nhm-row' }, h('span', { class: 'mono' }, a.ip), h('small', {},
          [net?.name, a.iface, item.kind !== 'ip' && a.ip === item.primaryIp && item.addresses.length > 1 && 'プライマリー', a.status && a.status !== 'active' && a.statusLabel].filter(Boolean).join('・')));
      })),
      h('dl', {},
        row('DNS 名', item.dnsName && item.dnsName !== item.name ? item.dnsName : ''), row('機種', item.model), row('OS', item.platform), row('拠点', siteName),
        row('ラック', [item.rack, item.position !== null && `${item.position}U`].filter(Boolean).join(' ')), row('クラスター', item.cluster),
        row('タグ', item.tags.join('、')), row('回線', item.circuits.map((c) => [c.name, c.provider && `（${c.provider}）`].filter(Boolean).join('')).join('、'))),
      host && part('ホスト', [h('li', {}, itemButton(host, host.typeLabel))]),
      part(`仮想マシン ${guests.length} 台`, guests.map((g) => h('li', {}, itemButton(g, [g.typeLabel, g.primaryIp, !inUse(g) && g.statusLabel].filter(Boolean).join('・'))))),
      part(`サービス ${item.services.length} 件`, item.services.map((s) => h('li', { class: 'nhm-row' }, h('a', { href: `${base}ipam/services/${s.id}/`, title: s.description || null }, s.name), h('small', { class: 'mono' }, s.ports.join(' '))))),
      part(`ケーブル ${item.cables.length} 本`, item.cables.map((c) => {
        const peer = c.peerKey ? byKey.get(c.peerKey) : null;
        const text = `${c.port} → ${c.peerPort || '不明'}`;
        return h('li', {}, peer ? itemButton(peer, text) : h('span', { class: 'nhm-row' }, text));
      })));
  }

  // ---- state --------------------------------------------------------------------------------------------------

  const timeOf = (t) => t.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

  function update() {
    if (!inventory) return;
    model = buildMap(inventory, { site: ui.site, showLoose: ui.loose, showEmpty: ui.empty });
    if (ui.selected && !model.shown.has(ui.selected)) ui.selected = null;
    const tokens = tokensOf(ui.query);
    visible = new Set(inventory.items.filter((i) => (!ui.family || i.family === ui.family) && tokens.every((t) => hay.get(i.key).includes(t))).map((i) => i.key));
    drawBar();
    map.render(model, { selected: ui.selected, visible: (key) => visible.has(key), cables: ui.cables });
    if (ui.selected) drawDetail(byKey.get(ui.selected)); else drawList();
    const partial = problems.length ? `一部の登録を読み取れませんでした。${problems.join('、')}` : '';
    notice.textContent = failure ? `${failure} ${timeOf(loadedAt)} に読み込んだ内容を表示しています。` : partial;
    notice.hidden = !notice.textContent;
    status.textContent = `NetBox の登録内容を表示しています（${timeOf(loadedAt)} 時点）。機器が実際に動いているかは確認していません。実線はルーターの IP が登録済みのセグメント、点線は未登録のセグメントです。`;
    writeAddress();
  }

  function select(key, reveal = false) {
    const from = panel.contains(document.activeElement);
    ui.selected = key;
    if (key && !model.shown.has(key)) { ui.site = null; map.reset(); }   // a host or cable peer in another site
    update();
    panel.scrollTop = 0;
    if (key && reveal) {
      map.reveal(key);
      if (stacked.matches) stage.scrollIntoView({ block: 'nearest' });
    }
    if (from) (panel.querySelector('.nhm-back') ?? panel.querySelector('.nhm-item'))?.focus({ preventScroll: true });
  }

  async function load() {
    if (loading) return;
    loading = true;
    reload.setAttribute('aria-disabled', 'true');   // not `disabled`: that would drop the keyboard focus
    try {
      const read = await loadInventory({ base });
      const first = !inventory;
      // What could be read before and cannot now would vanish from the map: better the older, complete picture.
      if (!first && read.missing.some((key) => !missing.includes(key))) throw new Error(`一部の登録を読み取れませんでした（${read.problems.join('、')}）。`);
      ({ inventory, problems, missing } = read);
      failure = '';
      loadedAt = new Date();
      byKey = new Map(inventory.items.map((i) => [i.key, i]));
      hay = new Map(inventory.items.map((i) => [i.key, haystack(i, inventory)]));
      sites = buildMap(inventory).sections;
      if (!sites.some((s) => s.id === ui.site)) ui.site = null;
      if (first) mount();
      const wanted = ui.selected;
      update();
      if (first && wanted && ui.selected) map.reveal(ui.selected);
    } catch (err) {
      if (inventory) {   // keep what is on screen
        failure = err.message;
        update();
      } else {
        root.replaceChildren(h('div', { class: 'alert alert-danger', role: 'alert' }, h('p', {}, err.message), h('button', { type: 'button', class: 'btn', onclick: () => load() }, 'もう一度読み込む')));
      }
    } finally {
      loading = false;
      reload.removeAttribute('aria-disabled');
    }
  }

  readAddress();
  return load();
}

const root = document.getElementById('home-map');
if (root) start(root);
