// A throwaway NetBox 4.7.1 with this plugin and made-up data, in Podman: node tools/netbox-test.mjs up | down
// Needs the wheel in dist/ (python -m build --wheel). Listens on 127.0.0.1 only and is not connected to any other NetBox.
// `up` writes random passwords to test/netbox/test.env; `down` removes the containers with everything in them.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rows } from '../test/fixture.mjs';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(here, 'test/netbox/test.env');
const POD = 'netbox-home-map-test';
const IMAGE = 'localhost/netbox-home-map-test';
const PORT = 8398;
const secret = () => randomBytes(24).toString('hex') + 'A1';   // (NetBox wants a capital letter and a digit)

function podman(args, { input, quiet } = {}) {
  const r = spawnSync('podman', args, { cwd: here, input, encoding: 'utf8', maxBuffer: 1e8 });
  if (r.error) throw r.error;
  if (r.status !== 0 && !quiet) throw new Error(`podman ${args.slice(0, 2).join(' ')}: ${(r.stderr || r.stdout).trim().split('\n').slice(-12).join('\n')}`);
  return r.stdout.trim();
}
const env = () => Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

function down() {
  // The database image declares a volume; removing the containers first with -v takes it along.
  for (const part of ['web', 'cache', 'db']) podman(['rm', '-f', '-v', `${POD}-${part}`], { quiet: true });
  podman(['pod', 'rm', '-f', POD], { quiet: true });
  rmSync(envFile, { force: true });
}

async function up() {
  down();
  const db = secret();
  writeFileSync(envFile, Object.entries({
    DB_HOST: '127.0.0.1', DB_NAME: 'netbox', DB_USER: 'netbox', DB_PASSWORD: db, POSTGRES_DB: 'netbox', POSTGRES_USER: 'netbox', POSTGRES_PASSWORD: db,
    REDIS_HOST: '127.0.0.1', SECRET_KEY: secret() + secret(), SUPERUSER_NAME: 'admin', SUPERUSER_PASSWORD: secret(), VIEWER_PASSWORD: secret(),
    GRANIAN_WORKERS: '2', MAX_DB_WAIT_TIME: '120', ISOLATED_DEPLOYMENT: 'True', CENSUS_REPORTING_ENABLED: 'False', COPILOT_ENABLED: 'False',
    MAX_PAGE_SIZE: '10',   // small, so that reading takes several pages
  }).map(([k, v]) => `${k}=${v}\n`).join(''));
  podman(['build', '-q', '-t', IMAGE, '-f', 'test/netbox/Containerfile', '.']);
  podman(['pod', 'create', '--name', POD, '-p', `127.0.0.1:${PORT}:8080`]);
  podman(['run', '-d', '--pod', POD, '--name', `${POD}-db`, '--env-file', envFile, 'docker.io/library/postgres:16']);
  podman(['run', '-d', '--pod', POD, '--name', `${POD}-cache`, 'docker.io/valkey/valkey:8-alpine']);
  podman(['run', '-d', '--pod', POD, '--name', `${POD}-web`, '--env-file', envFile, IMAGE]);
  console.log('データベースを準備しています（1〜3 分）…');
  for (let i = 0; ; i++) {
    const ok = await fetch(`http://127.0.0.1:${PORT}/login/`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
    if (ok) break;
    if (i > 100) throw new Error(`NetBox が起動しません:\n${podman(['logs', '--tail', '30', `${POD}-web`])}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  const data = Buffer.from(JSON.stringify({ rows, password: env().VIEWER_PASSWORD })).toString('base64');
  const code = `import base64, json\nDATA = json.loads(base64.b64decode('${data}'))\n${readFileSync(join(here, 'test/netbox/seed.py'), 'utf8')}`;
  console.log(podman(['exec', '-i', `${POD}-web`, 'python', 'manage.py', 'shell', '--no-startup', '--no-imports', '--interface', 'python'], { input: code }));
  console.log(`http://127.0.0.1:${PORT}/plugins/home-map/ （ユーザー名とパスワードは test/netbox/test.env）`);
}

const run = { up, down }[process.argv[2]];
if (!run) {
  console.error('使い方: node tools/netbox-test.mjs up | down');
  process.exit(2);
}
await run();
