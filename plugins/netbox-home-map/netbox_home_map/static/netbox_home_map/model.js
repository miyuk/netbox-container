// Inventory (data.js) -> what the map and the side panel show. Pure: no DOM, no network.

import { ipNum } from './data.js?v=0.1.0';

// What a node's colour means, in a fixed order. 'address' and 'other' are drawn neutral.
export const FAMILIES = [
  { id: 'infra', label: 'ネットワーク機器' },
  { id: 'hypervisor', label: 'ハイパーバイザー' },
  { id: 'vm', label: '仮想マシン' },
  { id: 'k8s', label: 'Kubernetes' },
  { id: 'server', label: 'サーバー・ストレージ' },
  { id: 'client', label: 'PC・モバイル' },
  { id: 'iot', label: 'IoT・家電' },
  { id: 'other', label: 'その他の機器' },
  { id: 'address', label: 'IP のみ・VIP' },
];

/** In use according to NetBox. (Whether it answers is not something NetBox knows.) */
export const inUse = (item) => item.status === 'active' || item.status === '';

const ORDER = ['router', 'switch', 'ap', 'hypervisor', 'k8s', 'vm', 'nas', 'server', 'unknown', 'pc', 'phone', 'tv', 'printer', 'camera', 'iot', 'vip', 'address'];
const natural = (a, b) => String(a).localeCompare(String(b), 'ja', { numeric: true });
const compareIp = (a, b) => (ipNum(a) ?? Infinity) - (ipNum(b) ?? Infinity) || natural(a, b);
const byRank = (a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || compareIp(a.primaryIp, b.primaryIp) || natural(a.name, b.name);

/** Map order: infrastructure, every hypervisor followed by its guests, everything else, addresses last. */
export function orderItems(items) {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const guests = new Map();
  for (const i of items) {
    if (!i.hostKey || !byKey.has(i.hostKey)) continue;
    if (!guests.has(i.hostKey)) guests.set(i.hostKey, []);
    guests.get(i.hostKey).push(i);
  }
  const out = [];
  for (const i of items.filter((x) => !(x.hostKey && byKey.has(x.hostKey))).sort((a, b) => {
    const infra = (x) => (x.family === 'infra' ? 0 : guests.has(x.key) || x.type === 'hypervisor' ? 1 : 2);
    return infra(a) - infra(b) || byRank(a, b);
  })) out.push(i, ...(guests.get(i.key) ?? []).sort(byRank));
  return out;
}

/** "pve1.lab.home.arpa" -> "pve1": tiles are narrow; the full name stays in the tooltip and the panel. */
export function shortName(name) {
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/i.test(name) && ipNum(name) === null ? name.split('.')[0] : name;
}

/** The address a device is drawn at: its primary one, or the first that lies in a documented prefix. */
export function homeAddress(item) {
  const usable = item.addresses.filter((a) => a.status !== 'deprecated' && ipNum(a.ip) !== null);
  return usable.find((a) => a.ip === item.primaryIp) ?? usable.find((a) => a.prefixId !== null) ?? usable[0] ?? null;
}

const OTHER = 0;   // the section for what no site claims
const laneIdOf = (a, item) => a?.prefixId ?? `${a ? 'loose' : 'noip'}-${item.siteId ?? OTHER}`;

/**
 * -> {sections: [{id, name, spine, uplink, lanes}], cables, total}
 * A section per site; in it the router ("spine") on top and a lane per prefix. A device is a full node in the lane
 * of its home address and a "leg" node in every other lane it has an address in.
 */
export function buildMap(inventory, { site = null, showLoose = true, showEmpty = true } = {}) {
  const items = orderItems(inventory.items.filter((i) => showLoose || i.type !== 'address'));
  const byKey = new Map(items.map((i) => [i.key, i]));
  const hosts = new Set(items.map((i) => i.hostKey).filter(Boolean));
  const siteName = new Map(inventory.sites.map((s) => [s.id, s.name]));

  const lanes = new Map();
  for (const p of inventory.prefixes) {
    lanes.set(p.id, {
      id: p.id, prefixId: p.id, siteId: p.siteId ?? OTHER, name: p.name, cidr: p.cidr, at: p.lo,
      notes: [p.vid ? `VLAN ${p.vid}` : '', p.vrfName ? `VRF ${p.vrfName}` : '', p.status !== 'active' ? p.statusLabel : ''].filter(Boolean),
      quiet: p.status !== 'active', container: p.container, tiles: [],
    });
  }
  const extraLane = (id, siteId, name) => {
    if (!lanes.has(id)) lanes.set(id, { id, prefixId: null, siteId, name, cidr: '', at: Infinity, notes: [], quiet: true, container: false, tiles: [] });
    return lanes.get(id);
  };

  // Which router stands on top of a site: the one with an address in most of its prefixes.
  const spines = new Map();
  for (const item of items) {
    if (item.type !== 'router' || item.siteId === null) continue;
    const reach = new Set(item.addresses.filter((a) => a.prefixId !== null && lanes.get(a.prefixId).siteId === item.siteId).map((a) => a.prefixId)).size;
    const best = spines.get(item.siteId);
    if (!best || reach > best.reach) spines.set(item.siteId, { item, reach });
  }
  const spineKeys = new Map([...spines].map(([siteId, s]) => [s.item.key, siteId]));

  for (const item of items) {
    const home = homeAddress(item);
    const homeLane = laneIdOf(home, item);
    const groups = new Map([[homeLane, home ? [home] : []]]);
    for (const a of item.addresses) {
      if (a === home || a.status === 'deprecated' || ipNum(a.ip) === null) continue;
      const id = laneIdOf(a, item);
      groups.set(id, [...(groups.get(id) ?? []), a]);
    }
    const host = item.hostKey ? byKey.get(item.hostKey) : null;
    const own = host ? host.key : hosts.has(item.key) ? item.key : null;
    for (const [id, list] of groups) {
      const siteId = lanes.get(id)?.siteId ?? item.siteId ?? OTHER;
      if (spineKeys.get(item.key) === siteId) continue;   // drawn on top of the site instead
      const lane = lanes.get(id) ?? extraLane(id, siteId, home ? 'プレフィックス未登録' : 'IPv4 アドレス未登録');
      const leg = id !== homeLane || spineKeys.has(item.key);   // the router's own node is the one on top of its site
      const ip = list[0]?.ip ?? item.addresses[0]?.ip ?? '';   // (IPv6, when that is all there is)
      lane.tiles.push({
        key: `${item.key}@${id}`, itemKey: item.key, name: item.name, short: shortName(item.name), ip: item.name === ip ? item.typeLabel : ip || 'IP なし', realIp: ip,
        extra: Math.max(0, list.length - 1), leg, homeKey: leg ? (spineKeys.has(item.key) ? `${item.key}@spine` : `${item.key}@${homeLane}`) : null,
        type: item.type, typeLabel: item.typeLabel, family: item.family, active: inUse(item), statusLabel: item.statusLabel,
        plate: own, plateLabel: own ? shortName((host ?? item).name) : '', hostName: host ? host.name : '', services: leg ? 0 : item.services.length,
      });
    }
  }

  const sections = [];
  for (const id of [...new Set([...lanes.values()].map((l) => l.siteId).concat([...spines.keys()], inventory.sites.map((s) => s.id)))]) {
    if (site !== null && id !== site) continue;
    const spine = spines.get(id)?.item ?? null;
    const mine = [...lanes.values()].filter((l) => l.siteId === id && (l.tiles.length || (showEmpty && !l.container)))
      .sort((a, b) => !a.tiles.length - !b.tiles.length || a.at - b.at || natural(a.name, b.name));
    if (!mine.length && !spine) continue;
    const ownTiles = mine.flatMap((l) => l.tiles).filter((t) => !t.leg);
    sections.push({
      id, name: siteName.get(id) ?? '拠点の登録なし', count: ownTiles.length + (spine ? 1 : 0),
      spine: spine ? {
        key: `${spine.key}@spine`, itemKey: spine.key, name: spine.name, short: shortName(spine.name), ip: (homeAddress(spine) ?? spine.addresses[0])?.ip ?? 'IP 未登録', realIp: (homeAddress(spine) ?? spine.addresses[0])?.ip ?? '',
        extra: 0, leg: false, homeKey: null, type: spine.type, typeLabel: spine.typeLabel, family: spine.family, active: inUse(spine), statusLabel: spine.statusLabel,
        plate: null, plateLabel: '', hostName: '', services: spine.services.length,
      } : null,
      uplink: spine?.circuits[0]?.name ?? '',
      lanes: mine.map((l) => {
        const gateway = spine?.addresses.find((a) => a.prefixId === l.prefixId && l.prefixId !== null && a.status !== 'deprecated')?.ip ?? '';
        return {
          ...l, sub: [l.cidr, ...l.notes, gateway && `ルーター ${gateway}`].filter(Boolean), count: l.tiles.filter((t) => !t.leg).length,
          // solid: the router has an address here. dashed: same site, but NetBox has no address of the router.
          edge: !spine || l.prefixId === null || l.quiet ? null : gateway ? 'solid' : 'dashed',
        };
      }),
    });
  }
  // The site with the most in it first; what belongs to no site last.
  sections.sort((a, b) => (a.id === OTHER) - (b.id === OTHER) || b.count - a.count || natural(a.name, b.name));

  const shown = new Set(sections.flatMap((s) => [s.spine?.itemKey, ...s.lanes.flatMap((l) => l.tiles.map((t) => t.itemKey))]).filter(Boolean));
  const cables = new Map();
  for (const item of items) {
    for (const c of item.cables) {
      if (!c.peerKey || c.peerKey === item.key || !shown.has(item.key) || !shown.has(c.peerKey)) continue;
      const pair = [item.key, c.peerKey].sort().join('|');
      if (!cables.has(pair)) cables.set(pair, { a: item.key, b: c.peerKey, ids: new Set() });
      cables.get(pair).ids.add(c.id);
    }
  }
  return {
    sections, shown, order: items.map((i) => i.key),
    cables: [...cables.values()].map(({ a, b, ids }) => ({ a, b, count: ids.size, trunk: spineKeys.has(a) && spineKeys.has(b) })),
  };
}

// ---- search and filter ----------------------------------------------------------------------------------------

export const tokensOf = (query) => String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);

/** Lower-cased text a search word is looked for in. */
export function haystack(item, inventory) {
  const nets = new Map(inventory.prefixes.map((p) => [p.id, p]));
  return [
    item.name, item.dnsName, item.typeLabel, item.statusLabel, item.model, item.platform, item.rack, item.cluster, item.description, ...item.tags,
    ...item.addresses.flatMap((a) => [a.ip, nets.get(a.prefixId)?.name]), ...item.services.flatMap((s) => [s.name, ...s.ports]),
  ].filter(Boolean).join('\n').toLowerCase();
}

export function familyCounts(items) {
  return FAMILIES.map((f) => ({ ...f, count: items.filter((i) => i.family === f.id).length })).filter((f) => f.count);
}
