import { Capacitor } from '@capacitor/core';
import { DeviceItemLookup, type DeviceItemLookupRequest, newId, PhotoDetails } from '@kept/shared';
import { createContext, createElement, type ReactNode, useContext } from 'react';
import type { AskBody, AskResult } from '@/api/assistant/types';
import { capturePaths } from '@/api/capture/paths';
import { inventoryPaths } from '@/api/inventory/paths';
import type { FileView } from '@/api/inventory/types';
import { fromFile } from '@/camera/image';
import type { NativeThermalDocument } from '@/components/labels/thermal/native';
import type { NiimbotOutput } from '@/components/labels/thermal/niimbot';
import {
  type Capture,
  type CaptureAIModel,
  type CaptureAIProvider,
  type CaptureAIStatus,
  type CompletionState,
  type Connection,
  type FindTagEvent,
  type ImageCapabilities,
  type LabelPdf,
  type LabelSheet,
  type NativePhoto,
  type NativeRequestOptions,
  native,
  nativeRequest,
  networkError,
  type PendingCapture,
  type PhotoInput,
  type PhotoSourceLabels,
  type StorageStats,
  type SyncOpRow,
  type TagReading,
  unwrap,
} from './bridge';
import { measureImage } from './image-performance';
import { nativeVisualSearch, type VisualSearchAdapter } from './visual-search-api';

export type PlatformCredentials = {
  connection(): Promise<Connection | null>;
  connect(address: string): Promise<Connection>;
  disconnect(): Promise<{ revoked: boolean }>;
};

export type PlatformTransport = {
  request<T>(connection: Connection, path: string, options?: NativeRequestOptions): Promise<T>;
  assistantPhotoTurn?(
    connection: Connection,
    input: {
      threadId: string;
      assetId: string;
      body: Omit<AskBody, 'photo'>;
      idempotencyKey: string;
    },
    signal?: AbortSignal,
  ): Promise<AskResult>;
  uploadOriginal(
    connection: Connection,
    input: {
      id: string;
      file: string;
      location: string;
      uploadId?: string;
      stagedPhotoMime?: string;
      placePhoto?: boolean;
    },
  ): Promise<FileView>;
};

export type OutboxStatus = {
  pending: PendingCapture[];
  stats: StorageStats;
  completions: Record<string, CompletionState>;
  held: PendingCapture[];
};

export type PlatformOutbox = {
  stage(
    connection: Connection,
    input: { id: string; file: string; offset: number; data: string },
  ): Promise<void>;
  save(
    connection: Connection,
    input: { id: string; takenAt: string; payload: string; files: string },
  ): Promise<void>;
  abort(connection: Connection, id: string): Promise<void>;
  list(connection: Connection): Promise<PendingCapture[]>;
  failed(connection: Connection, id: string, reason: string): Promise<void>;
  clearFailure(connection: Connection, id: string): Promise<void>;
  retarget(connection: Connection, id: string, payload: string): Promise<Capture>;
  complete(connection: Connection, id: string): Promise<void>;
  discard(connection: Connection, id: string): Promise<void>;
  completions(
    connection: Connection,
    ids?: readonly string[],
  ): Promise<Record<string, CompletionState>>;
  listHeld(connection: Connection): Promise<PendingCapture[]>;
  discardHeld(connection: Connection, heldContext: string, id: string): Promise<void>;
  stats(connection: Connection): Promise<StorageStats>;
  status?(connection: Connection): Promise<OutboxStatus>;
  cached(connection: Connection, projection?: 'inventoryRefresh'): Promise<string | undefined>;
  saveCache(connection: Connection, data: string): Promise<void>;
  clearCache(connection: Connection): Promise<void>;
  getValue(connection: Connection, key: string): Promise<string | undefined>;
  setValue(connection: Connection, key: string, data: string): Promise<void>;
  deleteValue(connection: Connection, key: string): Promise<void>;
  /** The durable `/sync/ops` queue (native/sync-queue.ts sends it by the shared rules). */
  syncQueue: PlatformSyncQueue;
};

export type PlatformSyncQueue = {
  /** Queues a capture's ops; a key already queued keeps its row, item and state. */
  enqueue(
    connection: Connection,
    capture: string,
    ops: { idempotencyKey: string; item: string }[],
  ): Promise<SyncOpRow[]>;
  list(connection: Connection): Promise<SyncOpRow[]>;
  listByCapture?(connection: Connection, capture: string): Promise<SyncOpRow[]>;
  markSent?(connection: Connection, seqs: number[]): Promise<SyncOpRow[]>;
  unblock?(connection: Connection): Promise<void>;
  settleBatch?(
    connection: Connection,
    answers: { key: string; state: string; result: string }[],
  ): Promise<void>;
  setState(connection: Connection, seqs: number[], state: string): Promise<void>;
  settle(connection: Connection, key: string, state: string, result: string): Promise<void>;
  /** Takes back ops still `pending` or `blocked`; answers the keys removed. */
  unqueue(connection: Connection, keys: string[]): Promise<string[]>;
  /** Clears a capture's ops unless one is `sent` or `applied`; false when refused. */
  release(connection: Connection, capture: string): Promise<boolean>;
};

export type PlatformNfc = {
  scanTag(
    connection: Connection,
    input: {
      mode: 'read' | 'inspect' | 'write';
      url?: string;
      fingerprint?: string;
      messages: Record<string, string>;
    },
  ): Promise<TagReading>;
  startFind(
    connection: Connection,
    input: { sessionId: string; messages: Record<string, string> },
  ): Promise<TagReading & { sessionId?: string }>;
  continueFind(connection: Connection, sessionId: string, message?: string): Promise<void>;
  finishFind(connection: Connection, sessionId: string, message?: string): Promise<void>;
  cancelTag(sessionId?: string): Promise<void>;
  onFindReading(callback: (reading: FindTagEvent) => void): Promise<() => Promise<void> | void>;
};

export type PlatformFeedback = {
  match(connection: Connection, announcement?: string): Promise<void>;
  nonMatch(connection: Connection, announcement?: string): Promise<void>;
};

export type PlatformMedia = {
  cover?(
    connection: Connection,
    input: {
      place: string;
      file?: string;
      version?: string;
      fetch?: boolean;
      forget?: boolean;
    },
  ): Promise<string | undefined>;
  readThumbnail?(connection: Connection, url: string): Promise<string>;
  openRemote(
    connection: Connection,
    input: { thing?: string; file: string; mime: string; variant?: 'display' },
  ): Promise<void>;
  openPending(connection: Connection, input: { id: string; file: string }): Promise<void>;
  thermalPdf?(
    connection: Connection,
    document: NativeThermalDocument,
    share: boolean,
    title: string,
  ): Promise<'submitted' | 'cancelled' | 'shared'>;
  shareLabelSheet?(connection: Connection, input: LabelSheet): Promise<void>;
  shareLabelPdf(connection: Connection, input: LabelPdf): Promise<void>;
  openHeld(
    connection: Connection,
    input: { heldContext: string; id: string; file: string },
  ): Promise<void>;
  exportHeld(
    connection: Connection,
    input: { heldContext: string; id: string; metadata: string },
  ): Promise<void>;
};

export type PlatformLifecycle = {
  takeLink(connection: Connection): Promise<string | undefined>;
  onLink(callback: () => void): Promise<() => Promise<void> | void>;
  onAppStateChange(
    callback: (state: { active: boolean }) => void,
  ): Promise<() => Promise<void> | void>;
};

export type PlatformImages = {
  capabilities(connection: Connection): Promise<ImageCapabilities>;
  pick(
    connection: Connection,
    camera: boolean,
    limit: number,
    sources?: PhotoSourceLabels,
  ): Promise<NativePhoto[]>;
  stage(
    connection: Connection,
    photo: NativePhoto,
    id: string,
    file: string,
    cover?: boolean,
  ): Promise<{ mime: string; bytes: number }>;
  preview(connection: Connection, photo: NativePhoto, pixels: number): Promise<string | undefined>;
  hash(connection: Connection, photo: NativePhoto): Promise<string>;
  productCodes(
    connection: Connection,
    photo: NativePhoto,
  ): Promise<{ text: string; format: string }[]>;
  release(connection: Connection, photo: NativePhoto): Promise<void>;
};

export type PlatformAdapters = {
  images?: PlatformImages;
  credentials: PlatformCredentials;
  transport: PlatformTransport;
  outbox: PlatformOutbox;
  nfc: PlatformNfc;
  feedback: PlatformFeedback;
  media: PlatformMedia;
  lifecycle: PlatformLifecycle;
  niimbot?: (connection: Connection) => NiimbotOutput;
  visualSearch?: VisualSearchAdapter;
  captureAI?: {
    serverProposals?: (
      connection: Connection,
      locationId: string,
      file: PhotoInput,
      signal?: AbortSignal,
    ) => Promise<unknown>;
    lookupItem?: (
      connection: Connection,
      input: DeviceItemLookupRequest,
      signal?: AbortSignal,
    ) => Promise<DeviceItemLookup>;
    /** The ChatGPT plan's reading of a thing's photos (signed links) and one just taken: JSON text. */
    chatGPTDetails?: (
      connection: Connection,
      model: string,
      input: { urls: string[]; photo?: PhotoInput },
      signal?: AbortSignal,
    ) => Promise<string>;
    /** What a thing's photos (and one just taken) say about it, for its edit form. */
    photoDetails?: (
      connection: Connection,
      thingId: string,
      input: { attachmentIds: string[]; photo?: PhotoInput },
      signal?: AbortSignal,
    ) => Promise<PhotoDetails>;
    status(connection: Connection): Promise<CaptureAIStatus>;
    connect(connection: Connection): Promise<{ account: string }>;
    disconnect(connection: Connection): Promise<{ revoked: boolean }>;
    models(connection: Connection): Promise<CaptureAIModel[]>;
    suggest(
      connection: Connection,
      provider: Exclude<CaptureAIProvider, 'server'>,
      file: PhotoInput,
      model?: string,
      multiple?: boolean,
      signal?: AbortSignal,
    ): Promise<{ name: string }>;
  };
};

const callOutbox = (
  connection: Connection,
  action: string,
  fields: Record<string, string | number | object[]> = {},
) => native.outbox({ context: connection.id, action, ...fields }).catch(networkError);

/** Matches a caller's lifetime to the native session's lifetime. */
async function withNativeAI<T>(
  context: string,
  signal: AbortSignal | undefined,
  run: (scope: { context: string; requestId: string }) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const scope = { context, requestId: newId() };
  const cancel = () => void native.cancelAIRequest(scope).catch(() => {});
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await run(scope).catch(networkError);
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

async function photoJpeg(file: File): Promise<string> {
  const measure = measureImage('ai-prepare');
  const { original, previewUnavailable } = await fromFile(file, 'thing');
  if (previewUnavailable || original.type !== 'image/jpeg') throw new Error('Invalid photo');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const prefix = 'data:image/jpeg;base64,';
      if (typeof reader.result === 'string' && reader.result.startsWith(prefix)) {
        const jpeg = reader.result.slice(prefix.length);
        measure(1, jpeg.length);
        resolve(jpeg);
      } else reject(new Error('Invalid photo'));
    };
    reader.readAsDataURL(original);
  });
}

const iosImages = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('KeptNative');
const imageFile = (
  connection: Connection,
  photo: NativePhoto,
  input: Omit<Parameters<typeof native.imageFile>[0], 'context' | 'assetId'>,
) =>
  native
    .imageFile({ context: connection.id, assetId: photo.assetId, ...input })
    .catch(networkError);

const images: PlatformImages = {
  capabilities: ({ id: context }) => native.imageCapabilities({ context }).catch(networkError),
  pick: async ({ id: context }, camera, limit, sources) =>
    (
      await native
        .pickImages({ context, camera, limit, ...(sources ? { sources } : {}) })
        .catch(networkError)
    ).assets,
  async stage(connection, photo, id, file, cover) {
    const result = await imageFile(connection, photo, {
      action: 'stage',
      id,
      file,
      ...(cover ? { cover } : {}),
    });
    return { mime: result.mime ?? photo.type, bytes: result.bytes ?? photo.size };
  },
  preview: async (connection, photo, pixels) =>
    (await imageFile(connection, photo, { action: 'preview', pixels })).url,
  hash: async (connection, photo) => {
    const { hash } = await imageFile(connection, photo, { action: 'hash' });
    if (!hash) throw new Error('Photo could not be read');
    return hash;
  },
  productCodes: async (connection, photo) =>
    (await imageFile(connection, photo, { action: 'productCodes' })).codes ?? [],
  release: async (connection, photo) => {
    await imageFile(connection, photo, { action: 'release' });
  },
};

export const capacitorAdapters: PlatformAdapters = {
  ...(iosImages ? { images } : {}),
  niimbot: ({ id: context }) => {
    let waitingForListener: { cancelled: boolean } | undefined;
    return {
      discover: async (showOtherDevices) =>
        (await native.discoverNiimbot({ context, showOtherDevices })).devices,
      identify: (deviceId) => native.identifyNiimbot({ context, deviceId }),
      async print(deviceId, job, onProgress) {
        if (waitingForListener)
          throw Object.assign(new Error('A print is already starting.'), { code: 'niimbot_busy' });
        const jobId = newId();
        const pending = { cancelled: false };
        waitingForListener = pending;
        let listener: Awaited<ReturnType<typeof native.addListener>> | undefined;
        try {
          if (onProgress) {
            listener = await native.addListener('niimbotProgress', (event) => {
              if (event.jobId === jobId)
                onProgress({ completed: event.completed, total: event.total });
            });
          }
          if (pending.cancelled) return { state: 'cancelled', completed: 0 };
          return await native
            .printNiimbot({ ...job, context, deviceId, jobId })
            .catch(networkError);
        } finally {
          if (waitingForListener === pending) waitingForListener = undefined;
          await listener?.remove().catch(() => {});
        }
      },
      cancel() {
        if (waitingForListener) waitingForListener.cancelled = true;
        return native.cancelNiimbot({ context });
      },
    };
  },
  captureAI: {
    async serverProposals(connection, locationId, file, signal) {
      if ('assetId' in file)
        return unwrap(
          await withNativeAI(connection.id, signal, (scope) =>
            native.photoServerAI({ ...scope, assetId: file.assetId, locationId }),
          ),
        );
      signal?.throwIfAborted();
      const jpeg = await photoJpeg(file);
      signal?.throwIfAborted();
      return nativeRequest(connection, capturePaths.nativePhotoProposals, {
        method: 'POST',
        body: { locationId, jpeg },
      });
    },
    async lookupItem(connection, input, signal) {
      signal?.throwIfAborted();
      return DeviceItemLookup.parse(
        await nativeRequest(connection, capturePaths.nativeItemLookup, {
          method: 'POST',
          body: input,
        }),
      );
    },
    async photoDetails(connection, thingId, { attachmentIds, photo }, signal) {
      if (photo && 'assetId' in photo)
        return PhotoDetails.parse(
          await unwrap(
            await withNativeAI(connection.id, signal, (scope) =>
              native.photoServerAI({ ...scope, assetId: photo.assetId, thingId, attachmentIds }),
            ),
          ),
        );
      signal?.throwIfAborted();
      const jpegs = photo ? [await photoJpeg(photo)] : [];
      signal?.throwIfAborted();
      return PhotoDetails.parse(
        await nativeRequest(connection, inventoryPaths.thingPhotoDetails(thingId), {
          method: 'POST',
          body: { attachmentIds, jpegs },
        }),
      );
    },
    async chatGPTDetails({ id }, model, { urls, photo }, signal) {
      signal?.throwIfAborted();
      const asset = photo && 'assetId' in photo ? photo : undefined;
      const jpegs = photo && !('assetId' in photo) ? [await photoJpeg(photo)] : [];
      return (
        await withNativeAI(id, signal, (scope) =>
          native.readItemDetails({
            ...scope,
            model,
            jpegs,
            urls,
            ...(asset ? { assetId: asset.assetId } : {}),
          }),
        )
      ).text;
    },
    status: ({ id }) => native.captureAIStatus({ context: id }).catch(networkError),
    connect: ({ id }) => native.connectCaptureChatGPT({ context: id }).catch(networkError),
    disconnect: ({ id }) => native.disconnectCaptureChatGPT({ context: id }).catch(networkError),
    async models({ id }) {
      return (await native.captureChatGPTModels({ context: id }).catch(networkError)).models;
    },
    async suggest({ id }, provider, file, model, multiple, signal) {
      signal?.throwIfAborted();
      const image = 'assetId' in file ? { assetId: file.assetId } : { jpeg: await photoJpeg(file) };
      return withNativeAI(id, signal, (scope) =>
        native.suggestCaptureName({ ...scope, provider, model, ...image, multiple }),
      );
    },
  },
  credentials: {
    async connection() {
      const saved = await native.connection();
      return 'id' in saved && saved.id ? (saved as Connection) : null;
    },
    connect(address) {
      return native.connect({ address }).catch(networkError);
    },
    disconnect() {
      return native.disconnect().catch(networkError);
    },
  },
  transport: {
    async assistantPhotoTurn(connection, { body, ...input }, signal) {
      const measure = measureImage('ai-prepare');
      const fields = JSON.stringify(body);
      // Photo bytes are leased on the native side. The asset ID is the only image input here.
      measure(1, 0);
      return unwrap(
        await withNativeAI(connection.id, signal, (scope) =>
          native.assistantPhotoTurn({ ...scope, ...input, body: fields }),
        ),
      );
    },
    request: nativeRequest,
    async uploadOriginal(connection, input) {
      const answer = await native
        .uploadOriginal({
          context: connection.id,
          id: input.id,
          file: input.file,
          location: input.location,
          ...(input.uploadId ? { uploadId: input.uploadId } : {}),
          ...(input.stagedPhotoMime ? { stagedPhotoMime: input.stagedPhotoMime } : {}),
          ...(input.placePhoto ? { placePhoto: true } : {}),
        })
        .catch(networkError);
      return unwrap<FileView>(answer);
    },
  },
  outbox: {
    async stage(connection, input) {
      await callOutbox(connection, 'stage', {
        id: input.id,
        file: input.file,
        offset: input.offset,
        data: input.data,
      });
    },
    async save(connection, input) {
      await callOutbox(connection, 'save', {
        id: input.id,
        takenAt: input.takenAt,
        payload: input.payload,
        files: input.files,
      });
    },
    async abort(connection, id) {
      await callOutbox(connection, 'abort', { id });
    },
    async list(connection) {
      const { data } = await callOutbox(connection, 'list');
      return data ? (JSON.parse(data) as PendingCapture[]) : [];
    },
    async status(connection) {
      const { data } = await callOutbox(connection, 'status');
      if (!data) throw new Error('Missing outbox status');
      return JSON.parse(data) as OutboxStatus;
    },
    async failed(connection, id, reason) {
      await callOutbox(connection, 'failed', { id, reason });
    },
    async clearFailure(connection, id) {
      await callOutbox(connection, 'clearFailure', { id });
    },
    async retarget(connection, id, payload) {
      const { data } = await callOutbox(connection, 'retarget', { id, payload });
      if (!data) throw new Error('Missing retarget response');
      return JSON.parse(data) as Capture;
    },
    async complete(connection, id) {
      await callOutbox(connection, 'complete', { id });
    },
    async discard(connection, id) {
      await callOutbox(connection, 'discard', { id });
    },
    async completions(connection, ids) {
      const { data } = await callOutbox(connection, 'completions', {
        ids: JSON.stringify(ids ?? []),
      });
      return data ? (JSON.parse(data) as Record<string, CompletionState>) : {};
    },
    async listHeld(connection) {
      const { data } = await callOutbox(connection, 'heldList');
      return data ? (JSON.parse(data) as PendingCapture[]) : [];
    },
    async discardHeld(connection, heldContext, id) {
      await callOutbox(connection, 'heldDiscard', { heldContext, id });
    },
    async stats(connection) {
      const { data } = await callOutbox(connection, 'stats');
      return data
        ? (JSON.parse(data) as StorageStats)
        : { pendingCount: 0, pendingBytes: 0, cacheBytes: 0 };
    },
    async cached(connection, projection) {
      const { data } = await callOutbox(connection, 'cached', projection ? { projection } : {});
      return data;
    },
    async saveCache(connection, data) {
      await callOutbox(connection, 'saveCache', { data });
    },
    async clearCache(connection) {
      await callOutbox(connection, 'clearCache');
    },
    async getValue(connection, key) {
      const { data } = await callOutbox(connection, 'getValue', { key });
      return data;
    },
    async setValue(connection, key, data) {
      await callOutbox(connection, 'setValue', { key, data });
    },
    async deleteValue(connection, key) {
      await callOutbox(connection, 'deleteValue', { key });
    },
    syncQueue: {
      async enqueue(connection, capture, ops) {
        const { data } = await callOutbox(connection, 'queueEnqueue', {
          capture,
          ops: JSON.stringify(ops),
        });
        return JSON.parse(data ?? '[]') as SyncOpRow[];
      },
      async list(connection) {
        const { rows, data } = await callOutbox(connection, 'queueList');
        return rows ?? (JSON.parse(data ?? '[]') as SyncOpRow[]);
      },
      async listByCapture(connection, capture) {
        const { rows } = await callOutbox(connection, 'queueListByCapture', { capture });
        return rows ?? [];
      },
      async markSent(connection, seqs) {
        const { rows } = await callOutbox(connection, 'queueMarkSent', {
          seqs: JSON.stringify(seqs),
        });
        if (!rows) throw new Error('Missing marked sync operations');
        return rows;
      },
      async unblock(connection) {
        await callOutbox(connection, 'queueUnblock');
      },
      async settleBatch(connection, answers) {
        await callOutbox(connection, 'queueSettleBatch', { answers });
      },
      async setState(connection, seqs, state) {
        await callOutbox(connection, 'queueSetState', { seqs: JSON.stringify(seqs), state });
      },
      async settle(connection, key, state, result) {
        await callOutbox(connection, 'queueSettle', { key, state, result });
      },
      async unqueue(connection, keys) {
        const { data } = await callOutbox(connection, 'queueUnqueue', {
          keys: JSON.stringify(keys),
        });
        return JSON.parse(data ?? '[]') as string[];
      },
      async release(connection, capture) {
        const { data } = await callOutbox(connection, 'queueRelease', { capture });
        return data === 'true';
      },
    },
  },
  nfc: {
    scanTag(connection, input) {
      return native.scanTag({ context: connection.id, ...input });
    },
    startFind(connection, input) {
      return native.startFind({ context: connection.id, ...input });
    },
    continueFind(connection, sessionId, message) {
      return native.continueFind({
        context: connection.id,
        sessionId,
        ...(message ? { message } : {}),
      });
    },
    finishFind(connection, sessionId, message) {
      return native.finishFind({
        context: connection.id,
        sessionId,
        ...(message ? { message } : {}),
      });
    },
    cancelTag(sessionId) {
      return native.cancelTag(sessionId ? { sessionId } : {});
    },
    async onFindReading(callback) {
      const handle = await native.addListener('nfcFind', callback);
      return () => handle.remove();
    },
  },
  feedback: {
    match(connection, announcement) {
      return native.matchFeedback({
        context: connection.id,
        ...(announcement ? { announcement } : {}),
      });
    },
    nonMatch(connection, announcement) {
      return native.nonMatchFeedback({
        context: connection.id,
        ...(announcement ? { announcement } : {}),
      });
    },
  },
  media: {
    ...(iosImages
      ? {
          cover: async (
            { id: context }: Connection,
            input: Parameters<NonNullable<PlatformMedia['cover']>>[1],
          ) => (await native.photoCover({ context, ...input }).catch(networkError)).url,
        }
      : {}),
    async readThumbnail(connection, url) {
      return (await native.readThumbnail({ context: connection.id, url }).catch(networkError)).data;
    },
    openRemote(connection, input) {
      return native.openMedia({ context: connection.id, ...input }).catch(networkError);
    },
    openPending(connection, input) {
      return native.openPendingMedia({ context: connection.id, ...input });
    },
    async thermalPdf(connection, document, share, title) {
      return (await native.thermalPdf({ context: connection.id, document, share, title })).outcome;
    },
    shareLabelSheet(connection, input) {
      return native.shareLabelSheet({ context: connection.id, ...input });
    },
    shareLabelPdf(connection, input) {
      return native.shareLabelPdf({ context: connection.id, ...input });
    },
    openHeld(connection, input) {
      return native.openHeldMedia({ context: connection.id, ...input });
    },
    exportHeld(connection, input) {
      return native.exportHeldCapture({ context: connection.id, ...input });
    },
  },
  lifecycle: {
    async takeLink(connection) {
      const result = await native.takeLink({ context: connection.id });
      return result.url;
    },
    async onLink(callback) {
      const handle = await native.addListener('keptLink', callback);
      return () => handle.remove();
    },
    async onAppStateChange(callback) {
      const handle = await native.addListener('appState', callback);
      return () => handle.remove();
    },
  },
  visualSearch: nativeVisualSearch(nativeRequest),
};

const PlatformContext = createContext<PlatformAdapters>(capacitorAdapters);

export function NativePlatformProvider({
  adapters = capacitorAdapters,
  children,
}: {
  adapters?: PlatformAdapters;
  children: ReactNode;
}) {
  return createElement(PlatformContext.Provider, { value: adapters }, children);
}

export function usePlatform(): PlatformAdapters {
  return useContext(PlatformContext);
}
