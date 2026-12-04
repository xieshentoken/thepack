import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { writeFileSync, renameSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, registryReader, RegistryError } from './registry.mjs';
import { listenWithSavedPort } from './local-origin.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const assets = new Set([
  'index.html', 'style.css', 'README.md', 'CHANGELOG.md', 'app.js', 'model.js', 'csv.js', 'laser-report.js', 'xlsx.js',
  'design/DESIGNRULE.md', ...['thepack-desktop.png','thepack-mobile.png','thepack-recipe.png','thepack-disclosure.webp',
    'thepack-composite.png','thepack-lab.png','thepack-packing.png']
    .map(name => 'design/previews/' + name),
  'bettersize-report.js', 'zip.js', 'input.js', 'file-import.js', 'density-fields.js', 'session.js', 'results.js',
  'workspace.js', 'science/stats.js', 'science/composite.js', 'presentation/composite-view.js',
  'science/packing.js', 'presentation/packing-view.js',
  'test_dataset/示例堆积实验方案.json',
  'science/sensitivity.js', 'presentation/sensitivity-view.js', 'presentation/table.js', 'science/observations.js', 'presentation/observation-fields.js', 'registry/curve.js', 'registry/picker.js', 'vendor/three/three.min.js',
  ...['book','cpm','comparison','editor'].map(name => 'experiments/' + name + '.js'),
  ...['palette', 'results-data', 'charts', 'sensitivity-chart', 'recipe-disclosure', 'pack-sampling', 'pack-core', 'pack-worker', 'preview', 'report', 'results-view']
    .map(name => 'presentation/' + name + '.js'),
]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.md': 'text/plain',
  '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json' };

export function createLocalServer(config, fetcher) {
  const readRegistry = registryReader(config, fetcher);
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    const send = (status, content, type = 'application/json') => {
      const contentType = type.startsWith('image/') ? type : type + '; charset=utf-8';
      if (!response.destroyed) response.writeHead(status, { 'Content-Type': contentType }).end(content);
    };
    const fail = (status, message) => send(status, JSON.stringify({ error: message }));
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)) {
      return fail(403, '需要从 Thepack 本机页面访问。');
    }
    if (request.method !== 'GET') return fail(405, 'Thepack Registry 接口只接受 GET。');
    try {
      const url = new URL(request.url, origin);
      if (url.origin !== origin) return fail(403, '需要从 Thepack 本机页面访问。');
      if (url.pathname.startsWith('/registry-api/')) {
        const site = request.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') return fail(403, '需要从 Thepack 本机页面访问。');
        const controller = new AbortController();
        response.once('close', () => controller.abort());
        const data = await readRegistry(url, controller.signal);
        return send(200, JSON.stringify(data));
      }
      if (url.pathname === '/favicon.ico') return response.writeHead(204).end();
      const asset = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      if (!assets.has(asset)) return fail(404, '找不到页面。');
      send(200, await readFile(join(app, asset)), types[extname(asset)]);
    } catch (error) {
      if (error instanceof RegistryError) return fail(error.status, error.message);
      fail(500, 'Thepack 本机服务无法完成读取。');
    }
  });
  return server;
}

async function main() {
  const [, , option, ready] = process.argv;
  if (option !== '--ready' || !ready || process.argv.length !== 4) {
    throw new Error('请通过 Thepack 的 launch.command 启动 Registry 连接。');
  }
  const server = createLocalServer(readConfig());
  const origin = await listenWithSavedPort(server, join(dirname(ready), 'registry.port'));
  try {
    writeFileSync(ready + '.tmp', origin + '\n', { mode: 0o600 });
    renameSync(ready + '.tmp', ready);
  } catch {
    server.close();
    throw new Error('无法写入 Thepack 本机服务的启动状态。');
  }
  // The launcher records the browser PID after reading the ready file.
  const browserPidFile = join(dirname(ready), 'browser.pid');
  const deadline = Date.now() + 20_000;
  let launched = false;
  const watch = setInterval(() => {
    try {
      const pid = Number(readFileSync(browserPidFile, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid < 2) throw new Error();
      process.kill(pid, 0);
      launched = true;
      return;
    } catch {
      if (launched || Date.now() >= deadline) server.close();
    }
  }, 1000);
  watch.unref();
  server.once('close', () => clearInterval(watch));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
