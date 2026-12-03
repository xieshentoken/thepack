import { readFileSync, writeFileSync } from 'node:fs';

function savedPort(file) {
  let value;
  try { value = readFileSync(file, 'utf8').trim(); }
  catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw new Error('无法读取 Thepack 本机端口记录。', { cause: error });
  }
  const port = Number(value);
  if (!/^[1-9]\d{0,4}$/.test(value) || !Number.isSafeInteger(port) || port > 65535) {
    throw new Error('Thepack 本机端口记录无效，已保留记录并使用离线模式。');
  }
  return port;
}

// Browser autosave is tied to the origin, so each project reuses its first bound port.
export async function listenWithSavedPort(server, portFile) {
  const port = savedPort(portFile);
  try {
    await new Promise((resolve, reject) => {
      const failed = error => { server.off('listening', listening); reject(error); };
      const listening = () => { server.off('error', failed); resolve(); };
      server.once('error', failed);
      server.once('listening', listening);
      server.listen({ port, host: '127.0.0.1', exclusive: true });
    });
  } catch (error) {
    if (port && error.code === 'EADDRINUSE') {
      throw new Error('Thepack 已保存的本机端口被占用，已保留端口记录并使用离线模式。', { cause: error });
    }
    throw error;
  }
  const actual = server.address().port;
  if (!port) {
    try {
      // Never replace another launch's record or a previously established origin.
      writeFileSync(portFile, actual + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      await new Promise(resolve => server.close(resolve));
      throw new Error('无法保存 Thepack 本机端口，已保留现有记录并使用离线模式。', { cause: error });
    }
  }
  return 'http://127.0.0.1:' + actual + '/';
}
