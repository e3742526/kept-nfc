import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { pgTools } from './pg-tools.js';

it('reports an early restore failure without waiting for the unread dump', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kept-restore-test-'));
  try {
    const dump = join(dir, 'source.dump');
    await writeFile(dump, '');
    await truncate(dump, 16 << 20);
    const tools = pgTools({
      prefix: [
        process.execPath,
        '-e',
        "process.stderr.write('restore refused');process.exit(2)",
        '--',
      ],
    });
    await expect(tools.restore('postgres://kept@db.example.test/fixture', dump)).rejects.toThrow(
      'pg_restore failed (exit 2): restore refused',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
