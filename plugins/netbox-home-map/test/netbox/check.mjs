// Checks against the throwaway NetBox of tools/netbox-test.mjs: node test/netbox/check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadInventory, reduceInventory, RESOURCES } from '../../netbox_home_map/static/netbox_home_map/data.js';
import { buildMap } from '../../netbox_home_map/static/netbox_home_map/model.js';
import { rows } from '../fixture.mjs';

const root = 'http://127.0.0.1:8398';
const env = Object.fromEntries(readFileSync(new URL('./test.env', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

/** A signed-in browser, as far as cookies go. */
async function visitor(name, password) {
  const jar = {};
  const get = async (path, opts = {}) => {
    const r = await fetch(new URL(path, root), { redirect: 'manual', ...opts, headers: { ...opts.headers, Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of r.headers.getSetCookie()) jar[c.slice(0, c.indexOf('='))] = c.slice(c.indexOf('=') + 1).split(';')[0];
    return r;
  };
  if (name) {
    const token = /name="csrfmiddlewaretoken" value="(.+?)"/.exec(await (await get('/login/')).text())[1];
    const r = await get('/login/', { method: 'POST', body: new URLSearchParams({ username: name, password, csrfmiddlewaretoken: token }), headers: { Referer: `${root}/login/` } });
    assert.equal(r.status, 302, `${name} can sign in`);
  }
  return get;
}
const read = (get) => loadInventory({ base: '/', fetchImpl: get });
const check = async (name, fn) => { try { await fn(); console.log('ok     ', name); } catch (e) { process.exitCode = 1; console.log('NOT OK ', name, '\n', e.message); } };
/** What the map shows, without NetBox's own numbering. */
const shape = (inv) => buildMap(inv).sections.map((s) => ({
  site: s.name, router: s.spine?.name ?? null,
  lanes: s.lanes.map((l) => [l.name, l.tiles.map((t) => [t.name, t.realIp, !!t.leg].join(' ')).sort()]).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
}));

const [anon, viewer, ipOnly, nobody] = await Promise.all([visitor(), visitor('viewer', env.VIEWER_PASSWORD), visitor('ip-only', env.VIEWER_PASSWORD), visitor('nobody', env.VIEWER_PASSWORD)]);

await check('without signing in, the page leads to the login form', async () => {
  const r = await anon('/plugins/home-map/');
  assert.deepEqual([r.status, r.headers.get('location')], [302, '/login/?next=/plugins/home-map/']);
});
await check('the page, its menu entry and every file it loads', async () => {
  const r = await viewer('/plugins/home-map/');
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<title>\s*ネットワークマップ/);
  assert.match(html, /data-base="\/"/);
  assert.match(html, /href="\/plugins\/home-map\/"[^>]*>\s*ネットワークマップ/);
  assert.doesNotMatch(html, /\{%|\{\{/);
  const seen = new Set();
  const load = async (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    const f = await viewer(path);
    assert.equal(f.status, 200, path);
    assert.match(f.headers.get('content-type'), path.includes('.css') ? /^text\/css/ : /^(text|application)\/javascript/, path);
    const text = await f.text();
    for (const m of text.matchAll(/from '(\.\/.+?)'/g)) await load(new URL(m[1], new URL(path, root)).href.slice(root.length));
  };
  for (const m of html.matchAll(/(?:href|src)="(\/static\/netbox_home_map\/.+?)"/g)) await load(m[1]);
  assert.equal(seen.size, 7, [...seen].join('\n'));
});
await check('real answers give the same map as the made-up rows', async () => {
  let requests = 0;
  const { inventory, problems } = await read((...a) => { requests++; return viewer(...a); });
  assert.deepEqual(problems, []);
  assert.ok(requests > RESOURCES.length, 'several pages were read');
  assert.deepEqual(shape(inventory), shape(reduceInventory(rows)));
});
await check('somebody who may only see addresses', async () => {
  const { inventory, problems } = await read(ipOnly);
  assert.deepEqual(problems.map((p) => p.split(':')[0]).sort(), RESOURCES.filter((r) => !['prefixes', 'ips'].includes(r.key)).map((r) => r.label).sort());
  assert.ok(inventory.prefixes.length && inventory.items.length && inventory.items.every((i) => i.kind === 'ip'));
});
await check('somebody without any permission', () => assert.rejects(read(nobody), /権限/));
