import { openSync, closeSync, fstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const id = /^[a-z0-9][a-z0-9-]{0,63}$/;
const sizeLimit = 32 * 1024 * 1024;

export class RegistryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function readConfig(env = process.env) {
  let url = env.THEPACK_REGISTRY_URL;
  let token = env.THEPACK_REGISTRY_TOKEN;
  if (url === undefined && token === undefined) {
    let descriptor;
    try {
      descriptor = openSync(env.THEPACK_REGISTRY_CONFIG || join(homedir(), '.config', 'thepack', 'registry.json'), 'r');
      const file = fstatSync(descriptor);
      if (!file.isFile() || file.mode & 0o077 || (process.getuid && file.uid !== process.getuid())) {
        throw new Error('Registry 配置文件须由当前用户拥有，且仅当前用户可访问。');
      }
      let config;
      try {
        config = JSON.parse(readFileSync(descriptor, 'utf8'));
      } catch {
        throw new Error('Registry 配置文件不是有效的 JSON。');
      }
      if (!config || typeof config !== 'object') throw new Error('Registry 配置缺少 URL 或 Viewer 令牌。');
      ({ url, token } = config);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('找不到 Registry 配置文件。');
      throw error;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }
  let base;
  try {
    base = new URL(url);
  } catch {
    throw new Error('Registry URL 无效。');
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('Registry URL 须为 HTTP 或 HTTPS 地址，可包含部署路径。');
  }
  if (typeof token !== 'string' || !/^reg_[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Registry 配置缺少有效的 API 令牌。');
  }
  base.pathname = base.pathname.replace(/\/*$/, '/');
  return { base, token };
}

async function readJson(response) {
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > sizeLimit) throw new RegistryError(502, 'Registry 响应过大。请缩小材料搜索范围。');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts, size).toString('utf8'));
}

const string = value => typeof value === 'string' ? value : undefined;

function material(item) {
  if (typeof item?.id !== 'string' || !id.test(item.id)) return null;
  return { id: item.id, name: string(item.name?.zh) || string(item.name?.en) || item.id };
}

function batches(payload, expected) {
  if (payload?.material?.id !== expected || !Array.isArray(payload.samples) || !Array.isArray(payload.measurements)) {
    throw new RegistryError(502, 'Registry 返回的材料或批次数据不完整。');
  }
  const samples = payload.samples.filter(sample => id.test(string(sample?.id) ?? '') && sample.material === expected)
    .map(({ id, lot }) => ({ id, lot: string(lot) || id }));
  const sampleIds = new Set(samples.map(sample => sample.id));
  const measurements = payload.measurements.filter(measurement =>
    measurement?.technique === 'particle-size' && sampleIds.has(measurement.sample) &&
    id.test(string(measurement.id) ?? ''));
  return { samples, measurements: measurements.map(({ id, sample, performedOn, instrument }) =>
    ({ id, sample, performedOn: string(performedOn), instrument: string(instrument) })) };
}

function measurementConditions(record) {
  const labels = { '介质名称':'medium','超声分散':'ultrasound','分散剂':'dispersant','循环速度':'circulation','光学模式':'optical','物质折射率':'refractive' };
  const conditions = {};
  const fields = record.data?.report?.fields;
  if (Array.isArray(fields)) {
    for (const field of fields) {
      if (field && Object.hasOwn(labels, field.label) && typeof field.value === 'string') {
        conditions[labels[field.label]] = field.value;
      }
    }
  }
  if (typeof record.instrument === 'string') {
    conditions.instrument = record.instrument;
    const method = record.instrument.match(/湿法|干法/);
    if (method) conditions.method = method[0];
  }
  return conditions;
}

function measurement(payload, expected) {
  const { measurement: record, sample, material: source } = payload ?? {};
  if (record?.id !== expected) throw new RegistryError(502, 'Registry 返回的测量标识不一致。');
  const data = record.data?.kind === 'particle-size'
    ? { kind: 'particle-size', basis: record.data.basis, conditions: measurementConditions(record), bins: Array.isArray(record.data.bins)
      ? record.data.bins.map(bin => bin && ({ sizeUm: bin.sizeUm, lowerUm: bin.lowerUm,
        intervalPct: bin.intervalPct, cumulativePct: bin.cumulativePct })) : undefined }
    : undefined;
  return {
    measurement: { id: record.id, material: record.material, sample: record.sample, technique: record.technique, data },
    sample: sample && { id: sample.id, material: sample.material, lot: string(sample.lot) },
    material: source && { id: source.id, name: { zh: string(source.name?.zh), en: string(source.name?.en) } },
  };
}

export function registryReader(config, fetcher = fetch) {
  async function get(path, signal) {
    try {
      const response = await fetcher(new URL(path, config.base), {
        method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { Authorization: 'Bearer ' + config.token, Accept: 'application/json' },
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) {
          throw new RegistryError(response.status, 'Registry 拒绝访问，请检查 Viewer 令牌及权限。');
        }
        if (response.status === 404) throw new RegistryError(404, 'Registry 中找不到该记录。');
        throw new RegistryError(502, 'Registry 暂时无法提供数据。');
      }
      return await readJson(response);
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw new RegistryError(502, '无法读取 Registry，请检查连接或稍后重试。');
    }
  }

  return async (url, signal = new AbortController().signal) => {
    if (url.pathname === '/registry-api/materials') {
      const query = new URLSearchParams();
      const search = url.searchParams.get('q')?.trim();
      if (search) query.set('q', search);
      const rows = await get('api/materials?' + query, signal);
      if (!Array.isArray(rows)) throw new RegistryError(502, 'Registry 返回的材料列表无效。');
      return rows.map(row => material(row?.material)).filter(Boolean);
    }
    const route = /^\/registry-api\/(materials|measurements)\/([a-z0-9][a-z0-9-]{0,63})$/.exec(url.pathname);
    if (!route) throw new RegistryError(404, '未知的 Registry 读取接口。');
    const [, kind, recordId] = route;
    const payload = await get('api/' + kind + '/' + recordId, signal);
    return kind === 'materials' ? batches(payload, recordId) : measurement(payload, recordId);
  };
}
