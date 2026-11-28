import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The map shapes page's description says the words find a shape in each of Kept's languages: it
// names none of them, since naming them dates as soon as one is added. The docs are English only
// (f0908406), so the English page is the one to check.

const description = () => {
  const url = new URL('./content/docs/users/map-shapes.mdx', import.meta.url);
  const line = readFileSync(url, 'utf8').split('\n')[2] ?? '';
  return line.replace(/^description: /, '');
};

describe('the map shapes description', () => {
  it('names no list of languages', () => {
    const text = description();
    expect(text).toContain('Kept');
    expect(text).not.toMatch(/Arabic|German|Spanish|French|Italian|Ukrainian|Vietnamese/);
  });
});
