const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtemp, readFile, writeFile, stat, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer, request } = require('node:http');

function get(origin, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, origin), { agent: false, ...options }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}
const close = server => new Promise((resolve, reject) => {
  if (!server.listening) return resolve();
  server.close(error => error ? reject(error) : resolve());
});

test('project relay restarts on its saved loopback origin, serving only exact public assets', async t => {
  const { createLocalServer } = await import('../server/registry-server.mjs');
  const { listenWithSavedPort } = await import('../server/local-origin.mjs');
  const runtime = await mkdtemp(join(tmpdir(), 'thepack-origin-'));
  const portFile = join(runtime, 'registry.port');
  const servers = [];
  let upstreamCalls = 0;
  const make = () => {
    const server = createLocalServer({ base: new URL('http://127.0.0.1:1/'), token: 'synthetic' },
      async () => { upstreamCalls++; throw new Error('No upstream request expected.'); });
    servers.push(server);
    return server;
  };
  t.after(async () => { await Promise.all(servers.map(close)); await rm(runtime, { recursive: true }); });
  const first = make();
  const origin = await listenWithSavedPort(first, portFile);
  assert.equal(first.address().address, '127.0.0.1');
  const saved = await readFile(portFile, 'utf8');
  assert.equal(saved, first.address().port + '\n');
  assert.equal((await stat(portFile)).mode & 0o777, 0o600);
  assert.equal((await get(origin, '/')).status, 200);
  for (const name of ['thepack-composite.png', 'thepack-lab.png', 'thepack-packing.png']) {
    const asset = await get(origin, '/design/previews/' + name);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers['content-type'], 'image/png');
    assert.deepEqual(asset.body.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  for (const name of ['science/packing.js', 'presentation/packing-view.js']) {
    const asset = await get(origin, '/' + name);
    assert.equal(asset.status, 200);
    assert.deepEqual(asset.body, await readFile(join(__dirname, '..', name)));
  }
  for (const path of ['/test_dataset/SiC堆积实验方案.json', '/server/local-origin.mjs', '/registry.port']) {
    assert.equal((await get(origin, path)).status, 404);
  }
  assert.equal((await get(origin, '/', { method: 'POST' })).status, 405);
  assert.equal((await get(origin, '/', { headers: { Origin: 'http://example.invalid' } })).status, 403);
  assert.equal((await get(origin, '/', { headers: { Host: 'example.invalid' } })).status, 403);
  assert.equal(upstreamCalls, 0);
  await close(first);
  const second = make();
  assert.equal(await listenWithSavedPort(second, portFile), origin);
  assert.equal((await get(origin, '/')).status, 200);
  assert.equal(await readFile(portFile, 'utf8'), saved);
});

test('an occupied or invalid saved port keeps its record and never switches to another origin', async t => {
  const { listenWithSavedPort } = await import('../server/local-origin.mjs');
  const runtime = await mkdtemp(join(tmpdir(), 'thepack-conflict-'));
  const portFile = join(runtime, 'registry.port');
  const occupied = createServer((req, res) => res.end('other synthetic service'));
  const candidate = createServer();
  t.after(async () => { await Promise.all([close(occupied), close(candidate)]); await rm(runtime, { recursive: true }); });
  const origin = await listenWithSavedPort(occupied, portFile);
  const saved = await readFile(portFile, 'utf8');
  await assert.rejects(listenWithSavedPort(candidate, portFile), /端口被占用.*保留端口记录/);
  assert.equal(candidate.listening, false);
  assert.equal(await readFile(portFile, 'utf8'), saved);
  assert.equal((await get(origin, '/')).body.toString(), 'other synthetic service');
  for (const invalid of ['', '0\n', '-1\n', '65536\n', '123abc\n']) {
    await writeFile(portFile, invalid);
    await assert.rejects(listenWithSavedPort(candidate, portFile), /端口记录无效/);
    assert.equal(candidate.listening, false);
    assert.equal(await readFile(portFile, 'utf8'), invalid);
  }
});
