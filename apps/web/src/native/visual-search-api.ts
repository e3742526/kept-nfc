import {
  newId,
  type VisualSearchCoverage,
  VisualSearchCoverageSchema,
  type VisualSearchInputResponse,
  VisualSearchInputResponseSchema,
  type VisualSearchMatch,
  type VisualSearchRequest,
  type VisualSearchResult,
  VisualSearchResultSchema,
} from '@kept/shared';
import type { z } from 'zod';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { FileUrl } from '@/api/inventory/types';
import { visualSearchPaths } from '@/api/visual-search/paths';
import type { PlatformTransport } from './adapters';
import { type Connection, native, networkError, type PhotoInput, unwrap } from './bridge';

import { measureImage } from './image-performance';

export const NATIVE_VISUAL_SOURCE_MAX_BYTES = 24 * 1024 * 1024;

export class VisualSearchProtocolError extends Error {
  constructor() {
    super('Incompatible visual search response');
    this.name = 'VisualSearchProtocolError';
  }
}

export type VisualSearchAdapter = {
  status(connection: Connection, locationId?: string): Promise<VisualSearchCoverage>;
  upload(
    connection: Connection,
    image: PhotoInput,
    locationId?: string,
    signal?: AbortSignal,
  ): Promise<VisualSearchInputResponse>;
  search(connection: Connection, body: VisualSearchRequest): Promise<VisualSearchResult>;
  cancel(connection: Connection, inputId: string): Promise<void>;
  thumbnail(connection: Connection, match: VisualSearchMatch): Promise<string>;
};

async function decode<T>(schema: z.ZodType<T>, response: Promise<unknown>): Promise<T> {
  try {
    const parsed = schema.safeParse(await response);
    if (!parsed.success) throw new VisualSearchProtocolError();
    return parsed.data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new VisualSearchProtocolError();
    throw error;
  }
}

function imageBase64(file: File, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onloadend = () => signal?.removeEventListener('abort', abort);
    reader.onabort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const data = typeof reader.result === 'string' ? reader.result : '';
      const start = data.indexOf('base64,');
      if (start < 0) reject(new Error('Photo could not be read'));
      else resolve(data.slice(start + 'base64,'.length));
    };
    reader.readAsDataURL(file);
  });
}

function scope(locationId: string | undefined) {
  return qs({ locationIds: locationId });
}

export function nativeVisualSearch(request: PlatformTransport['request']): VisualSearchAdapter {
  return {
    status: (connection, locationId) =>
      decode(
        VisualSearchCoverageSchema,
        request(connection, visualSearchPaths.status + scope(locationId)),
      ),
    async upload(connection, image, locationId, signal) {
      const measure = measureImage('ai-prepare');
      const requestId = newId();
      const cancel = () => {
        void native.cancelVisualUpload({ context: connection.id, requestId }).catch(() => {});
      };
      const input =
        'assetId' in image
          ? { assetId: image.assetId }
          : { image: await imageBase64(image, signal) };
      measure(1, input.image?.length ?? 0);
      signal?.throwIfAborted();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const response = await native
          .uploadVisualQuery({
            context: connection.id,
            requestId,
            ...input,
            ...(locationId ? { locationIds: locationId } : {}),
          })
          .catch(networkError);
        return await decode(VisualSearchInputResponseSchema, unwrap(response));
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    search: (connection, body) =>
      decode(
        VisualSearchResultSchema,
        request(connection, visualSearchPaths.search, { method: 'POST', body }),
      ),
    cancel: (connection, inputId) =>
      request(connection, visualSearchPaths.inputById(inputId), { method: 'DELETE' }),
    async thumbnail(connection, match) {
      const { url } = await request<FileUrl>(
        connection,
        inventoryPaths.fileUrl(match.fileId) + qs({ thingId: match.thingId }),
        { method: 'POST', body: { variant: 'thumb' } },
      );
      return url;
    },
  };
}
