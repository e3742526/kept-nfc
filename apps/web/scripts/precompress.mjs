import { readdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const root = new URL('../dist/', import.meta.url);
const brotli = promisify(brotliCompress);
const deflate = promisify(gzip);
// Siblings are safe only for fingerprinted assets. In particular, a new worker
// must be served as soon as its stable sw.js URL changes.
const assets = (await readdir(root, { recursive: true })).filter(
  (name) => name.startsWith('assets/') && /\.(?:css|js)$/.test(name),
);

for (const name of assets) {
  const file = new URL(name, root);
  const bytes = await readFile(file);
  if (bytes.length < 1024) continue;
  const [br, gz] = await Promise.all([
    brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
    deflate(bytes),
  ]);
  await Promise.all([
    writeFile(new URL(`${name}.br`, root), br),
    writeFile(new URL(`${name}.gz`, root), gz),
  ]);
}
