import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { loadInventory, reduceInventory, parseCidr, ipNum, RESOURCES } from '../netbox_home_map/static/netbox_home_map/data.js';
import { buildMap, haystack, familyCounts } from '../netbox_home_map/static/netbox_home_map/model.js';
import { layout } from '../netbox_home_map/static/netbox_home_map/layout.js';
import { rows } from './fixture.mjs';

const inv = reduceInventory(structuredClone(rows));
const item = (name) => inv.items.find((i) => i.name === name);
const net = (id) => inv.prefixes.find((p) => p.id === id);
const lane = (model, id) => model.sections.flatMap((s) => s.lanes).find((l) => l.id === id);
const names = (l) => l.tiles.map((t) => t.name);

test('addresses and prefixes', () => {
  assert.equal(ipNum('10.0.0.1'), 167772161);
  for (const bad of ['10.0.0', '10.0.0.256', 'fd00::1', '', null]) assert.equal(ipNum(bad), null);
  assert.deepEqual(parseCidr('10.1.10.77/24'), { lo: ipNum('10.1.10.0'), hi: ipNum('10.1.10.255'), len: 24 });
  assert.equal(parseCidr('0.0.0.0/0').hi, 2 ** 32 - 1);
  for (const bad of ['10.0.0.0', '10.0.0.0/33', '10.0.0.0/', 'fd00::/64']) assert.equal(parseCidr(bad), null);
});

test('types come from the role the owner gave', () => {
  assert.deepEqual(['gw1', 'sw1', 'pve1', 'nas1.home.example', 'k3s-1', 'dns1', 'Example Model X (7)', 'K3s の入口', 'lamp-1.home.example'].map((n) => item(n).type),
    ['router', 'switch', 'hypervisor', 'nas', 'k8s', 'vm', 'unknown', 'vip', 'address']);
  assert.equal(item('Example Model X (7)').typeLabel, '温室の制御盤');
  const only = (role, more = {}) => reduceInventory({ devices: [{ id: 1, name: 'x', role, ...more }], vms: [] }).items[0].type;
  assert.equal(only({ name: 'SwitchBot', slug: 'switchbot' }), 'unknown');
  assert.equal(only({ name: 'Map display', slug: 'map-display' }), 'unknown');
  assert.equal(only({ name: 'AP', slug: 'ap' }), 'ap');
  assert.equal(reduceInventory({ devices: [{ id: 1, name: 'x' }], vms: [{ id: 1, name: 'v', device: { id: 1 } }] }).items[0].type, 'hypervisor');
});

test('an address is an item of its own only when nothing owns it', () => {
  assert.equal(inv.items.filter((i) => i.primaryIp === '10.1.20.31').length, 2);          // the VM, and the one in the other VRF
  assert.equal(inv.items.some((i) => i.primaryIp === '10.1.30.42'), false);               // deprecated
  assert.equal(item('10.1.30.41').kind, 'ip');
  assert.equal(item('DNS VRRP').typeLabel, 'VIP');
  assert.deepEqual(item('DNS VRRP').services.map((s) => s.ports), [['udp/53']]);
});

test('an address lies in the smallest prefix of its own VRF, a container only as a last resort', () => {
  assert.equal(item('K3s の入口').addresses[0].prefixId, 3);
  assert.equal(item('lab-1').addresses[0].prefixId, 8);
  assert.equal(item('outside').addresses[0].prefixId, null);
  const r = reduceInventory({ prefixes: [rows.prefixes[0]], ips: [{ id: 1, address: '10.1.99.1/32' }] });
  assert.equal(r.items[0].addresses[0].prefixId, 1);
  assert.deepEqual(names(lane(buildMap(r), 1)), ['10.1.99.1']);
});

test('the site of a prefix: scope, VLAN, VLAN group, words, container, then the devices in it', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((id) => net(id).siteId), [1, 1, 1, 1, 1, 2, null]);
  const scoped = structuredClone(rows);
  Object.assign(scoped.prefixes[1], { scope_type: 'dcim.site', scope_id: 2 });
  assert.equal(reduceInventory(scoped).prefixes.find((p) => p.id === 2).siteId, 2);
  const votes = structuredClone(rows);
  votes.vlans = [];
  votes.prefixes = [{ ...rows.prefixes[1], vlan: null }];
  assert.equal(reduceInventory(votes).prefixes[0].siteId, 1);
});

test('services: port mappings, and protocol + ports from before 4.7', () => {
  assert.deepEqual(item('dns1').services[0].ports, ['tcp/53', 'udp/53']);
  assert.deepEqual(item('pve1').services[0].ports, ['tcp/8006']);
});

test('the map: a section per site, the router on top, a node per lane', () => {
  const m = buildMap(inv);
  assert.deepEqual(m.sections.map((s) => s.name), ['本社', '支社', '拠点の登録なし']);
  assert.equal(m.sections[0].spine.name, 'gw1');
  assert.equal(m.sections[0].uplink, '光回線');
  assert.equal(m.sections[1].spine.name, 'gw2');
  assert.deepEqual([2, 3, 4, 6, 7].map((id) => lane(m, id).edge), ['solid', 'solid', 'dashed', 'dashed', null]);
  assert.equal(lane(m, 1), undefined);                                                      // an empty container is not a segment
  assert.deepEqual(names(lane(m, 2)), ['sw1', 'pve1', 'pve2', 'build1', 'nas1.home.example']);
  const nas = m.sections[0].lanes.flatMap((l) => l.tiles).filter((t) => t.name.startsWith('nas1'));
  assert.deepEqual(nas.map((t) => [t.leg, t.realIp]), [[false, '10.1.10.20'], [true, '10.1.20.20']]);
  assert.deepEqual(lane(m, 'noip-2').tiles.map((t) => t.ip), ['IP なし']);
  assert.deepEqual(names(lane(m, 'loose-0')), ['outside']);
  assert.equal(lane(buildMap(reduceInventory({ ...structuredClone(rows), devices: rows.devices.slice(0, 6) })), 'noip-2'), undefined);   // no box for the router on top
  assert.equal(lane(m, 3).tiles.find((t) => t.name === 'old1').active, false);
  // Every item is on the map exactly once as itself.
  const homes = m.sections.flatMap((s) => [s.spine?.itemKey, ...s.lanes.flatMap((l) => l.tiles.filter((t) => !t.leg).map((t) => t.itemKey))]).filter(Boolean);
  assert.deepEqual([...homes].sort(), inv.items.map((i) => i.key).sort());
});

test('a guest stands on its host\'s plate, also in a lane without the host', () => {
  const tiles = lane(buildMap(inv), 3).tiles;
  assert.deepEqual(['k3s-1', 'dns1', 'k3s-2', 'old1'].map((n) => tiles.find((t) => t.name === n).plateLabel), ['pve1', 'pve1', 'pve2', '']);
  assert.ok(Math.abs(tiles.findIndex((t) => t.name === 'k3s-1') - tiles.findIndex((t) => t.name === 'dns1')) === 1);
});

test('choosing a site and hiding things', () => {
  const west = buildMap(inv, { site: 2 });
  assert.deepEqual(west.sections.map((s) => s.name), ['支社']);
  assert.equal(west.cables.length, 0);
  const tight = buildMap(inv, { showLoose: false, showEmpty: false });
  assert.equal(tight.sections.flatMap((s) => s.lanes).some((l) => !l.tiles.length), false);
  assert.equal([...tight.shown].some((k) => inv.items.find((i) => i.key === k).type === 'address'), false);
  assert.ok([...tight.shown].some((k) => inv.items.find((i) => i.key === k).type === 'vip'));
});

test('cables join devices; a circuit is an uplink, an open end is ignored', () => {
  const m = buildMap(inv);
  assert.deepEqual(m.cables.map((c) => [[c.a, c.b].sort(), c.trunk]), [[['device-1', 'device-2'], false], [['device-1', 'device-6'], true], [['device-2', 'device-3'], false]]);
  assert.deepEqual(item('sw1').cables.map((c) => [c.port, c.peerPort]), [['Gi0/1', 'LAN'], ['Gi0/10', 'eno1']]);
  assert.deepEqual(item('gw1').circuits, [{ name: '光回線', provider: 'Example ISP', port: 'WAN' }]);
});

test('layout: nothing overlaps, everything is inside, at any width', () => {
  const m = buildMap(inv);
  for (const w of [320, 480, 700, 1000, 1500, 2400]) {
    const L = layout(m, w);
    const boxes = L.sections.flatMap((s) => s.lanes);
    for (const b of boxes) {
      assert.ok(b.x >= 0 && b.x + b.w <= L.width + 0.5, `${w}: ${b.name}`);
      for (const n of b.nodes) assert.ok(n.x >= b.x && n.x + n.w <= b.x + b.w && n.y + n.h <= b.y + b.h, `${w}: ${n.name}`);
      for (const p of b.plates) assert.ok(p.y >= b.y + b.headH - 1 && p.y + p.h <= b.y + b.h, `${w}: plate ${p.name}`);
    }
    for (const list of [boxes, L.nodes]) {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]];
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${w}: ${a.name} / ${b.name}`);
      }
    }
    assert.equal(L.nodes.length, m.sections.reduce((n, s) => n + (s.spine ? 1 : 0) + s.lanes.reduce((k, l) => k + l.tiles.length, 0), 0));
    for (const wire of [...L.wires, ...L.legs]) assert.doesNotMatch(wire.d, /NaN|undefined/);
  }
});

test('an empty NetBox draws an empty map', () => {
  const empty = reduceInventory({});
  const m = buildMap(empty);
  assert.deepEqual(m.sections, []);
  assert.ok(layout(m, 800).height > 0);
});

test('search text and counts', () => {
  const nas = haystack(item('nas1.home.example'), inv);
  for (const word of ['nas1', '10.1.20.20', 'server', 'ストレージ', 'r1']) assert.ok(nas.includes(word), word);
  assert.ok(haystack(item('dns1'), inv).includes('udp/53'));
  assert.equal(familyCounts(inv.items).reduce((n, f) => n + f.count, 0), inv.items.length);
});

test('text is shown without control or direction characters', () => {
  const r = reduceInventory({ devices: [{ id: 1, name: 'a\u202eb\u0000c' }] });
  assert.equal(r.items[0].name, 'a b c');
});

// ---- cases that once went wrong ----

const site = (id, name, slug) => ({ id, name, slug });
const router = (id, at, ip) => ({ id, name: `gw${id}`, status: { value: 'active' }, role: { name: 'ルーター', slug: 'router' }, site: at, primary_ip4: ip ? { address: ip } : null });
const wire = (a, b) => ({ id: 1, a_terminations: [{ object: { name: 'wg0', device: { id: a } } }], b_terminations: [{ object: { name: 'wg0', device: { id: b } } }] });

test('a router stands on top of its site once, wherever its primary address lies', () => {
  const [a, b] = [site(1, '本社', 'hq'), site(2, '支社', 'branch')];
  for (const ip of ['10.1.10.9/24', '203.0.113.5/32']) {   // in the other site's prefix; in no prefix at all
    const r = reduceInventory({ sites: [a, b], devices: [router(1, a, '10.1.10.1/24'), router(2, b, ip)], cables: [wire(1, 2)], prefixes: [{ id: 1, prefix: '10.1.10.0/24', status: { value: 'active' }, scope_type: 'dcim.site', scope_id: 1 }] });
    const L = layout(buildMap(r), 1000);
    assert.deepEqual(L.nodes.filter((n) => !n.leg).map((n) => n.key).sort(), ['device-1@spine', 'device-2@spine'], ip);
    assert.deepEqual(L.wires.map((w) => w.trunk), [true], ip);
  }
});

test('a site name inside another one, and a prefix scoped to a location', () => {
  const sites = [site(1, '札幌', 'sapporo'), site(2, '札幌別館', 'sapporo-annex'), site(3, '福岡', 'fukuoka')];
  const of = (more, extra = {}) => reduceInventory({ sites, prefixes: [{ id: 1, prefix: '10.0.0.0/24', status: { value: 'active' }, ...more }], ...extra }).prefixes[0].siteId;
  assert.equal(of({ description: '札幌別館の LAN' }), 2);
  assert.equal(of({ description: 'sapporo LAN' }), 1);
  assert.equal(of({ description: '札幌と福岡の間' }), null);
  assert.equal(of({ description: '福岡への回線', scope_type: 'dcim.location', scope_id: 7 }, { locations: [{ id: 7, site: { id: 1 } }] }), 1);
});

test('a device of a site stays in it without a documented prefix, and with IPv6 only', () => {
  const home = site(1, '本社', 'hq');
  const r = reduceInventory({ sites: [home], devices: [{ id: 1, name: 'nas', site: home, primary_ip4: { address: '192.168.7.7/24' } }, { id: 2, name: 'v6box', site: home, primary_ip6: { address: '2001:db8::9/64' } }] });
  const m = buildMap(r, { site: 1 });
  assert.deepEqual(m.sections[0].lanes.map((l) => [l.name, l.tiles[0].name, l.tiles[0].realIp]).sort(), [['IPv4 アドレス未登録', 'v6box', '2001:db8::9'], ['プレフィックス未登録', 'nas', '192.168.7.7']]);
});

test('an address assigned to something that cannot be read is not called free', () => {
  const r = reduceInventory({ ips: [{ id: 1, address: '10.0.0.5/24', assigned_object_type: 'dcim.interface', assigned_object: { name: 'eth0', device: { id: 9, name: 'hidden1' } } }] });
  assert.deepEqual([r.items[0].name, r.items[0].typeLabel], ['hidden1', '割り当て済みの IP']);
});

test('thousands of addresses are handled in well under a second', () => {
  const ips = Array.from({ length: 10000 }, (_, i) => ({ id: i + 1, address: `10.${i >> 14}.${(i >> 8) & 63}.${i & 255}/8` }));
  const t0 = performance.now();
  const m = buildMap(reduceInventory({ ips, prefixes: [{ id: 1, prefix: '10.0.0.0/8', status: { value: 'active' } }] }));
  assert.equal(m.shown.size, 10000);
  assert.ok(performance.now() - t0 < 1500);
});

// ---- reading ----

const byPath = Object.fromEntries(RESOURCES.map((r) => [`/netbox/api/${r.path}/`, r.key]));
const server = ({ page = 3, deny = [], log = [] } = {}) => async (url, options) => {
  const u = new URL(url, 'http://x');
  const key = byPath[u.pathname];
  log.push({ key, options });
  if (deny.includes(key)) return new Response('{}', { status: 403 });
  const from = Number(u.searchParams.get('offset'));
  const all = rows[key];
  return Response.json({ count: all.length, next: from + page < all.length ? 'http://elsewhere.example/next' : null, results: all.slice(from, from + page) });
};

test('reading: every page, below the base path, GET with the session only', async () => {
  const log = [];
  const { inventory, problems, missing } = await loadInventory({ base: '/netbox/', fetchImpl: server({ log }) });
  assert.deepEqual([problems, missing], [[], []]);
  assert.deepEqual((await loadInventory({ base: '/netbox/', fetchImpl: server({ deny: ['devices', 'vlans'] }) })).missing, ['devices']);
  assert.deepEqual(inventory, inv);
  assert.ok(log.every((l) => l.key && !l.options.method && l.options.credentials === 'same-origin' && !l.options.headers.Authorization));
});

test('reading: a missing permission costs detail, not the map', async () => {
  const { inventory, problems } = await loadInventory({ base: '/netbox/', fetchImpl: server({ deny: ['services', 'vlans', 'sites', 'cables'] }) });
  assert.deepEqual(problems, ['拠点: 閲覧権限がありません', 'VLAN: 閲覧権限がありません', 'サービス: 閲覧権限がありません', 'ケーブル: 閲覧権限がありません']);
  assert.ok(buildMap(inventory).sections.some((s) => s.name === '本社'));   // the devices still name their site
});

test('reading: nothing readable is an error with a reason', async () => {
  await assert.rejects(loadInventory({ base: '/netbox/', fetchImpl: server({ deny: RESOURCES.map((r) => r.key) }) }), /権限がありません/);
  await assert.rejects(loadInventory({ base: '/netbox/', fetchImpl: async () => { throw new TypeError('x'); } }), /接続できませんでした/);
  await assert.rejects(loadInventory({ base: '/netbox/', fetchImpl: async () => new Response('<html>') }), /応答を読み取れません/);
});

// ---- the package ----

test('every module is loaded with the version of the package, so that an update never mixes old and new files', () => {
  const root = new URL('../netbox_home_map/', import.meta.url);
  const version = /'(.+)'/.exec(readFileSync(new URL('version.py', root), 'utf8'))[1];
  for (const f of readdirSync(new URL('static/netbox_home_map/', root)).filter((n) => n.endsWith('.js'))) {
    const src = readFileSync(new URL(`static/netbox_home_map/${f}`, root), 'utf8');
    for (const [, spec] of src.matchAll(/from '(.+?)'/g)) assert.match(spec, new RegExp(`^\\./[\\w-]+\\.js\\?v=${version.replaceAll('.', '\\.')}$`), f);
    assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|document\.write|eval\(/, f);
  }
});

test('every glyph that can be asked for is in the sprite', async () => {
  const { TYPES } = await import('../netbox_home_map/static/netbox_home_map/data.js');
  const sprite = readFileSync(new URL('../netbox_home_map/templates/netbox_home_map/sprite.html', import.meta.url), 'utf8');
  for (const id of [...Object.keys(TYPES).filter((t) => t !== 'address'), 'globe', 'link', 'cloud', 'net', 'plus', 'minus', 'fit', 'back']) assert.ok(sprite.includes(`id="nhm-${id}"`), id);
});
