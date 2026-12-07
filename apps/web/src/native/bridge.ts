import { type PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { ApiError, auditEventIds, toApiError } from '@/api/client';
import type { NativeThermalDocument } from '@/components/labels/thermal/native';
import type {
  NiimbotDevice,
  NiimbotIdentity,
  NiimbotJob,
  NiimbotProgress,
  NiimbotResult,
} from '@/components/labels/thermal/niimbot';

export type Connection = { id: string; origin: string; account: string; epoch: string };
export type NativePhoto = {
  assetId: string;
  name: string;
  size: number;
  type: string;
  width?: number;
  height?: number;
};
export type PhotoInput = File | NativePhoto;
export type ImageCapabilities = { library: boolean; camera: boolean };
export type PhotoSourceLabels = { photos: string; files: string; cancel: string };

export type CaptureAIStatus = {
  apple: 'available' | 'disabled' | 'notReady' | 'unsupported';
  chatGPT?: string;
};
export type CaptureAIProvider = 'server' | 'apple' | 'chatgpt';
export type CaptureAIModel = { id: string; name: string };

export type OriginalMeta = {
  id: string;
  name: string;
  mime: string;
  role: 'photo' | 'document';
  bytes: number;
};

export type Capture = {
  id: string;
  payload: string;
  takenAt: string;
  /** Native context (`origin|account|epoch`) that owns this capture, when reported. */
  context?: string;
  files: { file: OriginalMeta; sha256: string }[];
};

export type PendingCapture = { capture: Capture; failure?: string };

/** Only `synced` means server-confirmed; disappearance alone proves nothing. */
export type CompletionState = 'synced' | 'discarded';

/** One queued `/sync/ops` op as the iPhone's SQLite queue keeps it (SyncQueue.swift). */
export type SyncOpRow = {
  seq: number;
  capture: string;
  idempotencyKey: string;
  state: string;
  /** The queue item as JSON. */
  item: string;
  /** The server's answer as JSON. */
  result?: string;
};

export type StorageStats = {
  pendingCount: number;
  pendingBytes: number;
  cacheBytes: number;
};

export type TagReading = {
  status: string;
  url?: string;
  fingerprint?: string;
  occupied?: boolean;
  writable?: boolean;
  capacity?: number;
  required?: number;
  /** A write's answer: whether the tag was written to (it may then hold the new payload). Left
   * out by an app from before it was reported. */
  writeStarted?: boolean;
};

export type FindTagEvent = {
  status: 'read' | 'blank' | 'malformed' | 'unsupported' | 'repeated';
  /** Scan-session identity minted by React for one Find run; stale sessions must be ignored. */
  sessionId?: string;
  url?: string;
  fingerprint?: string;
  occupied?: boolean;
  writable?: boolean;
  capacity?: number;
};

export class StorageFullError extends Error {
  constructor(message = 'Your iPhone storage is full. Free up space and try again.') {
    super(message);
    this.name = 'StorageFullError';
  }
}

type NativeResponse = { status: number; body: string; auditEvents?: string };
export type LabelSheet = {
  columns: number;
  rows: number;
  labels: { url: string; identifier?: string; name?: string }[];
};
export type LabelPdf = {
  url: string;
  identifier?: string;
  name: string;
  widthMm: number;
  heightMm: number;
};

type NativeKept = {
  imageCapabilities(input: { context: string }): Promise<ImageCapabilities>;
  pickImages(input: {
    context: string;
    camera: boolean;
    limit: number;
    sources?: PhotoSourceLabels;
  }): Promise<{ assets: NativePhoto[] }>;
  imageFile(input: {
    context: string;
    assetId: string;
    action: 'stage' | 'preview' | 'hash' | 'release' | 'productCodes';
    id?: string;
    file?: string;
    pixels?: number;
    cover?: boolean;
  }): Promise<{
    mime?: string;
    bytes?: number;
    hash?: string;
    url?: string;
    codes?: { text: string; format: string }[];
  }>;
  photoCover(input: {
    context: string;
    place: string;
    file?: string;
    version?: string;
    fetch?: boolean;
    forget?: boolean;
  }): Promise<{ url?: string }>;
  photoServerAI(input: {
    context: string;
    requestId?: string;
    assetId: string;
    locationId?: string;
    thingId?: string;
    attachmentIds?: string[];
  }): Promise<NativeResponse>;
  assistantPhotoTurn(input: {
    context: string;
    requestId: string;
    assetId: string;
    threadId: string;
    idempotencyKey: string;
    body: string;
  }): Promise<NativeResponse>;
  cancelAIRequest(input: { context: string; requestId: string }): Promise<void>;
  readThumbnail(input: { context: string; url: string }): Promise<{ data: string }>;
  connection(): Promise<Connection | Record<string, never>>;
  connect(input: { address: string }): Promise<Connection>;
  disconnect(): Promise<{ revoked: boolean }>;
  captureAIStatus(input: { context: string }): Promise<CaptureAIStatus>;
  connectCaptureChatGPT(input: { context: string }): Promise<{ account: string }>;
  disconnectCaptureChatGPT(input: { context: string }): Promise<{ revoked: boolean }>;
  captureChatGPTModels(input: { context: string }): Promise<{ models: CaptureAIModel[] }>;
  suggestCaptureName(input: {
    context: string;
    requestId?: string;
    provider: Exclude<CaptureAIProvider, 'server'>;
    model?: string;
    jpeg?: string;
    assetId?: string;
    multiple?: boolean;
  }): Promise<{ name: string }>;
  /** A thing's details read by the ChatGPT plan: JSON text (photo-details.tsx parses it). */
  readItemDetails(input: {
    context: string;
    requestId?: string;
    model: string;
    /** Photos just taken. */
    jpegs: string[];
    assetId?: string;
    /** Signed links to the thing's own photos on this server. */
    urls: string[];
  }): Promise<{ text: string }>;
  request(input: {
    context: string;
    path: string;
    method: string;
    body?: string;
    ifMatch?: string;
    idempotencyKey?: string;
  }): Promise<NativeResponse>;
  uploadVisualQuery(input: {
    context: string;
    image?: string;
    assetId?: string;
    requestId?: string;
    locationIds?: string;
  }): Promise<NativeResponse>;
  cancelVisualUpload(input: { context: string; requestId: string }): Promise<void>;
  outbox(
    input: { context: string; action: string } & Record<string, string | number | object[]>,
  ): Promise<{
    data?: string;
    rows?: SyncOpRow[];
  }>;
  uploadOriginal(input: {
    context: string;
    id: string;
    file: string;
    location: string;
    uploadId?: string;
    stagedPhotoMime?: string;
    placePhoto?: boolean;
  }): Promise<NativeResponse>;
  scanTag(input: {
    context: string;
    mode: 'read' | 'inspect' | 'write';
    url?: string;
    fingerprint?: string;
    messages: Record<string, string>;
  }): Promise<TagReading>;
  startFind(input: {
    context: string;
    sessionId: string;
    messages: Record<string, string>;
  }): Promise<TagReading & { sessionId?: string }>;
  continueFind(input: { context: string; sessionId: string; message?: string }): Promise<void>;
  finishFind(input: { context: string; sessionId: string; message?: string }): Promise<void>;
  cancelTag(input?: { sessionId?: string }): Promise<void>;
  matchFeedback(input: { context: string; announcement?: string }): Promise<void>;
  nonMatchFeedback(input: { context: string; announcement?: string }): Promise<void>;
  takeLink(input: { context: string }): Promise<{ url?: string }>;
  openMedia(input: {
    context: string;
    thing?: string;
    file: string;
    mime: string;
    variant?: 'display';
  }): Promise<void>;
  discoverNiimbot(input: {
    context: string;
    showOtherDevices: boolean;
  }): Promise<{ devices: NiimbotDevice[] }>;
  identifyNiimbot(input: { context: string; deviceId: string }): Promise<NiimbotIdentity>;
  printNiimbot(
    input: NiimbotJob & { context: string; deviceId: string; jobId: string },
  ): Promise<NiimbotResult>;
  cancelNiimbot(input: { context: string }): Promise<void>;
  thermalPdf(input: {
    context: string;
    document: NativeThermalDocument;
    share: boolean;
    title: string;
  }): Promise<{ outcome: 'submitted' | 'cancelled' | 'shared' }>;
  shareLabelSheet(input: LabelSheet & { context: string }): Promise<void>;
  shareLabelPdf(input: LabelPdf & { context: string }): Promise<void>;
  openPendingMedia(input: { context: string; id: string; file: string }): Promise<void>;
  openHeldMedia(input: {
    context: string;
    heldContext: string;
    id: string;
    file: string;
  }): Promise<void>;
  exportHeldCapture(input: {
    context: string;
    heldContext: string;
    id: string;
    metadata: string;
  }): Promise<void>;
  addListener(event: 'keptLink', callback: () => void): Promise<PluginListenerHandle>;
  addListener(
    event: 'nfcFind',
    callback: (reading: FindTagEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: 'appState',
    callback: (state: { active: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: 'niimbotProgress',
    callback: (progress: NiimbotProgress & { jobId?: string }) => void,
  ): Promise<PluginListenerHandle>;
};

export const native = registerPlugin<NativeKept>('KeptNative');

export function nativeErrorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

export function networkError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'network') {
      throw new ApiError(0, 'offline', 'Needs a connection');
    }
    if (error.code === 'storage_full') {
      const message =
        'message' in error && typeof error.message === 'string' ? error.message : undefined;
      throw new StorageFullError(message);
    }
  }
  throw error;
}

export async function unwrap<T>(answer: NativeResponse): Promise<T> {
  if (answer.status === 0) throw new ApiError(0, 'offline', 'Needs a connection');
  if (answer.status < 200 || answer.status >= 300) {
    const status = answer.status >= 200 && answer.status <= 599 ? answer.status : 502;
    throw await toApiError(new Response(status === 304 ? null : answer.body, { status }));
  }
  return (answer.body ? JSON.parse(answer.body) : undefined) as T;
}

export type NativeRequestOptions = {
  method?: string;
  body?: unknown;
  ifMatch?: number;
  idempotencyKey?: string;
  /** Gets the undoable audit events a successful write recorded (`X-Kept-Audit-Event`). */
  onAuditEvents?: (eventIds: string[]) => void;
};

export async function nativeRequest<T>(
  connection: Connection,
  path: string,
  options: NativeRequestOptions = {},
): Promise<T> {
  const answer = await native
    .request({
      context: connection.id,
      path,
      method: options.method ?? 'GET',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.ifMatch === undefined ? {} : { ifMatch: String(options.ifMatch) }),
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    })
    .catch(networkError);
  const body = await unwrap<T>(answer);
  options.onAuditEvents?.(auditEventIds(answer.auditEvents ?? null));
  return body;
}
