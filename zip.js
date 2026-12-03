(() => {
  'use strict';

  // XLSX reports use single-disk ZIP archives with stored or raw-DEFLATE entries.
  function openZip(bytes) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = offset => data.getUint16(offset, true);
    const u32 = offset => data.getUint32(offset, true);
    const invalid = () => new Error('XLSX 压缩文件结构无效或不完整。');
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    let end = bytes.length - 22;
    const searchLimit = Math.max(0, end - 65535);
    while (end >= searchLimit &&
      (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
    if (end < searchLimit) throw invalid();
    const count = u16(end + 10);
    if (count === 65535 || u16(end + 4) || u16(end + 6) || u16(end + 8) !== count) {
      throw new Error('请导出标准、未加密的 XLSX 工作簿。');
    }
    const entries = new Map();
    const directory = u32(end + 16);
    const directoryEnd = directory + u32(end + 12);
    if (directoryEnd !== end) throw invalid();
    let offset = directory;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > directoryEnd || u32(offset) !== 0x02014b50) throw invalid();
      const nameEnd = offset + 46 + u16(offset + 28);
      const next = nameEnd + u16(offset + 30) + u16(offset + 32);
      if (next > directoryEnd) throw invalid();
      const name = utf8.decode(bytes.subarray(offset + 46, nameEnd));
      if (entries.has(name)) throw invalid();
      entries.set(name, { flags: u16(offset + 8), method: u16(offset + 10),
        compressed: u32(offset + 20), size: u32(offset + 24), local: u32(offset + 42) });
      offset = next;
    }
    if (offset !== directoryEnd) throw invalid();

    async function readText(name) {
      const entry = entries.get(name);
      if (!entry) throw new Error('XLSX 缺少工作簿部件：' + name);
      const { flags, method, compressed, size, local } = entry;
      if (flags & 1 || ![0, 8].includes(method)) throw new Error('请导出标准、未加密的 XLSX 工作簿。');
      if (size > 16 * 1024 * 1024) throw new Error('XLSX 工作表过大，请仅导出粒度报告。');
      if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 8) !== method) throw invalid();
      const start = local + 30 + u16(local + 26) + u16(local + 28);
      if (start + compressed > directory) throw invalid();
      const packed = bytes.subarray(start, start + compressed);
      if (method === 0) {
        if (compressed !== size) throw invalid();
        return utf8.decode(packed);
      }
      let inflater;
      try {
        inflater = new DecompressionStream('deflate-raw');
      } catch {
        throw new Error('当前浏览器无法解压 XLSX。请使用较新版 Chrome 或 Edge，或导出 CSV。');
      }
      const reader = new Blob([packed]).stream().pipeThrough(inflater).getReader();
      const output = new Uint8Array(size);
      let written = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (written + value.length > size) {
            await reader.cancel();
            throw invalid();
          }
          output.set(value, written);
          written += value.length;
        }
      } catch {
        throw invalid();
      } finally {
        reader.releaseLock();
      }
      if (written !== size) throw invalid();
      return utf8.decode(output);
    }
    return { readText };
  }

  if (typeof module === 'object') module.exports = { openZip };
  else globalThis.DFZip = { openZip };
})();
