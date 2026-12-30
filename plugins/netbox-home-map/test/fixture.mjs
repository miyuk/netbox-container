// Made-up rows in the shape NetBox 4.7 answers with. No real network.
const st = (value, label) => ({ value, label: label ?? value[0].toUpperCase() + value.slice(1) });
const ref = (id, name, more = {}) => ({ id, url: '', display: name, name, ...more });
const EAST = ref(1, '本社', { slug: 'hq' });
const WEST = ref(2, '支社', { slug: 'branch' });
const role = (id, name, slug) => ref(id, name, { slug });
const R = { router: role(1, 'ルーター', 'router'), sw: role(2, 'スイッチ', 'switch'), hv: role(3, 'ハイパーバイザー', 'hypervisor'), nas: role(4, 'ストレージ', 'storage'), k3s: role(5, 'K3s ワーカー', 'k3s-worker'), dns: role(6, 'DNS', 'dns'), odd: role(7, '温室の制御盤', 'greenhouse') };

const device = (id, name, r, site, ip, more = {}) => ({
  id, name, display: name ?? `Example Model X (${id})`, status: st('active'), role: r, site, platform: null, cluster: null, description: '', tags: [], primary_ip4: ip ? { id: 0, address: ip } : null, primary_ip6: null,
  device_type: { id: 1, model: 'Model X', manufacturer: ref(1, 'Example') }, rack: null, position: null, ...more,
});
const vm = (id, name, r, host, ip, more = {}) => ({
  id, name, display: name, status: st('active'), role: r, site: host ? EAST : null, platform: ref(1, 'Linux'), cluster: ref(1, 'main'), description: '', tags: [], primary_ip4: { id: 0, address: ip }, primary_ip6: null,
  device: host ? ref(host, `pve${host - 2}`) : null, ...more,
});
let nextIp = 100;
const ip = (address, owner, more = {}) => ({
  id: nextIp++, address, status: st('active'), role: null, vrf: null, dns_name: '', description: '', tags: [],
  assigned_object_type: owner?.device ? 'dcim.interface' : owner?.virtual_machine ? 'virtualization.vminterface' : null, assigned_object_id: owner ? 1 : null, assigned_object: owner ?? null, ...more,
});
const on = (id, name, iface = 'eth0') => ({ id: 1, display: iface, name: iface, device: ref(id, name) });
const inVm = (id, name) => ({ id: 1, display: 'ens18', name: 'ens18', virtual_machine: ref(id, name) });
const prefix = (id, cidr, vlan, more = {}) => ({ id, prefix: cidr, status: st('active'), vrf: null, vlan, role: null, scope_type: null, scope_id: null, description: '', ...more });
const vlan = (id, vid, name) => ref(id, name, { vid });
const end = (type, object) => [{ object_type: type, object_id: 1, object }];

export const rows = {
  sites: [EAST, WEST],
  locations: [],
  vlans: [
    { ...vlan(1, 10, 'LAN'), site: null, group: ref(1, '本社') }, { ...vlan(2, 20, 'Server'), site: EAST, group: null }, { ...vlan(3, 30, 'IoT'), site: null, group: ref(1, '本社') },
    { ...vlan(4, 10, 'LAN（支社）'), site: null, group: ref(2, '支社') },
  ],
  prefixes: [
    prefix(1, '10.1.0.0/16', null, { status: st('container'), description: 'hq 全体' }),
    prefix(2, '10.1.10.0/24', vlan(1, 10, 'LAN')), prefix(3, '10.1.20.0/24', vlan(2, 20, 'Server')), prefix(4, '10.1.30.0/24', vlan(3, 30, 'IoT')),
    prefix(5, '10.1.40.0/24', null, { description: 'ゲスト' }),   // its site comes from the container around it
    prefix(6, '10.2.10.0/24', vlan(4, 10, 'LAN（支社）')),
    prefix(7, '10.9.0.0/24', null, { status: st('reserved'), description: 'Loopback' }),
    prefix(8, '10.1.20.0/24', null, { vrf: ref(5, 'lab'), description: '検証用' }),
    prefix(9, 'fd00:1::/64', null, { description: 'IPv6' }),
  ],
  devices: [
    device(1, 'gw1', R.router, EAST, '10.1.10.1/24'), device(2, 'sw1', R.sw, EAST, '10.1.10.2/24'),
    device(3, 'pve1', R.hv, EAST, '10.1.10.11/24', { cluster: ref(1, 'main') }), device(4, 'pve2', R.hv, EAST, '10.1.10.12/24', { cluster: ref(1, 'main') }),
    device(5, 'nas1.home.example', R.nas, EAST, '10.1.10.20/24', { rack: ref(1, 'R1'), position: 3 }), device(6, 'gw2', R.router, WEST, null), device(7, null, R.odd, WEST, null),
  ],
  vms: [
    vm(1, 'k3s-1', R.k3s, 3, '10.1.20.31/24'), vm(2, 'k3s-2', R.k3s, 4, '10.1.20.32/24'), vm(3, 'dns1', R.dns, 3, '10.1.20.53/24'),
    vm(4, 'old1', null, null, '10.1.20.90/24', { status: st('offline') }), vm(5, 'build1', null, 4, '10.1.10.60/24'),
  ],
  ips: [
    ip('10.1.10.1/24', on(1, 'gw1', 'br10')), ip('10.1.20.1/24', on(1, 'gw1', 'br20')), ip('10.1.10.2/24', on(2, 'sw1', 'vlan10')), ip('10.1.10.11/24', on(3, 'pve1')), ip('10.1.10.12/24', on(4, 'pve2')),
    ip('10.1.10.20/24', on(5, 'nas1')), ip('10.1.20.20/24', on(5, 'nas1', 'eth1')), ip('10.1.20.31/24', inVm(1, 'k3s-1')), ip('10.1.20.32/24', inVm(2, 'k3s-2')), ip('10.1.20.53/24', inVm(3, 'dns1')),
    ip('10.1.20.90/24', inVm(4, 'old1')), ip('10.1.10.60/24', inVm(5, 'build1')),
    ip('10.1.20.100/32', null, { role: st('vip', 'VIP'), description: 'K3s の入口' }),
    ip('10.1.20.54/24', { id: 9, display: 'DNS VRRP' }, { assigned_object_type: 'ipam.fhrpgroup', assigned_object_id: 9, role: st('vip', 'VIP') }),
    ip('10.1.30.40/24', null, { dns_name: 'lamp-1.home.example.' }), ip('10.1.30.41/24', null), ip('10.1.30.42/24', null, { status: st('deprecated') }),
    ip('10.1.20.31/24', null),                                   // the same address again, documented on its own
    ip('10.1.20.31/24', null, { vrf: ref(5, 'lab'), dns_name: 'lab-1' }), ip('203.0.113.9/32', null, { dns_name: 'outside' }),
    ip('fd00:1::31/64', inVm(1, 'k3s-1')),
  ],
  services: [
    { id: 1, name: 'DNS', parent_object_type: 'virtualization.virtualmachine', parent_object_id: 3, port_mappings: ['tcp/53', 'udp/53'], protocol: null, ports: null, description: '' },
    { id: 2, name: 'Web UI', parent_object_type: 'dcim.device', parent_object_id: 3, port_mappings: undefined, protocol: st('tcp', 'TCP'), ports: [8006], description: '管理画面' },
    { id: 3, name: 'DNS (VIP)', parent_object_type: 'ipam.fhrpgroup', parent_object_id: 9, port_mappings: ['udp/53'], protocol: null, ports: null, description: '' },
  ],
  cables: [
    { id: 1, label: '', status: st('connected'), a_terminations: end('dcim.interface', on(1, 'gw1', 'LAN')), b_terminations: end('dcim.interface', on(2, 'sw1', 'Gi0/1')) },
    { id: 2, label: '', status: st('connected'), a_terminations: end('dcim.interface', on(2, 'sw1', 'Gi0/10')), b_terminations: end('dcim.interface', on(3, 'pve1', 'eno1')) },
    { id: 3, label: '', status: st('connected'), a_terminations: end('dcim.interface', on(1, 'gw1', 'wg0')), b_terminations: end('dcim.interface', on(6, 'gw2', 'wg0')) },
    { id: 4, label: '', status: st('connected'), a_terminations: end('dcim.interface', on(1, 'gw1', 'WAN')), b_terminations: end('circuits.circuittermination', { id: 1, display: 'A', circuit: { id: 1, cid: '光回線', provider: ref(1, 'Example ISP') } }) },
    { id: 5, label: '', status: st('connected'), a_terminations: [], b_terminations: end('dcim.interface', on(2, 'sw1', 'Gi0/2')) },
  ],
  fhrp: [{ id: 9, name: 'DNS VRRP', display: 'DNS VRRP', description: '' }],
};
