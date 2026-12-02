import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { BlobStore } from '../storage/blob-store.js';
import { hashBlob, parseManifest } from './manifest.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function store(over: Partial<BlobStore>): BlobStore {
  return {
    put: async () => {},
    stream: async () => Readable.from([Buffer.from('streamed')]),
    delete: async () => {},
    exists: async () => true,
    signedUrl: async () => '',
    ...over,
  };
}

describe('hashBlob', () => {
  it('asks a store that can hash its own files (local storage), and never opens a stream', async () => {
    const got = await hashBlob(
      store({
        hash: async (key) => ({ sha256: `of ${key}`, bytes: 3 }),
        stream: async () => {
          throw new Error('streamed instead');
        },
      }),
      'o/k',
    );
    expect(got).toEqual({ sha256: 'of o/k', bytes: 3 });
  });

  it('streams from a store without one (S3)', async () => {
    expect(await hashBlob(store({}), 'o/k')).toEqual({ sha256: sha('streamed'), bytes: 8 });
  });
});

describe('parseManifest', () => {
  it('only accepts the database and blob names within a restore', () => {
    const key = 'f/00000000-0000-7000-8000-000000000001/00000000-0000-7000-8000-000000000002';
    const make = (file: string, blobKey: string) =>
      JSON.stringify({
        format: 'kept-backup',
        version: 2,
        digests: {},
        database: { file },
        blobs: [{ key: blobKey }],
        missing: [],
      });
    expect(parseManifest(make('db.dump', key)).database.file).toBe('db.dump');
    expect(() => parseManifest(make('old/db.dump', key))).toThrow(/invalid file paths/);
    expect(() => parseManifest(make('db.dump', 'other/file'))).toThrow(/invalid file paths/);
  });
});
