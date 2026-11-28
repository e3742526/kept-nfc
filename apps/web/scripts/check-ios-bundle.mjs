import { readdir, readFile, stat } from 'node:fs/promises';

const root = new URL('../dist-ios/', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
const assets = new Set(
  Array.from(html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+\.js)"/g), (match) => match[1]),
);
const sizes = await Promise.all(
  Array.from(assets, async (file) => (await stat(new URL(file, root))).size),
);
const startup = sizes.reduce((total, n) => total + n, 0);
const limit = 1_300_000;
const legacy = (await readdir(new URL('assets/', root))).filter((file) => file.endsWith('.woff'));
if (assets.size === 0 || startup > limit || legacy.length) {
  throw new Error(
    `iOS bundle: ${startup} B startup JS (limit ${limit} B), ${legacy.length} legacy fonts`,
  );
}
console.log(`iOS bundle: ${startup} B startup JS, no legacy fonts`);
