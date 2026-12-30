# Registers the made-up rows of test/fixture.mjs in the throwaway NetBox. tools/netbox-test.mjs puts DATA in front.
from django.contrib.contenttypes.models import ContentType
from circuits.models import Circuit, CircuitTermination, CircuitType, Provider
from core.models import ObjectType
from dcim.models import Cable, Device, DeviceRole, DeviceType, Interface, Location, Manufacturer, Platform, Rack, Site
from ipam.models import VLAN, VRF, FHRPGroup, IPAddress, Prefix, Service, VLANGroup
from users.models import ObjectPermission, User
from virtualization.models import Cluster, ClusterType, VirtualMachine, VMInterface

rows, made = DATA['rows'], {}


def slug(text):
    return ''.join(c if c.isascii() and c.isalnum() else f'{ord(c):x}' for c in text.lower())[:50]


def named(model, ref, **more):
    """The object a nested {id, name, slug} stands for, made on first use."""
    if not ref:
        return None
    key = (model, ref['name'])
    if key not in made:
        if any(f.name == 'slug' for f in model._meta.fields):
            more['slug'] = ref.get('slug') or slug(ref['name'])
        made[key] = model.objects.create(name=ref['name'], **more)
    return made[key]


def port(model, field, owner, name):
    key = (model, owner.pk, name)
    if key not in made:
        made[key] = model.objects.create(name=name, **{field: owner}, **({'type': 'other'} if model is Interface else {}))
    return made[key]


for s in rows['sites']:
    named(Site, s)
vlans = {v['id']: VLAN.objects.create(vid=v['vid'], name=v['name'], site=named(Site, v['site']), group=named(VLANGroup, v['group'])) for v in rows['vlans']}
for p in rows['prefixes']:
    Prefix.objects.create(prefix=p['prefix'], status=p['status']['value'], vrf=named(VRF, p['vrf']), vlan=vlans[p['vlan']['id']] if p['vlan'] else None, description=p['description'])

kind = named(ClusterType, {'name': 'Proxmox'})
devices, vms, fhrp = {}, {}, {}
for d in rows['devices']:
    maker = named(Manufacturer, d['device_type']['manufacturer'])
    model = made.get('type') or DeviceType.objects.create(manufacturer=maker, model=d['device_type']['model'], slug='model-x')
    made['type'] = model
    site = named(Site, d['site'])
    devices[d['id']] = Device.objects.create(
        name=d['name'], status=d['status']['value'], role=named(DeviceRole, d['role']), site=site, device_type=model, platform=named(Platform, d['platform']),
        cluster=named(Cluster, d['cluster'], type=kind), rack=named(Rack, d['rack'], site=site), position=d['position'], face='front' if d['rack'] else '', description=d['description'])
for v in rows['vms']:
    vms[v['id']] = VirtualMachine.objects.create(
        name=v['name'], status=v['status']['value'], role=named(DeviceRole, v['role']), site=named(Site, v['site']), cluster=named(Cluster, v['cluster'], type=kind),
        platform=named(Platform, v['platform']), device=devices[v['device']['id']] if v['device'] else None, description=v['description'])
for f in rows['fhrp']:
    fhrp[f['id']] = FHRPGroup.objects.create(name=f['name'], group_id=f['id'], protocol='vrrp3')

for i in rows['ips']:
    o = i['assigned_object'] or {}
    if 'device' in o:
        target = port(Interface, 'device', devices[o['device']['id']], o['name'])
    elif 'virtual_machine' in o:
        target = port(VMInterface, 'virtual_machine', vms[o['virtual_machine']['id']], o['name'])
    else:
        target = fhrp[i['assigned_object_id']] if o else None
    ip = IPAddress.objects.create(address=i['address'], status=i['status']['value'], role=(i['role'] or {}).get('value', ''), vrf=named(VRF, i['vrf']), dns_name=i['dns_name'], description=i['description'], assigned_object=target)
    for source, objects in ((rows['devices'], devices), (rows['vms'], vms)):
        for r in source:
            if target and r['primary_ip4'] and r['primary_ip4']['address'] == i['address'] and getattr(target, 'parent_object', None) == objects[r['id']]:
                objects[r['id']].primary_ip4 = ip
                objects[r['id']].save()

parents = {'dcim.device': devices, 'virtualization.virtualmachine': vms, 'ipam.fhrpgroup': fhrp}
for s in rows['services']:
    ports = s.get('port_mappings') or [f"{s['protocol']['value']}/{p}" for p in s['ports']]
    Service.objects.create(name=s['name'], parent=parents[s['parent_object_type']][s['parent_object_id']], port_mappings=ports, description=s['description'])


def cable_end(end):
    if end['object_type'] == 'dcim.interface':
        return port(Interface, 'device', devices[end['object']['device']['id']], end['object']['name'])
    c = end['object']['circuit']
    circuit = Circuit.objects.create(cid=c['cid'], provider=named(Provider, c['provider']), type=named(CircuitType, {'name': 'Internet'}))
    return CircuitTermination.objects.create(circuit=circuit, term_side='A', termination=named(Site, rows['sites'][0]))


for c in rows['cables']:
    Cable(status='connected', a_terminations=[cable_end(e) for e in c['a_terminations']], b_terminations=[cable_end(e) for e in c['b_terminations']]).save()

# Somebody who may see everything, only the addressing, or nothing.
for name, models in (('viewer', None), ('ip-only', [Prefix, IPAddress]), ('nobody', [])):
    user = User.objects.create_user(username=name, password=DATA['password'])
    if models != []:
        rule = ObjectPermission.objects.create(name=name, actions=['view'])
        rule.users.add(user)
        rule.object_types.set(ObjectType.objects.all() if models is None else [ObjectType.objects.get_for_model(m) for m in models])

print('seeded', {m.__name__: m.objects.count() for m in (Site, Prefix, IPAddress, Device, VirtualMachine, Service, Cable)})
