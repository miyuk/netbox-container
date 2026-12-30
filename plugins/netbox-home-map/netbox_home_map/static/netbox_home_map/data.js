// Reading NetBox: the REST API of the site this page is on, with the session of whoever is looking (GET only).
// loadInventory() fetches, reduceInventory() is pure and turns API rows into what model.js works on.

const PAGE_SIZE = 500;
const MAX_PAGES = 40;
const TIMEOUT_MS = 30000;

const COMMON = 'id,name,display,status,role,site,platform,cluster,description,tags,primary_ip4,primary_ip6';

// `need`: without these there is no map worth drawing. The rest only adds detail.
export const RESOURCES = [
  { key: 'prefixes', path: 'ipam/prefixes', label: 'プレフィックス', need: true, fields: 'id,prefix,status,vrf,vlan,role,scope_type,scope_id,description' },
  { key: 'ips', path: 'ipam/ip-addresses', label: 'IP アドレス', need: true, fields: 'id,address,status,role,vrf,assigned_object_type,assigned_object_id,assigned_object,dns_name,description,tags' },
  { key: 'devices', path: 'dcim/devices', label: '機器', need: true, fields: `${COMMON},device_type,rack,position` },
  { key: 'vms', path: 'virtualization/virtual-machines', label: '仮想マシン', need: true, fields: `${COMMON},device` },
  { key: 'sites', path: 'dcim/sites', label: '拠点', fields: 'id,name,slug' },
  { key: 'locations', path: 'dcim/locations', label: 'ロケーション', fields: 'id,site' },
  { key: 'vlans', path: 'ipam/vlans', label: 'VLAN', fields: 'id,vid,name,site,group' },
  { key: 'services', path: 'ipam/services', label: 'サービス', fields: 'id,name,parent_object_type,parent_object_id,port_mappings,protocol,ports,description' },
  { key: 'cables', path: 'dcim/cables', label: 'ケーブル', fields: 'id,label,status,a_terminations,b_terminations' },
  { key: 'fhrp', path: 'ipam/fhrp-groups', label: 'FHRP グループ', fields: 'id,name,display,description' },
];

const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Text somebody typed, made safe to show: no control or bidi characters, bounded length. */
export function clean(value, max = 200) {
  const s = (typeof value === 'string' ? value : '').replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

class ReadError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

async function readAll(base, resource, { fetchImpl, signal }) {
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    // Pages are addressed by what has arrived so far: a server with a smaller MAX_PAGE_SIZE sends fewer rows.
    const url = `${base}api/${resource.path}/?limit=${PAGE_SIZE}&offset=${rows.length}&ordering=id&fields=${resource.fields}`;
    let res;
    try {
      res = await fetchImpl(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal });
    } catch (err) {
      throw new ReadError(err?.name === 'TimeoutError' ? '時間内に応答がありませんでした' : '接続できませんでした');
    }
    if (res.status === 401 || res.status === 403) throw new ReadError('閲覧権限がありません', res.status);
    if (!res.ok) throw new ReadError(`HTTP ${res.status} が返りました`, res.status);
    let body;
    try {
      body = await res.json();
    } catch {
      throw new ReadError('応答を読み取れませんでした');
    }
    if (!Array.isArray(body?.results)) throw new ReadError('応答の形式が想定と違います');
    rows.push(...body.results);
    if (!body.next || !body.results.length) return rows;
  }
  throw new ReadError('件数が多すぎます');
}

/** -> {inventory, problems: ['サービス: 閲覧権限がありません', ...], missing: keys of the needed resources that could
 *  not be read}. Throws when nothing useful could be read. */
export async function loadInventory({ base, fetchImpl = (...a) => fetch(...a), timeoutMs = TIMEOUT_MS }) {
  const signal = AbortSignal.timeout(timeoutMs);
  const raw = {};
  const failed = [];
  await Promise.all(RESOURCES.map(async (r) => {
    try {
      raw[r.key] = await readAll(base, r, { fetchImpl, signal });
    } catch (err) {
      raw[r.key] = [];
      failed.push({ r, err });
    }
  }));
  const needed = RESOURCES.filter((r) => r.need);
  if (needed.every((r) => failed.some((f) => f.r === r))) {
    const denied = failed.filter((f) => f.r.need).every((f) => f.err.status === 401 || f.err.status === 403);
    throw new Error(denied
      ? 'NetBox の登録内容を読む権限がありません。ログインし直すか、管理者に閲覧権限を確認してください。'
      : `NetBox の API を読み取れませんでした（${failed.find((f) => f.r.need).err.message}）。`);
  }
  const problems = RESOURCES.flatMap((r) => failed.filter((f) => f.r === r).map((f) => `${r.label}: ${f.err.message}`));
  return { inventory: reduceInventory(raw), problems, missing: needed.filter((r) => failed.some((f) => f.r === r)).map((r) => r.key) };
}

// ---- addresses ------------------------------------------------------------------------------------------------

export function ipNum(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip ?? '');
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.some((v) => v > 255) ? null : p[0] * 2 ** 24 + p[1] * 2 ** 16 + p[2] * 256 + p[3];
}

/** "10.0.0.0/8" -> {lo, hi, len}; null for anything else (IPv6 included: the map is drawn from IPv4). */
export function parseCidr(text) {
  const [ip, len] = String(text ?? '').split('/');
  const n = ipNum(ip);
  const bits = Number(len);
  if (n === null || !/^\d{1,2}$/.test(len ?? '') || bits > 32) return null;
  const size = 2 ** (32 - bits);
  const lo = Math.floor(n / size) * size;
  return { lo, hi: lo + size - 1, len: bits };
}

// ---- what kind of thing it is ---------------------------------------------------------------------------------

export const TYPES = {
  router: ['ルーター', 'infra'], switch: ['スイッチ', 'infra'], ap: ['アクセスポイント', 'infra'],
  hypervisor: ['ハイパーバイザー', 'hypervisor'], vm: ['仮想マシン', 'vm'], k8s: ['Kubernetes', 'k8s'],
  nas: ['ストレージ', 'server'], server: ['サーバー', 'server'], pc: ['PC', 'client'], phone: ['モバイル', 'client'],
  tv: ['テレビ', 'iot'], printer: ['プリンター', 'iot'], camera: ['カメラ', 'iot'], iot: ['IoT', 'iot'],
  vip: ['VIP', 'address'], address: ['IP アドレスのみ', 'address'], unknown: ['機器', 'other'],
};

// Tried in order against the role (slug and name): the owner's own words for what a device is.
const ROLE_RULES = [
  ['hypervisor', /hypervisor|ハイパーバイザ|proxmox|esxi|仮想化/i],
  ['k8s', /k3s|k8s|kube/i],
  ['ap', /access.?point|wireless|wi-?fi|アクセスポイント|無線|(^|[^a-z])ap([^a-z]|$)/i],
  ['switch', /switch(?!bot)|スイッチ/i],
  ['router', /router|ルータ|gateway|ゲートウェイ|firewall|ファイアウォール/i],
  ['nas', /storage|ストレージ|(^|[^a-z])nas([^a-z]|$)/i],
  ['printer', /printer|プリンタ/i],
  ['camera', /camera|カメラ/i],
  ['tv', /(^|[^a-z])tv([^a-z]|$)|television|テレビ/i],
  ['phone', /phone|mobile|tablet|スマートフォン|スマホ|タブレット/i],
  ['iot', /iot|sensor|センサ|smart.?home|家電/i],
  ['pc', /desktop|laptop|workstation|パソコン|(^|[^a-z])pc([^a-z]|$)/i],
  ['server', /server|サーバ/i],
];

function typeOf(kind, role, hostsVms) {
  const words = `${role?.slug ?? ''} ${role?.name ?? ''}`;
  if (kind === 'vm') return ROLE_RULES[1][1].test(words) ? 'k8s' : 'vm';
  const hit = ROLE_RULES.find(([, re]) => re.test(words));
  return hit ? hit[0] : hostsVms ? 'hypervisor' : 'unknown';
}

// ---- rows -> inventory ------------------------------------------------------------------------------------------

const PAGES = { device: 'dcim/devices', vm: 'virtualization/virtual-machines', ip: 'ipam/ip-addresses', prefix: 'ipam/prefixes' };
/** The NetBox page of an object, below the site's base path. */
export const pageOf = (kind, id) => `${PAGES[kind]}/${id}/`;

const PARENTS = { 'dcim.device': 'device', 'virtualization.virtualmachine': 'vm' };
const nameOf = (v) => clean(v?.name ?? v?.display ?? '', 80);
const vrfOf = (row) => row.vrf?.id ?? 0;
const lower = (v) => String(v ?? '').toLowerCase();

function portsOf(service) {
  if (Array.isArray(service.port_mappings) && service.port_mappings.length) return service.port_mappings.map((p) => clean(String(p), 24));
  const proto = clean(typeof service.protocol === 'string' ? service.protocol : service.protocol?.value ?? '', 8);   // before NetBox 4.7
  return (service.ports ?? []).map((p) => (proto ? `${proto}/${p}` : String(p)));
}

/** Which site a prefix belongs to, from the clearest statement to the weakest. null = NetBox does not say. */
function siteOfPrefix(p, { sites, vlans, prefixes, members }) {
  const known = (id) => (sites.some((s) => s.id === id) ? id : null);
  const named = (text) => {
    // The site whose name or slug occurs in the text. Inside a longer match ("札幌" in "札幌別館") a shorter one does
    // not count; two different sites say nothing.
    const words = sites.flatMap((s) => [s.name, s.slug].map(lower).filter((w) => w.length > 1 && lower(text).includes(w)).map((w) => ({ id: s.id, w })));
    const hits = new Set(words.filter((x) => !words.some((y) => y.w !== x.w && y.w.includes(x.w))).map((x) => x.id));
    return hits.size === 1 ? [...hits][0] : null;
  };
  for (let at = p; at; at = prefixes.filter((q) => q !== at && q.vrf === at.vrf && q.len < at.len && q.lo <= at.lo && q.hi >= at.hi).sort((a, b) => b.len - a.len)[0]) {
    const vlan = vlans.get(at.vlanId);
    const site = known(at.scopeSite) ?? known(vlan?.site?.id) ?? named(nameOf(vlan?.group)) ?? named(at.vlanName) ?? named(at.description);
    if (site !== null) return site;
  }
  const votes = new Map();
  for (const id of members.get(p.id) ?? []) if (known(id) !== null) votes.set(id, (votes.get(id) ?? 0) + 1);
  return [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
}

export function reduceInventory({ prefixes: prefixRows = [], ips = [], devices = [], vms = [], sites: siteRows = [], locations = [], vlans: vlanRows = [], services = [], cables = [], fhrp = [] }) {
  const hosts = new Set(vms.map((v) => v.device?.id).filter(Boolean));
  const items = new Map();

  const add = (kind, row) => {
    const type = typeOf(kind, row.role, hosts.has(row.id));
    items.set(`${kind}-${row.id}`, {
      key: `${kind}-${row.id}`, kind, id: row.id, name: clean(row.name ?? '', 80) || clean(row.display ?? '', 80) || `#${row.id}`,
      type, typeLabel: nameOf(row.role) || TYPES[type][0], family: TYPES[type][1],
      status: row.status?.value ?? '', statusLabel: clean(row.status?.label ?? '', 30),
      siteId: row.site?.id ?? null, model: [nameOf(row.device_type?.manufacturer), clean(row.device_type?.model ?? '', 80)].filter(Boolean).join(' '),
      platform: nameOf(row.platform), rack: nameOf(row.rack), position: row.position ?? null, cluster: nameOf(row.cluster),
      hostKey: kind === 'vm' && row.device?.id ? `device-${row.device.id}` : null,
      description: clean(row.description ?? ''), tags: (row.tags ?? []).map(nameOf).filter(Boolean),
      primaryIp: String(row.primary_ip4?.address ?? row.primary_ip6?.address ?? '').split('/')[0], addresses: [], services: [], cables: [], circuits: [],
    });
  };
  for (const row of devices) add('device', row);
  for (const row of vms) add('vm', row);
  for (const item of items.values()) if (item.hostKey && !items.has(item.hostKey)) item.hostKey = null;   // a host this user may not see

  // Addresses: on an interface they belong to its device or VM; on their own they are items themselves.
  const groups = new Map(fhrp.map((g) => [g.id, g]));
  const taken = new Set();
  const loose = [];
  for (const row of ips) {
    const [ip, mask] = String(row.address ?? '').split('/');
    if (!ip) continue;
    const o = row.assigned_object;
    const owner = items.get(o?.device?.id ? `device-${o.device.id}` : o?.virtual_machine?.id ? `vm-${o.virtual_machine.id}` : '');
    if (owner) {
      owner.addresses.push({ ip, mask, vrf: vrfOf(row), iface: nameOf(o), status: row.status?.value ?? '', statusLabel: clean(row.status?.label ?? '', 30) });
      taken.add(`${vrfOf(row)}|${ip}`);
    } else if (row.status?.value !== 'deprecated') loose.push({ row, ip, mask, owner: nameOf(o?.device ?? o?.virtual_machine) });
  }
  // A primary address whose record this user may not see is still named by the device itself.
  for (const item of items.values()) {
    if (item.primaryIp && !item.addresses.some((a) => a.ip === item.primaryIp)) item.addresses.unshift({ ip: item.primaryIp, mask: '', vrf: 0, iface: '', status: '', statusLabel: '' });
  }
  for (const { row, ip, mask, owner } of loose) {
    if (taken.has(`${vrfOf(row)}|${ip}`)) continue;
    const group = row.assigned_object_type === 'ipam.fhrpgroup' ? groups.get(row.assigned_object_id) : null;
    const shared = Boolean(row.role?.value) || row.assigned_object_type === 'ipam.fhrpgroup';
    const type = shared ? 'vip' : 'address';
    const description = clean(row.description ?? '');
    items.set(`ip-${row.id}`, {
      key: `ip-${row.id}`, kind: 'ip', id: row.id, name: nameOf(group) || owner || clean(row.dns_name ?? '', 80).replace(/\.$/, '') || (shared && description) || ip,
      type, // Assigned to something that could not be read: not a free address.
      typeLabel: shared ? clean(row.role?.label ?? '', 30) || 'VIP' : owner ? '割り当て済みの IP' : TYPES.address[0], family: 'address',
      status: row.status?.value ?? '', statusLabel: clean(row.status?.label ?? '', 30), siteId: null, model: '', platform: '', rack: '', position: null, cluster: '',
      hostKey: null, description, dnsName: clean(row.dns_name ?? '', 200), tags: (row.tags ?? []).map(nameOf).filter(Boolean), groupId: group?.id ?? null,
      primaryIp: ip, addresses: [{ ip, mask, vrf: vrfOf(row), iface: '', status: row.status?.value ?? '', statusLabel: '' }], services: [], cables: [], circuits: [],
    });
  }

  for (const s of [...services].sort((a, b) => clean(a.name).localeCompare(clean(b.name)))) {
    const entry = { id: s.id, name: clean(s.name, 80), ports: portsOf(s), description: clean(s.description ?? '') };
    const kind = PARENTS[s.parent_object_type];
    if (kind) items.get(`${kind}-${s.parent_object_id}`)?.services.push(entry);
    else if (s.parent_object_type === 'ipam.fhrpgroup') for (const item of items.values()) if (item.groupId === s.parent_object_id) item.services.push(entry);
  }

  for (const c of cables) {
    const ends = [c.a_terminations, c.b_terminations].map((side) => (Array.isArray(side) ? side : []).map(({ object: o }) => ({
      key: o?.device?.id ? `device-${o.device.id}` : null, port: nameOf(o),
      circuit: o?.circuit ? { name: clean(o.circuit.cid ?? o.circuit.display ?? '', 80), provider: nameOf(o.circuit.provider) } : null,
      label: clean(o?.display ?? '', 80),
    })));
    for (const [mine, theirs] of [ends, [ends[1], ends[0]]]) {
      for (const end of mine) {
        const item = items.get(end.key);
        if (!item) continue;
        for (const peer of theirs) {
          if (peer.circuit) item.circuits.push({ ...peer.circuit, port: end.port });
          else item.cables.push({ id: c.id, port: end.port, peerKey: items.has(peer.key) ? peer.key : null, peerPort: peer.port || peer.label });
        }
      }
    }
  }
  for (const item of items.values()) item.cables.sort((a, b) => a.port.localeCompare(b.port, 'en', { numeric: true }));

  const vlans = new Map(vlanRows.map((v) => [v.id, v]));
  const siteOfLocation = new Map(locations.map((l) => [l.id, l.site?.id ?? null]));
  const prefixes = prefixRows.flatMap((row) => {
    const net = parseCidr(row.prefix);
    if (!net) return [];
    const vlanName = nameOf(row.vlan);
    const description = clean(row.description ?? '');
    return [{
      ...net, id: row.id, cidr: row.prefix, vrf: vrfOf(row), vrfName: nameOf(row.vrf), name: vlanName || description || row.prefix, description,
      status: row.status?.value ?? '', statusLabel: clean(row.status?.label ?? '', 30), container: row.status?.value === 'container',
      role: nameOf(row.role), vlanId: row.vlan?.id ?? null, vid: row.vlan?.vid ?? null, vlanName,
      scopeSite: row.scope_type === 'dcim.site' ? row.scope_id : row.scope_type === 'dcim.location' ? siteOfLocation.get(row.scope_id) ?? null : null, siteId: null,
    }];
  });

  // Each address sits in the smallest prefix around it; a container only when nothing better is documented.
  const around = (a) => {
    const n = ipNum(a.ip);
    if (n === null) return null;
    return prefixes.filter((p) => p.vrf === a.vrf && p.lo <= n && n <= p.hi).sort((x, y) => x.container - y.container || y.len - x.len)[0]?.id ?? null;
  };
  const members = new Map();
  for (const item of items.values()) {
    for (const a of item.addresses) {
      a.prefixId = around(a);
      if (a.prefixId === null) continue;
      if (!members.has(a.prefixId)) members.set(a.prefixId, []);
      members.get(a.prefixId).push(item.siteId);
    }
  }
  const sites = siteRows.map((s) => ({ id: s.id, name: clean(s.name, 80), slug: clean(s.slug, 80) }));
  // Someone who may see devices but not sites still gets the sites the devices name.
  for (const row of [...devices, ...vms]) if (row.site?.id && !sites.some((s) => s.id === row.site.id)) sites.push({ id: row.site.id, name: nameOf(row.site), slug: clean(row.site.slug ?? '', 80) });
  for (const p of prefixes) p.siteId = siteOfPrefix(p, { sites, vlans, prefixes, members });

  return { items: [...items.values()], prefixes, sites };
}
