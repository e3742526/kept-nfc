import { expect, it } from 'vitest';
import { safeHttpUrl } from './safe-http-url';

it('allows absolute HTTP destinations and refuses other URL schemes', () => {
  expect(safeHttpUrl(' https://docs.example.test/manual ')).toBe(
    'https://docs.example.test/manual',
  );
  expect(safeHttpUrl('http://docs.example.test')).toBe('http://docs.example.test/');
  for (const url of [
    null,
    '',
    '/local',
    '//other.example.test',
    'mailto:help@example.test',
    'data:application/pdf,example',
  ]) {
    expect(safeHttpUrl(url)).toBeUndefined();
  }
});
