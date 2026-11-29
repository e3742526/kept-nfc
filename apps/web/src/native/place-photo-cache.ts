import { useEffect, useState } from 'react';
import { ApiError } from '@/api/client';
import type { AttachmentView, PlaceView } from '@/api/inventory/types';
import { referencePhotos } from '@/components/places/reference-photos';
import { type PlatformAdapters, usePlatform } from './adapters';
import type { Connection } from './bridge';
import { measureImage } from './image-performance';

const key = 'placePhotoCache';
const storageLimit = 60_000;
type PlacePhotos = {
  id: string;
  locationId: string;
  photos: AttachmentView[];
  cover?: { fileId: string; jpeg: string };
  nativeCover?: { fileId: string; version: string };
};
type PlaceScope = (place: Pick<PlacePhotos, 'id' | 'locationId'>) => boolean;
type PlaceRead = { inScope?: PlaceScope; place?: Pick<PlacePhotos, 'id' | 'locationId'> };
const placeReads = new Map<string, Map<string, PlaceRead>>();

async function read(connection: Connection, adapters: PlatformAdapters): Promise<PlacePhotos[]> {
  const value = await adapters.outbox.getValue(connection, key);
  return value ? (JSON.parse(value) as PlacePhotos[]) : [];
}

// Group reads and writes for overlapping gallery refreshes without losing mutation order.
type Change = {
  apply: (places: PlacePhotos[]) => PlacePhotos[] | Promise<PlacePhotos[]>;
  resolve: () => void;
  reject: (error: unknown) => void;
};
let writes = Promise.resolve();
let waiting: { context: string; adapters: PlatformAdapters; changes: Change[] } | undefined;

function update(connection: Connection, adapters: PlatformAdapters, apply: Change['apply']) {
  return new Promise<void>((resolve, reject) => {
    const change = { apply, resolve, reject };
    if (waiting?.context === connection.id && waiting.adapters === adapters) {
      waiting.changes.push(change);
      return;
    }
    const batch = { context: connection.id, adapters, changes: [change] };
    waiting = batch;
    const finishCollection = () => {
      if (waiting === batch) waiting = undefined;
    };
    writes = writes
      .then(async () => {
        const current = await read(connection, adapters);
        let next = current;
        const applied: Change[] = [];
        for (const op of batch.changes) {
          try {
            next = await op.apply(next);
            applied.push(op);
          } catch (error) {
            op.reject(error);
          }
        }
        finishCollection();
        if (next !== current) {
          const encoder = new TextEncoder();
          let data = JSON.stringify(next);
          while (next.length && encoder.encode(data).length > storageLimit) {
            next.pop();
            data = JSON.stringify(next);
          }
          if (next.length) await adapters.outbox.setValue(connection, key, data);
          else await adapters.outbox.deleteValue(connection, key);
        }
        for (const op of applied) op.resolve();
      })
      .catch((error: unknown) => {
        finishCollection();
        for (const op of batch.changes) op.reject(error);
      });
  });
}

async function rememberPlacePhotos(
  connection: Connection,
  adapters: PlatformAdapters,
  place: Pick<PlaceView, 'id' | 'locationId' | 'attachments'>,
  isCurrent: () => boolean,
) {
  const photos = referencePhotos(place.attachments).slice(0, 12);
  const selected = photos[0];
  const file = selected?.file;
  let downloaded: PlacePhotos['nativeCover'];
  let thumbnail: PlacePhotos['cover'];
  if (selected && file?.thumbUrl && isCurrent()) {
    if (adapters.media.cover) {
      const version = `${selected.id}:${selected.rowVersion}:${file.sha256}`;
      const measure = measureImage('cover');
      const url = await adapters.media
        .cover(connection, { place: place.id, file: file.id, version, fetch: true })
        .catch(() => undefined);
      measure(1, 0);
      if (url) downloaded = { fileId: file.id, version };
    } else if (adapters.media.readThumbnail) {
      // Skip fetching a WebView thumbnail already present in metadata.
      const previous = (await read(connection, adapters)).find(({ id }) => id === place.id);
      if (previous?.cover?.fileId === file.id) thumbnail = previous.cover;
      else if (isCurrent()) {
        const jpeg = await adapters.media
          .readThumbnail(connection, file.thumbUrl)
          .catch(() => undefined);
        if (jpeg && jpeg.length <= 54_616) thumbnail = { fileId: file.id, jpeg };
      }
    }
  }
  return update(connection, adapters, async (places) => {
    if (!isCurrent()) return places;
    const remaining = places.filter(({ id }) => id !== place.id);
    if (!photos.length) {
      await adapters.media.cover?.(connection, { place: place.id, forget: true }).catch(() => {});
      return remaining.length === places.length ? places : remaining;
    }
    const previous = places.find(({ id }) => id === place.id);
    const stillAttached = (id: string) => photos.some((photo) => photo.file?.id === id);
    const nativeCover =
      downloaded ??
      (previous?.nativeCover && stillAttached(previous.nativeCover.fileId)
        ? previous.nativeCover
        : undefined);
    const cover = nativeCover
      ? undefined
      : (thumbnail ??
        (previous?.cover && stillAttached(previous.cover.fileId) ? previous.cover : undefined));
    return [
      {
        id: place.id,
        locationId: place.locationId,
        photos: photos.map((photo) => ({
          ...photo,
          url: null,
          file: photo.file && { ...photo.file, thumbUrl: null, displayUrl: null },
        })),
        ...(cover ? { cover } : {}),
        ...(nativeCover ? { nativeCover } : {}),
      },
      ...remaining.slice(0, 19),
    ];
  });
}

/** Only the current request for a place can repopulate its offline gallery. */
export async function loadPlaceWithPhotoCache(
  connection: Connection,
  adapters: PlatformAdapters,
  id: string,
  request: () => Promise<PlaceView>,
): Promise<PlaceView> {
  const reads = placeReads.get(connection.id) ?? new Map<string, PlaceRead>();
  placeReads.set(connection.id, reads);
  const read: PlaceRead = {};
  reads.set(id, read);
  const isCurrent = () => reads.get(id) === read;
  const release = () => {
    if (isCurrent()) reads.delete(id);
    if (!reads.size && placeReads.get(connection.id) === reads) placeReads.delete(connection.id);
  };
  let save: Promise<void> | undefined;
  try {
    const place = await request();
    if (isCurrent() && place?.id === id && Array.isArray(place.attachments)) {
      read.place = place;
      save = rememberPlacePhotos(
        connection,
        adapters,
        place,
        () => isCurrent() && read.inScope?.(place) !== false,
      );
    }
    return place;
  } catch (error) {
    if (isCurrent() && error instanceof ApiError && [403, 404].includes(error.status)) {
      void forgetPlacePhotos(connection, adapters, id).catch(() => {});
    }
    throw error;
  } finally {
    if (save) void save.then(release, release);
    else release();
  }
}

export function prunePlacePhotos(
  connection: Connection,
  adapters: PlatformAdapters,
  keep: PlaceScope,
) {
  return update(connection, adapters, async (places) => {
    const retained = places.filter(keep);
    if (adapters.media.cover) {
      for (const { id } of places.filter((entry) => !keep(entry))) {
        await adapters.media.cover(connection, { place: id, forget: true }).catch(() => {});
      }
    }
    return retained.length === places.length ? places : retained;
  });
}

export function forgetPlacePhotos(connection: Connection, adapters: PlatformAdapters, id: string) {
  placeReads.get(connection.id)?.delete(id);
  return update(connection, adapters, async (places) => {
    await adapters.media.cover?.(connection, { place: id, forget: true }).catch(() => {});
    return places.some((place) => place.id === id)
      ? places.filter((place) => place.id !== id)
      : places;
  });
}

export async function refreshPlacePhotoCache(
  connection: Connection,
  adapters: PlatformAdapters,
  keep: PlaceScope,
  reload: (id: string) => Promise<unknown>,
) {
  // A pending detail response must still belong to the refreshed inventory.
  const invalidated: Promise<void>[] = [];
  for (const [id, read] of placeReads.get(connection.id) ?? []) {
    read.inScope = keep;
    if (read.place && !keep(read.place))
      invalidated.push(forgetPlacePhotos(connection, adapters, id));
  }
  await Promise.all([...invalidated, prunePlacePhotos(connection, adapters, keep)]);
  const cached = await read(connection, adapters);
  await Promise.allSettled(cached.map(({ id }) => reload(id)));
}

export function useOfflinePlacePhotos(connection: Connection, id: string, online: boolean) {
  const adapters = usePlatform();
  const [cached, setCached] = useState<{ context: string; id: string; photos: AttachmentView[] }>();
  useEffect(() => {
    if (online) {
      setCached(undefined);
      return;
    }
    let active = true;
    let url: string | undefined;
    let objectUrl: string | undefined;
    void writes
      .then(() => read(connection, adapters))
      .then(async (places) => {
        if (!active) return;
        const place = places.find((place) => place.id === id);
        if (!place) {
          setCached(undefined);
          return;
        }
        const { cover, nativeCover } = place;
        if (nativeCover)
          url = await adapters.media
            .cover?.(connection, {
              place: id,
              file: nativeCover.fileId,
              version: nativeCover.version,
            })
            .catch(() => undefined);
        if (!active) return;
        if (!url && cover && typeof URL.createObjectURL === 'function') {
          const bytes = Uint8Array.from(atob(cover.jpeg), (byte) => byte.charCodeAt(0));
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
          url = objectUrl;
        }
        const photos = place.photos.map((photo) =>
          photo.file && url && photo.file.id === (objectUrl ? cover?.fileId : nativeCover?.fileId)
            ? { ...photo, file: { ...photo.file, thumbUrl: url, displayUrl: url } }
            : photo,
        );
        setCached({ context: connection.id, id, photos });
      })
      .catch(() => {
        if (active) setCached(undefined);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [adapters, connection, id, online]);
  return !online && cached?.context === connection.id && cached.id === id
    ? cached.photos
    : undefined;
}
