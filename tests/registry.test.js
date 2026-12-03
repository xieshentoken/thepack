const assert = require('node:assert/strict');
const test = require('node:test');
const { randomBytes } = require('node:crypto');
const curve = require('../registry/curve.js');
const model = require('../model.js');
const { decode, encode } = require('../session.js');

const selection = { materialId: 'powder-a', sampleId: 'lot-a', measurementId: 'psd-a' };
const bins = [
  { lowerUm: 0.5, sizeUm: 1, intervalPct: 30, cumulativePct: 30 },
  { lowerUm: 1, sizeUm: 5, intervalPct: 70, cumulativePct: 100 },
];
const report = (basis, points) => ({
  sample: { id: 'lot-a', material: 'powder-a', lot: '批次 A' },
  material: { id: 'powder-a', name: { zh: '粉体 A' } },
  measurement: { id: 'psd-a', sample: 'lot-a', material: 'powder-a', technique: 'particle-size',
    data: { kind: 'particle-size', basis, bins: points } },
});

test('volume curves preserve the original cumulative points and support complete interval records', () => {
  const entry = curve.fromMeasurement(report('volume', bins), selection);
  const distribution = curve.inspect(entry);
  assert.deepEqual(distribution, model.makeDistribution(entry.name,
    [{ size: 0.5, value: 0 }, { size: 1, value: 30 }, { size: 5, value: 100 }], 'cumulative'));
  assert.equal(model.analyze([distribution]).recipe[0].mass, null);
  const interval = bins.map(({ cumulativePct, ...bin }) => bin);
  assert.deepEqual(curve.inspect(curve.fromMeasurement(report('volume', interval), selection)), distribution);
});

test('summary-only, incomplete, non-volume and mismatched batches cannot become grade inputs', () => {
  assert.throws(() => curve.fromMeasurement(report('volume'), selection), /摘要/);
  assert.throws(() => curve.fromMeasurement(report('number', bins), selection), /体积/);
  assert.throws(() => curve.fromMeasurement(report('volume', bins), { ...selection, sampleId: 'lot-b' }), /不一致/);
  const partial = bins.map(({ lowerUm, intervalPct, ...bin }) => bin);
  assert.throws(() => curve.fromMeasurement(report('volume', partial), selection), /0%/);
  const unfinished = [{ sizeUm: 1, cumulativePct: 0 }, { sizeUm: 5, cumulativePct: 90 }];
  assert.throws(() => curve.fromMeasurement(report('volume', unfinished), selection), /100%/);
});

test('a Registry selection survives a local scheme round trip without a connection', async () => {
  const entry = curve.fromMeasurement(report('volume', bins), selection);
  const current = { source: 'registry', mode: 'auto', files: [], text: '',
    parameters: ['0.375', '', ''], densities: [], registry: [entry] };
  const restored = decode(await encode(current, null));
  assert.deepEqual(restored.current.registry, [entry]);
  assert.deepEqual(curve.inspect(restored.current.registry[0]), curve.inspect(entry));
  assert.throws(() => decode(JSON.stringify({ format: 'thepack-session', version: 1,
    current: { ...current, registry: [entry, entry] }, computed: null })), /重复/);
});

test('reader sends only allowed GET requests, filters metadata and never follows redirects', async () => {
  const { registryReader, readConfig } = await import('../server/registry.mjs');
  const token = 'reg_' + randomBytes(16).toString('hex');
  const calls = [];
  const read = registryReader(readConfig({ THEPACK_REGISTRY_URL: 'http://127.0.0.1:8123/registry',
    THEPACK_REGISTRY_TOKEN: token }), async (url, options) => {
    calls.push({ url, options });
    return Response.json([{ material: { id: 'powder-a', name: { zh: '粉体' }, internal: 'unused' },
      cards: [{ secret: 'unused' }] }]);
  });
  const data = await read(new URL('http://127.0.0.1/registry-api/materials?q=SiC'));
  assert.deepEqual(data, [{ id: 'powder-a', name: '粉体' }]);
  assert.equal(calls[0].url.href, 'http://127.0.0.1:8123/registry/api/materials?q=SiC');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer ' + token);
  await assert.rejects(read(new URL('http://127.0.0.1/registry-api/files/abc')), /未知/);
  assert.equal(calls.length, 1);
});

test('the relay and scheme retain printed measurement conditions while excluding unrelated report fields', async () => {
  const {registryReader}=await import('../server/registry.mjs');
  const upstream=report('volume',bins);
  upstream.measurement.instrument='Bettersize2600 湿法';
  upstream.measurement.data.report={testedBy:'unshared operator',fields:[
    {label:'介质名称',value:'水'},{label:'超声分散',value:'30 秒'},{label:'备注',value:'unshared note'}]};
  const read=registryReader({base:new URL('http://127.0.0.1/'),token:'fixture'},async()=>Response.json(upstream));
  const projected=await read(new URL('http://127.0.0.1/registry-api/measurements/psd-a'));
  assert.ok(!JSON.stringify(projected).includes('unshared'));
  const entry=curve.fromMeasurement(projected,selection);
  assert.equal(entry.metadata.medium,'水');assert.equal(entry.metadata.method,'湿法');assert.equal(entry.metadata.ultrasound,'30 秒');
  assert.deepEqual(curve.snapshot(entry).metadata,entry.metadata);
});
