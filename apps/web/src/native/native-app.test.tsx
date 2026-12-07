import 'fake-indexeddb/auto';
import {
  HOME_AUTOMATION_TYPE_KEY,
  LOST_AND_FOUND_TYPE_KEY,
  NATIVE_BROWSE_SURFACE,
  NATIVE_MISSING_ITEM_PAYLOAD_VERSION,
  newId,
  type SnapshotPage,
} from '@kept/shared';
import { I18nProvider } from '@lingui/react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { assistantPaths } from '@/api/assistant/paths';
import type { AskBody, ConfirmBody, Proposal } from '@/api/assistant/types';
import { capturePaths } from '@/api/capture/paths';
import type { LabelBatch } from '@/api/capture/types';
import { ApiError } from '@/api/client';
import { inventoryPaths } from '@/api/inventory/paths';
import type {
  AttachmentView,
  CreateAttachmentBody,
  CreateThingBody,
  FileView,
  SavedView,
  Tag,
  ThingView,
  TypeDetail,
  UpdateAttachmentBody,
} from '@/api/inventory/types';
import { paths } from '@/api/paths';
import type { Member, PendingInvite } from '@/api/types';
import * as cameraSession from '@/camera/session';
import { ConfirmProvider } from '@/components/ui/confirm';
import { activateLocale, i18n } from '@/i18n/i18n';
import { memorySyncQueue } from '@/test/memory-sync-queue';
import { expectLogicalOnly } from '@/test/render';
import { NativePlatformProvider, type PlatformAdapters } from './adapters';
import {
  type Capture,
  type Connection,
  type FindTagEvent,
  type LabelPdf,
  type NativeRequestOptions,
  type PendingCapture,
  StorageFullError,
  type TagReading,
} from './bridge';
import { Browse, browseDefaults } from './browse';
import type { BrowseFilters } from './browse-filters';
import { BROWSE_VIEWS_CACHE_KEY } from './browse-views';
import { type InventoryCache, loadInventory } from './inventory';
import { KeptPhone } from './main';
import { saveOnPhone } from './outbox';

beforeAll(async () => {
  await activateLocale('en');
});

type FakeEnvOptions = {
  initialConnection?: Connection | null;
  cabinLocation?: boolean;
  tags?: Tag[];
  lookupType?: Pick<TypeDetail, 'id' | 'name' | 'fields'>;
  lostAndFound?: boolean;
  secrets?: boolean;
};

const foundTypeId = '01911111-1111-7111-8111-111111111155';
const keyTypeId = '01911111-1111-7111-8111-111111111156';

function createFakeEnvironment(opts: FakeEnvOptions = {}) {
  let currentConnection: Connection | null = opts.initialConnection ?? null;
  let online = true;
  let failStorageFull = false;
  let forceDropReason: string | null = null;
  let cabinLocation = opts.cabinLocation ?? false;

  const boxId = '11111111-1111-7111-8111-111111111111';
  const spareBoxId = '22222222-2222-7222-8222-222222222222';
  const locId = '33333333-3333-7333-8333-333333333333';
  const placeId = '44444444-4444-7444-8444-444444444444';
  const unplacedId = '88888888-8888-7888-8888-888888888888';

  const garage = {
    id: placeId,
    locationId: locId,
    parentId: null as string | null,
    description: null as string | null,
    name: 'Garage',
    kindKey: 'room',
    isUnplaced: false,
    deleted: false,
    rowVersion: 1,
    path: [],
    counts: { things: 0, places: 0 },
    attachments: [] as AttachmentView[],
  };
  const rooms = [garage, { ...garage, id: unplacedId, name: 'Unplaced', isUnplaced: true }];
  const outboxByContext = new Map<string, PendingCapture[]>();
  const cacheByContext = new Map<string, string>();
  const kvByContext = new Map<string, Map<string, string>>();
  const serverThings = new Map<string, Record<string, unknown>>([
    [
      boxId,
      {
        id: boxId,
        rowVersion: 1,
        locationId: locId,
        shortCode: '7KQ4MZ',
        labelPrinted: true,
        name: 'Winter Box',
        typeId: 'type-box',
        placeId,
        containerId: null,
        quantity: 1,
        lifecycle: 'in_use',
        derivedState: [],
        path: [{ id: placeId, name: 'Garage' }],
        containerThumbUrl: null,
        thumbUrl: null,
        lastSeenAt: null,
        isContainer: true,
        tags: [],
        brand: null,
        model: null,
        serial: null,
        barcode: null,
        colour: null,
        condition: null,
        notes: 'Top shelf',
        aliases: {},
        belongsTo: null,
        manualUrl: null,
        expiresOn: null,
        expiryLeadDays: null,
        ended: null,
        acquiredFrom: null,
        provenanceNotes: null,
        locationUncertain: false,
        reviewState: 'confirmed',
        fieldStatus: {},
        fields: [],
        custom: {},
        archivedCustom: {},
        secrets: [],
        contentsCount: 0,
        purchase: null,
        photos: [],
        attachmentsCount: 0,
        meters: [],
        links: [],
      },
    ],
    [
      spareBoxId,
      {
        id: spareBoxId,
        locationId: locId,
        shortCode: '9AB2CD',
        labelPrinted: true,
        name: 'Spare Box',
        typeId: 'type-box',
        placeId,
        containerId: null,
        quantity: 1,
        lifecycle: 'in_use',
        derivedState: [],
        path: [{ id: placeId, name: 'Garage' }],
        containerThumbUrl: null,
        thumbUrl: null,
        lastSeenAt: null,
        isContainer: true,
        tags: [],
        brand: null,
        model: null,
        serial: null,
        barcode: null,
        colour: null,
        condition: null,
        notes: null,
        aliases: {},
        belongsTo: null,
        manualUrl: null,
        expiresOn: null,
        expiryLeadDays: null,
        ended: null,
        acquiredFrom: null,
        provenanceNotes: null,
        locationUncertain: false,
        reviewState: 'confirmed',
        fieldStatus: {},
        fields: [],
        custom: {},
        archivedCustom: {},
        secrets: [],
        contentsCount: 0,
        purchase: null,
        photos: [],
        attachmentsCount: 0,
        meters: [],
        links: [],
      },
    ],
  ]);
  const attachmentsByThing = new Map<string, unknown[]>();
  const locationPhotosByThing = new Map<string, unknown[]>();
  const uploadedFiles = new Map<string, { sha256: string; bytes: number; mime: string }>();

  let findListener: ((reading: FindTagEvent) => void) | null = null;
  let resolveFind: ((value: TagReading & { sessionId?: string }) => void) | null = null;
  let currentFindSession: string | null = null;
  let capabilitiesOverride: ((conn: Connection) => unknown) | null = null;
  let meOverride: ((conn: Connection) => unknown) | null = null;
  const appStateListeners = new Set<(state: { active: boolean }) => void>();
  const scanSequence: TagReading[] = [];
  const completionsByContext = new Map<string, Map<string, 'synced' | 'discarded'>>();
  const syncQueue = memorySyncQueue();
  const getCompletions = (ctx: string) => {
    const existing = completionsByContext.get(ctx);
    if (existing) return existing;
    const next = new Map<string, 'synced' | 'discarded'>();
    completionsByContext.set(ctx, next);
    return next;
  };
  const isHeld = (candidate: string, current: string) => {
    if (candidate === current) return false;
    const a = candidate.split('|');
    const b = current.split('|');
    return (
      a.length === 3 &&
      b.length === 3 &&
      Boolean(a[0] && a[1] && a[2] && b[2]) &&
      a[0] === b[0] &&
      a[1] === b[1] &&
      a[2] !== b[2]
    );
  };

  const events = {
    matches: [] as string[],
    nonMatches: [] as string[],
    openedRemote: [] as Parameters<PlatformAdapters['media']['openRemote']>[1][],
    openedPending: [] as Array<{ id: string; file: string }>,
    continueCalls: [] as Array<string | undefined>,
    continueSessions: [] as Array<string | undefined>,
    finishCalls: [] as Array<string | undefined>,
    finishSessions: [] as Array<string | undefined>,
    openedHeld: [] as Array<{ heldContext: string; id: string; file: string }>,
    exportedHeld: [] as Array<{ heldContext: string; id: string; metadata: string }>,
    uploadedFiles: [] as Array<{ id: string; file: string; location: string }>,
    disconnected: 0,
    sharedLabelPdfs: [] as LabelPdf[],
    reservedLabelKeys: [] as Array<string | undefined>,
  };

  const getQueue = (ctx: string) => {
    const existing = outboxByContext.get(ctx);
    if (existing) return existing;
    const next: PendingCapture[] = [];
    outboxByContext.set(ctx, next);
    return next;
  };

  const getKv = (ctx: string) => {
    const existing = kvByContext.get(ctx);
    if (existing) return existing;
    const next = new Map<string, string>();
    kvByContext.set(ctx, next);
    return next;
  };

  const adapters: PlatformAdapters = {
    credentials: {
      async connection() {
        return currentConnection;
      },
      async connect(address) {
        const origin = address.trim().replace(/\/+$/, '');
        currentConnection = {
          id: `${origin}|ibrahim|epoch-1`,
          origin,
          account: 'ibrahim',
          epoch: 'epoch-1',
        };
        return currentConnection;
      },
      async disconnect() {
        events.disconnected += 1;
        if (currentConnection) cacheByContext.delete(currentConnection.id);
        currentConnection = null;
        return { revoked: true };
      },
    },
    transport: {
      async request<T>(
        _conn: Connection,
        path: string,
        options?: NativeRequestOptions,
      ): Promise<T> {
        if (!online) throw new ApiError(0, 'offline', 'Offline');

        if (path === capturePaths.nativeCaptureCapabilities) {
          if (capabilitiesOverride) return capabilitiesOverride(_conn) as T;
          return {
            contractVersion: 1,
            capturePayloadVersions: [2, 3, 4, 5, 7, NATIVE_MISSING_ITEM_PAYLOAD_VERSION],
            placeDescriptions: true,
            placeCreationPayloadVersion: 6,
            account: _conn.account,
            epoch: _conn.epoch,
          } as T;
        }
        const url = new URL(path, origin);
        if (
          url.pathname === inventoryPaths.things &&
          url.searchParams.get('state') === 'uncertain'
        ) {
          const items = [...serverThings.values()].filter((thing) => thing.locationUncertain);
          return { items, next_cursor: null, total: items.length } as T;
        }
        if (url.pathname === inventoryPaths.things && url.searchParams.has('containerId')) {
          const items = [...serverThings.values()].filter(
            (thing) => thing.containerId === url.searchParams.get('containerId'),
          );
          return { items, next_cursor: null } as T;
        }
        if (path === paths.me) {
          if (meOverride) return meOverride(_conn) as T;
          return { id: 'ibrahim', email: 'ibrahim@kept.test' } as T;
        }
        if (path === inventoryPaths.thingsTags) return { changed: [], events: [] } as T;
        if (opts.lookupType && path === inventoryPaths.type(opts.lookupType.id))
          return opts.lookupType as T;
        if (path.startsWith(inventoryPaths.accountRegistry('acc-1', 'tags'))) {
          return { items: opts.tags ?? [], next_cursor: null } as T;
        }
        if (path.startsWith(capturePaths.syncSnapshot)) {
          return {
            asOf: '2026-11-22T20:00:00Z',
            complete: true,
            nextCursor: null,
            locations: [
              {
                id: locId,
                ownerAccountId: 'acc-1',
                effectiveModules: ['labels', ...(opts.secrets ? ['secrets'] : [])],
                name: 'Home',
                role: 'owner',
                unplacedPlaceId: unplacedId,
              },
              ...(cabinLocation
                ? [
                    {
                      id: '55555555-5555-7555-8555-555555555555',
                      ownerAccountId: 'acc-1',
                      name: 'Cabin',
                      role: 'viewer',
                      unplacedPlaceId: '66666666-6666-7666-8666-666666666666',
                    },
                  ]
                : []),
            ],
            tags: { items: (opts.tags ?? []).map((tag) => ({ ...tag, accountId: 'acc-1' })) },
            types: {
              items: [
                { id: 'type-box', builtinKey: 'box_bin', name: 'Box', isContainer: true },
                { id: 'type-tote', builtinKey: 'tote_27g', name: 'tote_27g', isContainer: true },
                {
                  id: 'type-shoe',
                  builtinKey: 'shoe_box_bin',
                  name: 'shoe_box_bin',
                  isContainer: true,
                },
                {
                  id: 'type-cardboard',
                  builtinKey: 'cardboard_box',
                  name: 'cardboard_box',
                  isContainer: true,
                },
                { id: 'type-cabinet', builtinKey: 'cabinet', name: 'cabinet', isContainer: true },
                { id: 'type-toolbox', builtinKey: 'toolbox', name: 'toolbox', isContainer: true },
                {
                  id: 'type-small-parts-bin',
                  builtinKey: 'small_parts_bin',
                  name: 'small_parts_bin',
                  isContainer: true,
                },
                { id: 'type-drawer', builtinKey: 'drawer', name: 'drawer', isContainer: true },
                {
                  id: 'type-home-automation',
                  builtinKey: HOME_AUTOMATION_TYPE_KEY,
                  name: HOME_AUTOMATION_TYPE_KEY,
                  isContainer: true,
                },
                { id: keyTypeId, builtinKey: 'key', name: 'key', isContainer: false },
                ...(opts.lostAndFound
                  ? [{ id: foundTypeId, builtinKey: LOST_AND_FOUND_TYPE_KEY, isContainer: false }]
                  : []),
                ...(opts.lookupType
                  ? [
                      {
                        id: opts.lookupType.id,
                        name: opts.lookupType.name,
                        builtinKey: null,
                        isContainer: false,
                      },
                    ]
                  : []),
              ],
            },
            changes: {
              places: rooms,
              things: [...serverThings.values()].map((t) => ({
                id: t.id,
                locationId: locId,
                shortCode: t.shortCode,
                labelPrinted: t.labelPrinted,
                name: t.name,
                typeId: t.typeId,
                placeId: t.placeId,
                containerId: t.containerId,
                quantity: String(t.quantity),
                aliases: {},
                lifecycle: 'in_use',
                reviewState: t.reviewState,
                locationUncertain: t.locationUncertain,
                lastSeenAt: null,
                coverFileId: null,
                isContainer: t.isContainer,
                deleted: false,
              })),
              codes: [
                {
                  code: '7KQ4MZ',
                  locationId: locId,
                  state: 'assigned',
                  thingId: boxId,
                  placeId: null,
                  isPrimary: true,
                  printedAt: null,
                },
                {
                  code: '9AB2CD',
                  locationId: locId,
                  state: 'assigned',
                  thingId: spareBoxId,
                  placeId: null,
                  isPrimary: true,
                  printedAt: null,
                },
              ],
              legacyCodes: [],
            },
            removed: [],
            revokedLocationIds: [],
          } as T;
        }
        if (path === inventoryPaths.locationPlaces(locId) && options?.method === 'POST') {
          const body = options.body as {
            id: string;
            name: string;
            kindKey: string;
            parentId?: string;
            description?: string;
          };
          expect(options.idempotencyKey).toBe(body.id);
          const room = { ...garage, ...body };
          rooms.push(room);
          return room as T;
        }
        const room = rooms.find((entry) => inventoryPaths.place(entry.id) === path);
        if (room) {
          if (options?.method === 'PATCH') {
            if (options.ifMatch !== room.rowVersion)
              throw new ApiError(412, 'precondition_failed', 'Stale');
            Object.assign(room, options.body);
            room.rowVersion++;
          }
          const path = [{ id: room.id, name: room.name }];
          let next = room;
          while (next.parentId) {
            const parent = rooms.find((entry) => entry.id === next.parentId);
            if (!parent) break;
            path.unshift({ id: parent.id, name: parent.name });
            next = parent;
          }
          return { ...room, path } as T;
        }
        if (path === capturePaths.syncOps) {
          const body = options?.body as {
            ops: Array<{
              clientId: string;
              op: string;
              idempotencyKey: string;
              takenAt: string;
              payload: {
                id: string;
                parentId?: string | null;
                kindKey?: string;
                description?: string | null;
                name?: string;
                typeId?: string;
                note?: string;
                captureIntent?: string;
                quantity?: string;
                serial?: string;
                barcode?: string;
                target: { containerId?: string; placeId?: string };
                attachToThingId?: string;
                locationPhoto?: true;
                claimCode?: string;
                files: Array<{ fileId: string; role: string }>;
              };
            }>;
          };
          const results = body.ops.map((op) => {
            if (forceDropReason) {
              return {
                clientId: op.clientId,
                idempotencyKey: op.idempotencyKey,
                outcome: 'dropped',
                reason: forceDropReason,
              };
            }
            if (op.op === 'tag_things') {
              return {
                clientId: op.clientId,
                idempotencyKey: op.idempotencyKey,
                outcome: 'applied',
              };
            }
            if (op.op === 'create_area') {
              const { id, name, parentId, description, kindKey } = op.payload;
              rooms.push({
                ...garage,
                id,
                name: name ?? '',
                parentId: parentId ?? null,
                description: description ?? null,
                kindKey: kindKey ?? 'room',
              });
              return {
                clientId: op.clientId,
                idempotencyKey: op.idempotencyKey,
                outcome: 'applied',
                entity: { type: 'place', id },
              };
            }
            const createdId = op.payload.attachToThingId ?? op.payload.id;
            if (!op.payload.attachToThingId)
              serverThings.set(createdId, {
                id: createdId,
                rowVersion: 1,
                locationId: locId,
                shortCode: op.payload.claimCode ?? '4CD5EF',
                labelPrinted: !!op.payload.claimCode,
                name: op.payload.name ?? null,
                typeId: op.payload.typeId ?? null,
                placeId: op.payload.target.placeId ?? null,
                containerId: op.payload.target.containerId ?? null,
                quantity: Number(op.payload.quantity ?? 1),
                lifecycle: 'in_use',
                derivedState: [],
                path: [
                  { id: placeId, name: 'Garage' },
                  ...(op.payload.target.containerId ? [{ id: boxId, name: 'Winter Box' }] : []),
                ],
                containerThumbUrl: null,
                thumbUrl: null,
                lastSeenAt: null,
                isContainer: false,
                tags: [],
                brand: null,
                model: null,
                serial: op.payload.serial ?? null,
                barcode: op.payload.barcode ?? null,
                colour: null,
                condition: null,
                notes: op.payload.note ?? null,
                aliases: {},
                belongsTo: null,
                manualUrl: null,
                expiresOn: null,
                expiryLeadDays: null,
                ended: null,
                acquiredFrom: null,
                provenanceNotes: null,
                locationUncertain: op.payload.captureIntent === 'report_missing',
                reviewState: 'confirmed',
                fieldStatus: {},
                fields: [],
                custom: {},
                archivedCustom: {},
                secrets: [],
                contentsCount: 0,
                purchase: null,
                photos: [],
                attachmentsCount: op.payload.files.length,
                meters: [],
                links: [],
              });
            const attachments = op.payload.files.map((f, index) => {
              const meta = uploadedFiles.get(f.fileId);
              const hasPreview = f.role === 'photo' && meta?.mime === 'image/jpeg';
              return {
                id: `att-${op.payload.locationPhoto ? op.clientId : createdId}-${index}`,
                role: op.payload.locationPhoto ? 'document' : f.role,
                sort: index,
                file: {
                  id: f.fileId,
                  sha256: meta?.sha256 ?? 'a'.repeat(64),
                  bytes: meta?.bytes ?? 10,
                  mime: meta?.mime ?? (f.role === 'photo' ? 'image/jpeg' : 'application/pdf'),
                  class: f.role === 'photo' ? 'evidence' : 'document',
                  hasGps: false,
                  width: null,
                  height: null,
                  derivativeState: 'ready',
                  thumbUrl: hasPreview ? '/f/fixture-thumb.jpg' : null,
                  displayUrl: hasPreview ? '/f/fixture-display.jpg' : null,
                },
                url: null,
                subject: { thingId: createdId },
                name: f.role === 'photo' ? 'photo.jpg' : 'manual.pdf',
                ...(op.payload.locationPhoto ? { locationPhotoTakenAt: op.takenAt } : {}),
                createdBy: { displayName: 'Ibrahim' },
                rowVersion: 1,
              };
            });
            if (op.payload.locationPhoto)
              locationPhotosByThing.set(
                createdId,
                [...attachments, ...(locationPhotosByThing.get(createdId) ?? [])].slice(0, 3),
              );
            else attachmentsByThing.set(createdId, attachments);
            return {
              clientId: op.clientId,
              idempotencyKey: op.idempotencyKey,
              outcome: 'applied',
              entity: { type: 'thing', id: createdId, shortCode: '4CD5EF' },
            };
          });
          return { results } as T;
        }
        if (path === capturePaths.labelReserve) {
          events.reservedLabelKeys.push(options?.idempotencyKey);
          return {
            code: 'RSV234',
            url: 'https://kept.example.com/l/RSV234',
            locationId: (options?.body as { locationId?: string } | undefined)?.locationId,
          } as T;
        }
        if (path === capturePaths.scanResolve) {
          const text = (options?.body as { text?: string } | undefined)?.text ?? '';
          if (text.includes('BNK234') || text.includes('RSV234'))
            return { outcome: 'claim', locationId: locId } as T;
          if (text.includes('7KQ4MZ') || text.trim().toUpperCase() === '7KQ4MZ') {
            return {
              outcome: 'open',
              target: { kind: 'thing', id: boxId, locationId: locId },
            } as T;
          }
          if (text.includes('9AB2CD') || text.trim().toUpperCase() === '9AB2CD') {
            return {
              outcome: 'open',
              target: { kind: 'thing', id: spareBoxId, locationId: locId },
            } as T;
          }
          if (text.endsWith('/4CD5EF')) {
            const item = [...serverThings.values()].find((thing) => thing.shortCode === '4CD5EF');
            if (item)
              return {
                outcome: 'open',
                target: { kind: 'thing', id: item.id, locationId: locId },
              } as T;
          }
          if (text.includes('AMBIG1')) {
            return {
              outcome: 'legacy_ambiguous',
              candidates: [
                {
                  id: boxId,
                  kind: 'thing',
                  locationId: locId,
                  locationName: 'Home',
                  name: 'Winter Box',
                },
                {
                  id: spareBoxId,
                  kind: 'thing',
                  locationId: locId,
                  locationName: 'Home',
                  name: 'Spare Box',
                },
              ],
            } as T;
          }
          return { outcome: 'not_in_your_kept' } as T;
        }
        if (path === inventoryPaths.thingNotHere(boxId)) {
          const box = serverThings.get(boxId);
          expect(options?.ifMatch).toBe(box?.rowVersion);
          if (box) box.locationUncertain = true;
          return box as T;
        }
        if (path === inventoryPaths.thingSeen(boxId)) {
          const box = serverThings.get(boxId);
          if (box) box.locationUncertain = false;
          return box as T;
        }
        if (path.startsWith(inventoryPaths.activity)) {
          return {
            items: [
              {
                id: 'activity-1',
                at: '2026-11-22T20:00:00Z',
                location_id: locId,
                entity: { type: 'thing', id: boxId },
                actor: { type: 'user', id: 'u1', displayName: 'Ibrahim' },
                action: 'thing.create',
                summaryKey: 'event',
                summaryParams: { name: 'Fixture ladder', action: 'thing.create' },
                summary: 'Fixture ladder added',
                diff: { name: { before: null, after: 'Fixture ladder', class: 'plain' } },
              },
            ],
            next_cursor: null,
          } as T;
        }
        if (path.startsWith(inventoryPaths.thingHistory(boxId))) {
          return {
            items: [
              {
                id: 'history-1',
                at: '2026-11-22T20:00:00Z',
                entity: { type: 'thing', id: boxId },
                actor: { displayName: 'Ibrahim' },
                action: 'thing.capture',
                summaryKey: 'thing.capture.attach',
                summaryParams: {},
                diff: {
                  mode: { after: 'thing', before: null, class: 'plain' },
                  captured_at: { after: '2026-11-22T19:30:00Z', before: null, class: 'plain' },
                },
              },
              ...['Cordless drill', 'Extension cords'].map((name) => ({
                id: `review-${name}`,
                at: '2026-11-22T19:59:00Z',
                location_id: locId,
                entity: { type: 'thing', id: `fixture-${name}` },
                actor: { displayName: 'Ibrahim' },
                action: 'thing.capture',
                summaryKey: 'thing.capture.recorded',
                summaryParams: { name },
                diff: {
                  capture_intent: { before: null, after: 'record', class: 'plain' },
                  batch_id: { before: null, after: 'one-review', class: 'plain' },
                  file_ids: { before: null, after: ['shared-photo'], class: 'plain' },
                  container_id: { before: null, after: boxId, class: 'plain' },
                  last_seen_at: { before: null, after: '2026-11-22T19:30:00Z', class: 'plain' },
                },
              })),
              {
                id: 'history-trash',
                at: '2026-11-22T19:58:00Z',
                entity: { type: 'thing', id: spareBoxId },
                actor: { displayName: 'Ibrahim' },
                action: 'thing.trash',
                summaryKey: 'thing.trash',
                summaryParams: { name: 'Spare Box' },
                diff: { removed_from_container_id: { after: boxId, before: null, class: 'plain' } },
              },
            ],
            next_cursor: null,
          } as T;
        }
        const attachmentMatch = /^\/api\/v1\/attachments\/([^/?]+)$/.exec(path);
        if (attachmentMatch?.[1] && options?.method === 'PATCH') {
          for (const entries of attachmentsByThing.values()) {
            const found = entries.find(
              (entry) => (entry as { id: string }).id === attachmentMatch[1],
            );
            if (found) {
              Object.assign(found, {
                photoArchivedAt: (options.body as { photoArchived: boolean }).photoArchived
                  ? '2026-11-23T10:00:00Z'
                  : undefined,
              });
              return found as T;
            }
          }
          throw new ApiError(404, 'not_found', 'Not found');
        }
        if (path.startsWith('/api/v1/things/')) {
          const attMatch = /^\/api\/v1\/things\/([^/]+)\/attachments/.exec(path);
          if (attMatch?.[1]) {
            const archived = new URL(path, origin).searchParams.get('archivedPhotos') === 'true';
            const items = (attachmentsByThing.get(attMatch[1]) ?? []).filter(
              (entry) =>
                Boolean((entry as { photoArchivedAt?: string }).photoArchivedAt) === archived,
            );
            return {
              items,
              next_cursor: null,
              locationPhotos: locationPhotosByThing.get(attMatch[1]) ?? [],
            } as T;
          }
          const detailMatch = /^\/api\/v1\/things\/([^/?]+)$/.exec(path);
          if (detailMatch?.[1]) {
            const thing = serverThings.get(detailMatch[1]);
            if (!thing) throw new ApiError(404, 'not_found', 'Not found');
            if (options?.method === 'PATCH') {
              expect(options.ifMatch).toBe(thing.rowVersion);
              Object.assign(thing, options.body, { rowVersion: Number(thing.rowVersion) + 1 });
            }
            return thing as T;
          }
        }
        if (path.startsWith(capturePaths.inbox) && !path.includes('/accept')) {
          const items = [...serverThings.values()]
            .filter((t) => t.id !== boxId && t.id !== spareBoxId)
            .map((t) => ({
              id: 'inbox-item-1',
              kind: 'draft',
              locationId: locId,
              createdAt: '2026-11-22T20:00:00Z',
              createdBy: { displayName: 'Ibrahim' },
              rowVersion: 1,
              batch: null,
              thing: t,
              suggestions: [
                {
                  field: 'name',
                  value: 'Holiday glass ornaments',
                  confidence: 0.9,
                  source: { extractionId: 'ext-1', attachmentId: 'att-1' },
                },
              ],
            }));
          return {
            items,
            next_cursor: null,
            counts: { byKind: {}, mine: items.length, everyone: items.length },
          } as T;
        }
        if (path.includes('/accept')) {
          const body = options?.body as { set?: { name?: string } };
          if (body.set?.name) {
            for (const [id, thing] of serverThings) {
              if (id !== boxId && id !== spareBoxId) {
                thing.name = body.set.name;
              }
            }
          }
          return { item: undefined } as T;
        }
        throw new Error(`Unhandled request path: ${path}`);
      },
      async uploadOriginal(conn, input) {
        if (!online) throw new ApiError(0, 'offline', 'Offline');
        events.uploadedFiles.push({ id: input.id, file: input.file, location: input.location });
        const entry = getQueue(conn.id).find((q) => q.capture.id === input.id);
        const orig = entry?.capture.files.find((f) => f.file.id === input.file);
        if (!orig) throw new Error('Missing staged original');
        uploadedFiles.set(orig.file.id, {
          sha256: orig.sha256,
          bytes: orig.file.bytes,
          mime: orig.file.mime,
        });
        return {
          id: orig.file.id,
          sha256: orig.sha256,
          bytes: orig.file.bytes,
          mime: orig.file.mime,
          class: orig.file.role === 'photo' ? 'evidence' : 'document',
          hasGps: false,
          width: null,
          height: null,
          derivativeState: 'ready',
          thumbUrl: null,
          displayUrl: null,
        };
      },
    },
    outbox: {
      async stage() {},
      async save(conn, input) {
        if (failStorageFull) throw new StorageFullError();
        const files = JSON.parse(input.files) as Capture['files'][number]['file'][];
        getQueue(conn.id).push({
          capture: {
            id: input.id,
            payload: input.payload,
            takenAt: input.takenAt,
            files: files.map((file) => ({ file, sha256: 'd'.repeat(64) })),
          },
        });
      },
      async abort() {},
      async list(conn) {
        return [...getQueue(conn.id)];
      },
      async failed(conn, id, reason) {
        const list = getQueue(conn.id);
        const idx = list.findIndex((e) => e.capture.id === id);
        if (idx >= 0 && list[idx]) list[idx] = { capture: list[idx].capture, failure: reason };
      },
      async clearFailure(conn, id) {
        const list = getQueue(conn.id);
        const idx = list.findIndex((e) => e.capture.id === id);
        if (idx >= 0 && list[idx]) list[idx] = { capture: list[idx].capture };
      },
      async retarget(conn, id, payload) {
        const list = getQueue(conn.id);
        const idx = list.findIndex((e) => e.capture.id === id);
        if (idx < 0 || !list[idx]) throw new Error('missing');
        const updated: Capture = { ...list[idx].capture, payload };
        list[idx] = { capture: updated };
        return updated;
      },
      syncQueue: syncQueue.queue,
      async complete(conn, id) {
        syncQueue.finish(conn.id, id);
        getCompletions(conn.id).set(id, 'synced');
        outboxByContext.set(
          conn.id,
          getQueue(conn.id).filter((e) => e.capture.id !== id),
        );
      },
      async discard(conn, id) {
        syncQueue.finish(conn.id, id);
        getCompletions(conn.id).set(id, 'discarded');
        outboxByContext.set(
          conn.id,
          getQueue(conn.id).filter((e) => e.capture.id !== id),
        );
      },
      async completions(conn) {
        return Object.fromEntries(getCompletions(conn.id));
      },
      async listHeld(conn) {
        const held: PendingCapture[] = [];
        for (const [ctx, queue] of outboxByContext) {
          if (!isHeld(ctx, conn.id)) continue;
          for (const entry of queue) {
            held.push({ ...entry, capture: { ...entry.capture, context: ctx } });
          }
        }
        return held;
      },
      async discardHeld(conn, heldContext, id) {
        if (!isHeld(heldContext, conn.id)) throw new Error('not held');
        syncQueue.finish(heldContext, id);
        getCompletions(heldContext).set(id, 'discarded');
        outboxByContext.set(
          heldContext,
          getQueue(heldContext).filter((e) => e.capture.id !== id),
        );
      },
      async stats(conn) {
        const list = getQueue(conn.id);
        return {
          pendingCount: list.length,
          pendingBytes: list.reduce(
            (sum, e) => sum + e.capture.files.reduce((s, f) => s + f.file.bytes, 0),
            0,
          ),
          cacheBytes: cacheByContext.get(conn.id)?.length ?? 0,
        };
      },
      async cached(conn) {
        return cacheByContext.get(conn.id);
      },
      async saveCache(conn, data) {
        cacheByContext.set(conn.id, data);
      },
      async clearCache(conn) {
        cacheByContext.delete(conn.id);
        getKv(conn.id).delete('placePhotoCache');
      },
      async getValue(conn, key) {
        return getKv(conn.id).get(key);
      },
      async setValue(conn, key, data) {
        getKv(conn.id).set(key, data);
      },
      async deleteValue(conn, key) {
        getKv(conn.id).delete(key);
      },
    },
    nfc: {
      async scanTag() {
        return scanSequence.shift() ?? { status: 'cancelled' };
      },
      startFind(_conn, input) {
        currentFindSession = input.sessionId;
        return new Promise<TagReading & { sessionId?: string }>((resolve) => {
          resolveFind = resolve;
        });
      },
      async continueFind(conn, sessionId, message) {
        void conn;
        events.continueCalls.push(message);
        events.continueSessions.push(sessionId);
      },
      async finishFind(conn, sessionId, message) {
        void conn;
        events.finishCalls.push(message);
        events.finishSessions.push(sessionId);
        // Native guard: a stale finish must not terminate a newer session.
        if (sessionId !== currentFindSession) return;
        resolveFind?.({ status: 'matched', sessionId });
        resolveFind = null;
      },
      async cancelTag(sessionId) {
        if (sessionId && currentFindSession && sessionId !== currentFindSession) return;
        resolveFind?.({ status: 'cancelled', sessionId: currentFindSession ?? undefined });
        resolveFind = null;
      },
      async onFindReading(callback) {
        findListener = callback;
        return () => {
          findListener = null;
        };
      },
    },
    feedback: {
      async match(_conn, announcement) {
        events.matches.push(announcement ?? '');
      },
      async nonMatch(_conn, announcement) {
        events.nonMatches.push(announcement ?? '');
      },
    },
    media: {
      async shareLabelPdf(_conn, input) {
        events.sharedLabelPdfs.push(input);
      },
      async openRemote(_conn, input) {
        events.openedRemote.push(input);
      },
      async openPending(_conn, input) {
        events.openedPending.push(input);
      },
      async openHeld(_conn, input) {
        events.openedHeld.push(input);
      },
      async exportHeld(_conn, input) {
        events.exportedHeld.push(input);
      },
    },
    lifecycle: {
      async takeLink() {
        return undefined;
      },
      async onLink() {
        return () => {};
      },
      async onAppStateChange(callback) {
        appStateListeners.add(callback);
        return () => {
          appStateListeners.delete(callback);
        };
      },
    },
  };

  function renderApp() {
    return render(
      <I18nProvider i18n={i18n}>
        <NativePlatformProvider adapters={adapters}>
          <ConfirmProvider>
            <KeptPhone />
          </ConfirmProvider>
        </NativePlatformProvider>
      </I18nProvider>,
    );
  }

  return {
    adapters,
    events,
    boxId,
    spareBoxId,
    renderApp,
    rooms,
    serverThings,
    setOnline: (value: boolean) => {
      online = value;
    },
    revokeCabinLocation: () => {
      cabinLocation = false;
    },
    setStorageFull: (value: boolean) => {
      failStorageFull = value;
    },
    setForceDrop: (reason: string | null) => {
      forceDropReason = reason;
    },
    pushScan: (...readings: TagReading[]) => {
      scanSequence.push(...readings);
    },
    emitFindReading: (event: FindTagEvent) => {
      findListener?.({ sessionId: currentFindSession ?? undefined, ...event });
    },
    endFindSession: (status: string) => {
      resolveFind?.({ status, sessionId: currentFindSession ?? undefined });
      resolveFind = null;
    },
    seedHeld: (entry: PendingCapture, heldContext: string) => {
      getQueue(heldContext).push(entry);
    },
    seedPending: (entry: PendingCapture, ctx: string) => {
      getQueue(ctx).push(entry);
    },
    clearQueueWithoutCompletion: (ctx: string) => {
      outboxByContext.set(ctx, []);
    },
    getCurrentFindSession: () => currentFindSession,
    emitRawFindReading: (event: FindTagEvent) => {
      findListener?.(event);
    },
    emitAppState: (active: boolean) => {
      if (!active && resolveFind) {
        resolveFind({ status: 'interrupted', sessionId: currentFindSession ?? undefined });
        resolveFind = null;
      }
      for (const listener of appStateListeners) listener({ active });
    },
    setCapabilitiesHandler: (handler: ((conn: Connection) => unknown) | null) => {
      capabilitiesOverride = handler;
    },
    setMeHandler: (handler: ((conn: Connection) => unknown) | null) => {
      meOverride = handler;
    },
    completionsFor: (ctx: string) => Object.fromEntries(getCompletions(ctx)),
    setConnection: (conn: Connection | null) => {
      currentConnection = conn;
    },
  };
}

async function setAppleCapturePreference(
  env: ReturnType<typeof createFakeEnvironment>,
  origin: string,
  searchOnline = false,
) {
  await env.adapters.outbox.setValue(
    { id: `${origin}|ibrahim|epoch-1`, origin, account: 'ibrahim', epoch: 'epoch-1' },
    'defaultPhotoAI',
    searchOnline ? JSON.stringify({ provider: 'apple', searchOnline }) : 'apple',
  );
}

async function saveAndAddAnother(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
}

/** Add item keeps action, categories, quantity, and notes under Details. */
async function openAddDetails(user: ReturnType<typeof userEvent.setup>) {
  const summary = await screen.findByText('Details', { selector: 'summary span' });
  if (!summary.closest('details')?.open) await user.click(summary);
}

async function openItemLabelPicker(user: ReturnType<typeof userEvent.setup>) {
  const summary = await screen.findByText('Assign NFC or QR label');
  if (!summary.closest('details')?.open) await user.click(summary);
}

async function openAddFromHome(user: ReturnType<typeof userEvent.setup>) {
  const nav = await screen.findByRole('navigation');
  const manual = screen.queryByRole('button', { name: 'Add manually' });
  if (!manual) await user.click(within(nav).getByRole('button', { name: 'Home' }));
  const add = await screen.findByRole('button', { name: 'Add manually' });
  await waitFor(() => expect(add).toBeEnabled());
  await user.click(add);
}

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    within(await screen.findByRole('navigation')).getByRole('button', { name: 'More' }),
  );
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
}

/** Home lists containers behind the Containers tile. */
async function openWinterBox(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('navigation');
  const tile = screen.queryByRole('button', { name: /Containers$/ });
  if (tile) {
    await waitFor(() => expect(tile).toBeEnabled());
    await user.click(tile);
  }
  await user.click(await screen.findByRole('button', { name: /^Winter Box/i }));
}

describe('KeptPhone mobile workflows', () => {
  it('coalesces native activation, visibility and online events into one inventory refresh', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const request = vi.spyOn(env.adapters.transport, 'request');
    env.renderApp();
    await waitFor(() =>
      expect(
        request.mock.calls.filter(([, path]) => path.startsWith(capturePaths.syncSnapshot)),
      ).toHaveLength(1),
    );
    vi.useFakeTimers();
    try {
      await act(async () => env.emitAppState(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
      });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(request.mock.calls.filter(([, path]) => path === paths.me)).toHaveLength(2);
      expect(
        request.mock.calls.filter(([, path]) => path.startsWith(capturePaths.syncSnapshot)),
      ).toHaveLength(2);
      await act(async () => {
        env.emitAppState(false);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(45_000);
      });
      expect(request.mock.calls.filter(([, path]) => path === paths.me)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes added, moved, and removed key links while the iPhone record stays open', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const runRequest = env.adapters.transport.request;
    let linkedPath: string | null = 'Old Key Shelf';
    let snapshotVersion = 0;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async (connection, path, options) => {
        const result = await runRequest(connection, path, options);
        if (path.startsWith(capturePaths.syncSnapshot)) {
          return {
            ...(result as SnapshotPage),
            asOf: new Date(Date.UTC(2026, 10, 22, 20, 0, snapshotVersion++)).toISOString(),
          };
        }
        if (path !== inventoryPaths.thing(env.boxId)) return result;
        return {
          ...(result as ThingView),
          links: linkedPath
            ? [
                {
                  id: 'link',
                  kind: 'unlocks',
                  direction: 'to',
                  thing: {
                    id: env.spareBoxId,
                    name: 'Hall spare key',
                    derivedState: [],
                    path: [{ name: linkedPath }],
                  },
                },
              ]
            : [],
        };
      },
    );
    const saved = vi.spyOn(env.adapters.outbox, 'saveCache');
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    expect(
      await screen.findByRole('button', { name: /Hall spare key.*Old Key Shelf/ }),
    ).toBeVisible();
    await waitFor(() => expect(saved.mock.calls.length).toBeGreaterThan(1));

    linkedPath = 'New Key Drawer';
    act(() => env.emitAppState(true));
    expect(
      await screen.findByRole('button', { name: /Hall spare key.*New Key Drawer/ }),
    ).toBeVisible();

    linkedPath = null;
    act(() => env.emitAppState(true));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Hall spare key/ })).toBeNull(),
    );

    linkedPath = 'Hall cabinet';
    act(() => env.emitAppState(true));
    expect(
      await screen.findByRole('button', { name: /Hall spare key.*Hall cabinet/ }),
    ).toBeVisible();
  });

  it('replays a capture saved while an older inventory refresh is awaiting its snapshot', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    await loadInventory(connection, env.adapters);
    const transport = env.adapters.transport.request;
    const snapshotStarted = Promise.withResolvers<void>();
    const finishSnapshot = Promise.withResolvers<void>();
    let heldSnapshot = false;
    env.adapters.transport.request = async <T,>(
      context: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      const response = await transport<T>(context, path, options);
      if (!heldSnapshot && path.startsWith(capturePaths.syncSnapshot)) {
        heldSnapshot = true;
        snapshotStarted.resolve();
        await finishSnapshot.promise;
      }
      return response;
    };
    const user = userEvent.setup();
    env.renderApp();
    try {
      await snapshotStarted.promise;
      await openAddFromHome(user);
      await user.type(await screen.findByRole('textbox', { name: 'Description' }), 'New drill');
      await saveAndAddAnother(user);
      await screen.findByText('Saved on device.');
      const [pending] = await env.adapters.outbox.list(connection);
      expect(pending).toBeDefined();
      await act(async () => finishSnapshot.resolve());
      await waitFor(() =>
        expect(env.serverThings.get(pending?.capture.id ?? '')?.name).toBe('New drill'),
      );
      await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toEqual([]));
    } finally {
      finishSnapshot.resolve();
    }
  });

  it('saves a found item with one photo and required context offline and syncs it', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection, lostAndFound: true });
    const user = userEvent.setup();
    const transport = env.adapters.transport.request;
    const cover = '/f/found-part.jpg';
    env.adapters.transport.request = async <T,>(
      context: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      const url = new URL(path, origin);
      if (url.pathname !== inventoryPaths.things || url.searchParams.get('typeId') !== foundTypeId)
        return transport<T>(context, path, options);
      return {
        items: [...env.serverThings.values()]
          .filter(({ typeId }) => typeId === foundTypeId)
          .map((item) => ({ ...item, thumbUrl: cover })),
        next_cursor: null,
      } as T;
    };
    const request = vi.spyOn(env.adapters.transport, 'request');
    const view = env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Lost and Found' }));
    await user.click(await screen.findByRole('button', { name: 'Add found item' }));
    await screen.findByRole('heading', { name: 'Add found item' });
    const save = screen.getByRole('button', { name: 'Save found item' });
    const camera = view.container.querySelector<HTMLInputElement>('input[capture="environment"]');
    const album = view.container.querySelector<HTMLInputElement>('input[type="file"][multiple]');
    if (!camera || !album) throw new Error('Missing Lost and Found photo inputs');

    const description = screen.getByRole('textbox', { name: /Description/ });
    const foundAt = screen.getByRole('textbox', { name: /Where was it found/ });
    const keptAt = screen.getByRole('textbox', { name: /Where is it kept/ });
    await user.type(description, 'Spring clip');
    await user.type(foundAt, 'Hall floor');
    await user.type(keptAt, 'Hall drawer');
    expect(save).toBeDisabled();
    await user.upload(camera, new File(['front'], 'front.jpg', { type: 'image/jpeg' }));
    await screen.findByRole('button', { name: 'Remove photo 1' });
    expect(save).toBeEnabled();
    expect(description).toBeRequired();
    expect(foundAt).toBeRequired();
    expect(keptAt).toBeRequired();
    await user.upload(album, new File(['front'], 'duplicate.jpg', { type: 'image/jpeg' }));
    await screen.findByText('This photo is already attached. Take a photo from another angle.');
    await user.clear(keptAt);
    await user.type(keptAt, '   ');
    expect(save).toBeDisabled();
    expect(screen.getByText('Complete all three fields to save.')).toBeInTheDocument();
    await user.type(keptAt, 'Hall drawer');
    expect(save).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Remove photo 1' }));
    expect(save).toBeDisabled();
    expect(screen.getByText('Add a photo to save.')).toBeInTheDocument();
    await user.upload(album, new File(['side'], 'side.jpg', { type: 'image/jpeg' }));
    await waitFor(() => expect(save).toBeEnabled());

    env.setOnline(false);
    act(() => env.emitAppState(true));
    await screen.findByText('Offline. Changes stay on this iPhone until SheepKeep is reachable.');
    await user.click(save);
    await screen.findByRole('heading', { name: 'Lost and Found' });
    const [queued] = await env.adapters.outbox.list(connection);
    expect(queued?.capture.files.map(({ file }) => file.name)).toEqual(['side.jpg']);
    expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);

    env.setOnline(true);
    act(() => env.emitAppState(true));
    await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toEqual([]));
    const replay = request.mock.calls.find(([, path]) => path === capturePaths.syncOps)?.[2];
    expect(replay?.body).toMatchObject({
      ops: [
        {
          payload: {
            typeId: foundTypeId,
            name: 'Spring clip',
            note: 'Found at Hall floor\nKept at Hall drawer',
            skipServerSuggestions: true,
            target: { unplaced: true },
            files: [{ role: 'photo' }],
          },
        },
      ],
    });
    expect(env.serverThings.get(queued?.capture.id ?? '')).toMatchObject({
      barcode: null,
      labelPrinted: false,
    });
    const found = await screen.findByRole('button', { name: /Spring clip/ });
    await waitFor(() => expect(found.querySelector('img')).toHaveAttribute('src', origin + cover));
  });

  it('opens or adds to a recent container from Home, even after an offline restart', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    const view = env.renderApp();
    const recent = await screen.findByRole('region', { name: 'Recently used containers' });
    expect(
      within(recent).getByText('Containers you open or add items to will appear here.'),
    ).toBeVisible();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Home' }));
    expect(
      await within(screen.getByRole('region', { name: 'Recently used containers' })).findByRole(
        'button',
        { name: /^Winter Box/ },
      ),
    ).toBeVisible();
    view.unmount();
    env.setOnline(false);
    env.renderApp();
    const offline = await screen.findByRole('region', { name: 'Recently used containers' });
    await user.click(await within(offline).findByRole('button', { name: 'Add to Winter Box' }));
    expect((await screen.findByText('Destination')).closest('.kept-destination')).toHaveTextContent(
      'Home › Garage › Winter Box',
    );
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Snow boots');
    expect(screen.getByRole('button', { name: 'Save item' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const recentAgain = await screen.findByRole('region', { name: 'Recently used containers' });
    await user.click(await within(recentAgain).findByRole('button', { name: /^Winter Box/ }));
    expect(await screen.findByRole('heading', { name: 'Winter Box' })).toBeVisible();
  });
  it('starts adding to a selected box from the Home shortcut and box card', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Add to container' }));
    await user.click(await screen.findByRole('button', { name: 'Add to Winter Box' }));
    expect((await screen.findByText('Destination')).closest('.kept-destination')).toHaveTextContent(
      'Winter Box',
    );
  });

  it('lets an existing box be assigned a box type', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: /Type$/ }));
    await user.click(screen.getByRole('option', { name: 'Drawer' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(env.serverThings.get(env.boxId)?.typeId).toBe('type-drawer'));
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    const row = await screen.findByRole('button', { name: /^Winter Box/ });
    expect(await within(row).findByText('Drawer')).toBeVisible();
  });

  it('opens thermal printing for the remembered B1 Pro and prints with one tap', async () => {
    const origin = 'https://printer-settings.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const request = env.adapters.transport.request;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async (connection, path, options) => {
        if (path === capturePaths.labelAddress) return { url: origin };
        if (path === capturePaths.labelQueue) return { items: [] };
        if (path === capturePaths.labelBatches && options?.method === 'POST') {
          throw new ApiError(0, 'offline', 'Offline');
        }
        return request(connection, path, options);
      },
    );
    const device = { id: 'AF2DC5CC-74C0-4422-82C6-318913F41441', name: 'B1 Pro Garage' };
    const workshop = { id: 'AE0466CF-5B45-4F78-804B-7FD318618DA1', name: 'B1 Pro Workshop' };
    const print = vi
      .fn()
      .mockResolvedValueOnce({ state: 'uncertain', completed: 0 })
      .mockResolvedValue({ state: 'completed', completed: 10 });
    const niimbot = vi.fn(() => ({
      discover: vi.fn(async () => [device, workshop]),
      identify: vi.fn(async () => ({ modelId: 4097 })),
      print,
      cancel: vi.fn(),
    }));
    env.adapters.niimbot = niimbot;
    const user = userEvent.setup();
    env.renderApp();

    await openSettings(user);
    await user.click(screen.getByRole('button', { name: 'Printer settings' }));
    expect(await screen.findByRole('heading', { name: 'Printer settings' })).toBeVisible();
    expect(niimbot).toHaveBeenCalledWith(connection);
    await user.click(await screen.findByRole('button', { name: 'Find nearby printers' }));
    await user.click(await screen.findByRole('button', { name: device.name }));
    expect(await screen.findByText('Default printer')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Print label sheets' }));
    expect(await screen.findByText(device.name)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'View print queue' }));
    expect(await screen.findByRole('heading', { name: 'Print queue' })).toBeVisible();
    expect(await screen.findByText('Your print queue is empty.')).toBeVisible();
    expect(await screen.findByRole('button', { name: /Printer$/ })).toHaveTextContent(
      'NIIMBOT B1 Pro',
    );
    expect(screen.queryByRole('button', { name: /Label mode$/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText(device.name)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Location$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Label size$/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Label mode$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prepare labels' })).not.toBeInTheDocument();
    const preview = await screen.findByRole('img', { name: 'Thermal label preview' });
    const lines = screen.getByRole('textbox', { name: 'Handwriting lines' });
    expect(preview.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lines).toHaveValue('4');
    await user.click(screen.getByRole('button', { name: 'Decrease handwriting lines' }));
    expect(lines).toHaveValue('3');
    await user.click(screen.getByRole('button', { name: 'Increase handwriting lines' }));
    expect(lines).toHaveValue('4');
    await user.clear(lines);
    await user.type(lines, '2{Enter}');
    expect(lines).toHaveValue('2');

    await user.click(screen.getByRole('button', { name: 'Select printer' }));
    const thermalSettings = await screen.findByRole('dialog', { name: 'Select printer' });
    expect(within(thermalSettings).getByRole('button', { name: /Location$/ })).toBeVisible();
    expect(
      within(thermalSettings).getByText('More label options').closest('details'),
    ).not.toHaveAttribute('open');
    expect(
      within(thermalSettings).queryByRole('button', { name: /Label size$/ }),
    ).not.toBeInTheDocument();
    expect(within(thermalSettings).getByRole('button', { name: /Label mode$/ })).toHaveTextContent(
      'Temporary write-in',
    );
    await user.click(within(thermalSettings).getByRole('button', { name: 'Close' }));
    const size = screen.getByRole('button', { name: /Label size$/ });
    const previewSvg = () =>
      screen.getByRole('img', { name: 'Thermal label preview' }).querySelector('svg');
    const initialGeometry = previewSvg()?.getAttribute('viewBox');
    expect(initialGeometry).toBeTruthy();
    await user.click(size);
    await user.click(await screen.findByRole('option', { name: /50\.8 × 25\.4 mm/ }));
    expect(previewSvg()).toHaveAttribute('viewBox', '0 0 600 300');
    expect(previewSvg()?.getAttribute('viewBox')).not.toBe(initialGeometry);
    const prefix = screen.getByRole('button', { name: /Printed prefix$/ });
    expect(prefix).toHaveTextContent('TMP — Temporary');
    expect(screen.queryByRole('textbox', { name: 'Printed prefix' })).not.toBeInTheDocument();
    await user.click(prefix);
    const prefixChoices = await screen.findByRole('listbox');
    expect(
      within(prefixChoices)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'BIN — Bin',
      'ITM — Item',
      'LOC — Location',
      'SHF — Shelf',
      'CAB — Cabinet',
      'DRW — Drawer',
      'TMP — Temporary',
      'GEN — General',
    ]);
    await user.click(within(prefixChoices).getByRole('option', { name: 'CAB — Cabinet' }));
    expect(previewSvg()).toHaveTextContent('CAB-A09Z-0001');
    const copies = screen.getByRole('spinbutton', { name: 'Copies per label' });
    const series = screen.getByRole('spinbutton', { name: 'Labels in series' });
    expect(copies.compareDocumentPosition(series) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.clear(copies);
    await user.type(copies, '2');
    await user.clear(series);
    await user.type(series, '5');
    expect(print).not.toHaveBeenCalled();
    const send = await screen.findByRole('button', { name: 'Print on B1 Pro' });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(() =>
      expect(print).toHaveBeenCalledExactlyOnceWith(
        device.id,
        expect.objectContaining({
          width: 576,
          height: 300,
          copies: 2,
          pages: [1, 2, 3, 4, 5].map((sequence) =>
            expect.objectContaining({
              text: expect.arrayContaining([
                expect.objectContaining({
                  value: expect.stringMatching(new RegExp(`^CAB-.+-000${sequence}$`)),
                }),
              ]),
            }),
          ),
        }),
        expect.any(Function),
      ),
    );
    expect(await screen.findByText(/Print completion is uncertain/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Print on B1 Pro' }));
    const retry = await screen.findByRole('alertdialog', { name: 'Print these labels again?' });
    await user.click(within(retry).getByRole('button', { name: 'Print' }));
    expect(await screen.findByText(/The printer reports completion/)).toBeVisible();
    expect(print).toHaveBeenCalledTimes(2);
    expect(print.mock.calls[1]?.[1]).toEqual(print.mock.calls[0]?.[1]);
    const history = screen.getByText('Print history', { selector: 'summary' });
    expect(history.closest('details')).not.toHaveAttribute('open');
    expect(screen.getAllByText('Print history', { selector: 'summary' })).toHaveLength(1);
    await user.click(history);
    const row = within(history.parentElement as HTMLElement).getByText(/^CAB-.+-0001/);
    expect(row.closest('summary')).toHaveTextContent(device.name);
    await user.click(row);
    await user.click(screen.getByText('Change printed prefix', { selector: 'summary' }));
    const rename = within(row.closest('details') as HTMLElement).getByRole('button', {
      name: /Printed prefix$/,
    });
    await user.click(rename);
    await user.click(await screen.findByRole('option', { name: 'DRW — Drawer' }));
    await user.click(screen.getByRole('button', { name: 'Save prefix' }));
    await screen.findByText(/^DRW-.+-0001/);
    await user.click(screen.getByRole('button', { name: 'Open batch for reprint' }));
    const prepared = await screen.findByRole('region', { name: 'Prepared print job' });
    await user.click(within(prepared).getByRole('button', { name: 'Print on B1 Pro' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(3));
    expect(print.mock.calls[2]?.[1]).toMatchObject({
      copies: 2,
      pages: expect.arrayContaining([
        expect.objectContaining({
          text: expect.arrayContaining([
            expect.objectContaining({ value: expect.stringMatching(/^DRW-.+-0001$/) }),
          ]),
        }),
      ]),
    });
    const preparedSize = within(prepared).getByRole('button', { name: /Label size$/ });
    await waitFor(() => expect(preparedSize).toBeEnabled());
    await user.click(preparedSize);
    await user.click(await screen.findByRole('option', { name: /40 × 30 mm/ }));
    const resized = within(prepared).getByRole('img', { name: 'Thermal label preview' });
    expect(resized.querySelector('svg')).toHaveAttribute('viewBox', '0 0 472 354');
    expect(resized).toHaveTextContent(/^DRW-/);
    expect(print).toHaveBeenCalledTimes(3);
    const selectPrinter = within(prepared).getByRole('button', { name: 'Select printer' });
    await waitFor(() => expect(selectPrinter).toBeEnabled());
    await user.click(selectPrinter);
    const preparedSettings = await screen.findByRole('dialog', { name: 'Select printer' });
    await user.click(
      within(preparedSettings).getByRole('button', { name: 'Office sheets and other stock' }),
    );
    expect(await screen.findByRole('button', { name: 'Create blank labels' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Select printer' }));
    const settings = await screen.findByRole('dialog', { name: 'Select printer' });
    expect(
      within(settings).getByRole('button', { name: /Labels per US Letter sheet$/ }),
    ).toBeVisible();
    await user.click(within(settings).getByRole('button', { name: 'Find nearby printers' }));
    await user.click(await within(settings).findByRole('button', { name: workshop.name }));
    await waitFor(() => expect(settings).not.toBeInTheDocument());
    expect(await screen.findByText(workshop.name)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Create blank labels' })).not.toBeInTheDocument();
    expect(print).toHaveBeenCalledTimes(3);
  });

  it('opens Print queue from the record and QR and NFC label screen', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const box = env.serverThings.get(env.boxId);
    if (!box) throw new Error('Missing Winter Box fixture');
    const row = {
      kind: 'thing',
      recordId: box.id,
      locationId: box.locationId,
      name: String(box.name),
      batchId: null,
      available: true,
    };
    let items: (typeof row)[] = [];
    const transport = env.adapters.transport.request;
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) => {
        if (path !== capturePaths.labelQueue) return transport(connection, path, options);
        if (options?.method === 'POST') items = [row];
        return { items };
      });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);

    async function queueAndOpen() {
      const queueLabel = await screen.findByRole('button', { name: 'Queue label' });
      const record = queueLabel.closest('section');
      if (!record) throw new Error('Missing label actions');
      await user.click(queueLabel);
      expect(await within(record).findByText('Added to print queue.')).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'View print queue' }));
      const heading = await screen.findByRole('heading', { name: 'Print queue' });
      const queue = heading.closest('section');
      if (!queue) throw new Error('Missing Print queue');
      expect(await within(queue).findByText(row.name)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Prepare labels' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Back' }));
    }

    await queueAndOpen();
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));
    await queueAndOpen();
    expect(await screen.findByRole('button', { name: 'Queue label' })).toBeVisible();
    expect(request).toHaveBeenCalledWith(expect.anything(), capturePaths.labelQueue, {
      method: 'POST',
      body: { action: 'add', kind: 'thing', recordId: box.id, locationId: box.locationId },
    });
  });

  it('queues a QR label after capture sync and retries without creating another item', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const sync = Promise.withResolvers<void>();
    const transport = env.adapters.transport.request;
    const add = vi.fn().mockRejectedValueOnce(new Error('Queue temporarily unavailable'));
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) => {
        if (path === capturePaths.syncOps) await sync.promise;
        if (path === capturePaths.labelQueue && options?.method === 'POST') {
          await add(options.body);
          return { items: [] };
        }
        return transport(connection, path, options);
      });
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    const button = await screen.findByRole('button', { name: 'Queue Label Print' });
    const print = screen.getByRole('button', { name: 'Print Label' });
    const details = screen.getByText('Details', { selector: 'summary span' });
    expect(print.parentElement).toBe(button.parentElement);
    expect(print.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Description'), 'Work gloves');
    await user.click(button);
    expect(await screen.findByRole('heading', { name: 'Queue QR label' })).toBeVisible();
    expect(await screen.findByText(/Waiting for the item to sync/)).toBeVisible();
    expect(add).not.toHaveBeenCalled();
    await act(async () => sync.resolve());
    await user.click(await screen.findByRole('button', { name: 'Retry queueing label' }));
    expect(await screen.findByText('Added to print queue.')).toBeVisible();

    const sends = request.mock.calls.filter(([, path]) => path === capturePaths.syncOps);
    expect(sends).toHaveLength(1);
    const saved = [...env.serverThings.values()].find(({ name }) => name === 'Work gloves');
    expect(saved).toBeDefined();
    expect(add).toHaveBeenNthCalledWith(1, {
      action: 'add',
      kind: 'thing',
      recordId: saved?.id,
      locationId: saved?.locationId,
    });
    expect(add.mock.calls).toEqual([add.mock.calls[0], add.mock.calls[0]]);
  });

  it('opens printing for the newly synced item without adding it to the print queue', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const transport = env.adapters.transport.request;
    const preview = vi.fn();
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) => {
        if (path === capturePaths.labelBatches && options?.method === 'POST') {
          const body = options.body as { thingIds: string[] };
          const thing = env.serverThings.get(body.thingIds[0] ?? '');
          if (!thing) throw new Error('Print preview was requested before the item synced');
          preview(body);
          return {
            labels: [
              {
                kind: 'thing',
                targetId: thing.id,
                code: thing.shortCode,
                name: thing.name,
                url: `${origin}/l/${thing.shortCode}`,
              },
            ],
          };
        }
        if (path === capturePaths.labelAddress) return { url: origin };
        return transport(connection, path, options);
      });
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    await user.type(await screen.findByLabelText('Description'), 'Safety glasses');
    await user.click(await screen.findByRole('button', { name: 'Print Label' }));
    expect(await screen.findByRole('heading', { name: 'Print QR label now' })).toBeVisible();
    const prepare = await screen.findByRole('button', { name: 'Prepare labels' });
    await waitFor(() => expect(prepare).toBeEnabled());
    const saved = [...env.serverThings.values()].find(({ name }) => name === 'Safety glasses');
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'things', thingIds: [saved?.id], dryRun: true }),
    );
    expect(request.mock.calls.some(([, path]) => path === capturePaths.labelQueue)).toBe(false);
  });

  it('queues a scanned NFC label from More → Print queue and ignores a scan after leaving', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const box = env.serverThings.get(env.boxId);
    if (!box) throw new Error('Missing Winter Box fixture');
    const target = { kind: 'thing', recordId: box.id, locationId: box.locationId };
    const row = {
      ...target,
      name: box.name,
      batchId: null,
      available: true,
      lastUsed: {
        stock: 'thermal_50x20',
        template: 'drawer',
        variant: 'standard',
        layout: 'single',
      },
    };
    const queued = vi.fn();
    let items: (typeof row)[] = [];
    let nextQueueRead: Promise<{ items: typeof items }> | undefined;
    const transport = env.adapters.transport.request;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(async (conn, path, options) => {
      if (path !== capturePaths.labelQueue) return transport(conn, path, options);
      if (options?.method === 'POST') {
        queued(options.body);
        items = [row];
        return { items };
      }
      const pendingRead = nextQueueRead;
      nextQueueRead = undefined;
      return pendingRead ?? { items };
    });
    const scan = vi.spyOn(env.adapters.nfc, 'scanTag');
    const cancel = vi.spyOn(env.adapters.nfc, 'cancelTag');
    const user = userEvent.setup();
    env.renderApp();
    await user.click(
      within(await screen.findByRole('navigation')).getByRole('button', { name: 'More' }),
    );
    await user.click(screen.getByRole('button', { name: 'Print queue' }));
    expect(await screen.findByText('Your print queue is empty.')).toBeVisible();

    const tag = { status: 'read', url: `${origin}/l/7KQ4MZ` };
    const scanButton = () => screen.getByRole('button', { name: 'Scan NFC tag' });
    const staleRead = Promise.withResolvers<{ items: typeof items }>();
    nextQueueRead = staleRead.promise;
    act(() => window.dispatchEvent(new Event('focus')));
    env.pushScan(tag);
    await user.click(scanButton());
    expect(await screen.findByText('Added to print queue.')).toBeVisible();
    expect(queued).toHaveBeenCalledExactlyOnceWith({ action: 'add', ...target });
    await act(async () => staleRead.resolve({ items: [] }));
    expect(screen.getByText('Winter Box')).toBeVisible();

    env.pushScan(
      tag,
      { status: 'read', url: `${origin}/l/BNK234` },
      {
        status: 'read',
        url: 'https://another.example.com/l/7KQ4MZ',
      },
    );
    await user.click(scanButton());
    expect(await screen.findByText('Added to print queue.')).toBeVisible();
    expect(screen.getAllByText('Winter Box')).toHaveLength(1);
    await user.click(scanButton());
    expect(await screen.findByText('This label has not been assigned.')).toBeVisible();
    await user.click(scanButton());
    expect(
      await screen.findByText('This tag belongs to a different SheepKeep server.'),
    ).toBeVisible();
    expect(queued).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole('button', { name: 'Use last print settings' }));
    expect(queued).toHaveBeenLastCalledWith({
      action: 'prepare',
      ...target,
      stock: 'thermal_50x20',
      thermal: expect.objectContaining({
        layout: 'single',
        options: expect.objectContaining({ template: 'drawer', variant: 'standard' }),
      }),
    });

    const pendingScan = Promise.withResolvers<TagReading>();
    scan.mockImplementationOnce(() => pendingScan.promise);
    await user.click(scanButton());
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => pendingScan.resolve(tag));
    expect(queued).toHaveBeenCalledTimes(3);
  });

  it('shares the current record label across the advanced tools and follows its replacement', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const runRequest = env.adapters.transport.request;
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) => {
        if (path === capturePaths.labelReplace) return { kind: 'thing', id: env.boxId };
        if (path === capturePaths.labelTags) return { configured: true };
        if (path === capturePaths.labelBatches && options?.method === 'POST') {
          throw new ApiError(0, 'offline', 'Offline');
        }
        return runRequest(connection, path, options);
      });
    const user = userEvent.setup();
    env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));
    await user.click(await screen.findByRole('button', { name: 'Preview label sizes' }));
    const templates = within(screen.getByRole('dialog', { name: 'Label templates' }));
    expect(await templates.findByText('Winter Box')).toBeVisible();
    expect(templates.getByRole('checkbox', { name: 'NFC' })).not.toBeChecked();
    expect(templates.getByRole('checkbox', { name: 'UHF' })).not.toBeChecked();
    await user.click(templates.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: /Label size$/ })).toHaveTextContent('3 × 2 in');
    await user.click(await screen.findByText('Thermal printing', { selector: 'summary' }));
    expect(await screen.findByRole('img', { name: 'Thermal label preview' })).toHaveTextContent(
      'Top shelf',
    );
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.labelBatches,
      expect.objectContaining({
        body: expect.objectContaining({ kind: 'things', thingIds: [env.boxId], dryRun: true }),
      }),
    );
    await user.click(await screen.findByText('Advanced label tools', { selector: 'summary' }));
    const current = screen.getByRole('textbox', { name: 'Current label code or URL' });
    expect(current).toHaveValue('7KQ4MZ');

    await user.click(screen.getByText('Replace a label identity', { selector: 'summary' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Replacement label code or URL' }),
      'F00BA4',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Reason for replacement' }),
      'Worn sticker',
    );
    await user.click(screen.getByRole('button', { name: 'Replace label' }));
    expect(await screen.findByText('Replacement label assigned.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.labelReplace,
      expect.objectContaining({
        body: expect.objectContaining({ previous: '7KQ4MZ', replacement: 'F00BA4' }),
      }),
    );
    expect(current).toHaveValue('F00BA4');

    await user.click(screen.getByText('Register a UHF RFID tag', { selector: 'summary' }));
    expect(screen.getAllByRole('textbox', { name: 'Current label code or URL' })).toHaveLength(1);
    await user.type(screen.getByRole('textbox', { name: 'EPC from your UHF reader' }), 'AABBCCDD');
    await user.click(screen.getByRole('button', { name: 'Register EPC' }));
    expect(await screen.findByText('UHF RFID tag registered.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.labelTags,
      expect.objectContaining({
        body: expect.objectContaining({ label: 'F00BA4', epc: 'AABBCCDD' }),
      }),
    );
  });

  it('prefills the advanced tools only for a batch with one assigned label', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const location = env.rooms[0]?.locationId;
    if (!location) throw new Error('Missing location');
    const label = (code: string): LabelBatch['labels'][number] => ({
      code,
      kind: 'thing',
      url: `${origin}/l/${code}`,
      targetId: env.boxId,
    });
    const batch: LabelBatch = {
      id: '549f871a-88fb-4a31-b952-48ae6ef98940',
      locationId: location,
      kind: 'things',
      stock: 'thermal_50x20',
      startCell: 1,
      createdAt: '2026-01-01T12:00:00Z',
      printedConfirmedAt: null,
      dismissedAt: null,
      labels: [label('7KQ4MZ')],
    };
    const otherBatch = {
      ...batch,
      id: 'c9aaba60-eaa7-4662-bded-f6d90cad5091',
      labels: [label('9AB2CD'), label('F00BA4')],
    };
    const runRequest = env.adapters.transport.request;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async (connection, path, options) =>
        path.startsWith(`${capturePaths.labelBatches}?`)
          ? { items: [batch, otherBatch], next_cursor: null }
          : runRequest(connection, path, options),
    );
    const user = userEvent.setup();
    env.renderApp();
    await user.click(
      within(await screen.findByRole('navigation')).getByRole('button', { name: 'More' }),
    );
    await user.click(screen.getByRole('button', { name: 'Print label sheets' }));
    await user.click(screen.getByRole('button', { name: 'Select printer' }));
    const settings = await screen.findByRole('dialog', { name: 'Select printer' });
    await user.click(within(settings).getByRole('button', { name: 'Thermal printing' }));

    async function currentLabel() {
      await user.click(await screen.findByText('Advanced label tools', { selector: 'summary' }));
      return screen.getByRole('textbox', { name: 'Current label code or URL' });
    }

    expect(await currentLabel()).toHaveValue('');
    const history = await screen.findByText('Print history', { selector: 'summary' });
    expect(history.closest('details')).not.toHaveAttribute('open');
    await user.click(history);
    await user.click(await screen.findByRole('button', { name: /Reprint label sheet.*7KQ4MZ/ }));
    expect(await currentLabel()).toHaveValue('7KQ4MZ');
    await user.click(await screen.findByText('Print history', { selector: 'summary' }));
    await user.click(screen.getByRole('button', { name: /Reprint label sheet.*9AB2CD/ }));
    expect(await currentLabel()).toHaveValue('');
  });

  it('enrolls a place label and scans it into an active capture without losing the draft', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const garage = env.rooms[0];
    if (!garage) throw new Error('Missing Garage');
    const code = 'P14CE2';
    const url = `${origin}/l/${code}`;
    const alias = 'GARAGE-SHELF-LABEL';
    const request = env.adapters.transport.request;
    const issue = vi.fn();
    const syncCapture = vi.fn();
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    env.adapters.transport.request = async <T,>(
      context: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> => {
      if (path === inventoryPaths.placeLabel(garage.id)) {
        issue(options);
        return { code } as T;
      }
      if (path === capturePaths.scanResolve) {
        const text = (options?.body as { text?: string })?.text;
        if (text === url || text === alias) {
          return { outcome: 'open', target: { ...garage, kind: 'place' } } as T;
        }
      }
      if (path === capturePaths.syncOps) syncCapture(options?.body);
      return request(context, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(await screen.findByRole('button', { name: /^Garage/ }));
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));
    const inspect = await screen.findByRole('button', { name: 'Inspect NFC tag' });
    const labels = inspect.closest('section');
    if (!labels) throw new Error('Missing label screen');
    expect(await within(labels).findByText(code)).toBeVisible();
    expect(issue).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
    const fingerprint = 'c'.repeat(64);
    env.pushScan(
      {
        status: 'inspected',
        occupied: false,
        writable: true,
        required: 30,
        capacity: 140,
        fingerprint,
      },
      { status: 'written' },
    );
    await user.click(screen.getByRole('button', { name: 'Inspect NFC tag' }));
    await user.click(await screen.findByRole('button', { name: 'Write and verify' }));
    expect(await screen.findByText('SheepKeep tag verified.')).toBeInTheDocument();
    expect(scanTag).toHaveBeenLastCalledWith(
      connection,
      expect.objectContaining({
        mode: 'write',
        url,
        fingerprint,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await openAddFromHome(user);
    await user.type(await screen.findByRole('textbox', { name: 'Description' }), 'USB cable');
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Scan place label' }));
    const scanner = within(await screen.findByRole('dialog', { name: 'Scan place label' }));
    env.pushScan({ status: 'read', url });
    await user.click(await scanner.findByRole('button', { name: 'Scan NFC tag' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Scan place label' })).toBeNull(),
    );
    await user.click(screen.getByRole('button', { name: 'Scan place label' }));
    const legacyScanner = within(await screen.findByRole('dialog', { name: 'Scan place label' }));
    await user.type(await legacyScanner.findByRole('textbox', { name: 'Type the code' }), alias);
    await user.click(legacyScanner.getByRole('button', { name: 'Open label' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Scan place label' })).toBeNull(),
    );
    expect(syncCapture).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('USB cable');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Home › Garage')).toBeInTheDocument();
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();
    expect(syncCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        ops: [
          expect.objectContaining({
            locationId: garage.locationId,
            payload: expect.objectContaining({ name: 'USB cable', target: { placeId: garage.id } }),
          }),
        ],
      }),
    );
  });

  it('writes a blank NFC tag for the chosen place from the add screen picker', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const garage = env.rooms[0];
    if (!garage) throw new Error('Missing Garage');
    const code = 'P14CE2';
    const url = `${origin}/l/${code}`;
    const request = env.adapters.transport.request;
    const issue = vi.fn();
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    env.adapters.transport.request = async <T,>(
      context: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> => {
      if (path === inventoryPaths.placeLabel(garage.id)) {
        issue(options);
        return { code } as T;
      }
      if (path === capturePaths.scanResolve) {
        const text = (options?.body as { text?: string })?.text;
        if (text === url) {
          return { outcome: 'open', target: { ...garage, kind: 'place' } } as T;
        }
      }
      return request(context, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    await user.type(await screen.findByRole('textbox', { name: 'Description' }), 'USB cable');
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const fingerprint = 'd'.repeat(64);
    const blank = { status: 'blank', writable: true, fingerprint } as const;

    // Unplaced never takes a label: a blank tag explains instead of offering to write it.
    await user.click(screen.getByRole('button', { name: 'Scan place label' }));
    let scanner = within(await screen.findByRole('dialog', { name: 'Scan place label' }));
    env.pushScan(blank);
    await user.click(await scanner.findByRole('button', { name: 'Scan NFC tag' }));
    expect(await scanner.findByText(/Choose a room or place \(not Unplaced\)/)).toBeInTheDocument();
    expect(scanner.queryByRole('button', { name: 'Write and verify' })).toBeNull();
    expect(issue).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Scan place label' })).toBeNull(),
    );

    // A real place offers the write, then becomes the destination.
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Garage' }));
    await user.click(screen.getByRole('button', { name: 'Scan place label' }));
    scanner = within(await screen.findByRole('dialog', { name: 'Scan place label' }));
    env.pushScan(blank, { status: 'written' });
    await user.click(await scanner.findByRole('button', { name: 'Scan NFC tag' }));
    expect(await scanner.findByText(/This NFC tag is blank\. Write it for/)).toBeInTheDocument();
    await user.click(scanner.getByRole('button', { name: 'Write and verify' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Scan place label' })).toBeNull(),
    );
    expect(issue).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
    expect(scanTag).toHaveBeenLastCalledWith(
      connection,
      expect.objectContaining({ mode: 'write', url, fingerprint }),
    );
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('USB cable');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Home › Garage')).toBeInTheDocument();
  });

  it('opens Where to look from an item and switches the historical grouping', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = env.adapters.transport.request;
    const recordedAt = '2026-11-24T10:00:00Z';
    const row = {
      locationId: env.rooms[0]?.locationId,
      locationName: 'Home',
      count: 3,
      lastRecordedAt: recordedAt,
    };
    const history = vi.fn(() => ({
      rooms: [{ ...row, path: ['Garage'] }],
      destinations: [{ ...row, path: ['Garage', 'Shelf 1'] }],
      locations: [{ ...row, path: [] }],
      limited: true,
    }));
    env.adapters.transport.request = async <T,>(
      connection: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> =>
      path === inventoryPaths.placementHistory(env.boxId)
        ? (history() as T)
        : request(connection, path, options);
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    expect(history).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Where to look' }));
    expect(await screen.findByText('Recorded placements 3')).toBeVisible();
    expect(screen.getByText('Based on the most recent recorded placements.')).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Exact places' }));
    expect(screen.getByText(/Shelf 1/)).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Locations' }));
    expect(screen.queryByText(/Shelf 1/)).toBeNull();
    expect(history).toHaveBeenCalledTimes(1);
  });

  it.each([
    { description: 'Fixture  WRENCH', expectedQuantity: '4' },
    { description: '', expectedQuantity: '4' },
    { description: 'Screwdriver', expectedQuantity: '' },
  ])(
    'carries the entered quantity into a single-item photo review for description "$description"',
    async ({ description, expectedQuantity }) => {
      const origin = 'https://kept.example.com';
      const connection = {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      env.adapters.captureAI = {
        status: vi.fn(async () => ({ apple: 'unsupported' as const })),
        connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
        disconnect: vi.fn(async () => ({ revoked: true })),
        models: vi.fn(async () => []),
        suggest: vi.fn(async () => ({ name: '' })),
        serverProposals: vi.fn(async () => ({
          items: [{ name: 'Fixture wrench', quantity: 2 }],
        })),
      };
      await env.adapters.outbox.setValue(connection, 'defaultPhotoAI', 'server');

      const request = vi.spyOn(env.adapters.transport, 'request');
      const user = userEvent.setup();
      const mounted = env.renderApp();
      await openAddFromHome(user);
      const picker = await waitFor(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[type=file][accept="image/*"][multiple]',
        );
        if (!input) throw new Error('Photo input is missing');
        return input;
      });
      await user.upload(picker, new File(['photo'], 'review.jpg', { type: 'image/jpeg' }));
      if (description)
        await user.type(screen.getByRole('textbox', { name: 'Description' }), description);
      await openAddDetails(user);
      await user.type(screen.getByRole('textbox', { name: 'Quantity (optional)' }), '4');
      await user.click(await screen.findByRole('button', { name: 'AI assist' }));
      await user.click(await screen.findByRole('button', { name: 'Review item' }));

      await screen.findByRole('heading', { name: 'Photo review' });
      expect(env.adapters.captureAI.serverProposals).toHaveBeenCalledTimes(1);
      await user.click(screen.getByText('Details', { selector: 'summary' }));
      expect(screen.getByRole('textbox', { name: 'Quantity (optional)' })).toHaveValue(
        expectedQuantity,
      );
      expect(screen.getByText('AI estimate: 2')).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Save review for later' }));
      await screen.findByRole('button', { name: /^Review$/ });
      mounted.unmount();
      env.renderApp();
      await user.click(await screen.findByRole('button', { name: /^Review$/ }));
      await user.click(screen.getByText('Details', { selector: 'summary' }));
      expect(screen.getByRole('textbox', { name: 'Quantity (optional)' })).toHaveValue(
        expectedQuantity,
      );
      await user.click(screen.getByRole('button', { name: 'Save selected entries' }));
      await waitFor(() =>
        expect(request).toHaveBeenCalledWith(
          expect.anything(),
          capturePaths.syncOps,
          expect.objectContaining({
            body: expect.objectContaining({
              ops: [
                expect.objectContaining({
                  // Queued ops are JSON, as the wire carries them: no quantity, no key.
                  payload: expect.objectContaining({
                    name: 'Fixture wrench',
                    ...(expectedQuantity ? { quantity: expectedQuantity } : {}),
                  }),
                }),
              ],
            }),
          }),
        ),
      );
    },
  );

  it('resumes a two-photo review and syncs only selected entries with shared originals', async () => {
    // Its own origin: the picker remembers recent categories per connection for the session.
    const origin = 'https://review.kept.example.com';
    const category = (id: string, name: string): Tag => ({
      id,
      name,
      ownerAccountId: 'acc-1',
      rowVersion: 1,
      colour: null,
    });
    // Tag ids are UUIDs, as the registry makes them (the queued tag_things op checks).
    const tools = category('0196f3a0-0000-7000-8000-000000000001', 'Tools');
    const electrical = category('0196f3a0-0000-7000-8000-000000000002', 'Electrical');
    const env = createFakeEnvironment({
      tags: [tools, electrical],
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'available' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async (_connection, _provider, file) => ({
        name: JSON.stringify({
          items:
            file.name === 'second.jpg'
              ? [{ name: 'drill', quantity: 3 }, { name: 'Extension cord' }]
              : [
                  { name: 'Drill', quantity: 2, categories: ['Tools'] },
                  { name: 'Tape measure' },
                  { name: 'False positive' },
                ],
        }),
      })),
    };
    const user = userEvent.setup();
    const request = vi.spyOn(env.adapters.transport, 'request');
    const upload = vi.spyOn(env.adapters.transport, 'uploadOriginal');
    await setAppleCapturePreference(env, origin);
    const mounted = env.renderApp();
    await openAddFromHome(user);
    const picker = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type=file][accept="image/*"][multiple]',
      );
      if (!input) throw new Error('Photo input is missing');
      return input;
    });
    await user.upload(picker, [
      new File([new Uint8Array([1, 2, 3])], 'review.jpg', { type: 'image/jpeg' }),
      new File([new Uint8Array([4, 5, 6])], 'second.jpg', { type: 'image/jpeg' }),
    ]);
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Drill');
    await openAddDetails(user);
    await user.type(screen.getByRole('textbox', { name: 'Quantity (optional)' }), '4');
    await user.click(screen.getByRole('button', { name: 'AI assist' }));
    expect(await screen.findByText('The photos may show 3 more items.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Review multiple items' }));
    const names = await screen.findAllByRole('textbox', { name: 'Name' });
    expect(names).toHaveLength(4);
    expect(env.adapters.captureAI.suggest).toHaveBeenCalledTimes(2);
    const drill = names[0];
    if (!drill) throw new Error('Missing suggestion');
    const firstRow = drill.closest('.kept-card');
    if (!(firstRow instanceof HTMLElement)) throw new Error('Missing proposal card');
    await user.click(within(firstRow).getByRole('button', { name: 'Tools' }));
    await user.click(within(firstRow).getByText('Categories', { selector: 'summary' }));
    await user.type(
      await within(firstRow).findByRole('textbox', { name: 'Search categories' }),
      'elec',
    );
    await user.click(within(firstRow).getByRole('checkbox', { name: 'Electrical' }));
    await user.clear(drill);
    await user.type(drill, 'Cordless drill');
    await user.click(screen.getByRole('checkbox', { name: /False positive/ }));
    await user.click(screen.getByRole('button', { name: 'Add entry' }));
    const manual = screen.getAllByRole('textbox', { name: 'Name' }).at(-1);
    if (!manual) throw new Error('Missing manual row');
    await user.type(manual, 'Christmas lights');
    await user.click(screen.getByRole('button', { name: 'Save review for later' }));
    await screen.findByRole('button', { name: /^Review$/ });
    expect(request.mock.calls.filter(([, path]) => path === capturePaths.syncOps)).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
    mounted.unmount();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /^Review$/ }));
    expect(await screen.findByDisplayValue('Cordless drill')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: /False positive/ })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save selected entries' }));
    await waitFor(() =>
      expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(true),
    );
    expect(upload).toHaveBeenCalledTimes(2);
    // Tags go as the protocol's tag_things op, queued after the item it tags.
    await waitFor(() =>
      expect(
        request.mock.calls
          .filter(([, path]) => path === capturePaths.syncOps)
          .flatMap(
            ([, , options]) => (options?.body as { ops: { op: string }[] } | undefined)?.ops ?? [],
          )
          .filter(({ op }) => op === 'tag_things'),
      ).toContainEqual(
        expect.objectContaining({
          payload: expect.objectContaining({ add: [tools.id, electrical.id] }),
        }),
      ),
    );
    expect(request.mock.calls.some(([, path]) => path === inventoryPaths.thingsTags)).toBe(false);
    const sent = request.mock.calls.find(([, path]) => path === capturePaths.syncOps)?.[2]?.body;
    expect(sent).toMatchObject({
      ops: [
        {
          payloadVersion: 4,
          payload: {
            name: 'Cordless drill',
            captureIntent: 'record',
            skipServerSuggestions: true,
          },
        },
        { payloadVersion: 4, payload: { name: 'Tape measure', skipServerSuggestions: true } },
        { payloadVersion: 4, payload: { name: 'Extension cord', skipServerSuggestions: true } },
        { payloadVersion: 4, payload: { name: 'Christmas lights', skipServerSuggestions: true } },
      ],
    });
    // Queued ops are stored as JSON, as the wire carries them: no quantity was entered.
    expect((sent as { ops: { payload: object }[] }).ops[0]?.payload).not.toHaveProperty('quantity');
  });

  it('keeps manual photo capture usable after empty, malformed and cancelled proposals', async () => {
    const origin = 'https://workshop.kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    let resolveLate: (proposal: unknown) => void = () => {};
    const late = new Promise((resolve) => {
      resolveLate = resolve;
    });
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'unsupported' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({ name: '' })),
      serverProposals: vi
        .fn()
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce({ items: [{ name: false }] })
        .mockReturnValueOnce(late),
    };
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    // These read the server's suggestions: this iPhone opts into the server's API key.
    await env.adapters.outbox.setValue(
      { id: `${origin}|ibrahim|epoch-1` } as Connection,
      'defaultPhotoAI',
      'server',
    );
    env.renderApp();
    await openAddFromHome(user);
    const picker = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type=file][accept="image/*"][multiple]',
      );
      if (!input) throw new Error('Photo picker is missing');
      return input;
    });
    await user.upload(picker, new File(['photo'], 'manual.jpg', { type: 'image/jpeg' }));
    for (let attempt = 0; attempt < 2; attempt++) {
      await user.click(await screen.findByRole('button', { name: 'AI assist' }));
      expect(await screen.findByText('Could not analyze these photos.')).toBeVisible();
    }
    await user.click(screen.getByRole('button', { name: 'AI assist' }));
    const signal = vi.mocked(env.adapters.captureAI.serverProposals)?.mock.lastCall?.[3];
    expect(signal?.aborted).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Cancel suggestions' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolveLate({ items: [{ name: 'Late drill' }] }));
    expect(screen.queryByText('Late drill')).not.toBeInTheDocument();
    expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Manual tools');
    await saveAndAddAnother(user);
    await waitFor(() => {
      const sync = request.mock.calls.find(([, path]) => path === capturePaths.syncOps);
      expect(sync?.[2]?.body).toMatchObject({
        ops: [
          {
            payloadVersion: 4,
            payload: { name: 'Manual tools', captureIntent: 'record', skipServerSuggestions: true },
          },
        ],
      });
    });
  });

  it('itemizes AI suggestions by field, uses the ticked ones, or accepts them all', async () => {
    const origin = 'https://holiday.kept.example.com';
    const category = (id: string, name: string): Tag => ({
      id,
      name,
      ownerAccountId: 'acc-1',
      rowVersion: 1,
      colour: null,
    });
    const env = createFakeEnvironment({
      tags: [category('electrical', 'Electrical')],
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'available' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({ name: '' })),
      serverProposals: vi.fn(async () => ({
        items: [
          {
            name: 'Christmas lights',
            description: 'Warm white string lights',
            quantity: 2,
            categories: ['Electrical', 'Decorations'],
          },
          { name: 'Tinsel', categories: ['Decorations'] },
        ],
      })),
    };
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    const create = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) =>
        options?.method === 'POST' && path === inventoryPaths.accountRegistry('acc-1', 'tags')
          ? ({ item: category('decorations', 'Decorations') } as never)
          : request(connection, path, options),
      );
    const user = userEvent.setup();
    // These read the server's suggestions: this iPhone opts into the server's API key.
    await env.adapters.outbox.setValue(
      { id: `${origin}|ibrahim|epoch-1` } as Connection,
      'defaultPhotoAI',
      'server',
    );
    env.renderApp();
    await openAddFromHome(user);
    const picker = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type=file][accept="image/*"][multiple]',
      );
      if (!input) throw new Error('Photo input is missing');
      return input;
    });
    await user.upload(
      picker,
      new File([new Uint8Array([1, 2, 3])], 'review.jpg', { type: 'image/jpeg' }),
    );
    const description = screen.getByRole('textbox', { name: 'Description' });
    await user.type(description, 'Holiday supplies');
    await user.click(await screen.findByRole('button', { name: 'AI assist' }));
    expect(screen.queryByRole('button', { name: /^Suggest (details|items)$/ })).toBeNull();

    let list = await screen.findByRole('list', { name: 'Suggestions' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(5);
    expect(within(list).getByText('Replaces: Holiday supplies')).toBeVisible();
    expect(within(list).getByRole('checkbox', { name: /^Category\s*Electrical/ })).toBeVisible();
    expect(
      within(list).getByRole('checkbox', { name: /New category\s*Decorations/ }),
    ).toBeVisible();
    expect(screen.getByText('The photos may show 1 more item.')).toBeVisible();
    // Nothing is ticked until chosen: use only the quantity and the notes.
    expect(screen.getByRole('button', { name: 'Use 0 selected' })).toBeDisabled();
    await user.click(within(list).getByRole('checkbox', { name: /Quantity/ }));
    await user.click(within(list).getByRole('checkbox', { name: /Notes/ }));
    await user.click(screen.getByRole('button', { name: 'Use 2 selected' }));
    expect(description).toHaveValue('Holiday supplies');
    expect(screen.getByRole('textbox', { name: 'Quantity (optional)' })).toHaveValue('2');
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Warm white string lights');
    expect(screen.queryByRole('list', { name: 'Suggestions' })).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalledWith(
      expect.anything(),
      inventoryPaths.accountRegistry('acc-1', 'tags'),
      expect.objectContaining({ method: 'POST' }),
    );

    // Asked again, only what still differs is offered; Accept all takes every row.
    await user.click(screen.getByRole('button', { name: 'AI assist' }));
    list = await screen.findByRole('list', { name: 'Suggestions' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(description).toHaveValue('Christmas lights');
    expect(
      await screen.findByRole('button', { name: 'Remove category Electrical' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove category Decorations' })).toBeInTheDocument();
    expect(await screen.findByText('Filled in. Check the fields, then save.')).toBeVisible();
  });

  it('uses Assistant photos, model selection, confirmed record changes, and thread deletion', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const locationId = env.rooms[0]?.locationId;
    if (!locationId) throw new Error('The fixture needs an inventory location');
    const context = { kind: 'none' as const, recordOnly: true as const };
    const thread = { id: 'chat', title: null, context };
    const messages: { id: string; role: 'user'; parts: { type: 'text'; text: string }[] }[] = [];
    const proposals: Proposal[] = [];
    const inventory: string[] = [];
    const ask = vi.fn();
    const deleted = vi.fn();
    const original = env.adapters.transport.request;
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(
        async <T,>(conn: Connection, path: string, options?: NativeRequestOptions): Promise<T> => {
          if (path === assistantPaths.models) {
            return {
              items: [
                { id: 'text-model', isDefault: true, vision: false },
                { id: 'photo-model', isDefault: false, vision: true },
              ],
            } as T;
          }
          if (path === assistantPaths.threads)
            return (options?.method === 'POST' ? thread : { items: [] }) as T;
          if (path === assistantPaths.thread(thread.id)) {
            if (options?.method === 'DELETE') {
              deleted();
              return undefined as T;
            }
            return { thread, messages, proposals: proposals.map((p) => ({ ...p })) } as T;
          }
          if (path === assistantPaths.threadTurns(thread.id)) {
            const body = options?.body as AskBody;
            ask(body);
            const id = String(proposals.length + 1);
            messages.push({ id, role: 'user', parts: [{ type: 'text', text: body.text }] });
            const adding = id === '1';
            const removing = id === '3';
            proposals.push({
              id,
              batchId: id,
              turnId: id,
              locationId,
              tool: adding ? 'add_thing' : removing ? 'remove_inventory_record' : 'update_thing',
              args: adding
                ? { items: [{ name: 'Socket wrench', quantity: 2 }] }
                : removing
                  ? { thing_id: env.boxId }
                  : { thing_id: env.boxId, fields: { name: 'Metric socket wrench' } },
              argsHash: `fixture-${id}`,
              before: adding ? {} : { name: 'Socket wrench' },
              refs: {
                [locationId]: { kind: 'location', name: 'Home', path: [] },
                [env.boxId]: { kind: 'thing', name: 'Socket wrench', path: ['Garage'] },
              },
              status: 'open',
              expiresAt: new Date(Date.now() + 600_000).toISOString(),
            });
            return { turnId: id } as T;
          }
          if (path.startsWith(assistantPaths.turn('')))
            return { status: 'done', messages, proposals } as T;
          if (path === assistantPaths.proposalsConfirm) {
            const body = options?.body as ConfirmBody;
            const proposal = proposals.find((p) => p.batchId === body.batchId);
            if (!proposal) throw new Error('The request must confirm an existing proposal');
            expect(body.proposals).toEqual([{ id: proposal.id, argsHash: proposal.argsHash }]);
            proposal.status = 'confirmed';
            if (proposal.tool === 'remove_inventory_record') {
              proposal.audit = {
                eventId: 'trash-event',
                until: new Date(Date.now() + 600_000).toISOString(),
              };
            }
            inventory.push(proposal.tool);
            return { results: [{ id: proposal.id, status: 'confirmed' }] } as T;
          }
          if (path === inventoryPaths.undo('trash-event')) {
            inventory.pop();
            const removed = proposals.at(-1);
            if (removed?.audit) removed.audit.undone = true;
            return {} as T;
          }
          return original<T>(conn, path, options);
        },
      );
    const user = userEvent.setup();
    env.renderApp();
    const tabs = within(await screen.findByRole('navigation')).getAllByRole('button');
    expect(tabs.at(-1)).toHaveTextContent('More');
    await user.click(await screen.findByRole('button', { name: 'Assistant' }));
    expect(screen.queryByRole('button', { name: /^Location/ })).not.toBeInTheDocument();
    const question = await screen.findByRole('textbox', { name: 'Ask the assistant' });
    await user.type(question, 'Add two socket wrenches');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Socket wrench')).toBeVisible();
    expect(ask).toHaveBeenCalledWith({
      text: 'Add two socket wrenches',
      context,
      locale: 'en',
    });
    expect(inventory).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Confirm 1' }));
    await waitFor(() => expect(inventory).toEqual(['add_thing']));
    await user.type(question, 'Rename it to Metric socket wrench');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Metric socket wrench')).toBeVisible();
    expect(inventory).toEqual(['add_thing']);
    await user.click(screen.getByRole('button', { name: 'Confirm 1' }));
    await waitFor(() => expect(inventory).toEqual(['add_thing', 'update_thing']));
    await user.type(question, 'Delete the old record');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Move to Trash')).toBeVisible();
    expect(inventory).toEqual(['add_thing', 'update_thing']);
    await user.click(screen.getByRole('button', { name: 'Confirm 1' }));
    await waitFor(() =>
      expect(inventory).toEqual(['add_thing', 'update_thing', 'remove_inventory_record']),
    );
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(inventory).toEqual(['add_thing', 'update_thing']));
    expect(await screen.findByText('Undone')).toBeVisible();
    expect(
      request.mock.calls
        .filter(([, , options]) => options?.method === 'POST')
        .map(([, path]) => path),
    ).toEqual([
      assistantPaths.threads,
      assistantPaths.threadTurns(thread.id),
      assistantPaths.proposalsConfirm,
      assistantPaths.threadTurns(thread.id),
      assistantPaths.proposalsConfirm,
      assistantPaths.threadTurns(thread.id),
      assistantPaths.proposalsConfirm,
      inventoryPaths.undo('trash-event'),
    ]);

    const fileInput = document.querySelector<HTMLInputElement>(
      'input[type=file][accept="image/*"]',
    );
    if (!fileInput) throw new Error('Assistant photo input is missing');
    await user.upload(fileInput, new File(['photo data'], 'fixture.jpg', { type: 'image/jpeg' }));
    await user.click(screen.getByRole('button', { name: /Model/ }));
    expect(screen.queryByRole('option', { name: 'text-model' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: 'photo-model' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(ask).toHaveBeenLastCalledWith({
        text: 'Describe this photo',
        context,
        locale: 'en',
        model: 'photo-model',
        photo: btoa('photo data'),
      }),
    );

    await user.click(await screen.findByRole('button', { name: 'Delete this thread' }));
    expect(deleted).not.toHaveBeenCalled();
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(deleted).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Delete this thread' })).not.toBeInTheDocument(),
    );
    expect(inventory).toEqual(['add_thing', 'update_thing']);
  });

  it('leases a native Assistant photo through retry and releases it when the turn is accepted', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const photo = {
      assetId: 'leased-photo',
      name: 'assistant-fixture.jpg',
      size: 42_000,
      type: 'image/jpeg',
    };
    const pick = vi.fn(async () => [photo]);
    const release = vi.fn(async () => {});
    env.adapters.images = {
      capabilities: vi.fn(async () => ({ library: true, camera: false })),
      pick,
      release,
      stage: vi.fn(),
      preview: vi.fn(),
      hash: vi.fn(),
      productCodes: vi.fn(),
    };
    const thread = { id: 'assistant-thread', title: null, context: { kind: 'none' } };
    const sendPhoto = vi
      .fn<NonNullable<typeof env.adapters.transport.assistantPhotoTurn>>()
      .mockRejectedValueOnce(new Error('Lost connection'))
      .mockResolvedValueOnce({ turnId: 'photo-turn' });
    env.adapters.transport.assistantPhotoTurn = sendPhoto;
    const original = env.adapters.transport.request;
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(
        async <T,>(conn: Connection, path: string, options?: NativeRequestOptions): Promise<T> => {
          if (path === assistantPaths.models)
            return { items: [{ id: 'vision-model', vision: true }] } as T;
          if (path === assistantPaths.threads)
            return (options?.method === 'POST' ? thread : { items: [] }) as T;
          if (path === assistantPaths.thread(thread.id))
            return { thread, messages: [], proposals: [] } as T;
          if (path === assistantPaths.turn('photo-turn'))
            return { status: 'done', messages: [], proposals: [] } as T;
          return original<T>(conn, path, options);
        },
      );
    const user = userEvent.setup();
    const { container } = env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Assistant' }));
    const attach = await screen.findByRole('button', { name: 'Attach photo' });
    await waitFor(() =>
      expect(container.querySelector('input[type=file][accept="image/*"]')).toBeNull(),
    );
    await user.click(attach);
    expect(await screen.findByText(photo.name)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendPhoto).toHaveBeenCalledTimes(1));
    const [first] = sendPhoto.mock.calls;
    expect(first?.[1]).toMatchObject({
      threadId: thread.id,
      assetId: photo.assetId,
      body: { text: 'Describe this photo', locale: 'en' },
    });
    expect(release).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith(connection, photo));
    expect(sendPhoto.mock.calls[1]?.[1]).toEqual(first?.[1]);
    expect(request).not.toHaveBeenCalledWith(
      connection,
      assistantPaths.threadTurns(thread.id),
      expect.anything(),
    );
  });

  it('keeps the native defaults from More across a relaunch and applies the photo provider', async () => {
    const origin = 'https://defaults.kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'available' as const, chatGPT: 'ibrahim@kept.test' })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(),
      serverProposals: vi.fn(),
    };
    const user = userEvent.setup();
    const first = env.renderApp();
    await openSettings(user);
    await user.click(await screen.findByRole('button', { name: /Default location/ }));
    await user.click(await screen.findByRole('option', { name: 'Home' }));
    await user.click(await screen.findByRole('button', { name: 'AI and photo suggestions' }));
    // The ChatGPT plan is the default; the server's API key is the opt-in.
    expect(await screen.findByRole('button', { name: /Default photo AI/ })).toHaveTextContent(
      'ChatGPT plan',
    );
    await user.click(await screen.findByRole('button', { name: /Default photo AI/ }));
    await user.click(await screen.findByRole('option', { name: 'Server API' }));
    expect(await env.adapters.outbox.getValue(connection, 'defaultPhotoAI')).toBeUndefined();
    const save = screen.getByRole('button', { name: /^Save$/ });
    vi.spyOn(env.adapters.outbox, 'setValue').mockRejectedValueOnce(new Error('No storage'));
    await user.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save AI settings.');
    await user.click(save);
    expect(await screen.findByText('AI settings saved.')).toBeInTheDocument();
    await waitFor(async () => {
      expect(await env.adapters.outbox.getValue(connection, 'defaultLocation')).toBe(
        env.rooms[0]?.locationId,
      );
      expect(
        JSON.parse((await env.adapters.outbox.getValue(connection, 'defaultPhotoAI')) ?? '{}'),
      ).toEqual({ provider: 'server', model: '', searchOnline: false });
    });
    first.unmount();
    let finishReading = () => {};
    const reading = new Promise<void>((resolve) => {
      finishReading = resolve;
    });
    const readValue = env.adapters.outbox.getValue.bind(env.adapters.outbox);
    vi.spyOn(env.adapters.outbox, 'getValue').mockImplementation(async (conn, key) => {
      if (key === 'defaultPhotoAI') await reading;
      return readValue(conn, key);
    });
    env.renderApp();
    await openSettings(user);
    expect(await screen.findByRole('button', { name: /Default location/ })).toHaveTextContent(
      'Home',
    );
    await openAddFromHome(user);
    const picker = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type=file][accept="image/*"][multiple]',
      );
      if (!input) throw new Error('Photo picker is missing');
      return input;
    });
    await user.upload(picker, new File(['photo'], 'default.jpg', { type: 'image/jpeg' }));
    const assist = await screen.findByRole('button', { name: 'AI assist' });
    expect(assist).toBeDisabled();
    await act(async () => finishReading());
    await waitFor(() => expect(assist).toBeEnabled());
    expect(screen.queryByRole('button', { name: /AI provider|Default photo AI/ })).toBeNull();
  });

  it('persists the ChatGPT model and online search settings, applying suggestions only when accepted', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    let account: string | undefined;
    const lookup = vi.fn(async () => ({ name: 'Assorted cables', facts: [] }));
    const ai = {
      status: vi.fn(async () => ({ apple: 'available' as const, chatGPT: account })),
      connect: vi.fn(async () => {
        account = 'ibrahim@kept.test';
        return { account };
      }),
      lookupItem: lookup,
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => [
        { id: 'other-vision', name: 'Other model' },
        { id: 'fixture-vision', name: 'Fixture vision model' },
      ]),
      suggest: vi.fn(async () => ({
        name: JSON.stringify({ items: [{ name: 'Assorted cables' }] }),
      })),
    };
    env.adapters.captureAI = ai;
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    const first = env.renderApp();
    await openSettings(user);
    await user.click(await screen.findByRole('button', { name: 'AI and photo suggestions' }));
    await user.click(await screen.findByRole('button', { name: 'Continue with ChatGPT' }));
    const model = await screen.findByRole('button', { name: /Model/ });
    await waitFor(() => expect(model).toBeEnabled());
    await user.click(model);
    await user.click(await screen.findByRole('option', { name: 'Fixture vision model' }));
    const search = screen.getByRole('checkbox', { name: 'Search online for details' });
    expect(search).not.toBeChecked();
    await user.click(search);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('AI settings saved.')).toBeVisible();
    first.unmount();
    env.renderApp();
    await openAddFromHome(user);
    const picker = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type=file][accept="image/*"][multiple]',
      );
      if (!input) throw new Error('Expected a photo picker');
      return input;
    });
    const photo = new File(['image bytes'], 'cables.jpg', { type: 'image/jpeg' });
    await user.upload(picker, photo);
    const description = screen.getByRole('textbox', { name: 'Description' });
    await user.type(description, 'My draft');

    expect(screen.queryByRole('button', { name: /AI provider|Default photo AI/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Search online for details' })).toBeNull();
    expect(ai.suggest).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    const assist = screen.getByRole('button', { name: 'AI assist' });
    await waitFor(() => expect(assist).toBeEnabled());
    await user.click(assist);
    expect(ai.connect).toHaveBeenCalledTimes(1);
    expect(ai.suggest).toHaveBeenLastCalledWith(
      expect.anything(),
      'chatgpt',
      photo,
      'fixture-vision',
      true,
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
    expect(description).toHaveValue('My draft');
    expect(await screen.findByText('Replaces: My draft')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(description).toHaveValue('Assorted cables');

    await saveAndAddAnother(user);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.anything(),
        capturePaths.syncOps,
        expect.objectContaining({
          body: expect.objectContaining({
            ops: [
              expect.objectContaining({
                payloadVersion: 4,
                payload: expect.objectContaining({
                  name: 'Assorted cables',
                  skipServerSuggestions: true,
                }),
              }),
            ],
          }),
        }),
      ),
    );
  });

  it('listens for an NFC tag while the QR camera runs on Scan, and the first read wins', async ({
    onTestFinished,
  }) => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const stopCamera = vi.fn();
    const getUserMedia = vi.fn(
      async () => ({ getTracks: () => [{ stop: stopCamera }] }) as unknown as MediaStream,
    );
    const camera = vi.spyOn(cameraSession, 'cameraEnv').mockReturnValue({
      secure: true,
      media: { getUserMedia },
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    onTestFinished(() => {
      camera.mockRestore();
      play.mockRestore();
    });
    const pendingTag = () => {
      let deliver: (tag: TagReading) => void = () => {};
      const reading = new Promise<TagReading>((resolve) => {
        deliver = resolve;
      });
      return { reading, deliver: (tag: TagReading) => deliver(tag) };
    };
    const first = pendingTag();
    const scanTag = vi
      .spyOn(env.adapters.nfc, 'scanTag')
      .mockImplementationOnce(() => first.reading);
    const cancelTag = vi.spyOn(env.adapters.nfc, 'cancelTag');
    const user = userEvent.setup();
    env.renderApp();

    const scanTab = within(await screen.findByRole('navigation')).getByRole('button', {
      name: 'Scan',
    });
    await user.click(scanTab);
    // Both at once: the camera opens and the NFC reader listens.
    expect(await screen.findByLabelText('Camera view')).toBeInTheDocument();
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(scanTag).toHaveBeenCalledTimes(1);
    expect(scanTag).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'read' }),
    );
    expect(
      screen.getByText(
        'Point the camera at a QR label, or hold the top of your iPhone near an NFC tag.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Scan NFC tag' })).toBeNull();

    // A typed code answers first: the NFC reader stops, and its late reading is dropped.
    await user.type(screen.getByRole('textbox', { name: 'Type the code' }), 'NOPE99');
    await user.click(screen.getByRole('button', { name: 'Open label' }));
    expect(cancelTag).toHaveBeenCalled();
    await act(async () => first.deliver({ status: 'read', url: `${origin}/l/7KQ4MZ` }));
    expect(screen.getByRole('heading', { name: 'Identify a label' })).toBeInTheDocument();

    // The camera carries on; NFC listens again on request, and closing its sheet is quiet.
    expect(screen.getByLabelText('Camera view')).toBeInTheDocument();
    const second = pendingTag();
    scanTag.mockImplementationOnce(() => second.reading);
    await user.click(await screen.findByRole('button', { name: 'Scan NFC tag' }));
    expect(scanTag).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Scan NFC tag' })).toBeNull();
    await act(async () => second.deliver({ status: 'cancelled' }));
    expect(screen.getByLabelText('Camera view')).toBeInTheDocument();
    expect(screen.queryByText('Scan cancelled.')).toBeNull();

    // Listening again, a tag opens its box and the camera lets go.
    env.pushScan({ status: 'read', url: `${origin}/l/7KQ4MZ` });
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    expect(await screen.findByRole('heading', { name: 'Winter Box' })).toBeInTheDocument();
    expect(stopCamera).toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Scan' }));
    expect(screen.getByLabelText('Camera view')).toBeInTheDocument();
    expect(scanTag).toHaveBeenCalledTimes(4);
  });

  it('starts adding an item from a blank NFC tag found on Scan, and writes it as the label', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = vi.spyOn(env.adapters.transport, 'request');
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    const user = userEvent.setup();
    env.renderApp();
    const boxes = await screen.findByRole('button', { name: '2 Containers' });
    await waitFor(() => expect(boxes).toBeEnabled());

    env.pushScan(
      { status: 'blank', fingerprint: 'fp-blank', occupied: false, writable: true, capacity: 137 },
      { status: 'written' },
    );
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Scan' }));
    // The Add form opens with the tag ready to write; no code is reserved until it is written.
    expect(await screen.findByRole('textbox', { name: 'Description' })).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(0);
    await user.type(screen.getByLabelText('Description'), 'Tripod');
    expect(await screen.findByText('This tag is blank and ready to write.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Write and verify' }));
    expect(await screen.findByText(/NFC tag written and verified/)).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(1);
    expect(scanTag.mock.calls.at(-1)?.[1]).toMatchObject({
      mode: 'write',
      url: `${origin}/l/RSV234`,
      fingerprint: 'fp-blank',
    });

    await saveAndAddAnother(user);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.anything(),
        capturePaths.syncOps,
        expect.objectContaining({
          body: expect.objectContaining({
            ops: [
              expect.objectContaining({
                payload: expect.objectContaining({ name: 'Tripod', claimCode: 'RSV234' }),
              }),
            ],
          }),
        }),
      ),
    );
    // The next item starts without the tag.
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(screen.queryByText('This tag is blank and ready to write.')).toBeNull();
  });

  it('creates a place and captures an item there from the home destination picker', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Attic');
    await user.type(
      await screen.findByRole('textbox', { name: 'Description' }),
      'Seasonal shelves',
    );
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    expect(await screen.findByRole('heading', { name: 'Attic' })).toBeInTheDocument();
    expect(screen.getByText('Seasonal shelves')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add sub-location' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Shelf 1');
    await user.click(screen.getAllByRole('button', { name: 'Add sub-location' })[1] as HTMLElement);
    expect(await screen.findByRole('heading', { name: 'Shelf 1' })).toBeInTheDocument();
    expect(screen.getByText('Home › Attic › Shelf 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add sub-location' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Upper shelf');
    await user.click(screen.getAllByRole('button', { name: 'Add sub-location' })[1] as HTMLElement);
    expect(await screen.findByRole('heading', { name: 'Upper shelf' })).toBeInTheDocument();
    expect(screen.getByText('Home › Attic › Shelf 1 › Upper shelf')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Attic' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await openAddFromHome(user);
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Attic' }));
    // The picker stays open until Done, so choosing a location never files the item by accident.
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Shelf 1' }));
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Upper shelf' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Home › Attic › Shelf 1 › Upper shelf')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Winter gloves');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: /Places$/ }));
    await user.type(screen.getByRole('textbox', { name: 'Search places' }), 'Seasonal');
    expect(screen.getByRole('button', { name: /Attic/ })).toBeInTheDocument();
    await user.clear(screen.getByRole('textbox', { name: 'Search places' }));
    expect(screen.getByRole('button', { name: /^Attic/ })).toHaveTextContent(
      'Direct items 0, All levels 1',
    );
    await user.click(screen.getByRole('button', { name: 'Expand or collapse Attic' }));
    expect(screen.getByRole('button', { name: /^Shelf 1/ })).toHaveTextContent(
      'Direct items 0, All levels 1',
    );
    await user.click(screen.getByRole('button', { name: 'Expand or collapse Shelf 1' }));
    const deepest = screen.getByRole('button', { name: /^Upper shelf/ });
    expect(deepest).toHaveTextContent('Direct items 1, All levels 1');
    await user.click(deepest);
    expect(await screen.findByRole('button', { name: 'Winter gloves' })).toBeInTheDocument();
  });

  it('chooses a place kind when adding, then changes the name, description, and kind in place', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Back storage');
    await user.click(screen.getByRole('button', { name: 'Room Kind' }));
    await user.click(await screen.findByRole('option', { name: 'Closet' }));
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    expect(await screen.findByRole('heading', { name: 'Back storage' })).toBeVisible();
    expect(screen.getByText('Closet')).toBeVisible();
    const created = env.rooms.find(({ name }) => name === 'Back storage');
    expect(created?.kindKey).toBe('closet');
    if (!created) throw new Error('Missing place');

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Mudroom');
    await user.type(
      await screen.findByRole('textbox', { name: 'Description' }),
      'By the back door',
    );
    await user.click(screen.getByRole('button', { name: 'Closet Kind' }));
    await user.click(await screen.findByRole('option', { name: 'Room' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Mudroom' })).toBeVisible();
    expect(screen.getByText('By the back door')).toBeVisible();
    expect(screen.getByText('Room')).toBeVisible();
    expect(request).toHaveBeenCalledWith(expect.anything(), inventoryPaths.place(created.id), {
      method: 'PATCH',
      ifMatch: 1,
      body: { name: 'Mudroom', description: 'By the back door', kindKey: 'room' },
    });
  });

  it('moves a deep bin through Places and updates the same item path and counts', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const garage = env.rooms[0];
    const bin = env.serverThings.get(env.boxId);
    if (!garage || !bin) throw new Error('Missing garage or bin fixture');
    const shelf = {
      ...garage,
      id: '60555555-5555-7555-8555-555555555555',
      name: 'Workshop shelf',
      parentId: garage.id,
    };
    const upper = {
      ...shelf,
      id: '70555555-5555-7555-8555-555555555555',
      name: 'Upper shelf',
      parentId: shelf.id,
    };
    const shed = { ...garage, id: '90555555-5555-7555-8555-555555555555', name: 'Shed' };
    env.rooms.push(shelf, upper, shed);
    const cableId = 'a0555555-5555-7555-8555-555555555555';
    const cable = {
      ...bin,
      id: cableId,
      name: 'USB cable',
      containerId: env.boxId,
      placeId: null,
      isContainer: false,
      typeId: null,
      shortCode: null,
      labelPrinted: false,
    };
    env.serverThings.set(cableId, cable);
    const originalBinPath = [garage, shelf, upper].map(({ id, name }) => ({ id, name }));
    Object.assign(bin, { placeId: upper.id, path: originalBinPath });
    Object.assign(cable, { path: [...originalBinPath, { id: env.boxId, name: bin.name }] });
    const move = vi.fn();
    const request = env.adapters.transport.request;
    env.adapters.transport.request = async <T,>(
      connection: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path === inventoryPaths.movePreview) return { crossLocation: false } as T;
      if (path === inventoryPaths.move) {
        move(options);
        const nextPath = [{ id: shed.id, name: shed.name }];
        Object.assign(bin, { placeId: shed.id, path: nextPath, rowVersion: 2 });
        Object.assign(cable, { path: [...nextPath, { id: env.boxId, name: bin.name }] });
        return { moved: [env.boxId] } as T;
      }
      return request<T>(connection, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(await screen.findByRole('button', { name: 'Expand or collapse Garage' }));
    await user.click(screen.getByRole('button', { name: 'Expand or collapse Workshop shelf' }));
    expect(screen.getByRole('button', { name: /^Upper shelf/ })).toHaveTextContent(
      'Direct items 1, All levels 2',
    );
    await user.click(screen.getByRole('button', { name: 'Expand or collapse Upper shelf' }));
    await user.click(screen.getByRole('button', { name: /^Winter Box/ }));
    expect(
      await screen.findByText('Home › Garage › Workshop shelf › Upper shelf › Winter Box'),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Move' }));
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Shed' }));
    await user.click(screen.getAllByRole('button', { name: 'Move' })[1] as HTMLElement);
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith(
        expect.objectContaining({
          ifMatch: 1,
          body: { thingIds: [env.boxId], to: { placeId: shed.id } },
        }),
      ),
    );
    const binHeader = screen.getByRole('heading', { name: 'Winter Box' }).closest('header');
    if (!binHeader) throw new Error('Missing bin header');
    expect(await within(binHeader).findByText('Home › Shed › Winter Box')).toBeVisible();
    const cableButton = await screen.findByRole('button', { name: 'USB cable' });
    await user.click(cableButton);
    const cableHeading = await screen.findByRole('heading', { name: 'USB cable' });
    const cableRecord = cableHeading.closest('section');
    if (!cableRecord) throw new Error('Missing cable record');
    expect(within(cableRecord).getByText('Home › Shed › Winter Box')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(cableButton).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: /^Shed/ })).toHaveTextContent(
      'Direct items 1, All levels 2',
    );
  });

  it('loads places beyond a capped snapshot when online and discloses missing places offline', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const garage = env.rooms[0];
    if (!garage) throw new Error('Missing Garage');
    const request = env.adapters.transport.request;
    const liveReads = vi.fn();
    env.adapters.transport.request = async <T,>(
      connection: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> => {
      if (path === inventoryPaths.locationDestinations(garage.locationId)) {
        liveReads();
        return [
          { ...garage, kind: 'place' },
          {
            id: 'remote-shelf',
            locationId: garage.locationId,
            parentId: garage.id,
            name: 'Electrical shelf',
            description: 'Cables and adapters',
            kind: 'place',
          },
        ] as T;
      }
      const result = await request<T>(connection, path, options);
      if (path.startsWith(capturePaths.syncSnapshot)) return { ...result, truncated: true };
      return result;
    };
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Places' }));
    await user.type(await screen.findByRole('textbox', { name: 'Search places' }), 'adapters');
    expect(await screen.findByRole('button', { name: /^Electrical shelf/ })).toBeInTheDocument();
    expect(screen.queryByText(/Direct items/)).toBeNull();
    expect(liveReads).toHaveBeenCalled();
    env.setOnline(false);
    act(() => env.emitAppState(true));
    expect(
      await screen.findByText('Some destinations are missing from this device.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Electrical shelf/ })).toBeNull();
  });

  it('reopens pending place and item work after offline relaunch and replays it in dependency order', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const user = userEvent.setup();
    let supportsOfflinePlaces = true;
    const transport = env.adapters.transport.request;
    env.adapters.transport.request = async <T,>(
      context: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path === capturePaths.nativeCaptureCapabilities && !supportsOfflinePlaces) {
        const caps = await transport<T>(context, path, options);
        return { ...caps, placeCreationPayloadVersion: undefined } as T;
      }
      if (path !== inventoryPaths.attachments) return transport<T>(context, path, options);
      const body = options?.body as CreateAttachmentBody & {
        id: string;
        subject: { placeId: string };
      };
      const place = env.rooms.find(({ id }) => id === body.subject.placeId);
      if (!place) throw new Error('Photo replay ran before its place existed');
      const entry = (await env.adapters.outbox.list(context)).find(({ capture }) =>
        capture.files.some(({ file }) => file.id === body.fileId),
      );
      const original = entry?.capture.files[0];
      if (!original) throw new Error('Missing original photo');
      const attachment = {
        id: body.id,
        file: { id: body.fileId, sha256: original.sha256 },
      } as AttachmentView;
      place.attachments = [...place.attachments, attachment];
      return attachment as T;
    };
    const request = vi.spyOn(env.adapters.transport, 'request');
    const first = env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    env.setOnline(false);
    act(() => env.emitAppState(true));
    await screen.findByText('Offline. Changes stay on this iPhone until SheepKeep is reachable.');
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Offline garage');
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Beside the house');
    await user.click(screen.getByRole('button', { name: 'Room Kind' }));
    await user.click(await screen.findByRole('option', { name: 'Floor' }));
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    await screen.findByRole('heading', { name: 'Offline garage' });
    await user.click(screen.getByRole('button', { name: 'Add sub-location' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.type(name, 'Offline shelf');
    const form = name.closest('form');
    if (!form) throw new Error('Missing place form');
    await user.click(within(form).getByRole('button', { name: 'Add sub-location' }));
    const shelfHeading = await screen.findByRole('heading', { name: 'Offline shelf' });
    const input = shelfHeading
      .closest('section')
      ?.querySelector<HTMLInputElement>('input[aria-label="Choose reference photo"]');
    if (!input) throw new Error('Missing photo input');
    await user.upload(input, new File(['fixture photo'], 'shelf.jpg', { type: 'image/jpeg' }));
    await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Add here' }));
    const captureName = await screen.findByRole('textbox', { name: 'Description' });
    const captureForm = captureName.closest('form');
    if (!captureForm) throw new Error('Missing capture form');
    expect(within(captureForm).getByText(/ › Offline garage › Offline shelf$/)).toBeVisible();
    await user.type(captureName, 'USB cable');
    await saveAndAddAnother(user);
    await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toHaveLength(4));
    const manifest = await env.adapters.outbox.list(connection);
    const parent = manifest[0]?.capture.id;
    const shelf = manifest[1]?.capture.id;
    expect(manifest[2]?.capture.files).toHaveLength(1);
    first.unmount();
    const second = env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(await screen.findByRole('button', { name: /^Offline garage/ }));
    await screen.findByRole('heading', { name: 'Offline garage' });
    await user.click(screen.getByRole('button', { name: 'Offline shelf' }));
    expect(await screen.findByRole('heading', { name: 'Offline shelf' })).toBeVisible();
    expect(request.mock.calls.filter(([, path]) => path === capturePaths.syncOps)).toEqual([]);
    supportsOfflinePlaces = false;
    env.setOnline(true);
    act(() => env.emitAppState(true));
    await waitFor(async () =>
      expect((await env.adapters.outbox.list(connection))[0]?.failure).toBe('compatibility_hold'),
    );
    expect(request.mock.calls.filter(([, path]) => path === capturePaths.syncOps)).toEqual([]);
    expect(env.events.uploadedFiles).toEqual([]);
    supportsOfflinePlaces = true;
    await user.click(await screen.findByRole('button', { name: 'Retry sync' }));
    await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toEqual([]));
    const ops = request.mock.calls
      .filter(([, path]) => path === capturePaths.syncOps)
      .flatMap(([, , options]) => (options?.body as { ops: unknown[] } | undefined)?.ops ?? []);
    expect(ops).toMatchObject([
      {
        op: 'create_area',
        clientId: parent,
        payload: { kindKey: 'floor', description: 'Beside the house' },
      },
      {
        op: 'create_area',
        clientId: shelf,
        dependsOn: [parent],
        payload: { parentId: parent, kindKey: 'room' },
      },
      { op: 'create_thing', dependsOn: [shelf], payload: { target: { placeId: shelf } } },
    ]);
    expect(
      request.mock.calls.find(([, path]) => path === inventoryPaths.attachments)?.[2]?.body,
    ).toMatchObject({ subject: { placeId: shelf }, role: 'photo' });
    second.unmount();
  });

  it('retries reference photo replacement with the same key after an uncertain response', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const garage = env.rooms[0];
    if (!garage) throw new Error('Missing Garage');
    const file: FileView = {
      id: '55555555-5555-7555-8555-555555555555',
      mime: 'image/jpeg',
      class: 'photo',
      sha256: 'a'.repeat(64),
      bytes: 5,
      width: 50,
      height: 50,
      hasGps: false,
      derivativeState: 'ready',
      displayUrl: '/f/full',
      thumbUrl: '/f/thumb',
    };
    const old: AttachmentView = {
      id: '66666666-6666-7666-8666-666666666666',
      file,
      rowVersion: 2,
      role: 'photo',
      name: 'Shelf layout',
      subject: { placeId: garage.id },
      sort: 10,
      url: null,
      createdBy: { displayName: 'Ibrahim' },
      canManage: true,
    };
    let attachments: AttachmentView[] = [
      old,
      { ...old, id: 'log', name: 'Location log', locationPhotoTakenAt: '2026-11-24T10:00:00Z' },
    ];
    const request = env.adapters.transport.request;
    const attempts: NativeRequestOptions[] = [];
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error('Upload failed'))
      .mockResolvedValue(file);
    env.adapters.transport.uploadOriginal = upload;
    env.adapters.transport.request = async <T,>(
      connection: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> => {
      if (path === inventoryPaths.place(garage.id)) return { ...garage, attachments } as T;
      if (path === inventoryPaths.attachments && options?.method === 'POST') {
        attempts.push(options);
        const body = options.body as CreateAttachmentBody;
        if (attempts.length === 1) {
          expect(body.replacesAttachmentId).toBe(old.id);
          expect(options.ifMatch).toBe(old.rowVersion);
          throw new ApiError(0, 'offline', 'Response lost');
        }
        const updated = { ...old, id: options.idempotencyKey as string };
        attachments = [updated, ...attachments.slice(1)];
        return updated as T;
      }
      return request<T>(connection, path, options);
    };
    const user = userEvent.setup();
    const { container } = env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(await screen.findByRole('button', { name: /^Garage/ }));
    expect(await screen.findByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Shelf layout' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Replace photo' }));
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Choose reference photo"]',
    );
    if (!input) throw new Error('Missing reference photo input');
    await user.upload(input, new File(['photo'], 'shelf.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(attempts).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Shelf layout' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(attempts).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(attempts).toHaveLength(2));
    expect(attempts[1]).toEqual(attempts[0]);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Shelf layout' })).toBeInTheDocument();
    expect(
      await env.adapters.outbox.list({
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      }),
    ).toEqual([]);
  });

  it('keeps place description writes disabled against an older server', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    env.setCapabilitiesHandler(({ account, epoch }) => ({
      contractVersion: 1,
      capturePayloadVersions: [2, 3, 4, 5],
      account,
      epoch,
    }));
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Storage');
    await user.click(screen.getByRole('button', { name: 'Create place' }));
    expect(await screen.findByRole('heading', { name: 'Storage' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
  });

  it('adds photos to a bin without a new item and shares its existing label URL', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    expect(screen.queryByRole('button', { name: 'Photo library' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Photos' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Photos for Winter Box' }));
    const addPhotos = await screen.findByRole('button', { name: 'Add photos' });
    expect(
      within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('button', {
        name: 'Browse',
      }),
    ).toHaveAttribute('aria-current', 'page');
    await user.click(addPhotos);
    const savePhotos = await screen.findByRole('button', { name: 'Save photos' });
    const picker = savePhotos
      .closest('form')
      ?.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
    if (!picker) throw new Error('Expected photo picker');
    expect(screen.queryByRole('textbox', { name: 'Description' })).not.toBeInTheDocument();
    await user.upload(picker, new File(['image bytes'], 'bin.jpg', { type: 'image/jpeg' }));
    await user.click(screen.getByRole('button', { name: 'Save photos' }));
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const photo = await screen.findByRole('button', { name: 'photo.jpg' });
    expect(photo.querySelector('img')).toHaveAttribute('src', `${origin}/f/fixture-thumb.jpg`);
    await user.click(photo);
    const viewer = await screen.findByRole('dialog');
    expect(within(viewer).getByRole('img', { name: 'photo.jpg' })).toBeVisible();
    const original = within(viewer).getByRole('button', { name: 'Open original photo' });
    await user.click(original);
    expect(env.events.openedRemote[0]).toMatchObject({
      thing: env.boxId,
      file: expect.any(String),
    });
    expect(env.events.openedRemote[0]?.variant).toBeUndefined();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('button', { name: 'photo.jpg' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Photos' })).not.toBeInTheDocument();
    expect(
      await within(screen.getByRole('region', { name: 'All items' })).findByText(
        'No matching items',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'QR and NFC label' }));
    await user.click(await screen.findByRole('button', { name: /Label size/ }));
    await user.click(screen.getByRole('option', { name: '2 × 1 in' }));
    await user.click(screen.getByRole('button', { name: 'Share QR label PDF' }));
    expect(env.events.sharedLabelPdfs).toEqual([
      {
        url: `${origin}/l/7KQ4MZ`,
        identifier: 'GEN-7KQ4-8671',
        name: 'Winter Box',
        widthMm: 50.8,
        heightMm: 25.4,
      },
    ]);
  });

  it('rotates an item photo, uses it as thumbnail, and restores it from the archive', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    let photo: AttachmentView = {
      id: 'photo-controls-fixture',
      role: 'photo',
      sort: 0,
      name: 'Shelf label',
      url: null,
      subject: { thingId: env.boxId },
      rowVersion: 1,
      createdBy: { displayName: 'Ibrahim' },
      file: {
        id: 'fixture-file',
        mime: 'image/jpeg',
        class: 'photo',
        bytes: 50,
        sha256: 'a'.repeat(64),
        hasGps: false,
        width: 8,
        height: 4,
        derivativeState: 'ready',
        thumbUrl: '/f/label-thumb.jpg',
        displayUrl: '/f/label-preview.jpg',
      },
    };
    let selected = false;
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path.startsWith(inventoryPaths.thingAttachments(env.boxId))) {
        const archive = new URL(path, origin).searchParams.has('archivedPhotos');
        return {
          items: Boolean(photo.photoArchivedAt) === archive ? [photo] : [],
          next_cursor: null,
        } as T;
      }
      if (path === inventoryPaths.attachment(photo.id)) {
        expect(options?.ifMatch).toBe(photo.rowVersion);
        const patch = options?.body as UpdateAttachmentBody;
        photo = { ...photo, rowVersion: photo.rowVersion + 1 };
        if (patch.photoRotation !== undefined) photo.photoRotation = patch.photoRotation;
        if (patch.selectThumbnail) selected = true;
        if (patch.photoArchived === true) {
          photo.photoArchivedAt = '2026-11-24T20:00:00Z';
          selected = false;
        }
        if (patch.photoArchived === false) delete photo.photoArchivedAt;
        return photo as T;
      }
      if (path === inventoryPaths.thing(env.boxId) && !options?.method) {
        const thing = await request<ThingView>(conn, path);
        return {
          ...thing,
          ...(selected
            ? {
                thumbUrl: photo.file?.thumbUrl,
                thumbnailRotation: photo.photoRotation,
                thumbnailAttachmentId: photo.id,
              }
            : {}),
        } as T;
      }
      return request<T>(conn, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Photos for Winter Box' }));
    await user.click(await screen.findByRole('button', { name: 'Shelf label' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Rotate clockwise' }));
    await waitFor(() =>
      expect(dialog.getByRole('img', { name: 'Shelf label' })).toHaveStyle({ rotate: '90deg' }),
    );
    await user.click(dialog.getByRole('button', { name: 'Use as thumbnail' }));
    expect(await dialog.findByRole('button', { name: 'Current thumbnail' })).toBeDisabled();
    await user.click(dialog.getByRole('button', { name: 'Archive photo' }));
    expect(await screen.findByText('Photo archived.')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Archived (1)' }));
    await user.click(await screen.findByRole('button', { name: 'Shelf label' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore photo' }),
    );
    expect(await screen.findByText('Photo restored.')).toBeInTheDocument();
    expect(await screen.findByText('Nothing archived.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Current (1)' }));
    expect(
      (await screen.findByRole('button', { name: 'Shelf label' })).querySelector('img'),
    ).toHaveStyle({ rotate: '90deg' });
  });

  it('changes a container cover by tapping the current picture', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const photos = ['Front of box', null].map(
      (name, index): AttachmentView => ({
        id: `cover-${index}`,
        role: 'photo',
        sort: index,
        name,
        url: null,
        subject: { thingId: env.boxId },
        rowVersion: 2,
        canManage: true,
        createdBy: { displayName: 'Ibrahim' },
        file: {
          id: `file-${index}`,
          mime: 'image/jpeg',
          class: 'photo',
          bytes: 50,
          sha256: 'a'.repeat(64),
          hasGps: false,
          width: 8,
          height: 4,
          derivativeState: 'ready',
          thumbUrl: `/f/cover-${index}.jpg`,
          displayUrl: `/f/cover-${index}-display.jpg`,
        },
      }),
    );
    let cover = photos[0];
    const original = env.adapters.transport.request;
    const request = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(
        async <T,>(conn: Connection, path: string, options?: NativeRequestOptions) => {
          if (path.startsWith(inventoryPaths.thingAttachments(env.boxId))) {
            const params = new URL(path, origin).searchParams;
            if (params.has('archivedPhotos')) return { items: [], next_cursor: null } as T;
            if (!params.has('role')) return { items: photos, next_cursor: null } as T;
            return (
              params.has('cursor')
                ? { items: photos.slice(1), next_cursor: null }
                : { items: photos.slice(0, 1), next_cursor: 'cover-page-2' }
            ) as T;
          }
          if (path === inventoryPaths.thing(env.boxId))
            return {
              ...(await original<ThingView>(conn, path, options)),
              thumbnailAttachmentId: cover?.id,
              thumbUrl: cover?.file?.thumbUrl,
            } as T;
          if (path === inventoryPaths.attachment('cover-1') && options?.method === 'PATCH') {
            cover = photos[1];
            return cover as T;
          }
          return original<T>(conn, path, options);
        },
      );
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Photos for Winter Box' }));
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('button', { name: 'Photo 2' })).toBeVisible();
    expect(screen.queryByText('Photograph')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Front of box' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Current thumbnail' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Next photo' }));
    expect(within(dialog).getByRole('img', { name: 'Photo 2' })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Use as thumbnail' }));
    expect(request).toHaveBeenCalledWith(expect.anything(), inventoryPaths.attachment('cover-1'), {
      method: 'PATCH',
      ifMatch: 2,
      body: { selectThumbnail: true },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Winter Box' }).closest('header')?.querySelector('img'),
      ).toHaveAttribute('src', `${origin}/f/cover-1.jpg`),
    );
  });

  it('queues multiple location photos offline and shows them separately after sync', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Photos for Winter Box' }));
    await user.click(screen.getByRole('button', { name: /^Location photos/ }));
    await user.click(await screen.findByRole('button', { name: 'Add location photo' }));
    expect(screen.queryByLabelText('Description')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach PDF' })).not.toBeInTheDocument();
    env.setOnline(false);
    const picker = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
    if (!picker) throw new Error('Expected photo picker');
    await user.upload(picker, [
      new File(['location image'], 'shelf.jpg', { type: 'image/jpeg' }),
      new File(['other location image'], 'cabinet.jpg', { type: 'image/jpeg' }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Save photos' }));
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(env.events.uploadedFiles).toHaveLength(0);

    env.setOnline(true);
    act(() => env.emitAppState(true));
    expect(await screen.findByText('Synced: 2')).toBeInTheDocument();
    expect(env.events.uploadedFiles).toHaveLength(2);
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.syncOps,
      expect.objectContaining({
        body: expect.objectContaining({
          ops: [
            expect.objectContaining({
              payloadVersion: 5,
              payload: expect.objectContaining({ attachToThingId: env.boxId, locationPhoto: true }),
            }),
          ],
        }),
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Location photos (2)' }));
    const photos = await screen.findAllByRole('button', { name: 'photo.jpg' });
    expect(photos).toHaveLength(2);
    await user.click(photos[0] as HTMLElement);
    expect(
      await within(screen.getByRole('dialog')).findByRole('img', { name: 'photo.jpg' }),
    ).toBeVisible();
    expect(screen.queryByText('Photograph')).not.toBeInTheDocument();
  });

  it('hides Personal from Places and deletes only an owned location after typed confirmation', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection, cabinLocation: true });
    const home = env.rooms[0];
    if (!home) throw new Error('Missing Garage');
    const personalId = '77777777-7777-7777-8777-777777777777';
    let hidePersonal = false;
    let homeDeleted = false;
    const deleteHome = vi.fn();
    const updateVisibility = vi.fn();
    const request = env.adapters.transport.request;
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path === paths.me) {
        if (options?.method === 'PATCH') {
          updateVisibility(options.body);
          hidePersonal = (options.body as { hidePersonal: boolean }).hidePersonal;
        }
        return { personalLocationId: personalId, profile: { hidePersonal } } as T;
      }
      if (path === paths.location(home.locationId) && options?.method === 'DELETE') {
        deleteHome(options);
        homeDeleted = true;
        return { id: home.locationId, purgeAfter: '2026-12-25T12:00:00Z' } as T;
      }
      if (path.startsWith(capturePaths.syncSnapshot)) {
        const page = await request<SnapshotPage>(conn, path, options);
        const first = page.locations[0];
        if (!first) throw new Error('Missing Home location');
        return {
          ...page,
          locations: [
            ...page.locations.flatMap((location) =>
              location.id !== home.locationId
                ? [{ ...location, kind: 'vacation_home' }]
                : homeDeleted
                  ? []
                  : [{ ...location, kind: 'home' }],
            ),
            { ...first, id: personalId, kind: 'personal', name: 'Personal' },
          ],
        } as T;
      }
      return request<T>(conn, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await openSettings(user);
    await user.click(await screen.findByRole('button', { name: 'Locations' }));
    const toggle = await screen.findByRole('switch', { name: 'Hide Personal' });
    expect(screen.queryByRole('button', { name: /^Delete (Personal|Cabin)/ })).toBeNull();
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    expect(updateVisibility).toHaveBeenCalledExactlyOnceWith({ hidePersonal: true });
    await waitFor(() => expect(toggle).toBeChecked());
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Home' }));
    await user.click(await screen.findByRole('button', { name: /Places$/ }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Personal' })).toBeNull();

    await openSettings(user);
    await user.click(await screen.findByRole('button', { name: 'Locations' }));
    const openDelete = await screen.findByRole('button', { name: 'Delete Home…' });
    await waitFor(() => expect(openDelete).toBeEnabled());
    await user.click(openDelete);
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Home?' }));
    const submit = dialog.getByRole('button', { name: 'Delete Home' });
    expect(submit).toBeDisabled();
    const typed = dialog.getByRole('textbox', { name: 'Type Home to confirm' });
    await user.type(typed, 'Cabin');
    expect(submit).toBeDisabled();
    expect(deleteHome).not.toHaveBeenCalled();
    await user.clear(typed);
    await user.type(typed, 'Home');
    await user.click(submit);
    await waitFor(() => expect(deleteHome).toHaveBeenCalledExactlyOnceWith({ method: 'DELETE' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete Home…' })).toBeNull());

    env.revokeCabinLocation();
    act(() => env.emitAppState(true));
    expect(await screen.findByText(/showing because it's your only location/)).toBeVisible();
  });

  it.each(['owner', 'admin', 'viewer'] as const)(
    'manages household members using the live %s role',
    async (role) => {
      const origin = 'https://kept.example.com';
      const connection = {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      const locationId = env.rooms[0]?.locationId;
      if (!locationId) throw new Error('Missing Home location');
      const home = paths.location(locationId);
      const members = paths.locationMembers(locationId);
      const invites = paths.locationInvites(locationId);
      const membershipExpiresAt = role === 'admin' ? '2099-01-01T12:00:00.000Z' : null;
      const writes = vi.fn();
      let pending: PendingInvite[] = [];
      const alex: Member = {
        membershipId: 'membership-alex',
        userId: 'alex',
        displayName: 'Alex',
        email: null,
        username: null,
        role: 'member',
        expiresAt: null,
        managed: false,
        managedByName: null,
        lastActiveAt: null,
        twoFactorEnabled: false,
        isYou: false,
        rowVersion: 3,
      };
      let viewerMoney = false;
      let removed = false;
      const request = env.adapters.transport.request;
      env.adapters.transport.request = async <T,>(
        conn: Connection,
        path: string,
        options?: NativeRequestOptions,
      ) => {
        if (path.startsWith(capturePaths.syncSnapshot)) {
          const page = await request<SnapshotPage>(conn, path, options);
          return {
            ...page,
            locations: page.locations.map((location) => ({ ...location, kind: 'home' })),
          } as T;
        }
        if (path === home) {
          if (options?.method === 'PATCH') {
            writes(path, options);
            viewerMoney = (options.body as { moneyVisibleToViewers: boolean })
              .moneyVisibleToViewers;
          }
          return {
            id: locationId,
            name: 'Home',
            kind: 'home',
            timezone: 'America/New_York',
            role,
            membershipExpiresAt,
            moneyVisibleToViewers: viewerMoney,
            rowVersion: 2,
          } as T;
        }
        if (path === members) {
          return {
            members: [
              ...(removed ? [] : [alex]),
              { ...alex, membershipId: 'membership-sam', displayName: 'Sam', role: 'admin' },
            ],
            invites: pending,
            nextCursor: null,
          } as T;
        }
        if (path === invites) {
          writes(path, options);
          const invite = {
            id: 'pending-invite',
            role: 'member',
            expiresAt: '2090-01-08T12:00:00.000Z',
            membershipExpiresAt,
            email: null,
            createdByName: 'Ibrahim',
            createdAt: '2090-01-01T12:00:00.000Z',
          } satisfies PendingInvite;
          pending = [invite];
          return { ...invite, url: `${origin}/invite#fixture-token` } as T;
        }
        if (path === paths.locationInvite(locationId, 'pending-invite')) {
          writes(path, options);
          pending = [];
          return undefined as T;
        }
        if (path === paths.locationMember(locationId, alex.membershipId)) {
          writes(path, options);
          if (options?.method === 'DELETE') {
            removed = true;
            return undefined as T;
          }
          alex.role = 'viewer';
          return alex as T;
        }
        return request<T>(conn, path, options);
      };

      const user = userEvent.setup();
      env.renderApp();
      await openSettings(user);
      await user.click(await screen.findByRole('button', { name: 'Locations' }));
      await user.click(await screen.findByRole('button', { name: 'Members of Home' }));
      const roster = within(await screen.findByRole('list', { name: 'Location members' }));
      expect(roster.getByText('Alex')).toBeVisible();
      if (role === 'viewer') {
        expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
        expect(roster.queryByRole('button', { name: 'Edit access for Alex' })).toBeNull();
        expect(screen.queryByRole('switch', { name: /purchase and value/ })).toBeNull();
        expect(writes).not.toHaveBeenCalled();
        return;
      }

      expect(!!roster.queryByRole('button', { name: 'Edit access for Sam' })).toBe(
        role === 'owner',
      );
      await user.click(screen.getByRole('button', { name: 'Invite' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Invite to Home' }));
      expect(dialog.getByRole('radio', { name: 'Member' })).toBeChecked();
      expect(!!dialog.queryByRole('radio', { name: 'Admin' })).toBe(role === 'owner');
      if (role === 'admin') {
        expect(dialog.getByRole('switch', { name: 'Set an access end date' })).toBeDisabled();
      }
      await user.click(dialog.getByRole('button', { name: 'Create invite link' }));
      expect(await dialog.findByRole('button', { name: 'Copy invite link' })).toBeVisible();
      expect(writes).toHaveBeenCalledWith(invites, {
        method: 'POST',
        body: { role: 'member', membershipExpiresAt },
        idempotencyKey: expect.any(String),
      });
      await user.click(dialog.getByRole('button', { name: 'Done' }));
      await user.click(await screen.findByRole('button', { name: 'Revoke' }));
      const confirm = within(
        await screen.findByRole('alertdialog', { name: 'Revoke this invite?' }),
      );
      await user.click(confirm.getByRole('button', { name: 'Revoke' }));
      await waitFor(() => expect(screen.queryByText('Pending invites')).toBeNull());
      expect(writes).toHaveBeenCalledWith(paths.locationInvite(locationId, 'pending-invite'), {
        method: 'DELETE',
      });

      if (role === 'owner') {
        await user.click(roster.getByRole('button', { name: 'Edit access for Alex' }));
        const edit = within(await screen.findByRole('dialog', { name: 'Edit access for Alex' }));
        await user.click(edit.getByRole('radio', { name: 'Viewer' }));
        await user.click(edit.getByRole('button', { name: 'Save access' }));
        await waitFor(() => expect(roster.getByText('Viewer')).toBeVisible());
        expect(writes).toHaveBeenCalledWith(paths.locationMember(locationId, alex.membershipId), {
          method: 'PATCH',
          ifMatch: 3,
          body: { role: 'viewer' },
        });
        const settings = screen.getByRole('switch', { name: /purchase and value/ });
        await user.click(settings);
        await waitFor(() => expect(settings).toBeChecked());
        expect(writes).toHaveBeenCalledWith(home, {
          method: 'PATCH',
          ifMatch: 2,
          body: { moneyVisibleToViewers: true },
        });
        const editAccess = roster.getByRole('button', { name: 'Edit access for Alex' });
        await waitFor(() => expect(editAccess).toBeEnabled());
        await user.click(editAccess);
        await user.click(await screen.findByRole('button', { name: 'Remove member' }));
        const removal = within(await screen.findByRole('alertdialog', { name: /Remove.*Alex/ }));
        await user.click(removal.getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(roster.queryByText('Alex')).toBeNull());
        expect(writes).toHaveBeenCalledWith(paths.locationMember(locationId, alex.membershipId), {
          method: 'DELETE',
        });
      }
    },
  );

  it('moves an item to Trash directly from its record after confirmation', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const itemId = env.spareBoxId;
    env.serverThings.set(itemId, {
      ...env.serverThings.get(itemId),
      name: 'USB cable',
      isContainer: false,
    });
    const request = env.adapters.transport.request;
    const trash = vi.fn();
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async <T,>(conn: Connection, path: string, options?: NativeRequestOptions): Promise<T> => {
        if (path !== inventoryPaths.thingTrash(itemId)) return request<T>(conn, path, options);
        trash(options);
        env.serverThings.delete(itemId);
        return { trashed: [itemId], moved: [], trashBatchId: 'fixture-batch' } as T;
      },
    );
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Items$/ }));
    await user.click(await screen.findByRole('button', { name: /USB cable/ }));
    const moveToTrash = await screen.findByRole('button', { name: 'Move to Trash' });
    await user.click(moveToTrash);
    const dialog = await screen.findByRole('alertdialog', { name: /Move USB cable to Trash\?/ });
    expect(dialog).toHaveTextContent('You can restore it from Trash for 30 days.');
    expect(trash).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(trash).not.toHaveBeenCalled();

    await user.click(moveToTrash);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Move to Trash' }),
    );
    await waitFor(() =>
      expect(trash).toHaveBeenCalledExactlyOnceWith({ method: 'POST', body: {} }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'USB cable' })).not.toBeInTheDocument(),
    );
  });

  it('fills the edit form from the AI reading of photos, and keeps a photo taken for it', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const label: AttachmentView = {
      id: 'nameplate-photo',
      role: 'photo',
      sort: 0,
      name: 'Nameplate',
      url: null,
      subject: { thingId: env.boxId },
      rowVersion: 1,
      createdBy: { displayName: 'Ibrahim' },
      file: null,
    } as unknown as AttachmentView;
    const photoDetails = vi.fn(async () => ({
      model: { value: 'DCF887', confidence: 0.95 },
      serial: { value: 'SN-77', confidence: 0.4 },
      specs: { value: '20 V, brushless, 1/4 in hex chuck', confidence: 0.6 },
    }));
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'unsupported' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({ name: '' })),
      photoDetails,
    };
    const patches: unknown[] = [];
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path.startsWith(inventoryPaths.thingAttachments(env.boxId))) {
        const archive = new URL(path, origin).searchParams.has('archivedPhotos');
        return { items: archive ? [] : [label], next_cursor: null } as T;
      }
      if (path === inventoryPaths.thing(env.boxId) && options?.method === 'PATCH')
        patches.push(options.body);
      return request<T>(conn, path, options);
    };
    const save = vi.spyOn(env.adapters.outbox, 'save');
    const user = userEvent.setup();
    const { container } = env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('heading', { name: 'Fill in from photos' })).toBeInTheDocument();
    // The thing's own photo is chosen to be read; it can be left out.
    const nameplate = await screen.findByRole('button', { name: 'Nameplate' });
    expect(nameplate).toHaveAttribute('aria-pressed', 'true');

    // A photo taken now is kept with the item and read with the chosen one.
    const picker = container.querySelector<HTMLInputElement>('input[capture="environment"]');
    if (!picker) throw new Error('Expected a rear-camera input on the edit form');
    const taken = new File(['photo'], 'nameplate.jpg', { type: 'image/jpeg' });
    await user.upload(picker, taken);
    expect(await screen.findByRole('button', { name: /Fill in 2 fields/ })).toBeEnabled();
    expect(photoDetails).toHaveBeenCalledWith(
      expect.anything(),
      env.boxId,
      { attachmentIds: ['nameplate-photo'], photo: taken },
      expect.any(AbortSignal),
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(JSON.parse(save.mock.calls[0]?.[1].payload ?? '{}')).toMatchObject({
      attachToThingId: env.boxId,
      skipServerSuggestions: true,
    });

    // An unsure serial is shown but not ticked; the model and the specs are.
    const suggestions = within(screen.getByRole('list', { name: 'Suggestions' }));
    expect(
      suggestions.getByRole('button', { name: /Serial number.*SN-77.*Not sure/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(suggestions.getByRole('button', { name: /Model.*DCF887/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: /Fill in 2 fields/ }));
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('DCF887');
    expect(screen.getByRole('textbox', { name: 'Serial number' })).toHaveValue('');
    expect(screen.getByText('Filled in. Check the fields, then save.')).toBeInTheDocument();

    // Nothing is saved until the person saves the form.
    expect(patches).toEqual([]);
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({
      model: 'DCF887',
      notes: expect.stringContaining('Specs: 20 V, brushless, 1/4 in hex chuck'),
    });
    expect(patches[0]).not.toHaveProperty('serial');
  });

  it('reads the photos with the ChatGPT plan by default, on Terra, from signed links to the photos', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const label = {
      id: 'nameplate-photo',
      role: 'photo',
      sort: 0,
      name: 'Nameplate',
      url: null,
      subject: { thingId: env.boxId },
      rowVersion: 1,
      createdBy: { displayName: 'Ibrahim' },
      file: {
        id: 'nameplate-file',
        mime: 'image/jpeg',
        class: 'photo',
        bytes: 50,
        sha256: 'b'.repeat(64),
        hasGps: false,
        width: 8,
        height: 4,
        derivativeState: 'ready',
        thumbUrl: '/f/nameplate-thumb.jpg',
        displayUrl: '/f/nameplate-display.jpg',
      },
    } as unknown as AttachmentView;
    const chatGPTDetails = vi.fn(async () =>
      JSON.stringify({
        model: { value: 'DCF887', confidence: 0.95 },
        type_hint: { value: 'Tools', confidence: 0.4 },
      }),
    );
    const photoDetails = vi.fn();
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'unsupported' as const, chatGPT: 'ibrahim@kept.test' })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => [
        { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
        { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
      ]),
      suggest: vi.fn(async () => ({ name: '' })),
      chatGPTDetails,
      photoDetails,
    };
    const signed: unknown[] = [];
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path.startsWith(inventoryPaths.thingAttachments(env.boxId))) {
        const archive = new URL(path, origin).searchParams.has('archivedPhotos');
        return { items: archive ? [] : [label], next_cursor: null } as T;
      }
      if (path.startsWith(inventoryPaths.fileUrl('nameplate-file'))) {
        signed.push({ path, body: options?.body });
        // As local storage answers: a path on this server, not a full address.
        return { url: '/f/signed-display.jpg', expiresAt: '2026-11-26T02:00:00Z' } as T;
      }
      return request<T>(conn, path, options);
    };
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    // The ChatGPT plan is the default, with Terra chosen from the plan's models.
    expect(await screen.findByRole('button', { name: /AI provider/ })).toHaveTextContent(
      'ChatGPT plan',
    );
    expect(
      await screen.findByRole('button', { name: /GPT-6\.1 Terra.*Model|Model.*GPT-6\.1 Terra/ }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Read selected photos' }));
    expect(await screen.findByRole('button', { name: /Fill in 1 field/ })).toBeEnabled();
    expect(signed).toEqual([
      {
        path: `${inventoryPaths.fileUrl('nameplate-file')}?thingId=${env.boxId}`,
        body: { variant: 'display' },
      },
    ]);
    expect(chatGPTDetails).toHaveBeenCalledWith(
      expect.anything(),
      'gpt-6.1-terra',
      { urls: [`${origin}/f/signed-display.jpg`], photo: undefined },
      expect.any(AbortSignal),
    );
    expect(photoDetails).not.toHaveBeenCalled();
    expect(
      await env.adapters.outbox.getValue(
        { id: `${origin}|ibrahim|epoch-1` } as Connection,
        'chatGPTDetailsModel',
      ),
    ).toBe('gpt-6.1-terra');
    await user.click(screen.getByRole('button', { name: /Fill in 1 field/ }));
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('DCF887');

    // The iPhone's refusals say what went wrong, not "Something went wrong".
    chatGPTDetails.mockRejectedValueOnce({ code: 'image' });
    await user.click(screen.getByRole('button', { name: 'Read selected photos' }));
    expect(await screen.findByText('Choose a readable photo.')).toBeInTheDocument();
    chatGPTDetails.mockRejectedValueOnce({ code: 'suggestion' });
    await user.click(screen.getByRole('button', { name: 'Read selected photos' }));
    expect(
      await screen.findByText(
        'ChatGPT could not read these photos. Try again, or choose fewer photos.',
      ),
    ).toBeInTheDocument();
  });

  it('records when an item was bought: a new purchase, or its purchase’s new date', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const calls: { path: string; method?: string; ifMatch?: unknown; body?: unknown }[] = [];
    let purchase: unknown = null;
    const receipt = {
      id: 'receipt-1',
      locationId: 'loc',
      vendor: null,
      purchasedOn: '2025-03-02',
      currency: null,
      notes: null,
      needsReview: 0,
      rowVersion: 7,
      lines: [
        {
          id: 'line-mine',
          description: 'Winter Box',
          quantity: 1,
          thing: { id: env.boxId, name: 'Winter Box' },
        },
        { id: 'line-other', description: 'Tape', quantity: 1, thing: null },
      ],
    };
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (path.startsWith(inventoryPaths.purchases)) {
        calls.push({
          path,
          method: options?.method,
          ifMatch: options?.ifMatch,
          body: options?.body,
        });
        return receipt as T;
      }
      const answer = await request<T>(conn, path, options);
      if (path === inventoryPaths.thing(env.boxId) && !options?.method && purchase)
        return { ...(answer as object), purchase } as T;
      return answer;
    };
    const setDate = async (user: ReturnType<typeof userEvent.setup>, date: string) => {
      const [year, month, day] = date.split('-');
      const group = screen.getByRole('group', { name: 'Bought on' });
      await user.click(within(group).getByRole('spinbutton', { name: /month/i }));
      await user.keyboard(`${month}${day}${year}`);
    };
    const user = userEvent.setup();
    const view = env.renderApp();

    // No purchase yet: a date makes a one-line purchase for the item.
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await setDate(user, '2025-11-21');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      path: inventoryPaths.purchases,
      method: 'POST',
      body: {
        purchasedOn: '2025-11-21',
        lines: [{ description: 'Winter Box', quantity: 1, thingId: env.boxId }],
      },
    });
    view.unmount();

    // A purchase: its date changes (If-Match its version), and the other things on it are named.
    purchase = {
      purchaseId: 'receipt-1',
      lineId: 'line-mine',
      purchasedOn: '2025-03-02',
      vendor: null,
      lineDescription: 'Winter Box',
      quantity: 1,
      receipts: [],
    };
    calls.length = 0;
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(
      await screen.findByText(
        'This receipt has 1 other thing on it: the date and shop change for it too.',
      ),
    ).toBeInTheDocument();
    await setDate(user, '2025-03-09');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.at(-1)).toEqual({
      path: inventoryPaths.purchase('receipt-1'),
      method: 'PATCH',
      ifMatch: 7,
      body: { purchasedOn: '2025-03-09' },
    });
  });

  it.each([false, true])(
    'reports a missing item offline (reference image: %s)',
    async (withImage) => {
      const origin = 'https://kept.example.com';
      const connection = {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      const request = vi.spyOn(env.adapters.transport, 'request');
      const upload = vi.spyOn(env.adapters.transport, 'uploadOriginal');
      const user = userEvent.setup();
      const view = env.renderApp();

      await user.click(await screen.findByRole('button', { name: 'Missing items' }));
      await user.click(await screen.findByRole('button', { name: 'Report missing item' }));
      await screen.findByRole('heading', { name: 'Report missing item' });
      const name = screen.getByRole('textbox', { name: /Item name or short description/ });
      const save = screen.getByRole('button', { name: 'Save missing item' });
      expect(name).toBeRequired();
      await user.type(name, '   ');
      expect(save).toBeDisabled();
      await user.type(name, 'Blue socket wrench');
      expect(save).toBeEnabled();
      const note = 'Worn logo on the handle. Last seen near the toolbox.';
      await user.type(screen.getByRole('textbox', { name: 'Details (optional)' }), note);
      if (withImage) {
        const picker = view.container.querySelector<HTMLInputElement>(
          'input[type="file"][multiple]',
        );
        if (!picker) throw new Error('Missing reference image picker');
        await user.upload(picker, new File(['drawing'], 'manual.png', { type: 'image/png' }));
        await screen.findByRole('button', { name: 'Remove photo 1' });
      }

      env.setOnline(false);
      act(() => env.emitAppState(true));
      await screen.findByText('Offline. Changes stay on this iPhone until SheepKeep is reachable.');
      await user.click(save);
      await screen.findByRole('heading', { name: 'Missing items' });
      const queue = await screen.findByRole('region', { name: 'Pending captures' });
      expect(within(queue).getByText('Blue socket wrench')).toBeVisible();
      const [queued] = await env.adapters.outbox.list(connection);
      expect(queued?.capture.files.map(({ file }) => file.name)).toEqual(
        withImage ? ['manual.png'] : [],
      );
      expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);

      if (withImage) {
        env.setCapabilitiesHandler((context) => ({
          contractVersion: 1,
          account: context.account,
          epoch: context.epoch,
          capturePayloadVersions: [2, 3, 4, 5, 7],
        }));
      }
      env.setOnline(true);
      act(() => env.emitAppState(true));
      if (withImage) {
        await screen.findByText(
          /This SheepKeep server is older and cannot accept this capture yet/,
        );
        expect(upload).not.toHaveBeenCalled();
        expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);
        env.setCapabilitiesHandler(null);
        await user.click(screen.getByRole('button', { name: 'Retry sync' }));
      }
      await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toEqual([]));
      const replay = request.mock.calls.find(([, path]) => path === capturePaths.syncOps)?.[2];
      expect(replay?.body).toMatchObject({
        ops: [
          {
            payloadVersion: NATIVE_MISSING_ITEM_PAYLOAD_VERSION,
            payload: {
              captureIntent: 'report_missing',
              name: 'Blue socket wrench',
              note,
              target: { unplaced: true },
              skipServerSuggestions: true,
              files: withImage ? [{ role: 'photo' }] : [],
            },
          },
        ],
      });
      await user.click(await screen.findByRole('button', { name: /^Blue socket wrench/ }));
      expect(await screen.findByText(note)).toBeVisible();
      expect(await screen.findByRole('button', { name: 'Mark found here' })).toBeVisible();
    },
  );

  it('marks an item missing and finds it from Home, then marks it found', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Mark missing' }));
    expect(await screen.findByRole('button', { name: 'Mark found here' })).toBeInTheDocument();
    expect(screen.getByText(/Last known location/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Home' }));
    await user.click(await screen.findByRole('button', { name: 'Missing items' }));
    expect(await screen.findByRole('heading', { name: 'Missing items' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /^Winter Box/ }));
    await user.click(await screen.findByRole('button', { name: 'Mark found here' }));
    expect(await screen.findByRole('button', { name: 'Mark missing' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Winter Box/ })).not.toBeInTheDocument(),
    );
  });

  it('shows cached missing items from Home while offline', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const item = env.serverThings.get(env.boxId);
    if (!item) throw new Error('Missing fixture');
    item.locationUncertain = true;
    const user = userEvent.setup();
    env.renderApp();
    await screen.findByRole('button', { name: 'Missing items' });
    env.setOnline(false);
    await user.click(screen.getByRole('button', { name: 'Missing items' }));
    expect(await screen.findByText('Showing cached inventory')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Winter Box/ })).toBeInTheDocument();
  });

  it('edits a bin in place and shows the last known location and photo history', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Holiday bin');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(await screen.findByRole('heading', { name: 'Holiday bin' })).toBeInTheDocument();
    expect(screen.getByText('Top shelf')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('button', { name: 'Not here' }));
    expect(await screen.findByText(/Last known location/)).toHaveTextContent('Home › Garage');
    await user.click(screen.getByRole('button', { name: 'View history' }));
    expect(
      await screen.findByText('Photo added. No inventory or location changes recorded.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Record for .*Spare Box.* moved to Trash/)).toBeInTheDocument();
    const photoEvent = screen
      .getByText('Photo added. No inventory or location changes recorded.')
      .closest('li');
    expect(photoEvent?.querySelector('time')?.dateTime).toBe('2026-11-22T20:00:00Z');
    expect(photoEvent?.querySelectorAll('time')[1]?.dateTime).toBe('2026-11-22T19:30:00Z');
    expect(photoEvent).toHaveTextContent('Recorded at');
    expect(photoEvent).toHaveTextContent('Saved on device');
    const group = screen.getByText('Recorded 2 entries from photo review');
    await user.click(group);
    expect(screen.getByText(/Recorded .*Cordless drill.* in .*Holiday bin/)).toBeVisible();
    expect(screen.getByText(/Recorded .*Extension cords.* in .*Holiday bin/)).toBeVisible();
    expect(screen.queryByText('Observed at')).not.toBeInTheDocument();
  });

  it('explains sign-in failures and keeps the server address for retry', async () => {
    const env = createFakeEnvironment();
    const connect = vi
      .spyOn(env.adapters.credentials, 'connect')
      .mockRejectedValueOnce({ code: 'sign_in_cancelled' })
      .mockRejectedValueOnce({ code: 'apple_authorization_failed' })
      .mockRejectedValueOnce({ code: 'network' })
      .mockRejectedValueOnce({ code: 'apple_sign_in_unsupported' });
    const user = userEvent.setup();
    env.renderApp();

    const address = 'https://kept.example.com';
    const serverField = await screen.findByLabelText('SheepKeep server address');
    await user.type(serverField, address);
    const signIn = screen.getByRole('button', { name: 'Sign in with Apple' });
    await user.click(signIn);
    expect(await screen.findByRole('status')).toHaveTextContent('Sign-in cancelled.');
    expect(serverField).toHaveValue(address);
    expect(signIn).toBeEnabled();

    await user.click(signIn);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Could not sign in with Apple. Check your Apple Account in Settings and try again.',
    );
    expect(serverField).toHaveValue(address);
    expect(signIn).toBeEnabled();

    await user.click(signIn);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Could not connect to SheepKeep. Check the server address and try again.',
    );

    await user.click(signIn);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Update this SheepKeep server to sign in with Apple.',
    );
    expect(serverField).toHaveValue(address);

    await user.click(signIn);
    expect(await screen.findByRole('button', { name: /Containers$/ })).toBeInTheDocument();
    expect(connect).toHaveBeenCalledTimes(5);
    expect(connect).toHaveBeenLastCalledWith(address);
  });

  it.each([true, false])(
    'checks whether the session is valid (%s) when NFC registration returns 401 after sign-in',
    async (sessionValid) => {
      const origin = 'https://kept.example.com';
      const connection = {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment();
      const locationId = env.rooms[0]?.locationId;
      if (!locationId) throw new Error('Missing Home location');
      const id = await saveOnPhone(
        connection,
        { locationId, name: 'Drill', claimCode: 'NFC234', claimNfcVerified: true },
        [],
        env.adapters,
      );
      const request = env.adapters.transport.request;
      let supportsTagRegistration = false;
      env.adapters.transport.request = async <T,>(
        conn: Connection,
        path: string,
        options?: NativeRequestOptions,
      ): Promise<T> => {
        if (path !== capturePaths.labelTags) return request<T>(conn, path, options);
        if (supportsTagRegistration) return { configured: true } as T;
        if (!sessionValid) {
          env.setMeHandler(() => {
            throw new ApiError(401, 'unauthenticated', 'Session expired');
          });
        }
        throw new ApiError(401, 'unauthenticated', 'Sign in required');
      };
      const user = userEvent.setup();
      env.renderApp();
      await user.type(await screen.findByLabelText('SheepKeep server address'), origin);
      await user.click(screen.getByRole('button', { name: 'Sign in with Apple' }));

      if (!sessionValid) {
        expect(await screen.findByText(/Your session ended/)).toBeVisible();
        expect(env.events.disconnected).toBe(1);
        expect(await env.adapters.outbox.list(connection)).toMatchObject([{ capture: { id } }]);
        return;
      }

      await waitFor(async () => {
        expect(await env.adapters.outbox.list(connection)).toMatchObject([
          { capture: { id }, failure: 'compatibility_hold' },
        ]);
      });
      expect(env.events.disconnected).toBe(0);
      expect(await screen.findByRole('button', { name: /Containers$/ })).toBeVisible();

      supportsTagRegistration = true;
      await user.click(await screen.findByRole('button', { name: 'Retry sync' }));
      await waitFor(async () => expect(await env.adapters.outbox.list(connection)).toEqual([]));
      expect(env.completionsFor(connection.id)).toEqual({ [id]: 'synced' });
    },
  );

  it('offers conflict review for a previously refused photo edit and applies the approved retry', async () => {
    const connection: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const target = env.serverThings.get(env.boxId);
    if (!target) throw new Error('Missing fixture record');
    target.rowVersion = 2;
    target.notes = 'Online notes';
    const id = newId();
    env.seedPending(
      {
        capture: {
          id,
          context: connection.id,
          takenAt: new Date().toISOString(),
          files: [],
          payload: JSON.stringify({
            name: 'Pending review',
            locationId: target.locationId,
            batchId: id,
            captureIntent: 'record',
            skipServerSuggestions: true,
            review: {
              accepted: true,
              entries: [
                {
                  id: newId(),
                  tagRequestId: newId(),
                  name: 'Reviewed box',
                  quantity: '',
                  include: true,
                  tags: [],
                  categories: [],
                  existing: {
                    id: env.boxId,
                    update: {
                      key: newId(),
                      rowVersion: 1,
                      name: 'Reviewed box',
                      note: 'Pending notes',
                    },
                  },
                },
              ],
            },
          }),
        },
        failure: 'precondition_failed',
      },
      connection.id,
    );
    const transport = env.adapters.transport.request.bind(env.adapters.transport);
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(async (conn, path, options) => {
      if (
        path === inventoryPaths.thing(env.boxId) &&
        options?.method === 'PATCH' &&
        options.ifMatch === 1
      )
        throw new ApiError(412, 'precondition_failed', 'Stale');
      return transport(conn, path, options);
    });
    const user = userEvent.setup();
    env.renderApp();
    const pending = within(await screen.findByRole('region', { name: 'Pending captures' }));
    await user.click(pending.getByRole('button', { name: /^Retry$/ }));
    await user.click(await pending.findByRole('button', { name: 'Review sync conflict' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Review sync conflict' }));
    expect(dialog.getByText('Online notes')).toBeVisible();
    expect(dialog.getByText('Pending notes')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Apply pending changes' }));
    await waitFor(() => expect(env.completionsFor(connection.id)).toEqual({ [id]: 'synced' }));
    expect(target).toMatchObject({ name: 'Reviewed box', notes: 'Pending notes', rowVersion: 3 });
  });

  it('previews ordinary pending originals from the outbox after relaunch', async () => {
    const connection: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const captureId = '66666666-6666-7666-8666-666666666666';
    const photoId = '55555555-5555-7555-8555-555555555555';
    const pdfId = '77777777-7777-7777-8777-777777777777';
    env.seedPending(
      {
        capture: {
          id: captureId,
          context: connection.id,
          payload: JSON.stringify({ boxId: env.boxId, name: 'Saved ornaments' }),
          takenAt: '2026-11-22T20:00:00Z',
          files: [
            {
              file: { id: photoId, name: 'saved.jpg', mime: 'image/jpeg', role: 'photo', bytes: 9 },
              sha256: 'f'.repeat(64),
            },
            {
              file: {
                id: pdfId,
                name: 'saved.pdf',
                mime: 'application/pdf',
                role: 'document',
                bytes: 8,
              },
              sha256: 'e'.repeat(64),
            },
          ],
        },
      },
      connection.id,
    );
    env.setOnline(false);
    const initial = env.renderApp();
    await screen.findByRole('region', { name: 'Pending captures' });
    initial.unmount();
    env.renderApp();

    const user = userEvent.setup();
    const outbox = within(await screen.findByRole('region', { name: 'Pending captures' }));
    const photo = outbox.getByRole('button', { name: /Preview.*saved\.jpg/ });
    const pdf = outbox.getByRole('button', { name: /Preview.*saved\.pdf/ });
    await waitFor(() => expect(photo).toBeEnabled());
    const preview = vi
      .spyOn(env.adapters.media, 'openPending')
      .mockRejectedValueOnce(new Error('Missing original'));
    await user.click(photo);
    expect(await screen.findByText('Could not open this pending original.')).toBeInTheDocument();
    expect(outbox.getByText('Saved ornaments')).toBeInTheDocument();
    expect(preview).toHaveBeenNthCalledWith(1, connection, { id: captureId, file: photoId });

    await user.click(pdf);
    expect(preview).toHaveBeenNthCalledWith(2, connection, { id: captureId, file: pdfId });
    expect(env.events.openedHeld).toHaveLength(0);

    const sync = Promise.withResolvers<void>();
    env.setOnline(true);
    const waitForServer = vi.fn(async () => {
      await sync.promise;
      throw new ApiError(0, 'offline', 'Offline');
    });
    env.setMeHandler(waitForServer);
    const retry = outbox.getByRole('button', { name: 'Retry' });
    const discard = outbox.getByRole('button', { name: 'Discard' });
    await user.click(outbox.getByRole('button', { name: 'Retry sync' }));
    await waitFor(() => expect(waitForServer).toHaveBeenCalledTimes(1));
    expect(retry).toBeDisabled();
    expect(discard).toBeDisabled();
    await user.click(photo);
    expect(preview).toHaveBeenNthCalledWith(3, connection, { id: captureId, file: photoId });
    await act(async () => sync.resolve());
    await waitFor(() => expect(retry).toBeEnabled());
    expect(discard).toBeEnabled();
  });

  it('supports login, offline capture of photo+PDF, pending preview, sync, remote open, and AI review', async () => {
    const env = createFakeEnvironment();
    const user = userEvent.setup();
    env.renderApp();

    const serverField = await screen.findByLabelText('SheepKeep server address');
    await user.type(serverField, 'https://kept.example.com');
    await user.click(screen.getByRole('button', { name: 'Sign in with Apple' }));

    const boxesTile = await screen.findByRole('button', { name: /Containers$/ });
    await waitFor(() => expect(boxesTile).toBeEnabled());
    await user.click(boxesTile);
    const winterBoxBtn = await screen.findByRole('button', { name: /^Winter Box/i });
    expect(winterBoxBtn).toHaveTextContent('Garage');
    expectLogicalOnly();
    await user.click(winterBoxBtn);

    await screen.findByRole('button', { name: 'Add to this container' });
    await user.click(screen.getByRole('button', { name: 'Add to this container' }));

    // Start with a photo, then add details and a PDF while offline.
    env.setOnline(false);
    const photo = new File(['jpegbytes'], 'ornaments.jpg', { type: 'image/jpeg' });
    const photoInput = document.querySelector<HTMLInputElement>(
      'input[accept="image/*"][multiple]',
    );
    if (!photoInput) throw new Error('Expected a photo input');
    await user.upload(photoInput, photo);
    await user.type(screen.getByLabelText('Description'), 'Holiday decorations');
    await user.type(screen.getByLabelText('Notes'), 'Glass baubles');
    await user.type(screen.getByLabelText('Quantity (optional)'), '2');

    const pdf = new File(['%PDF-1.4'], 'packing-guide.pdf', { type: 'application/pdf' });
    // Files takes PDFs (and images) alongside the photo buttons.
    const pdfInput = document.querySelector<HTMLInputElement>(
      'input[type="file"][accept*="application/pdf"]',
    );
    if (!pdfInput) throw new Error('Expected a Files input');
    await user.upload(pdfInput, pdf);

    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(screen.getByText('Entries in this batch: 1')).toBeInTheDocument();

    // Pending capture and pending original preview work inside the box before sync.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Pending captures')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'packing-guide.pdf' }));
    expect(env.events.openedPending).toHaveLength(1);

    // Return online and retry sync.
    env.setOnline(true);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Retry sync' }));

    await waitFor(() => {
      expect(screen.queryByLabelText('Pending captures')).not.toBeInTheDocument();
    });

    // Reopen synced item, open remote original attachment, and edit AI suggestion.
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: /^Holiday decorations/ }));

    await user.click(await screen.findByRole('button', { name: 'manual.pdf' }));
    expect(env.events.openedRemote).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Check AI suggestions' }));
    const suggestedInput = await screen.findByLabelText('Suggested description');
    expect(suggestedInput).toHaveValue('Holiday glass ornaments');
    await user.clear(suggestedInput);
    await user.type(suggestedInput, 'Holiday ornaments box');
    await user.click(screen.getByRole('button', { name: 'Use this description' }));
    expect(
      await screen.findByRole('heading', { name: 'Holiday ornaments box' }),
    ).toBeInTheDocument();
  });

  it('opens the NFC writer from Scan for a bin or an item and verifies the chosen label', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    const user = userEvent.setup();
    env.renderApp();
    await screen.findByRole('navigation');
    const tab = (name: string) =>
      within(screen.getByRole('navigation')).getByRole('button', { name });
    await openAddFromHome(user);
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Cordless drill');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();

    await user.click(tab('Scan'));
    await user.click(await screen.findByRole('button', { name: 'Write NFC tag' }));
    expect(
      await screen.findByRole('heading', { name: 'Choose an item or bin' }),
    ).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Search inventory' }), '7KQ4MZ');
    expect(screen.queryByRole('button', { name: /Spare Box/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Winter Box/ }));
    expect(await screen.findByRole('button', { name: 'Inspect NFC tag' })).toBeEnabled();
    expect(screen.getByText('7KQ4MZ')).toBeInTheDocument();
    // Only Scan's own listening read: nothing inspected or written yet.
    expect(scanTag.mock.calls.map(([, input]) => input.mode)).toEqual(['read']);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      await screen.findByRole('heading', { name: 'Choose an item or bin' }),
    ).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Search inventory' }), 'cordless');
    await user.click(await screen.findByRole('button', { name: /Cordless drill/ }));
    const fingerprint = 'a'.repeat(64);
    env.pushScan(
      {
        status: 'inspected',
        occupied: false,
        writable: true,
        required: 36,
        capacity: 140,
        fingerprint,
      },
      { status: 'written' },
    );
    await user.click(screen.getByRole('button', { name: 'Inspect NFC tag' }));
    await user.click(await screen.findByRole('button', { name: 'Write and verify' }));
    expect(await screen.findByText('SheepKeep tag verified.')).toBeInTheDocument();
    expect(scanTag).toHaveBeenLastCalledWith(
      connection,
      expect.objectContaining({
        mode: 'write',
        url: `${origin}/l/4CD5EF`,
        fingerprint,
      }),
    );
  });

  it('handles NFC enroll recovery, continuous Find nonmatch/offline/match, and target persistence', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    const view = env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));

    // The combined action shares the selected QR size before it opens any NFC session.
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    await user.click(screen.getByRole('button', { name: /Label size/ }));
    await user.click(screen.getByRole('option', { name: '2 × 1 in' }));
    await user.click(screen.getByRole('button', { name: 'Share QR and write NFC' }));
    expect(env.events.sharedLabelPdfs).toEqual([
      {
        url: `${conn.origin}/l/7KQ4MZ`,
        identifier: 'GEN-7KQ4-8671',
        name: 'Winter Box',
        widthMm: 50.8,
        heightMm: 25.4,
      },
    ]);
    expect(scanTag).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Skip NFC' }));
    expect(screen.getByRole('button', { name: 'Share QR label PDF' })).toBeEnabled();
    expect(scanTag).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Share QR and write NFC' }));
    expect(env.events.sharedLabelPdfs[1]).toEqual(env.events.sharedLabelPdfs[0]);

    // An occupied tag for Spare Box still needs overwrite confirmation and readback.
    env.pushScan(
      {
        status: 'inspected',
        occupied: true,
        writable: true,
        capacity: 140,
        required: 36,
        fingerprint: 'f'.repeat(64),
        url: 'https://kept.example.com/l/9AB2CD',
      },
      { status: 'write_unverified' },
      {
        status: 'inspected',
        occupied: true,
        writable: true,
        capacity: 140,
        required: 36,
        fingerprint: 'f'.repeat(64),
        url: 'https://kept.example.com/l/7KQ4MZ',
      },
    );

    await user.click(await screen.findByRole('button', { name: 'Continue to NFC' }));
    expect(await screen.findByText(/Currently linked to:/)).toHaveTextContent('Spare Box');
    await user.click(screen.getByRole('button', { name: 'Overwrite NFC tag' }));
    expect(await screen.findByText(/Writing was interrupted/)).toBeInTheDocument();
    expect(scanTag).toHaveBeenLastCalledWith(
      conn,
      expect.objectContaining({ mode: 'write', url: env.events.sharedLabelPdfs.at(-1)?.url }),
    );
    await user.click(screen.getByRole('button', { name: 'Verify tag now' }));
    expect(
      await screen.findByText('This tag already contains the verified SheepKeep label.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip NFC' })).not.toBeInTheDocument();

    // Find mode: continuous session handles nonmatch, repeated, offline unresolved, timeout, and match.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Find this box' }));

    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );

    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/9AB2CD' });
    });
    expect(await screen.findByText(/not this box/)).toBeInTheDocument();
    expect(env.events.nonMatches).toHaveLength(1);
    expect(env.events.continueCalls).toHaveLength(1);

    act(() => {
      env.emitFindReading({ status: 'repeated' });
    });
    expect(
      await screen.findByText('Same tag scanned again. Move to another box.'),
    ).toBeInTheDocument();

    // Uncached offline tag is explicitly unresolved, never verified nonmatch.
    env.setOnline(false);
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/ZZZZ99' });
    });
    expect(
      await screen.findByText(
        'This label could not be checked offline, so it is not confirmed as a different box.',
      ),
    ).toBeInTheDocument();
    expect(env.events.nonMatches).toHaveLength(1);
    env.setOnline(true);

    // A label lookup can finish after Core NFC has already timed out.
    let finishLookup = () => {};
    const lookupDelay = new Promise<void>((resolve) => {
      finishLookup = resolve;
    });
    const request = env.adapters.transport.request;
    const slowLookup = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) => {
        if (path === capturePaths.scanResolve) await lookupDelay;
        return request(connection, path, options);
      });
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
      env.endFindSession('timeout');
    });
    expect(await screen.findByRole('button', { name: 'Continue scanning' })).toBeInTheDocument();
    await act(async () => finishLookup());
    expect(env.events.matches).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Continue scanning' })).toBeInTheDocument();
    slowLookup.mockRestore();

    // Session B (restart after timeout) stays active until its own valid result:
    // A's late answer must not finish it, and a non-match keeps it scanning.
    const finishesBeforeB = env.events.finishCalls.length;
    await user.click(screen.getByRole('button', { name: 'Continue scanning' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/9AB2CD' });
    });
    expect(await screen.findByText(/not this box/)).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument();
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
    });
    expect(await screen.findByRole('button', { name: 'Open box' })).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(1);
    expect(env.events.finishCalls.length).toBe(finishesBeforeB + 1);
    // Finish and the preceding continue belong to the same (B) session, distinct
    // from session A's continue calls recorded before the timeout.
    expect(env.events.finishSessions.at(-1)).toBe(env.events.continueSessions.at(-1));
    expect(env.events.finishSessions.at(-1)).not.toBe(env.events.continueSessions[0]);

    view.unmount();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: /Continue finding/ }));

    // Typed QR fallback in Find mode also triggers match feedback!
    await user.type(screen.getByLabelText('Type the code'), '7KQ4MZ');
    await user.click(screen.getByRole('button', { name: 'Open label' }));
    expect(await screen.findByRole('button', { name: 'Open box' })).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(2);
  });

  it('handles storage exhaustion, action-required retargeting, and safe sign-out confirmation', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));

    env.setStorageFull(true);
    await user.type(screen.getByLabelText('Description'), 'Tools');
    await saveAndAddAnother(user);
    expect(
      await screen.findByText('Your iPhone storage is full. Free up space and try again.'),
    ).toBeInTheDocument();

    env.setStorageFull(false);
    env.setForceDrop('target_trashed');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Back' }));

    expect(
      await screen.findByText(/The destination box is missing or in Trash/),
    ).toBeInTheDocument();

    // Safe sign-out confirmation warns when pending captures exist (sign-out lives in More).
    await openSettings(user);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(env.events.disconnected).toBe(0);
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Home' }));

    // Move failed capture to Spare Box and retry cleanly.
    env.setForceDrop(null);
    await user.click(screen.getByRole('button', { name: 'Change box' }));
    await user.click(screen.getByRole('button', { name: 'Move and retry' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('Pending captures')).not.toBeInTheDocument();
    });
  });

  it('never counts a discarded offline capture as synced, and recovers held work', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    env.setOnline(false);
    await user.type(screen.getByLabelText('Description'), 'Offline discard me');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(await screen.findByText(/Saved on device: 1/)).toBeInTheDocument();

    // Discard through the pending-work panel while the capture form stays open.
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    const discardButtons = screen.getAllByRole('button', { name: 'Discard' });
    const confirmDiscard = discardButtons.at(-1);
    if (!confirmDiscard) throw new Error('Expected a discard confirmation');
    await user.click(confirmDiscard);
    expect(await screen.findByText(/Discarded: 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Synced:/)).not.toBeInTheDocument();
  });

  it('ignores delayed Find resolutions across timeout, cancellation, and backgrounding, and treats ambiguous reads as unresolved', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Find this box' }));

    // 1. Audit scenario: Start session A -> scan target -> delay response -> A times out ->
    // start session B -> complete A's delayed response WHILE B is active -> B stays active!
    let resolveDelayedA = () => {};
    let delayedPromiseA = new Promise<void>((resolve) => {
      resolveDelayedA = resolve;
    });
    const baseRequest = env.adapters.transport.request;
    let delayScan = true;
    const scanSpy = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (c, path, opts) => {
        if (path === capturePaths.scanResolve && delayScan) {
          await delayedPromiseA;
        }
        return baseRequest(c, path, opts);
      });

    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );
    const sessionA = env.getCurrentFindSession();
    expect(sessionA).toEqual(expect.any(String));

    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
      env.endFindSession('timeout');
    });
    expect(await screen.findByRole('button', { name: 'Continue scanning' })).toBeInTheDocument();

    delayScan = false;
    await user.click(screen.getByRole('button', { name: 'Continue scanning' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );
    const sessionB = env.getCurrentFindSession();
    expect(sessionB).toEqual(expect.any(String));
    expect(sessionB).not.toBe(sessionA);

    // Resolve session A's delayed lookup and also emit stale session-A and sessionless events while B runs.
    await act(async () => {
      resolveDelayedA();
      await Promise.resolve();
    });
    act(() => {
      if (sessionA) {
        env.emitRawFindReading({
          status: 'read',
          sessionId: sessionA,
          url: 'https://kept.example.com/l/7KQ4MZ',
        });
      }
      env.emitRawFindReading({
        status: 'read',
        url: 'https://kept.example.com/l/7KQ4MZ',
      });
    });

    expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open box' })).not.toBeInTheDocument();
    expect(env.events.matches).toHaveLength(0);
    expect(env.events.finishCalls).toHaveLength(0);

    // 2. Ambiguous Find reading remains unresolved (never a target match or non-match feedback).
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/AMBIG1' });
    });
    expect(await screen.findByText(/cannot confirm whether it is this box/i)).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(0);
    expect(env.events.nonMatches).toHaveLength(0);
    expect(env.events.continueSessions.at(-1)).toBe(sessionB);
    expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument();

    // 3. Cancellation with in-flight delayed response also leaves next session C active.
    delayScan = true;
    let resolveDelayedB = () => {};
    delayedPromiseA = new Promise<void>((resolve) => {
      resolveDelayedB = resolve;
    });
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
    });
    await user.click(screen.getByRole('button', { name: 'Stop scanning' }));
    expect(await screen.findByText('Scan cancelled.')).toBeInTheDocument();

    delayScan = false;
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );
    const sessionC = env.getCurrentFindSession();
    expect(sessionC).not.toBe(sessionB);

    await act(async () => {
      resolveDelayedB();
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(0);

    // 4. App backgrounding invalidates session C and drops its delayed lookup.
    delayScan = true;
    let resolveDelayedC = () => {};
    delayedPromiseA = new Promise<void>((resolve) => {
      resolveDelayedC = resolve;
    });
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
      env.emitAppState(false);
    });
    expect(await screen.findByRole('button', { name: 'Continue scanning' })).toBeInTheDocument();
    await act(async () => {
      resolveDelayedC();
      await Promise.resolve();
    });
    expect(env.events.matches).toHaveLength(0);

    // 5. Fresh session D finally matches its own valid reading.
    delayScan = false;
    scanSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Continue scanning' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeInTheDocument(),
    );
    const sessionD = env.getCurrentFindSession();
    act(() => {
      env.emitFindReading({ status: 'read', url: 'https://kept.example.com/l/7KQ4MZ' });
    });
    expect(await screen.findByRole('button', { name: 'Open box' })).toBeInTheDocument();
    expect(env.events.matches).toHaveLength(1);
    expect(env.events.finishSessions.at(-1)).toBe(sessionD);
  });

  it('keeps batch sync counts truthful across failed sync, async disappearance, and verified completion', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    env.renderApp();

    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));

    // 1. Failed sync while form is open -> Needs attention: 1, never Synced or Saved on device.
    env.setForceDrop('target_trashed');
    await user.type(screen.getByLabelText('Description'), 'Failed batch item');
    await saveAndAddAnother(user);
    expect(await screen.findByText(/Needs attention: 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Synced:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Saved on device:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Syncing:/)).not.toBeInTheDocument();

    // 2. Async queue disappearance without a `synced` completion never becomes Synced.
    env.setForceDrop(null);
    env.setOnline(false);
    await user.type(screen.getByLabelText('Description'), 'Disappear offline item');
    await saveAndAddAnother(user);
    expect(await screen.findByText(/Saved on device: 1/)).toBeInTheDocument();

    env.clearQueueWithoutCompletion(conn.id);
    env.setOnline(true);

    // Delay attachment verification on the third entry to confirm Synced waits for verification.
    let resolveAttachments = () => {};
    const attachmentGate = new Promise<void>((resolve) => {
      resolveAttachments = resolve;
    });
    const baseRequest = env.adapters.transport.request;
    const spy = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (c, path, opts) => {
        if (path.includes('/attachments')) await attachmentGate;
        return baseRequest(c, path, opts);
      });

    const photo = new File(['jpegbytes'], 'item.jpg', { type: 'image/jpeg' });
    const fileInputs = document.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const photoInput = fileInputs.item(1);
    if (!photoInput) throw new Error('Expected photo input');
    await user.upload(photoInput, photo);
    await user.type(screen.getByLabelText('Description'), 'Verified item');
    await saveAndAddAnother(user);

    expect(screen.getByText('Entries in this batch: 3')).toBeInTheDocument();
    expect(screen.queryByText(/Synced:/)).not.toBeInTheDocument();

    await act(async () => {
      resolveAttachments();
      await Promise.resolve();
    });
    expect(await screen.findByText(/Synced: 1/)).toBeInTheDocument();
    expect(screen.queryByText(/Saved on device:/)).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('shows held pre-restore work only for matching origin and canonical account, with export and discard', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    // Held (pre-restore) work for the same origin+account is reviewable, not replayed.
    env.seedHeld(
      {
        capture: {
          id: '66666666-6666-7666-8666-666666666666',
          context: 'https://kept.example.com|ibrahim|epoch-0',
          payload: JSON.stringify({
            locationId: '33333333-3333-7333-8333-333333333333',
            boxId: env.boxId,
            name: 'Held ornaments',
            note: 'From before the restore',
            version: 1,
          }),
          takenAt: '2026-11-20T20:00:00Z',
          files: [
            {
              file: {
                id: '55555555-5555-7555-8555-555555555555',
                name: 'held.jpg',
                mime: 'image/jpeg',
                role: 'photo',
                bytes: 9,
              },
              sha256: 'f'.repeat(64),
            },
          ],
        },
      },
      'https://kept.example.com|ibrahim|epoch-0',
    );
    // Cross-account and cross-server captures must never be exposed.
    env.seedHeld(
      {
        capture: {
          id: '77777777-7777-7777-8777-777777777777',
          context: 'https://kept.example.com|alfred|epoch-0',
          payload: JSON.stringify({
            locationId: '33333333-3333-7333-8333-333333333333',
            boxId: env.boxId,
            name: 'Alfred secret item',
            version: 1,
          }),
          takenAt: '2026-11-20T20:00:00Z',
          files: [],
        },
      },
      'https://kept.example.com|alfred|epoch-0',
    );
    env.seedHeld(
      {
        capture: {
          id: '88888888-8888-7888-8888-888888888888',
          context: 'https://other.example.com|ibrahim|epoch-0',
          payload: JSON.stringify({
            locationId: '33333333-3333-7333-8333-333333333333',
            boxId: env.boxId,
            name: 'Other server item',
            version: 1,
          }),
          takenAt: '2026-11-20T20:00:00Z',
          files: [],
        },
      },
      'https://other.example.com|ibrahim|epoch-0',
    );

    env.renderApp();
    expect(await screen.findByText(/Held captures: 1/)).toBeInTheDocument();
    expect(screen.getByText('Held ornaments')).toBeInTheDocument();
    expect(screen.getByText(/From before the restore/)).toBeInTheDocument();
    expect(screen.getByText('f'.repeat(64))).toBeInTheDocument();
    expect(screen.getByText(/automatic replay is paused/i)).toBeInTheDocument();
    expect(screen.queryByText('Alfred secret item')).not.toBeInTheDocument();
    expect(screen.queryByText('Other server item')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Preview/ }));
    expect(env.events.openedHeld).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Export details' }));
    expect(env.events.exportedHeld).toHaveLength(1);
    const exportedJson = JSON.parse(env.events.exportedHeld[0]?.metadata ?? '{}') as {
      name?: string;
      note?: string;
      recoveryNotice?: string;
      destination?: { boxName?: string };
      files?: Array<{ sha256: string }>;
    };
    expect(exportedJson.name).toBe('Held ornaments');
    expect(exportedJson.note).toBe('From before the restore');
    expect(exportedJson.recoveryNotice).toMatch(/Automatic replay is paused/i);
    expect(exportedJson.destination?.boxName).toBe('Winter Box');
    expect(exportedJson.files?.[0]?.sha256).toBe('f'.repeat(64));

    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    const heldDiscard = screen.getAllByRole('button', { name: 'Discard' });
    const confirmHeldDiscard = heldDiscard.at(-1);
    if (!confirmHeldDiscard) throw new Error('Expected a discard confirmation');
    await user.click(confirmHeldDiscard);
    await waitFor(() => {
      expect(screen.queryByText(/Held captures:/)).not.toBeInTheDocument();
    });
  });

  it('keeps an authenticated phone signed in on a pre-negotiation server 401 and retries after upgrade', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    let upgraded = false;
    env.setCapabilitiesHandler(() => {
      if (!upgraded) throw new ApiError(401, 'unauthenticated', 'Unauthenticated');
      return {
        contractVersion: 1,
        capturePayloadVersions: [2],
        account: conn.account,
        epoch: conn.epoch,
      };
    });
    env.seedPending(
      {
        capture: {
          id: '99999999-9999-7999-8999-999999999999',
          payload: JSON.stringify({
            locationId: '33333333-3333-7333-8333-333333333333',
            boxId: env.boxId,
            batchId: '99999999-9999-7999-8999-999999999999',
            name: 'Hold for upgrade',
            version: 1,
          }),
          takenAt: '2026-11-22T20:00:00Z',
          files: [
            {
              file: {
                id: 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                name: 'photo.jpg',
                mime: 'image/jpeg',
                role: 'photo',
                bytes: 10,
              },
              sha256: 'a'.repeat(64),
            },
          ],
        },
      },
      conn.id,
    );

    env.renderApp();
    expect(
      await screen.findByText(/This SheepKeep server is older and cannot accept this capture yet/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Hold for upgrade')).toBeInTheDocument();
    expect(screen.queryByLabelText('SheepKeep server address')).not.toBeInTheDocument();
    expect(env.events.uploadedFiles).toHaveLength(0);

    // Upgrade server and retry manually.
    upgraded = true;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('Pending captures')).not.toBeInTheDocument();
    });
    expect(env.events.uploadedFiles).toHaveLength(1);
  });

  it('renders Arabic RTL with logical CSS only', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    try {
      await activateLocale('ar');
      document.documentElement.dir = 'rtl';
      env.renderApp();
      expect(await screen.findByRole('searchbox')).toBeInTheDocument();
      expectLogicalOnly();
    } finally {
      document.documentElement.dir = 'ltr';
      await activateLocale('en');
    }
  });

  it('keeps a capture draft and its original when navigation is cancelled', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    const view = env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    const original = new File(['a photo'], 'holiday.jpg', { type: 'image/jpeg' });
    const fileInput = view.container.querySelector<HTMLInputElement>('input[type=file]');
    if (!fileInput) throw new Error('Expected a photograph input');
    await user.upload(fileInput, original);
    await user.type(screen.getByLabelText('Description'), 'Holiday decorations');

    const tabbar = screen.getByRole('navigation');
    expect(within(tabbar).queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    expect(screen.getByText('Adding to container')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(within(tabbar).getByRole('button', { name: 'More' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Discard this draft?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Description')).toHaveValue('Holiday decorations');
    expect(screen.getByText(/holiday.jpg/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Discard this draft?' });
    await user.click(within(dialog).getByRole('button', { name: 'Discard draft' }));
    expect(
      await screen.findByRole('button', { name: 'Add to this container' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Containers' })).toBeInTheDocument();
    expect(env.events.uploadedFiles).toHaveLength(0);
  });

  it('shows the Home command center: counts open their lists, Assistant sits in the header', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();

    const boxes = await screen.findByRole('button', { name: '2 Containers' });
    expect(screen.getByRole('button', { name: '2 Items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 Places' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '0 Unplaced' })).toBeInTheDocument();
    const lostAndFound = screen.getByRole('button', { name: 'Lost and Found' });
    const missingItems = screen.getByRole('button', { name: 'Missing items' });
    expect(
      lostAndFound.compareDocumentPosition(missingItems) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Find shows only when a target is saved; Assistant is the header button, not a tab.
    expect(screen.queryByRole('button', { name: /Continue finding/ })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation')).queryByRole('button', { name: 'Assistant' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    await user.click(boxes);
    expect(await screen.findByRole('heading', { name: 'Containers' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Categories' }));
    expect(await screen.findByRole('heading', { name: 'Categories', level: 2 })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));

    // A search shows results instead of the command center, and the enter arrow opens Browse.
    await user.type(screen.getByRole('searchbox', { name: 'Search inventory' }), 'Winter');
    expect(screen.queryByRole('button', { name: /Containers$/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open in Browse' }));
    expect(await screen.findByRole('textbox', { name: 'Search' })).toHaveValue('Winter');
    expect(screen.getByRole('heading', { name: 'All items' })).toBeVisible();
  });

  it('walks Places-first Browse, keeps the parent, and reopens a renamed pin offline', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const snapshot = await loadInventory(connection, env.adapters);
    const bin = snapshot.things.find(({ id }) => id === env.boxId);
    if (!bin) throw new Error('Expected a bin fixture');
    const cable = {
      ...bin,
      id: 'fixture-cable',
      name: 'HDMI cable',
      placeId: null,
      containerId: bin.id,
      isContainer: false,
    };
    const save = (value: typeof snapshot) =>
      env.adapters.outbox.saveCache(connection, JSON.stringify(value));
    await save({ ...snapshot, things: [...snapshot.things, cable] });
    env.setOnline(false);
    const user = userEvent.setup();
    const app = env.renderApp();
    const openBrowseTab = async () => {
      const nav = await screen.findByRole('navigation');
      const browse = within(nav).getByRole('button', { name: 'Browse' });
      await waitFor(() => expect(browse).toBeEnabled());
      await user.click(browse);
    };
    await openBrowseTab();
    const garage = await screen.findByRole('button', { name: /^Garage/ });
    await user.click(garage);
    const winter = await screen.findByRole('button', { name: /^Winter Box/ });
    act(() => winter.click());
    const header = screen.getByRole('heading', { name: 'Winter Box' }).closest('header');
    if (!header) throw new Error('Expected the Winter Box header');
    expect(within(header).getByText('Home › Garage › Winter Box')).toBeVisible();
    expect(await screen.findByRole('button', { name: /^HDMI cable/ })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Pin Winter Box' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Unpin Winter Box' })).toBeEnabled(),
    );

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(winter).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(garage).toHaveFocus();
    app.unmount();

    await save({
      ...snapshot,
      truncated: true,
      things: [{ ...bin, name: 'Cable bin' }, ...snapshot.things.filter(({ id }) => id !== bin.id)],
    });
    env.renderApp();
    await openBrowseTab();
    const pinned = await screen.findByRole('region', { name: 'Pinned' });
    await user.click(within(pinned).getByRole('button', { name: /^Cable bin/ }));
    expect(await screen.findByRole('heading', { name: 'Cable bin' })).toBeVisible();
    expect(screen.getByText('Some items are missing from this device.')).toBeVisible();
    expect(screen.queryByText('This place is empty.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unpin Cable bin' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Pin Cable bin' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('region', { name: 'Pinned' })).not.toBeInTheDocument();
  });

  it.each(['online', 'offline'] as const)(
    'shows all items in a Browse place subtree and narrows it as you drill down while %s',
    async (network) => {
      const connection = {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      const garage = env.rooms[0];
      const bin = env.serverThings.get(env.boxId);
      if (!garage || !bin) throw new Error('Expected Garage and a container');
      const overhead = { ...garage, id: 'overhead', parentId: garage.id, name: 'Garage Overhead' };
      const shelf = { ...garage, id: 'shelf', parentId: overhead.id, name: 'Upper shelf' };
      const single = {
        ...garage,
        id: 'single',
        parentId: garage.id,
        name: 'Garage Single Section',
      };
      const kitchen = { ...garage, id: 'kitchen', name: 'Kitchen' };
      env.rooms.push(overhead, shelf, single, kitchen);
      const item = (id: string, name: string, places: typeof env.rooms, container?: string) => ({
        ...bin,
        id,
        name,
        shortCode: null,
        isContainer: false,
        placeId: container ? null : places.at(-1)?.id,
        containerId: container ?? null,
        path: [
          ...places.map(({ id, name }) => ({ id, name })),
          ...(container ? [{ id: container, name: 'Winter Box' }] : []),
        ],
      });
      const clamp = item('clamp', 'Bar clamp', [garage]);
      const ladder = item('ladder', 'Folding ladder', [garage, overhead, shelf]);
      const gloves = item('gloves', 'Work gloves', [garage, single]);
      const cable = item('cable', 'HDMI cable', [garage], env.boxId);
      const spoon = item('spoon', 'Measuring spoon', [kitchen]);
      const items = [clamp, ladder, gloves, cable, spoon];
      if (network === 'offline') {
        for (const item of items) env.serverThings.set(item.id, item);
        const snapshot = await loadInventory(connection, env.adapters);
        await env.adapters.outbox.saveCache(connection, JSON.stringify(snapshot));
        env.setOnline(false);
      }
      const request = env.adapters.transport.request;
      env.adapters.transport.request = async <T,>(
        conn: Connection,
        path: string,
        options?: NativeRequestOptions,
      ) => {
        const url = new URL(path, conn.origin);
        const room = url.searchParams.get('roomId');
        const box = url.searchParams.get('binId');
        if (url.pathname === inventoryPaths.things && (room || box)) {
          expect(url.searchParams.get('nested')).toBe('1');
          expect(url.searchParams.get('locationId')).toBe(garage.locationId);
          const search = url.searchParams.get('q')?.toLowerCase() ?? '';
          const matches = [bin, ...items].filter(
            (row) =>
              (row.path as { id: string }[]).some(({ id }) => id === (room ?? box)) &&
              String(row.name).toLowerCase().includes(search),
          );
          if (room === garage.id && !search) {
            return {
              items: url.searchParams.has('cursor') ? matches.slice(3) : matches.slice(0, 3),
              next_cursor: url.searchParams.has('cursor') ? null : 'next-page',
              total: matches.length,
            } as T;
          }
          return { items: matches, next_cursor: null, total: matches.length } as T;
        }
        const place = env.rooms.find(({ id }) => url.pathname === inventoryPaths.placeContents(id));
        if (place) {
          return {
            places: env.rooms.filter(({ parentId }) => parentId === place.id),
            things: {
              items: [bin, ...items].filter(({ placeId }) => placeId === place.id),
              next_cursor: null,
            },
          } as T;
        }
        return request<T>(conn, path, options);
      };
      env.adapters.visualSearch = {
        status: vi.fn(),
        upload: vi.fn(),
        search: vi.fn(),
        cancel: vi.fn(),
        thumbnail: vi.fn(),
      };

      const user = userEvent.setup();
      env.renderApp();
      const nav = await screen.findByRole('navigation', { name: 'Main' });
      const browse = within(nav).getByRole('button', { name: 'Browse' });
      await waitFor(() => expect(browse).toBeEnabled());
      await user.click(browse);
      await user.click(await screen.findByRole('button', { name: /^Garage/ }));
      const local = await screen.findByRole('textbox', { name: 'Search in Garage' });
      expect(screen.queryByRole('button', { name: 'Search everywhere' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Photo search/ })).not.toBeInTheDocument();
      expect(browse).toHaveAttribute('aria-current', 'page');
      const allItems = screen.getByRole('region', { name: 'All items' });
      const child = screen.getByRole('button', { name: 'Garage Overhead' });
      expect(
        child.compareDocumentPosition(allItems) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        await within(allItems).findByRole('button', { name: /^Folding ladder/ }),
      ).toHaveTextContent('Garage Overhead › Upper shelf');
      if (network === 'online') {
        const history = await screen.findByRole('button', { name: 'View history' });
        expect(
          history.compareDocumentPosition(allItems) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        await user.click(within(allItems).getByRole('button', { name: 'Load more' }));
      }
      expect(await within(allItems).findByRole('button', { name: /^Work gloves/ })).toBeVisible();
      expect(within(allItems).getByRole('button', { name: /^Bar clamp/ })).toBeVisible();
      expect(within(allItems).getByRole('button', { name: /^HDMI cable/ })).toBeVisible();
      expect(
        within(allItems).queryByRole('button', { name: /^Winter Box/ }),
      ).not.toBeInTheDocument();
      expect(
        within(allItems).queryByRole('button', { name: /^Measuring spoon/ }),
      ).not.toBeInTheDocument();

      await user.click(child);
      const overheadItems = screen.getByRole('region', { name: 'All items' });
      expect(
        await within(overheadItems).findByRole('button', { name: /^Folding ladder/ }),
      ).toBeVisible();
      expect(
        within(overheadItems).queryByRole('button', { name: /^Work gloves/ }),
      ).not.toBeInTheDocument();
      expect(
        within(overheadItems).queryByRole('button', { name: /^Bar clamp/ }),
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Back' }));
      expect(child).toHaveFocus();
      await user.type(local, 'spoon');
      expect(await within(allItems).findByText('No matching items')).toBeVisible();
      await user.click(within(nav).getByRole('button', { name: 'Home' }));
      expect(await screen.findByRole('searchbox', { name: 'Search inventory' })).toBeVisible();
    },
  );

  it('saves, opens and edits personal Browse views with the current results and row version', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const views = new Map<string, SavedView>();
    const request = env.adapters.transport.request;
    let online = true;
    let roomVisible = true;
    const [garage] = env.rooms;
    if (!garage) throw new Error('Expected a Garage fixture');
    const calls: URL[] = [];
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      const url = new URL(path, conn.origin);
      if (!online) return request<T>(conn, path, options);
      if (url.pathname === inventoryPaths.savedViews) {
        if (options?.method === 'POST') {
          const body = options.body as Pick<SavedView, 'name' | 'surface' | 'query'>;
          const view: SavedView = {
            ...body,
            id: newId(),
            rowVersion: 1,
            sharedLocationId: null,
            mine: true,
            createdBy: { displayName: 'Ibrahim' },
          };
          views.set(view.id, view);
          expect(options.idempotencyKey).toBeTruthy();
          return view as T;
        }
        expect(url.searchParams.get('surface')).toBe(NATIVE_BROWSE_SURFACE);
        return { views: [...views.values()], next_cursor: null, prefs: null } as T;
      }
      if (url.pathname.startsWith(`${inventoryPaths.savedViews}/`)) {
        const id = url.pathname.slice(inventoryPaths.savedViews.length + 1);
        const current = views.get(id);
        if (!current) throw new ApiError(404, 'not_found', 'View unavailable');
        if (options?.ifMatch !== current.rowVersion)
          throw new ApiError(412, 'precondition_failed', 'View changed');
        if (options?.method === 'DELETE') {
          views.delete(id);
          return undefined as T;
        }
        const updated = {
          ...current,
          ...(options?.body as object),
          rowVersion: current.rowVersion + 1,
        };
        views.set(id, updated);
        return updated as T;
      }
      if (url.pathname === inventoryPaths.things && url.searchParams.has('count')) {
        calls.push(url);
        const q = url.searchParams.get('q')?.toLowerCase() ?? '';
        const selectedRoom = url.searchParams.get('roomId');
        const items = [...env.serverThings.values()].filter(
          (row) =>
            String(row.name).toLowerCase().includes(q) &&
            (!selectedRoom || row.placeId === selectedRoom),
        );
        return { items, total: items.length, next_cursor: items.length > 1 ? 'more' : null } as T;
      }
      if (path.startsWith(capturePaths.syncSnapshot) && !roomVisible) {
        const snapshot = await request<SnapshotPage>(conn, path, options);
        return {
          ...snapshot,
          changes: {
            ...snapshot.changes,
            places: snapshot.changes.places.filter(({ id }) => id !== garage.id),
          },
        } as T;
      }
      return request<T>(conn, path, options);
    };

    const user = userEvent.setup();
    async function openPicker() {
      const tab = within(await screen.findByRole('navigation')).getByRole('button', {
        name: 'Browse',
      });
      await waitFor(() => expect(tab).toBeEnabled());
      await user.click(tab);
      expect(screen.queryByRole('button', { name: 'Saved views' })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('button', { name: 'All items' }));
      await user.click(screen.getByRole('button', { name: 'Saved views' }));
    }
    const search = () => screen.getByRole('textbox', { name: 'Search' });
    async function choose(name: string | RegExp) {
      const picker = await screen.findByRole('button', { name: /Open a saved view/ });
      await waitFor(() => expect(picker).toBeEnabled());
      await user.click(picker);
      await user.click(await screen.findByRole('option', { name }));
    }
    async function save(name: string) {
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save as new view' })).toBeEnabled(),
      );
      await user.click(screen.getByRole('button', { name: 'Save as new view' }));
      const input = screen.getByRole('textbox', { name: 'View name' });
      expect(input).toHaveFocus();
      await user.type(input, name);
      await user.click(screen.getByRole('button', { name: 'Save view' }));
      await waitFor(() =>
        expect(screen.queryByRole('textbox', { name: 'View name' })).not.toBeInTheDocument(),
      );
      const stored = [...views.values()].find((view) => view.name === name);
      if (!stored) throw new Error(`Saved view ${name} was not stored`);
      return stored;
    }

    let app = env.renderApp();
    await openPicker();
    expect(await screen.findByRole('button', { name: 'Load more' })).toBeVisible();
    await user.type(search(), 'winter');
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.click(screen.getByRole('button', { name: /Rooms$/ }));
    await user.click(screen.getByRole('option', { name: 'Garage' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Uncategorized' }));
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.click(screen.getByRole('button', { name: 'Sort' }));
    await user.click(screen.getByRole('button', { name: /Date added/ }));
    await user.click(screen.getByRole('option', { name: 'Alphabetical' }));
    const winter = await save('Winter supplies');
    expect(winter.query).toEqual({
      q: 'winter',
      filters: { room: [garage.id], untagged: ['1'] },
      sort: 'name',
    });
    expect(await screen.findByRole('button', { name: /^Winter Box/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(calls.at(-1)?.searchParams.get('uncategorized')).toBe('1');

    await user.clear(search());
    await user.type(search(), 'spare');
    await user.click(screen.getByRole('button', { name: 'Remove filter: Garage' }));
    await user.click(screen.getByRole('button', { name: 'Remove filter: Uncategorized' }));
    const spare = await save('Spare supplies');
    await choose('Winter supplies');
    await waitFor(() => expect(search()).toHaveValue('winter'));
    expect(screen.getByRole('button', { name: 'Remove filter: Garage' })).toBeVisible();
    expect(await screen.findByRole('button', { name: /^Winter Box/ })).toBeVisible();
    await user.clear(search());
    await user.type(search(), 'discard me');
    expect(screen.getByText(/Unsaved changes/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Restore saved filters' }));
    await waitFor(() => expect(search()).toHaveValue('winter'));
    expect(views.get(winter.id)?.query).toEqual(winter.query);

    await choose('Spare supplies');
    expect(await screen.findByRole('button', { name: /^Spare Box/ })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Applied filters' })).not.toBeInTheDocument();
    views.set(spare.id, { ...spare, name: 'Edited elsewhere', rowVersion: 2 });
    await user.clear(search());
    await user.type(search(), 'new filters');
    await user.click(screen.getByRole('button', { name: 'Update saved view' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This saved view changed elsewhere.',
    );
    expect(views.get(spare.id)?.query.q).toBe('spare');
    await screen.findByRole('button', { name: /Edited elsewhere/ });
    await user.click(screen.getByRole('button', { name: 'Restore saved filters' }));
    expect(search()).toHaveValue('spare');
    await user.click(screen.getByRole('button', { name: 'Rename view' }));
    const name = screen.getByRole('textbox', { name: 'View name' });
    await user.clear(name);
    await user.type(name, 'Spare parts');
    await user.click(screen.getByRole('button', { name: 'Save view' }));
    await waitFor(() => expect(views.get(spare.id)?.name).toBe('Spare parts'));
    await user.clear(search());
    await user.type(search(), 'changed');
    await user.click(screen.getByRole('button', { name: 'Update saved view' }));
    await waitFor(() => expect(views.get(spare.id)?.query.q).toBe('changed'));
    await user.click(screen.getByRole('button', { name: 'Remove view' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    );
    await waitFor(() => expect(views.has(spare.id)).toBe(false));
    await user.click(screen.getByRole('button', { name: /Alphabetical/ }));
    await user.click(screen.getByRole('option', { name: 'Date modified' }));
    await save('Recent changes');

    app.unmount();
    online = false;
    env.setOnline(false);
    app = env.renderApp();
    await openPicker();
    await choose(/Recent changes.*Needs a connection/);
    expect(await screen.findByText(/This view needs a connection/)).toBeVisible();
    expect(screen.queryByText('No matching items')).not.toBeInTheDocument();
    await choose('Winter supplies');
    expect(search()).toHaveValue('winter');
    expect(screen.getByRole('button', { name: 'Remove filter: Garage' })).toBeVisible();
    expect(await screen.findByRole('button', { name: /^Winter Box/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Rename view' })).toBeDisabled();
    expect(screen.getByText('Showing cached inventory')).toBeVisible();
    app.unmount();

    const cached = await env.adapters.outbox.cached(connection);
    if (!cached) throw new Error('Expected an offline inventory fixture');
    for (const [server, account] of [
      [origin, 'another-account'],
      ['https://another.example.com', connection.account],
    ] as const) {
      const other = {
        ...connection,
        origin: server,
        account,
        id: `${server}|${account}|${connection.epoch}`,
      };
      await env.adapters.outbox.saveCache(other, cached);
      env.setConnection(other);
      app = env.renderApp();
      await openPicker();
      expect(screen.queryByRole('button', { name: /Open a saved view/ })).not.toBeInTheDocument();
      expect(await env.adapters.outbox.getValue(other, BROWSE_VIEWS_CACHE_KEY)).toBeUndefined();
      app.unmount();
    }

    env.setConnection(connection);
    roomVisible = false;
    online = true;
    env.setOnline(true);
    views.set(winter.id, {
      ...winter,
      query: { ...winter.query, filters: { ...winter.query.filters, match: ['any'] } },
    });
    env.renderApp();
    await openPicker();
    await choose(/^Winter supplies/);
    expect(await screen.findByText(/Some saved filters are unavailable/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Winter Box/ })).not.toBeInTheDocument();
    expect(calls.filter(({ searchParams }) => searchParams.get('match') === 'any')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Remove filter: Place' })).toBeVisible();
  }, 20_000);

  it('enters explicit Select mode on container cards and keeps selection in grid', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: '2 Containers' }));

    expect(await screen.findByRole('button', { name: 'Add to Winter Box' })).toBeEnabled();
    expect(screen.queryByRole('checkbox', { name: 'Select Winter Box' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Select Winter Box' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(screen.getByRole('heading', { name: 'Containers' })).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Selection' })).getByRole('button', {
        name: 'Move',
      }),
    ).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Grid' }));
    expect(screen.getByRole('checkbox', { name: 'Select Winter Box' })).toBeChecked();
  });

  it('shows inherited categories and confirmed bin contents on cached Browse cards', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const snapshot = await loadInventory(connection, env.adapters);
    const winter = snapshot.things.find(({ id }) => id === env.boxId);
    if (!winter) throw new Error('Expected Winter Box fixture');
    const innerBin = {
      ...winter,
      id: 'cached-bin',
      name: 'Cable bin',
      placeId: null,
      containerId: winter.id,
    };
    const cache = {
      ...snapshot,
      tags: [{ id: 'seasonal', accountId: 'acc-1', name: 'Seasonal', colour: null }],
      things: [
        ...snapshot.things.map((row) =>
          row.id === winter.id ? { ...row, tagIds: ['seasonal'] } : row,
        ),
        innerBin,
        {
          ...innerBin,
          id: 'direct-category',
          name: 'Holiday lights',
          isContainer: false,
          tagIds: ['seasonal'],
          containerId: innerBin.id,
        },
        {
          ...innerBin,
          id: 'draft-cable',
          name: 'Draft cable',
          isContainer: false,
          reviewState: 'draft' as const,
        },
      ],
    };
    const view = (filters: BrowseFilters) => (
      <I18nProvider i18n={i18n}>
        <NativePlatformProvider adapters={env.adapters}>
          <Browse
            connection={connection}
            online={false}
            cache={cache}
            filters={filters}
            cachedPage={1}
            onCachedPage={vi.fn()}
            onFilters={vi.fn()}
            onBack={vi.fn()}
            onOpen={vi.fn()}
            onAddToBox={vi.fn()}
            onPhotoSearch={vi.fn()}
            onAssistant={vi.fn()}
            onAuthError={vi.fn()}
            onInventoryChanged={vi.fn()}
          />
        </NativePlatformProvider>
      </I18nProvider>
    );
    const mounted = render(view({ ...browseDefaults, inherit: true, tags: ['seasonal'] }));
    expect(screen.getByRole('button', { name: /^Cable bin/ })).toHaveTextContent(
      'Inside a matching container',
    );
    expect(screen.getByRole('button', { name: /^Holiday lights/ })).not.toHaveTextContent(
      'Inside a matching container',
    );
    expect(screen.queryByRole('button', { name: /^Draft cable/ })).not.toBeInTheDocument();

    mounted.rerender(view({ ...browseDefaults, mode: 'bins' }));
    expect(screen.getByRole('button', { name: /^Winter Box/ })).toHaveTextContent('Contents 1');
    expect(screen.getByText('Contents 0')).toBeVisible();
  });

  it('opens compact Browse sorting and requests each order from the first page', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const baseRequest = env.adapters.transport.request;
    const queries: URLSearchParams[] = [];
    env.adapters.transport.request = async <T,>(
      connection: Connection,
      path: string,
      options?: NativeRequestOptions,
    ): Promise<T> => {
      const url = new URL(path, origin);
      if (url.pathname !== inventoryPaths.things) return baseRequest<T>(connection, path, options);
      queries.push(url.searchParams);
      const sort = url.searchParams.get('sort');
      const nextPage = url.searchParams.has('cursor');
      const names =
        sort === 'recorded'
          ? nextPage
            ? ['Antenna']
            : ['Radio']
          : sort === 'updated'
            ? ['Cable', 'Radio', 'Antenna']
            : ['Antenna', 'Cable', 'Radio'];
      return {
        total: 3,
        next_cursor: sort === 'recorded' && !nextPage ? 'recorded-page-2' : null,
        items: names.map((name) => ({
          id: name,
          name,
          path: [],
          tags: [],
          locationId: env.rooms[0]?.locationId,
        })),
      } as T;
    };
    env.renderApp();
    const user = userEvent.setup();
    const nav = await screen.findByRole('navigation');
    const browse = within(nav).getByRole('button', { name: 'Browse' });
    await waitFor(() => expect(browse).toBeEnabled());
    await user.click(browse);
    await user.click(await screen.findByRole('button', { name: /^All items/ }));
    expect(screen.queryByRole('button', { name: 'Date added Sort' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sort' }));
    const sort = screen.getByRole('button', { name: 'Date added Sort' });
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByRole('button', { name: /^Antenna/ });
    expect(queries.map((query) => [query.get('sort'), query.get('cursor')])).toEqual([
      ['recorded', null],
      ['recorded', 'recorded-page-2'],
    ]);

    await user.click(sort);
    await user.click(screen.getByRole('option', { name: 'Alphabetical' }));
    await screen.findByRole('button', { name: /^Cable/ });
    const rows = () =>
      screen.getAllByRole('listitem').map((item) => within(item).getByRole('button'));
    expect(rows()).toEqual(
      ['Antenna', 'Cable', 'Radio'].map((name) =>
        screen.getByRole('button', { name: new RegExp(`^${name}`) }),
      ),
    );
    expect(queries.at(-1)?.get('sort')).toBe('name');
    expect(queries.at(-1)?.has('cursor')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Alphabetical Sort' }));
    await user.click(screen.getByRole('option', { name: 'Date modified' }));
    await waitFor(() => expect(rows()[0]).toHaveAccessibleName(/^Cable/));
    expect(queries.at(-1)?.get('sort')).toBe('updated');
    expect(queries.at(-1)?.has('cursor')).toBe(false);
  });

  it('bounds cached Browse rows, keeps the page on record return, and resets it for a new search', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const snapshot = await loadInventory(connection, env.adapters);
    const example = snapshot.things.find(({ id }) => id === env.boxId);
    if (!example) throw new Error('Expected an inventory fixture');
    const things = Array.from({ length: 85 }, (_, index) => ({
      ...example,
      id: index === 40 ? env.boxId : `fixture-${index}`,
      name: `Fixture item ${String(index).padStart(3, '0')}`,
    }));
    await env.adapters.outbox.saveCache(connection, JSON.stringify({ ...snapshot, things }));
    env.setOnline(false);
    env.renderApp();
    const user = userEvent.setup();
    const browse = within(await screen.findByRole('navigation')).getByRole('button', {
      name: 'Browse',
    });
    await waitFor(() => expect(browse).toBeEnabled());
    await user.click(browse);

    await user.click(await screen.findByRole('button', { name: /^All items/ }));
    await user.click(screen.getByRole('button', { name: 'Sort' }));
    const results = await screen.findByText(/Matches 85.*Page 1 of 3/);
    await user.click(screen.getByRole('button', { name: 'Alphabetical Sort' }));
    expect(screen.getByRole('option', { name: 'Date added' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('option', { name: 'Date modified' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.keyboard('{Escape}');
    expect(results).toHaveAttribute('role', 'status');
    expect(screen.getAllByRole('listitem')).toHaveLength(40);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(results).toHaveFocus();
    expect(results).toHaveTextContent(/Matches 85.*Page 2 of 3/);
    expect(screen.queryByText('Fixture item 039')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Grid' }));
    expect(results).toHaveTextContent('Page 2 of 3');
    await user.click(screen.getByRole('button', { name: /^Fixture item 040/ }));
    expect(await screen.findByRole('heading', { name: 'Fixture item 040' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText(/Page 2 of 3/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(40);
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'Fixture item 001');
    expect(screen.getByText('Matches 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Fixture item 001/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
  });

  it('adds manually or from the camera on Home and keeps Scan in the tab bar', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    const { container } = env.renderApp();

    const manual = await screen.findByRole('button', { name: 'Add manually' });
    await waitFor(() => expect(manual).toBeEnabled());
    const scan = within(screen.getByRole('navigation')).getByRole('button', { name: 'Scan' });
    expect(screen.getAllByRole('button', { name: 'Scan' })).toEqual([scan]);
    await user.click(manual);
    expect(await screen.findByLabelText('Description')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Back' }));

    const picker = container.querySelector<HTMLInputElement>('input[capture="environment"]');
    if (!picker) throw new Error('Expected a rear-camera input on Home');
    expect(picker).toHaveAttribute('accept', 'image/*');
    const openCamera = vi.fn();
    picker.addEventListener('click', openCamera);
    await user.click(screen.getByRole('button', { name: 'Add with camera' }));
    expect(openCamera).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Description')).not.toBeInTheDocument();

    await user.upload(picker, new File(['photo'], 'camera.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('');
    expect(screen.getAllByText('camera.jpg')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Review multiple items' }));
    await screen.findByRole('heading', { name: 'Photo review' });
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('');
    expect(screen.queryByText('camera.jpg')).not.toBeInTheDocument();
  });

  it('hands the Home camera asset to capture and releases it when removed', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const photo = {
      assetId: 'home-camera-id',
      name: 'native-camera.jpg',
      size: 10,
      type: 'image/jpeg',
    };
    const pick = vi.fn(async () => [photo]);
    const preview = vi.fn(async () => 'kept-image://preview/home-camera');
    const release = vi.fn(async () => {});
    env.adapters.images = {
      capabilities: vi.fn(async () => ({ camera: true, library: true })),
      pick,
      preview,
      release,
      stage: vi.fn(),
      hash: vi.fn(),
      productCodes: vi.fn(),
    };
    const user = userEvent.setup();
    const { container } = env.renderApp();
    const camera = () => screen.getByRole('button', { name: 'Add with camera' });
    await screen.findByRole('button', { name: 'Add with camera' });
    await waitFor(() => {
      expect(camera()).toBeEnabled();
      expect(container.querySelector('input[capture]')).not.toBeInTheDocument();
    });
    await user.click(camera());
    expect(await screen.findByText(photo.name)).toBeVisible();
    expect(pick).toHaveBeenCalledWith(connection, true, 1, undefined);
    expect(preview).toHaveBeenCalledWith(connection, photo, expect.any(Number));
    expect(release).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(release).toHaveBeenCalledExactlyOnceWith(connection, photo);
  });

  it('switches the Add tab between an item and a box', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    const addBox = screen.getByRole('button', { name: 'Add container' });
    await waitFor(() => expect(addBox).toBeEnabled());
    await user.type(screen.getByLabelText('Description'), 'Keep this draft');
    await user.click(addBox);
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard this draft?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Description')).toHaveValue('Keep this draft');
    await user.click(addBox);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard draft' }),
    );
    await waitFor(() => expect(screen.queryByLabelText('Description')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Add container' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('');
  });

  it('skips cache writes when reopening an unchanged online record', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const snapshot = await loadInventory(connection, env.adapters);
    await env.adapters.outbox.saveCache(
      connection,
      JSON.stringify({
        ...snapshot,
        details: { [env.boxId]: { id: env.boxId, notes: 'Top shelf', attachments: [] } },
      }),
    );
    const save = vi.spyOn(env.adapters.outbox, 'saveCache');
    const user = userEvent.setup();
    env.renderApp();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await user.click(await screen.findByRole('button', { name: 'Browse' }));
    await user.click(await screen.findByRole('button', { name: 'All items' }));
    await user.click(await screen.findByRole('button', { name: /Winter Box/ }));
    expect(await screen.findByText('Top shelf')).toBeVisible();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('retries an unchanged detail after its previous cache write failed', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const save = vi.spyOn(env.adapters.outbox, 'saveCache');
    const user = userEvent.setup();
    const firstMount = env.renderApp();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    save.mockRejectedValueOnce(new StorageFullError());
    await user.click(await screen.findByRole('button', { name: 'Browse' }));
    await user.click(await screen.findByRole('button', { name: 'All items' }));
    await user.click(await screen.findByRole('button', { name: /Winter Box/ }));
    expect(await screen.findByText('Top shelf')).toBeVisible();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: /Winter Box/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    const cache = JSON.parse(
      (await env.adapters.outbox.cached(connection)) ?? '{}',
    ) as InventoryCache;
    expect(cache.details[env.boxId]?.notes).toBe('Top shelf');

    firstMount.unmount();
    env.setOnline(false);
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Browse' }));
    await user.click(await screen.findByRole('button', { name: 'All items' }));
    await user.click(await screen.findByRole('button', { name: /Winter Box/ }));
    expect(await screen.findByText('Top shelf')).toBeVisible();
    expect(save).toHaveBeenCalledTimes(3);
  });

  it.each(['detail first', 'detail write fails', 'snapshot first', 'location revoked'] as const)(
    'orders an inventory refresh and a record read when %s',
    async (order) => {
      const connection = {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      await loadInventory(connection, env.adapters);
      const request = env.adapters.transport.request;
      const snapshotStarted = Promise.withResolvers<void>();
      const releaseSnapshot = Promise.withResolvers<void>();
      const detailStarted = Promise.withResolvers<void>();
      const releaseDetail = Promise.withResolvers<void>();
      env.adapters.transport.request = async <T,>(
        conn: Connection,
        path: string,
        options?: NativeRequestOptions,
      ) => {
        const response = await request<T>(conn, path, options);
        if (path.startsWith(capturePaths.syncSnapshot)) {
          snapshotStarted.resolve();
          await releaseSnapshot.promise;
          const snapshot = response as SnapshotPage;
          if (order === 'snapshot first') {
            snapshot.changes.things = snapshot.changes.things.filter(({ id }) => id !== env.boxId);
          }
          if (order === 'location revoked') snapshot.locations = [];
        }
        if (path === inventoryPaths.thing(env.boxId)) {
          detailStarted.resolve();
          await releaseDetail.promise;
        }
        return response;
      };
      const saveCache = vi.spyOn(env.adapters.outbox, 'saveCache');
      if (order === 'detail write fails') saveCache.mockRejectedValueOnce(new StorageFullError());
      const user = userEvent.setup();
      env.renderApp();
      try {
        await snapshotStarted.promise;
        await user.click(await screen.findByRole('button', { name: 'Browse' }));
        await user.click(await screen.findByRole('button', { name: 'All items' }));
        await user.click(await screen.findByRole('button', { name: /Winter Box/ }));
        await detailStarted.promise;
        const detailFirst = order === 'detail first' || order === 'detail write fails';
        if (detailFirst) {
          await act(async () => releaseDetail.resolve());
          await waitFor(() => expect(saveCache).toHaveBeenCalledTimes(1));
          await act(async () => releaseSnapshot.resolve());
          await waitFor(() => expect(saveCache).toHaveBeenCalledTimes(2));
        } else {
          await act(async () => releaseSnapshot.resolve());
          const writes = order === 'location revoked' ? 2 : 1;
          await waitFor(() => expect(saveCache).toHaveBeenCalledTimes(writes));
          await act(async () => releaseDetail.resolve());
          expect(saveCache).toHaveBeenCalledTimes(writes);
          if (order === 'location revoked') expect(screen.queryByText('Top shelf')).toBeNull();
        }
        const raw = await env.adapters.outbox.cached(connection);
        const stored = JSON.parse(raw ?? '{}') as InventoryCache;
        if (detailFirst) expect(stored.details[env.boxId]?.notes).toBe('Top shelf');
        else {
          expect(stored.things.some(({ id }) => id === env.boxId)).toBe(false);
          expect(stored.details[env.boxId]).toBeUndefined();
        }
      } finally {
        releaseDetail.resolve();
        releaseSnapshot.resolve();
      }
    },
  );

  it('shows remaining places when the selected location is revoked', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ cabinLocation: true, initialConnection: connection });
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: '1 Places' }));
    await user.click(await screen.findByRole('button', { name: /Location/ }));
    await user.click(screen.getByRole('option', { name: 'Cabin' }));
    expect(screen.queryByRole('button', { name: /Garage/ })).not.toBeInTheDocument();

    env.revokeCabinLocation();
    act(() => env.emitAppState(true));
    expect(await screen.findByRole('button', { name: /^Garage/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Location/ })).not.toBeInTheDocument();
    const cache = JSON.parse(
      (await env.adapters.outbox.cached(connection)) ?? '{}',
    ) as InventoryCache;
    expect(cache.locations.map(({ name }) => name)).toEqual(['Home']);
  });

  it('evicts a revoked location when the snapshot is interrupted and cache replacement fails', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ cabinLocation: true, initialConnection: connection });
    const request = env.adapters.transport.request;
    let interrupt = false;
    env.adapters.transport.request = async <T,>(
      conn: Connection,
      path: string,
      options?: NativeRequestOptions,
    ) => {
      if (interrupt && path.startsWith(capturePaths.syncSnapshot)) {
        if (path.includes('cursor=')) throw new ApiError(0, 'internal', 'Snapshot interrupted');
        const first = await request<SnapshotPage>(conn, path, options);
        return { ...first, complete: false, nextCursor: 'interrupted' } as T;
      }
      return request<T>(conn, path, options);
    };
    const save = vi.spyOn(env.adapters.outbox, 'saveCache');
    const user = userEvent.setup();
    const firstMount = env.renderApp();
    await user.click(await screen.findByRole('button', { name: '1 Places' }));
    await user.click(await screen.findByRole('button', { name: /Location/ }));
    await user.click(screen.getByRole('option', { name: 'Cabin' }));

    save.mockRejectedValueOnce(new StorageFullError());
    env.revokeCabinLocation();
    interrupt = true;
    act(() => env.emitAppState(true));
    expect(await screen.findByText(/Offline\. Changes stay/)).toBeVisible();
    expect(screen.getByRole('button', { name: /^Garage/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Location/ })).not.toBeInTheDocument();
    expect(await env.adapters.outbox.cached(connection)).toBeUndefined();

    firstMount.unmount();
    env.setOnline(false);
    env.renderApp();
    await screen.findByText(/Offline\. Changes stay/);
    expect(screen.queryByText('Cabin')).not.toBeInTheDocument();
  });

  it('archives a box photo from its photo library and restores it', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Photos for Winter Box' }));
    await user.click(screen.getByRole('button', { name: 'Add photos' }));
    const picker = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
    if (!picker) throw new Error('Expected photo picker');
    await user.upload(picker, new File(['image bytes'], 'bin.jpg', { type: 'image/jpeg' }));
    await user.click(screen.getByRole('button', { name: 'Save photos' }));
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(await screen.findByRole('button', { name: /Current \(1\)/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(await screen.findByRole('button', { name: 'photo.jpg' }));
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(await screen.findByRole('button', { name: /Archived \(1\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Current \(0\)/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Archived/ }));
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(await screen.findByRole('button', { name: 'photo.jpg' }));
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByRole('button', { name: /Current \(1\)/ })).toBeInTheDocument();
  });

  it('shows activity in History and Logs with provenance', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    expect(
      await screen.findByRole('region', { name: 'Recently used containers' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Recent activity' })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('button', { name: 'History' }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation')).getByRole('button', { name: 'More' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText(/Fixture ladder/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));

    await openSettings(user);
    await user.click(await screen.findByRole('button', { name: 'Logs' }));
    const entry = await screen.findByRole('button', { name: /Fixture ladder/ });
    expect(screen.queryByText('Event ID')).not.toBeInTheDocument();
    await user.click(entry);
    expect(screen.getByText('Who')).toBeInTheDocument();
    expect(screen.getByText('Server logged')).toBeInTheDocument();
    expect(screen.getByText('activity-1')).toBeInTheDocument();
  });

  it('navigates by tabs, switches appearance, and keeps overlap destinations reachable', async () => {
    const conn: Connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: conn });
    const user = userEvent.setup();
    env.renderApp();

    const tabbar = await screen.findByRole('navigation');
    expect(within(tabbar).getAllByRole('button')).toEqual(
      ['Home', 'Browse', 'Scan', 'Printer', 'More'].map((name) =>
        within(tabbar).getByRole('button', { name }),
      ),
    );
    expect(within(tabbar).getByRole('button', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // The Scan tab opens label identification with a back button.
    await user.click(within(tabbar).getByRole('button', { name: 'Scan' }));
    expect(await screen.findByRole('button', { name: 'Back' })).toBeInTheDocument();
    expect(within(tabbar).getByRole('button', { name: 'Scan' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Browse opens the inventory and reselecting the tab keeps the current query.
    const searchTab = within(tabbar).getByRole('button', { name: 'Browse' });
    await user.click(searchTab);
    const browseSearch = await screen.findByRole('textbox', { name: 'Search inventory' });
    expect(searchTab).toHaveAttribute('aria-current', 'page');
    await user.type(browseSearch, 'ladder');
    await user.click(searchTab);
    expect(browseSearch).toHaveValue('ladder');

    const printerTab = within(tabbar).getByRole('button', { name: 'Printer' });
    await user.click(printerTab);
    expect(await screen.findByRole('heading', { name: 'Print queue' })).toBeInTheDocument();
    expect(printerTab).toHaveAttribute('aria-current', 'page');

    // The More tab compartments settings, appearance, and secondary workflows.
    await user.click(within(tabbar).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    for (const theme of ['Light', 'Dark', 'System']) {
      expect(screen.getByRole('button', { name: theme })).toHaveAttribute('aria-pressed');
    }
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await user.click(screen.getByRole('button', { name: 'System' }));

    // Color palette variations layer over light/dark/system modes.
    for (const palette of ['Default', 'Slate', 'Meadow', 'High contrast']) {
      expect(screen.getByRole('button', { name: palette })).toHaveAttribute('aria-pressed');
    }
    await user.click(screen.getByRole('button', { name: 'High contrast' }));
    expect(screen.getByRole('button', { name: 'High contrast' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(document.documentElement.getAttribute('data-palette')).toBe('contrast');
    await user.click(screen.getByRole('button', { name: 'Default' }));
    expect(document.documentElement.getAttribute('data-palette')).toBeNull();

    // Sign-out lives in Settings.
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));

    // Scan and Add already have tabs, so More does not repeat them; secondary workflows stay.
    expect(screen.queryByRole('button', { name: 'Scan QR or NFC' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print label sheets' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trash' })).toBeInTheDocument();

    // Home is the landing screen: the search field comes first and the Rooms count is one tap
    // away; sign-out lives only in Settings.
    await user.click(within(tabbar).getByRole('button', { name: 'Home' }));
    const search = await screen.findByRole('searchbox', { name: 'Search inventory' });
    expect(screen.getByRole('button', { name: /Places$/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Capture inventory' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();

    // Re-tapping the active Home tab focuses the search field.
    await user.click(within(tabbar).getByRole('button', { name: 'Home' }));
    expect(search).toHaveFocus();
    expectLogicalOnly();
  });

  it.each(['online', 'offline'] as const)(
    'finds Matilda Jane on Home and in Items using a search phrase while %s',
    async (network) => {
      const origin = 'https://kept.example.com';
      const connection = {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      };
      const env = createFakeEnvironment({ initialConnection: connection });
      const item = env.serverThings.get(env.boxId);
      if (!item) throw new Error('Expected an inventory fixture');
      item.name = 'Matilda Jane';
      const baseRequest = env.adapters.transport.request;
      const searchAttempts: string[] = [];
      const request = vi
        .spyOn(env.adapters.transport, 'request')
        .mockImplementation(
          async <T,>(
            conn: Connection,
            path: string,
            options?: NativeRequestOptions,
          ): Promise<T> => {
            const url = new URL(path, origin);
            const isBrowse = url.pathname === inventoryPaths.things;
            if (network === 'online' && (isBrowse || url.pathname === inventoryPaths.search)) {
              const q = url.searchParams.get('q') ?? '';
              searchAttempts.push(q);
              const items = q === 'matilda Jane' ? [item] : [];
              const page = { items, next_cursor: null, total: items.length };
              return (
                isBrowse ? page : { things: page, places: [], documents: { items: [] } }
              ) as T;
            }
            if (path === assistantPaths.models || path === assistantPaths.threads)
              return { items: [], next_cursor: null } as T;
            return baseRequest<T>(conn, path, options);
          },
        );
      const user = userEvent.setup();
      env.renderApp();
      const tile = await screen.findByRole('button', { name: '2 Items' });
      await waitFor(() => expect(tile).toBeEnabled());
      if (network === 'offline') env.setOnline(false);

      const phrase = 'find matilda Jane';
      await user.type(screen.getByRole('searchbox', { name: 'Search inventory' }), phrase);
      expect(await screen.findByText('Matilda Jane')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Open in Browse' }));
      const itemsSearch = screen.getByRole('textbox', { name: 'Search' });
      expect(itemsSearch).toHaveValue(phrase);
      expect(await screen.findByRole('button', { name: /Matilda Jane/ })).toBeInTheDocument();
      await user.clear(itemsSearch);
      await user.type(itemsSearch, phrase);
      await user.keyboard('{Enter}');
      expect(itemsSearch).not.toHaveFocus();
      expect(await screen.findByRole('button', { name: /Matilda Jane/ })).toBeInTheDocument();
      expect(screen.getByText('Matches 1')).toBeInTheDocument();
      if (network === 'online') {
        expect(searchAttempts.filter((q) => q === 'matilda Jane')).toHaveLength(3);
        expect(searchAttempts).not.toContain(phrase);
        await user.click(screen.getByRole('button', { name: 'Ask the assistant' }));
        expect(await screen.findByRole('textbox', { name: 'Ask the assistant' })).toHaveValue(
          phrase,
        );
        expect(request.mock.calls.some(([, , options]) => options?.method === 'POST')).toBe(false);
      }
    },
  );

  it('offers scan and photo search on Home and falls back to text search after an unknown scan', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    env.adapters.visualSearch = {
      status: vi.fn(),
      upload: vi.fn(),
      search: vi.fn(),
      cancel: vi.fn(),
      thumbnail: vi.fn(),
    };
    const user = userEvent.setup();
    const view = env.renderApp();
    const photo = await screen.findByRole('button', { name: 'Search with an image' });
    await waitFor(() => expect(photo).toBeEnabled());
    view.unmount();
    env.setOnline(false);
    env.renderApp();
    expect(await screen.findByRole('button', { name: 'Search with an image' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Identify a label' }));
    await user.type(await screen.findByRole('textbox', { name: 'Type the code' }), '8PQ4MT');
    await user.click(screen.getByRole('button', { name: 'Open label' }));
    await user.click(await screen.findByRole('button', { name: 'Search inventory' }));
    expect(await screen.findByRole('textbox', { name: 'Search' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Search by description' })).toBeDisabled();
  });

  it('searches from Missing items using a description alone', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const coverage = { generation: 'whole-image-1', ready: 2, pending: 0, failed: 0, paused: 0 };
    const adapter = {
      status: vi.fn().mockResolvedValue(coverage),
      upload: vi.fn(),
      search: vi.fn().mockResolvedValue({ outcome: 'no_close_match', coverage, matches: [] }),
      cancel: vi.fn(),
      thumbnail: vi.fn(),
    };
    env.adapters.visualSearch = adapter;
    const user = userEvent.setup();
    env.renderApp();
    await user.click(await screen.findByRole('button', { name: 'Missing items' }));
    await user.click(await screen.findByRole('button', { name: 'Search by description' }));
    const description = await screen.findByRole('textbox', {
      name: 'Describe what you are looking for',
    });
    const submit = screen.getByRole('button', { name: 'Find in photos' });
    expect(submit).toBeDisabled();
    await user.type(description, '  small blue adapter with two round pins  ');
    await user.click(submit);
    expect(await screen.findByText(/No close photo match/)).toBeInTheDocument();
    expect(adapter.search).toHaveBeenCalledExactlyOnceWith(connection, {
      text: 'small blue adapter with two round pins',
      limit: 8,
    });
    expect(adapter.upload).not.toHaveBeenCalled();
  });

  it('opens photo search from Browse and keeps its result when returning from the matching bin', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const room = env.rooms[0];
    if (!room) throw new Error('Expected a room fixture');
    const coverage = { generation: 'whole-image-1', ready: 2, pending: 0, failed: 0, paused: 0 };
    const match = {
      thingId: env.boxId,
      locationId: room.locationId,
      name: 'Winter Box',
      path: [{ id: room.id, name: room.name }],
      attachmentId: '55555555-5555-7555-8555-555555555555',
      fileId: '66666666-6666-7666-8666-666666666666',
      capturedAt: '2026-11-23T09:30:00Z',
      score: 0.42,
      mime: 'image/heic',
      isContainer: true,
    };
    const adapter = {
      status: vi.fn().mockResolvedValue(coverage),
      upload: vi.fn(),
      search: vi.fn().mockResolvedValue({ outcome: 'matches', coverage, matches: [match] }),
      cancel: vi.fn(),
      thumbnail: vi.fn().mockResolvedValue('/fixture-thumb.jpg'),
    };
    env.adapters.visualSearch = adapter;
    const original = vi.spyOn(env.adapters.media, 'openRemote').mockResolvedValue(undefined);
    const user = userEvent.setup();
    env.renderApp();
    const itemsTile = await screen.findByRole('button', { name: /Items$/ });
    await waitFor(() => expect(itemsTile).toBeEnabled());
    await user.click(itemsTile);
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'red connector');
    await user.click(screen.getByRole('button', { name: 'Search by description' }));
    expect(await screen.findByText('Bin photo')).toBeInTheDocument();
    const results = screen.getByRole('list', { name: 'Possible photo matches' });
    expect(within(results).getByText('Garage')).toBeInTheDocument();
    await waitFor(() =>
      expect(results.querySelector('img')).toHaveAttribute(
        'src',
        `${connection.origin}/fixture-thumb.jpg`,
      ),
    );
    await user.click(within(results).getByRole('button', { name: 'Open original photo' }));
    expect(original).toHaveBeenCalledWith(connection, {
      thing: match.thingId,
      file: match.fileId,
      mime: 'image/heic',
    });
    await user.click(within(results).getByRole('button', { name: 'Open record' }));
    expect(await screen.findByRole('button', { name: 'QR and NFC label' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Possible photo matches' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('list', { name: 'Possible photo matches' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Describe what you are looking for' })).toHaveValue(
      'red connector',
    );
    expect(adapter.search).toHaveBeenCalledExactlyOnceWith(connection, {
      text: 'red connector',
      limit: 8,
    });
  });

  it('turns a search with no match into an add, prefilled and focused on the next item', async () => {
    const env = createFakeEnvironment({
      initialConnection: {
        id: 'https://kept.example.com|ibrahim|epoch-1',
        origin: 'https://kept.example.com',
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await screen.findByRole('button', { name: /Containers$/ });
    await user.type(screen.getByRole('searchbox', { name: 'Search inventory' }), 'Snow shovel');
    await user.click(await screen.findByRole('button', { name: /Add .*Snow shovel/ }));
    expect(screen.getByLabelText('Description')).toHaveValue('Snow shovel');
    // The destination is a one-line summary; the full picker opens only on Change.
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Room or box/ })).not.toBeInTheDocument();
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toHaveValue('');
  });

  it('finishes Add item with Save and returns to the box without a discard prompt', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(await screen.findByRole('textbox', { name: 'Description' }), 'Extension lead');
    await user.click(screen.getByRole('button', { name: 'Save item' }));

    expect(await screen.findByRole('heading', { name: 'Winter Box' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await screen.findByRole('button', { name: /^Extension lead/ })).toBeVisible();
  });

  it('guides a manual add without photos or NFC and makes its QR label available after sync', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    env.renderApp();
    await openWinterBox(user);
    await user.click(screen.getByRole('button', { name: 'Add to this container' }));
    // One screen: the description, the photo buttons and Save are all there from the start.
    expect(screen.getByLabelText('Description')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Camera' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save item' })).toBeDisabled();
    await user.type(screen.getByLabelText('Description'), 'Spare charger');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
    expect(scanTag).not.toHaveBeenCalled();
    expect(env.events.reservedLabelKeys).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: /^Spare charger/ }));
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));
    expect(await screen.findByRole('button', { name: 'Share QR label PDF' })).toBeVisible();
  });

  it('lists Add Item types alphabetically and filters them as you type', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
      lookupType: {
        id: '01911111-1111-7111-8111-111111111157',
        name: 'Hardware',
        fields: [],
      },
    });
    env.renderApp();
    const user = userEvent.setup();
    await openAddFromHome(user);
    await openAddDetails(user);
    const type = screen.getByRole('combobox', { name: 'Type' });
    const options = () => screen.getAllByRole('option').map((option) => option.textContent);

    await user.click(type);
    expect(options()).toEqual(['None', 'Hardware', 'Key']);
    await user.keyboard('ARD');
    expect(options()).toEqual(['Hardware']);
    await user.keyboard('{Enter}');
    expect(type).toHaveValue('Hardware');

    await user.click(type);
    await user.keyboard('unmatched');
    expect(screen.getByText('No matches')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(type).toHaveValue('Hardware');
    await user.click(type);
    await user.click(screen.getByRole('option', { name: 'None' }));
    expect(type).toHaveValue('None');
  });

  it('edits optional item fields in Details and syncs them after an offline save', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    const summary = await screen.findByText('Details', { selector: 'summary span' });
    expect(summary.closest('details')).not.toHaveAttribute('open');
    await openAddDetails(user);
    env.setOnline(false);
    await user.type(screen.getByLabelText('Description'), 'Workshop radio');
    await user.type(screen.getByLabelText('Model'), 'RX-50');
    await user.type(screen.getByLabelText('Serial number'), 'SN-008');
    await user.type(screen.getByLabelText('Barcode'), 'ASSET-42');
    await user.type(screen.getByLabelText('Colour'), 'Black');
    await user.click(screen.getByRole('button', { name: /Condition$/ }));
    await user.click(screen.getByRole('option', { name: 'Good' }));
    const manual = screen.getByLabelText('Manual URL');
    await user.type(manual, 'invalid');
    expect(screen.getByRole('button', { name: 'Save and add another' })).toBeDisabled();
    await user.clear(manual);
    await user.type(manual, 'https://example.com/manual');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeVisible();
    expect(screen.getByLabelText('Model')).toHaveValue('');
    expect(screen.getByLabelText('Serial number')).toHaveValue('');
    expect(screen.getByLabelText('Barcode')).toHaveValue('');
    expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);

    env.setOnline(true);
    act(() => env.emitAppState(true));
    expect(await screen.findByText('Synced: 1')).toBeVisible();
    expect(
      [...env.serverThings.values()].find(({ name }) => name === 'Workshop radio'),
    ).toMatchObject({
      model: 'RX-50',
      serial: 'SN-008',
      barcode: 'ASSET-42',
      colour: 'Black',
      condition: 'good',
      manualUrl: 'https://example.com/manual',
    });
  });

  it('puts AI assist after the description and photo and saves a UPC item from the bottom actions', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = env.adapters.transport.request;
    const transport = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (connection, path, options) =>
        path === capturePaths.scanResolve
          ? { outcome: 'barcode', barcode: { code: '036000291452', lookupEnabled: false } }
          : request(connection, path, options),
      );
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'available' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({
        name: JSON.stringify({ items: [{ name: 'Packing tape', quantity: 2 }] }),
      })),
    };
    const user = userEvent.setup();
    await setAppleCapturePreference(env, origin);
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));

    const nfc = screen.getByRole('button', { name: 'Start with NFC' });
    const upc = screen.getByRole('button', { name: 'Scan UPC' });
    const camera = screen.getByRole('button', { name: 'Camera' });
    const description = screen.getByRole('textbox', { name: 'Description' });
    const precedes = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(precedes(nfc, upc)).toBe(true);
    expect(precedes(upc, camera)).toBe(true);
    const unavailableAssist = screen.getByRole('button', { name: 'AI assist' });
    expect(unavailableAssist).toBeDisabled();
    expect(unavailableAssist).toHaveAccessibleDescription('Add a photo to get AI suggestions.');

    await user.click(upc);
    await user.type(screen.getByLabelText('UPC digits'), '036000291452');
    await user.click(screen.getByRole('button', { name: 'Check UPC' }));
    expect(await screen.findByText('UPC: 036000291452')).toBeVisible();
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Assign an NFC tag?' })).getByRole(
        'button',
        { name: 'Not now' },
      ),
    );

    const addPicture = screen.getByRole('button', { name: 'Add Picture' });
    const actions = addPicture.closest('.kept-capture-actions');
    if (!(actions instanceof HTMLElement)) throw new Error('Missing bottom capture actions');
    const save = within(actions).getByRole('button', { name: 'Save and add another' });
    expect(save).toBeDisabled();
    const input = actions.querySelector<HTMLInputElement>('input[type=file][capture=environment]');
    if (!input) throw new Error('Missing camera input for Add Picture');
    await user.upload(input, new File(['photo'], 'tape.jpg', { type: 'image/jpeg' }));
    const ai = screen.getByRole('button', { name: 'AI assist' });
    expect(precedes(camera, ai)).toBe(true);
    expect(precedes(description, ai)).toBe(true);
    expect(precedes(await screen.findByText('tape.jpg'), ai)).toBe(true);
    await user.click(ai);
    const accept = await screen.findByRole('button', { name: 'Accept all' });
    expect(precedes(ai, accept)).toBe(true);
    expect(description).toHaveValue('');
    const suggestions = within(screen.getByRole('list', { name: 'Suggestions' }));
    await user.click(suggestions.getByRole('button', { name: 'Edit Description' }));
    const suggestedName = suggestions.getByRole('textbox', { name: 'Description' });
    expect(suggestedName).toHaveFocus();
    expect(suggestedName).toHaveValue('Packing tape');
    await user.clear(suggestedName);
    await user.type(suggestedName, 'Clear packing tape');
    await user.keyboard('{Enter}');
    expect(description).toHaveValue('');
    await user.click(suggestions.getByRole('checkbox', { name: 'Quantity 2' }));
    await user.click(screen.getByRole('button', { name: 'Use 2 selected' }));
    expect(description).toHaveValue('Clear packing tape');
    expect(save).toBeEnabled();
    await user.click(save);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
    expect(transport).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.syncOps,
      expect.objectContaining({
        body: expect.objectContaining({
          ops: expect.arrayContaining([
            expect.objectContaining({
              payload: expect.objectContaining({
                name: 'Clear packing tape',
                barcode: '036000291452',
                quantity: '2',
              }),
            }),
          ]),
        }),
      }),
    );
  });

  it.each([
    { name: 'Key', manual: false, suggested: true },
    { name: 'Brass house key', manual: false, suggested: true },
    { name: 'Brass house key', manual: true, suggested: false },
    { name: 'Key ring', manual: false, suggested: false },
    { name: 'Allen key', manual: false, suggested: false },
  ])(
    'reviews the Key type for a photo of "$name" (type chosen: $manual)',
    async ({ name, manual, suggested }) => {
      const origin = 'https://kept.example.com';
      const manualTypeId = '01911111-1111-7111-8111-111111111157';
      const env = createFakeEnvironment({
        initialConnection: {
          id: `${origin}|ibrahim|epoch-1`,
          origin,
          account: 'ibrahim',
          epoch: 'epoch-1',
        },
        lookupType: { id: manualTypeId, name: 'Hardware', fields: [] },
      });
      env.adapters.captureAI = {
        status: vi.fn(async () => ({ apple: 'available' as const })),
        connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
        disconnect: vi.fn(async () => ({ revoked: true })),
        models: vi.fn(async () => []),
        suggest: vi.fn(async () => ({ name: JSON.stringify({ items: [{ name }] }) })),
      };
      const request = vi.spyOn(env.adapters.transport, 'request');
      const user = userEvent.setup();
      await setAppleCapturePreference(env, origin);
      env.renderApp();
      await openAddFromHome(user);
      if (manual) {
        await openAddDetails(user);
        await user.click(screen.getByRole('combobox', { name: 'Type' }));
        await user.click(screen.getByRole('option', { name: 'Hardware' }));
      }
      const picker = await waitFor(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[type=file][accept="image/*"][multiple]',
        );
        if (!input) throw new Error('Missing photo input');
        return input;
      });
      await user.upload(picker, new File(['photo'], 'item.jpg', { type: 'image/jpeg' }));
      await user.click(screen.getByRole('button', { name: 'AI assist' }));

      const accept = await screen.findByRole('button', { name: 'Accept all' });
      if (suggested) {
        const key = screen.getByRole('checkbox', { name: 'Type Key' });
        expect(key).not.toBeChecked();
        await openAddDetails(user);
        expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('None');
        await user.click(key);
        await user.click(screen.getByRole('button', { name: 'Use 1 selected' }));
        expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('Key');
        await user.type(screen.getByRole('textbox', { name: 'Description' }), name);
      } else {
        expect(screen.queryByRole('checkbox', { name: 'Type Key' })).not.toBeInTheDocument();
        await user.click(accept);
      }

      await saveAndAddAnother(user);
      expect(await screen.findByText('Synced: 1')).toBeVisible();
      const op = request.mock.calls.find(([, path]) => path === capturePaths.syncOps)?.[2]?.body;
      expect(op).toMatchObject({ ops: [{ payload: { name } }] });
      const expectedTypeId = suggested ? keyTypeId : manual ? manualTypeId : undefined;
      if (expectedTypeId)
        expect(op).toMatchObject({ ops: [{ payload: { typeId: expectedTypeId } }] });
      else
        expect(op).not.toMatchObject({
          ops: [{ payload: { typeId: keyTypeId } }],
        });
    },
  );

  it('uses a UPC visible in an AI photo reading to review sourced game details before saving', async () => {
    const origin = 'https://kept.example.com';
    const typeId = '01911111-1111-7111-8111-111111111111';
    const source = 'https://publisher.example.com/games/cedar-island';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
      lookupType: {
        id: typeId,
        name: 'Board game',
        fields: [
          {
            id: '01922222-2222-7222-8222-222222222222',
            key: 'min_age',
            label: 'Minimum age',
            labelKey: null,
            kind: 'number',
            unit: 'years',
            options: null,
            repeatable: false,
            required: false,
            secret: false,
            sort: 0,
            archivedAt: null,
            rowVersion: 1,
            source: { typeId, via: 'own' },
          },
        ],
      },
    });
    const lookup = vi.fn(async () => ({
      name: 'Cedar Island',
      facts: [
        { field: 'min_age', label: 'Minimum age', value: '10', source },
        { field: null, label: 'Genre', value: 'Strategy', source },
      ],
    }));
    env.adapters.captureAI = {
      lookupItem: lookup,
      status: vi.fn(async () => ({ apple: 'available' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({
        name: JSON.stringify({ items: [{ name: 'Cedar Island game', barcode: '036000291452' }] }),
      })),
    };
    const request = vi.spyOn(env.adapters.transport, 'request');
    const user = userEvent.setup();
    await setAppleCapturePreference(env, origin, true);
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await openAddDetails(user);
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(screen.getByRole('option', { name: 'Board game' }));
    const age = await screen.findByRole('textbox', { name: /Minimum age/ });
    const picker = document.querySelector<HTMLInputElement>(
      'input[type=file][accept="image/*"][multiple]',
    );
    if (!picker) throw new Error('Missing photo input');
    await user.upload(picker, new File(['photo'], 'game.jpg', { type: 'image/jpeg' }));
    await user.click(screen.getByRole('button', { name: 'AI assist' }));
    const accept = await screen.findByRole('button', { name: 'Accept all' });
    expect(lookup).toHaveBeenCalledWith(
      expect.anything(),
      {
        locationId: env.rooms[0]?.locationId,
        typeId,
        name: 'Cedar Island game',
        barcode: '036000291452',
      },
      expect.any(AbortSignal),
    );
    expect(screen.getAllByRole('link', { name: 'publisher.example.com' })[0]).toHaveAttribute(
      'href',
      source,
    );
    expect(age).toHaveValue('');
    const suggestions = within(screen.getByRole('list', { name: 'Suggestions' }));
    await user.click(suggestions.getByRole('button', { name: 'Edit Minimum age' }));
    const suggestedAge = suggestions.getByRole('textbox', { name: 'Minimum age' });
    expect(suggestedAge).toHaveValue('10');
    await user.clear(suggestedAge);
    expect(accept).toBeDisabled();
    await user.type(suggestedAge, 'twelve');
    expect(accept).toBeDisabled();
    await user.clear(suggestedAge);
    await user.type(suggestedAge, '12');
    await user.click(accept);
    expect(age).toHaveValue('12');
    expect(screen.getByLabelText('Description')).toHaveValue('Cedar Island');
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Genre: Strategy');
    expect(request.mock.calls.some(([, path]) => path === capturePaths.syncOps)).toBe(false);
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      expect.anything(),
      capturePaths.syncOps,
      expect.objectContaining({
        body: expect.objectContaining({
          ops: expect.arrayContaining([
            expect.objectContaining({
              payload: expect.objectContaining({ typeId, custom: { min_age: 12 } }),
            }),
          ]),
        }),
      }),
    );
  });

  it('attaches a copied photo from Clipboard and says so when there is none', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(screen.getByRole('button', { name: 'Add to this container' }));
    const read = vi.spyOn(navigator.clipboard, 'read');
    read.mockResolvedValueOnce([]);
    await user.click(screen.getByRole('button', { name: 'Clipboard' }));
    expect(await screen.findByText('Copy a photo first, then try again.')).toBeVisible();

    const image = new Blob(['png bytes'], { type: 'image/png' });
    read.mockResolvedValueOnce([
      { types: ['text/plain', 'image/png'], getType: async () => image } as never,
    ]);
    await user.click(screen.getByRole('button', { name: 'Clipboard' }));
    expect(await screen.findByText('clipboard-1.png')).toBeVisible();
    await user.type(screen.getByLabelText('Description'), 'Pasted lamp');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
  });

  it.each([
    ['interrupted', 'The NFC scan was interrupted. Try again.'],
    ['timeout', 'The scan timed out. Try again.'],
    ['unsupported', 'This tag does not support NDEF.'],
    ['busy', 'Finish the current NFC scan and try again.'],
    ['blank', 'This NFC tag is read-only. Try another tag.'],
  ])(
    'reports a tag-first %s result without reserving or writing a label',
    async (status, message) => {
      const origin = 'https://kept.example.com';
      const env = createFakeEnvironment({
        initialConnection: {
          id: `${origin}|ibrahim|epoch-1`,
          origin,
          account: 'ibrahim',
          epoch: 'epoch-1',
        },
      });
      const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
      env.pushScan(
        status === 'blank' ? { status, fingerprint: 'fp-1', writable: false } : { status },
      );
      const user = userEvent.setup();
      env.renderApp();
      await openAddFromHome(user);
      await user.click(await screen.findByRole('button', { name: 'Start with NFC' }));
      expect(await screen.findByText(message)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Start with NFC' })).toBeEnabled();
      expect(scanTag.mock.calls.map(([, input]) => input.mode)).toEqual(['read']);
      expect(env.events.reservedLabelKeys).toHaveLength(0);
    },
  );

  it('recovers a tag-first item after restarting before save', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    const request = env.adapters.transport.request;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation((connection, path, options) =>
      path === capturePaths.labelTags
        ? Promise.resolve({ configured: true })
        : request(connection, path, options),
    );
    const start = async (withPhoto = false) => {
      const boxes = await screen.findByRole('button', { name: '2 Containers' });
      await waitFor(() => expect(boxes).toBeEnabled());
      await openAddFromHome(user);
      if (withPhoto) {
        const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
        if (!input) throw new Error('Missing photos picker');
        await user.upload(input, new File(['photo'], 'clamp.jpg', { type: 'image/jpeg' }));
      }
      await user.click(await screen.findByRole('button', { name: 'Start with NFC' }));
    };
    const inspected = {
      fingerprint: 'fp-1',
      writable: true,
      capacity: 137,
      required: 35,
    };
    const view = env.renderApp();
    env.pushScan({ ...inspected, status: 'blank', occupied: false }, { status: 'written' });
    await start(true);
    await user.type(await screen.findByLabelText('Description'), 'Workshop clamp');
    view.unmount();
    env.renderApp();
    env.pushScan({ ...inspected, status: 'read', occupied: true, url: `${origin}/l/RSV234` });
    await start();
    expect(await screen.findByLabelText('Description')).toHaveValue('Workshop clamp');
    expect(screen.getByText('clamp.jpg')).toBeVisible();
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
  });

  it('does not write a used tag when overwrite is declined', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    env.pushScan({
      status: 'read',
      url: `${origin}/l/7KQ4MZ`,
      fingerprint: 'first',
      writable: true,
    });
    const user = userEvent.setup();
    env.renderApp();
    await screen.findByRole('button', { name: '2 Containers' });
    await openAddFromHome(user);
    await user.click(await screen.findByRole('button', { name: 'Start with NFC' }));
    expect(await screen.findByText(/Currently linked to:/)).toHaveTextContent('Winter Box');
    await user.click(screen.getByRole('button', { name: 'Overwrite NFC tag' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Overwrite NFC tag?' });
    await user.click(within(confirm).getByRole('button', { name: 'Use another NFC tag' }));
    expect(await screen.findByText('Use another NFC tag')).toBeVisible();
    expect(scanTag.mock.calls.map(([, input]) => input.mode)).toEqual(['read']);
  });

  it('uses the same form for a new UPC and opens the existing item on a repeat scan', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = env.adapters.transport.request;
    const readChoice = vi.spyOn(env.adapters.outbox, 'getValue');
    const queued = vi.fn();
    let existing: { id: string; locationId: string; kind: 'thing' } | undefined;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async (connection, path, options) => {
        if (path === capturePaths.scanResolve) {
          return existing
            ? { outcome: 'open', target: existing }
            : { outcome: 'barcode', barcode: { code: '036000291452', lookupEnabled: false } };
        }
        if (path === capturePaths.labelQueue) {
          queued(options?.body);
          return { items: [] };
        }
        if (existing && path === inventoryPaths.thing(existing.id))
          return { ...(await request<ThingView>(connection, path, options)), hasRfidTag: false };
        if (path === capturePaths.syncOps) {
          const body = options?.body as
            | {
                ops: { clientId: string; locationId: string; payload: { barcode?: string } }[];
              }
            | undefined;
          const op = body?.ops[0];
          expect(op?.payload.barcode).toBe('036000291452');
          if (op) existing = { id: op.clientId, locationId: op.locationId, kind: 'thing' };
        }
        return request(connection, path, options);
      },
    );
    const user = userEvent.setup();
    env.renderApp();
    await screen.findByRole('button', { name: '2 Containers' });
    await openAddFromHome(user);
    const enter = async (text: string) => {
      await user.click(await screen.findByRole('button', { name: 'Scan UPC' }));
      await user.type(screen.getByLabelText('UPC digits'), text);
      await user.click(screen.getByRole('button', { name: 'Check UPC' }));
    };
    await enter('036000291452');
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Assign an NFC tag?' })).getByRole(
        'button',
        { name: 'Not now' },
      ),
    );
    await user.type(await screen.findByLabelText('Description'), 'UPC fixture');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Queue label' }));
    expect(await screen.findByText('Added to print queue.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View print queue' })).toBeVisible();
    expect(queued).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'add', recordId: existing?.id }),
    );
    await enter('0036000291452');
    expect(await screen.findByRole('heading', { name: 'UPC fixture' })).toBeVisible();
    await waitFor(() =>
      expect(readChoice).toHaveBeenCalledWith(
        expect.objectContaining({ origin }),
        `upc-tag-offered:${existing?.id}`,
      ),
    );
    expect(screen.queryByRole('alertdialog', { name: 'Assign an NFC tag?' })).toBeNull();
  });

  it('offers NFC once for an untagged item opened from Scan and skips a registered tag', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const box = env.serverThings.get(env.boxId);
    if (!box) throw new Error('Missing Winter Box fixture');
    const request = env.adapters.transport.request;
    const readChoice = vi.spyOn(env.adapters.outbox, 'getValue');
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(async (conn, path, options) => {
      if (path === capturePaths.scanResolve) {
        const text = (options?.body as { text?: string } | undefined)?.text;
        if (text === '012345678905')
          return { outcome: 'barcode', barcode: { code: text, lookupEnabled: false } };
        const id = text === '036000291452' ? env.boxId : env.spareBoxId;
        return { outcome: 'open', target: { kind: 'thing', id, locationId: box.locationId } };
      }
      if ([inventoryPaths.thing(env.boxId), inventoryPaths.thing(env.spareBoxId)].includes(path))
        return {
          ...(await request<ThingView>(conn, path, options)),
          hasRfidTag: path === inventoryPaths.thing(env.spareBoxId),
        };
      return request(conn, path, options);
    });
    const user = userEvent.setup();
    const view = env.renderApp();
    async function scan(code: string) {
      await user.click(
        within(await screen.findByRole('navigation')).getByRole('button', { name: 'Scan' }),
      );
      await user.type(screen.getByLabelText('Type the code'), code);
      await user.click(screen.getByRole('button', { name: 'Open label' }));
    }
    await scan('036000291452');
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Assign an NFC tag?' })).getByRole(
        'button',
        { name: 'Assign NFC tag' },
      ),
    );
    expect(await screen.findByRole('button', { name: 'Inspect NFC tag' })).toBeVisible();

    view.unmount();
    readChoice.mockClear();
    env.renderApp();
    await scan('036000291452');
    await screen.findByRole('heading', { name: 'Winter Box' });
    await waitFor(() =>
      expect(readChoice).toHaveBeenCalledWith(connection, `upc-tag-offered:${env.boxId}`),
    );
    expect(screen.queryByRole('alertdialog', { name: 'Assign an NFC tag?' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await scan('04252614');
    await screen.findByRole('heading', { name: 'Spare Box' });
    expect(screen.queryByRole('alertdialog', { name: 'Assign an NFC tag?' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await scan('012345678905');
    await user.click(await screen.findByRole('button', { name: 'Add item' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Assign an NFC tag?' })).getByRole(
        'button',
        { name: 'Assign NFC tag' },
      ),
    );
    expect(screen.getByText('UPC: 012345678905')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Write new NFC tag' })).toBeVisible(),
    );
  });

  it('gives a new item a scanned blank label or a newly written NFC tag, claimed at sync', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = vi.spyOn(env.adapters.transport, 'request');
    const scanTag = vi.spyOn(env.adapters.nfc, 'scanTag');
    const user = userEvent.setup();
    env.renderApp();
    const boxes = await screen.findByRole('button', { name: '2 Containers' });
    await waitFor(() => expect(boxes).toBeEnabled());
    await openAddFromHome(user);
    await user.type(screen.getByLabelText('Description'), 'Camera');
    await openItemLabelPicker(user);

    // A tag that already belongs to something is refused; a blank label of this location is taken.
    env.pushScan(
      { status: 'read', url: `${origin}/l/7KQ4MZ` },
      { status: 'read', url: `${origin}/l/BNK234` },
    );
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    expect(
      await screen.findByText(/already on .*Winter Box.*Use a blank label/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    expect(await screen.findByText(/Scanned label\. It opens this item/)).toBeInTheDocument();
    expect(screen.getByText('BNK234')).toBeInTheDocument();
    await saveAndAddAnother(user);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.anything(),
        capturePaths.syncOps,
        expect.objectContaining({
          body: expect.objectContaining({
            ops: [
              expect.objectContaining({
                payload: expect.objectContaining({ name: 'Camera', claimCode: 'BNK234' }),
              }),
            ],
          }),
        }),
      ),
    );
    // The next item starts without a label.
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    expect(screen.queryByText('BNK234')).not.toBeInTheDocument();

    // Scanning a writable blank tag leads straight to writing without a second inspection.
    await user.type(screen.getByLabelText('Description'), 'Lens');
    await openItemLabelPicker(user);
    env.pushScan(
      {
        status: 'blank',
        fingerprint: 'fp-1',
        occupied: false,
        writable: true,
        capacity: 137,
      },
      { status: 'written' },
    );
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    expect(await screen.findByText('This tag is blank and ready to write.')).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Write and verify' }));
    expect(await screen.findByText(/NFC tag written and verified/)).toBeInTheDocument();
    expect(
      scanTag.mock.calls.slice(-2).map(([, input]) => [input.mode, input.url, input.fingerprint]),
    ).toEqual([
      ['read', undefined, undefined],
      ['write', `${origin}/l/RSV234`, 'fp-1'],
    ]);
    expect(env.events.reservedLabelKeys).toHaveLength(1);
    expect(env.events.reservedLabelKeys[0]).toEqual(expect.any(String));
    await saveAndAddAnother(user);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.anything(),
        capturePaths.syncOps,
        expect.objectContaining({
          body: expect.objectContaining({
            ops: [
              expect.objectContaining({
                payload: expect.objectContaining({ name: 'Lens', claimCode: 'RSV234' }),
              }),
            ],
          }),
        }),
      ),
    );
  });

  it('makes a new QR label for an item, and labels an item that is not a box', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Watch');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText(/New QR label\. Share it to print/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Label size/ }));
    await user.click(screen.getByRole('option', { name: '50 × 30 mm' }));
    await user.click(screen.getByRole('button', { name: 'Share QR label PDF' }));
    expect(env.events.sharedLabelPdfs).toEqual([
      {
        url: `${origin}/l/RSV234`,
        identifier: 'GEN-RSV2-8100',
        name: 'Watch',
        widthMm: 50,
        heightMm: 30,
      },
    ]);
    // Removing the label and choosing again keeps the code already shared.
    await user.click(screen.getByRole('button', { name: 'Remove label' }));
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText('RSV234')).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(1);
    await saveAndAddAnother(user);
    expect(await screen.findByText('Synced: 1')).toBeInTheDocument();

    // An item that is not a box has its own label screen, opened from the item.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: /^Watch/ }));
    expect(await screen.findByRole('heading', { name: 'Watch' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Find this box' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'QR and NFC label' }));
    await user.click(screen.getByRole('button', { name: 'Share QR label PDF' }));
    expect(env.events.sharedLabelPdfs.at(-1)).toEqual({
      url: `${origin}/l/RSV234`,
      identifier: 'GEN-RSV2-8100',
      name: 'Watch',
      widthMm: 76.2,
      heightMm: 50.8,
    });
  });

  it('offers a reserved label again after a draft is discarded, instead of reserving another', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText(/New QR label\. Share it to print/)).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove label' }));

    // Discarding the draft leaves the reserved code unused; the next form takes it back.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Discard draft' }));
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Necklace');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText('RSV234')).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(1);
  });

  it('recovers an unverified write by scanning its tag and keeps its code out of the reuse pool', async () => {
    const origin = 'https://kept.example.com';
    const connection = {
      id: `${origin}|ibrahim|epoch-1`,
      origin,
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    env.pushScan(
      {
        status: 'inspected',
        fingerprint: 'tag-contents',
        writable: true,
        capacity: 137,
        required: 36,
      },
      { status: 'write_unverified' },
    );
    await user.click(screen.getByRole('button', { name: 'Write new NFC tag' }));
    await user.click(await screen.findByRole('button', { name: 'Write and verify' }));
    await screen.findByText(/Writing was interrupted/);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Discard draft' }));

    await user.click(screen.getByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    env.pushScan({ status: 'read', url: `${origin}/l/RSV234` });
    await user.click(screen.getByRole('button', { name: 'Scan NFC tag' }));
    await screen.findByText(/Scanned label\. It opens this item once the item syncs/);
    expect(
      JSON.parse((await env.adapters.outbox.getValue(connection, 'reservedLabelsV2')) ?? '{}'),
    ).toEqual({});
  });

  it('keeps a reserved code for the next tag when the write never started', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    const inspected = {
      status: 'inspected',
      fingerprint: 'tag-contents',
      writable: true,
      capacity: 137,
      required: 36,
    };
    env.pushScan(inspected, { status: 'cancelled', writeStarted: false }, inspected, {
      status: 'written',
      writeStarted: true,
    });
    await user.click(screen.getByRole('button', { name: 'Write new NFC tag' }));
    await user.click(await screen.findByRole('button', { name: 'Write and verify' }));
    await screen.findByText('Scan cancelled.');
    await user.click(screen.getByRole('button', { name: 'Write new NFC tag' }));
    await user.click(await screen.findByRole('button', { name: 'Write and verify' }));
    await screen.findByText(/NFC tag written and verified/);
    expect(env.events.reservedLabelKeys).toHaveLength(1);
  });

  it('shelves a late reservation for the next capture without opening the NFC reader', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    const request = env.adapters.transport.request;
    const gate = Promise.withResolvers<void>();
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(
      async (connection, path, options) => {
        const response = await request(connection, path, options);
        if (path === capturePaths.labelReserve) await gate.promise;
        return response;
      },
    );
    const scan = vi.spyOn(env.adapters.nfc, 'scanTag');
    const user = userEvent.setup();
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'Write new NFC tag' }));
    await waitFor(() => expect(env.events.reservedLabelKeys).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(await screen.findByRole('button', { name: 'Discard draft' }));
    await screen.findByRole('button', { name: 'Add to this container' });
    await act(async () => gate.resolve());
    expect(scan).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Add to this container' }));
    await user.type(screen.getByLabelText('Description'), 'Ring');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText('RSV234')).toBeInTheDocument();
    expect(env.events.reservedLabelKeys).toHaveLength(1);
  });

  it('asks before a label is left behind by a review of several items, and keeps it for the next item', async () => {
    const origin = 'https://kept.example.com';
    const env = createFakeEnvironment({
      initialConnection: {
        id: `${origin}|ibrahim|epoch-1`,
        origin,
        account: 'ibrahim',
        epoch: 'epoch-1',
      },
    });
    env.adapters.captureAI = {
      status: vi.fn(async () => ({ apple: 'available' as const })),
      connect: vi.fn(async () => ({ account: 'ibrahim@kept.test' })),
      disconnect: vi.fn(async () => ({ revoked: true })),
      models: vi.fn(async () => []),
      suggest: vi.fn(async () => ({ name: '' })),
      serverProposals: vi.fn(async () => ({
        items: [{ name: 'Lights' }, { name: 'Tinsel' }],
      })),
    };
    const user = userEvent.setup();
    // These read the server's suggestions: this iPhone opts into the server's API key.
    await env.adapters.outbox.setValue(
      { id: `${origin}|ibrahim|epoch-1` } as Connection,
      'defaultPhotoAI',
      'server',
    );
    env.renderApp();
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Add to this container' }));
    const picker = document.querySelector<HTMLInputElement>(
      'input[type=file][accept="image/*"][multiple]',
    );
    if (!picker) throw new Error('Photo input is missing');
    await user.upload(picker, new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' }));
    await user.type(screen.getByLabelText('Description'), 'Holiday supplies');
    await openItemLabelPicker(user);
    await user.click(screen.getByRole('button', { name: 'New QR label' }));
    expect(await screen.findByText('RSV234')).toBeInTheDocument();

    // Declining keeps the draft, the photo and the label exactly as they were.
    await user.click(await screen.findByRole('button', { name: 'AI assist' }));
    expect(await screen.findByText('The photos may show 1 more item.')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Review multiple items' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryAllByText('Photo review')).toHaveLength(0);
    expect(screen.getByLabelText('Description')).toHaveValue('Holiday supplies');
    expect(screen.getByText('RSV234')).toBeInTheDocument();

    // Confirming reviews both items without the label, which stays for the next item.
    await user.click(screen.getByRole('button', { name: 'Review multiple items' }));
    await user.click(await screen.findByRole('button', { name: 'Review items' }));
    expect((await screen.findAllByText('Photo review')).length).toBeGreaterThan(0);
  });

  it('starts Add where the last item was added, not at a box only opened', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const user = userEvent.setup();
    const destination = () =>
      (screen.getByText('Destination').closest('.kept-destination') as HTMLElement).textContent;
    const openAdd = async () => {
      await openAddFromHome(user);
    };
    const first = env.renderApp();
    // Opening a box is not adding to it: Add still starts at Unplaced.
    await openWinterBox(user);
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    await openAdd();
    expect(destination()).toContain('Home › Unplaced');
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: /Room or box/ }));
    await user.click(await screen.findByRole('option', { name: 'Garage' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.type(screen.getByLabelText('Description'), 'Scarf');
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();
    await waitFor(async () =>
      expect(
        JSON.parse((await env.adapters.outbox.getValue(connection, 'lastAddDestination')) ?? '{}'),
      ).toMatchObject({ id: env.rooms[0]?.id, kind: 'place' }),
    );

    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Home' }));
    await openAdd();
    expect(destination()).toContain('Home › Garage');
    first.unmount();

    // It is remembered across a relaunch.
    env.renderApp();
    await openAdd();
    await waitFor(() => expect(destination()).toContain('Home › Garage'));
  });

  it('saves from one screen, keeps Action and categories, and offers recent destinations under Change', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const electrical: Tag = {
      id: 'electrical',
      name: 'Electrical',
      ownerAccountId: 'acc-1',
      rowVersion: 1,
      colour: null,
    };
    const env = createFakeEnvironment({ tags: [electrical], initialConnection: connection });
    await env.adapters.outbox.setValue(
      connection,
      'recentDestinations',
      JSON.stringify(['11111111-1111-7111-8111-111111111111']),
    );
    const user = userEvent.setup();
    const destination = () =>
      (screen.getByText('Destination').closest('.kept-destination') as HTMLElement).textContent;
    env.renderApp();
    await openAddFromHome(user);
    expect(destination()).toContain('Home › Unplaced');
    // Recent destinations sit under Change; picking one closes the picker.
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.queryByRole('button', { name: /Recent destinations/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Garage › Winter Box' }));
    expect(destination()).toContain('Home › Garage › Winter Box');

    await openAddDetails(user);
    await user.click(screen.getByRole('button', { name: /Action/ }));
    await user.click(await screen.findByRole('option', { name: 'Add contents' }));
    await user.click(screen.getByText('Categories'));
    await user.click(await screen.findByRole('checkbox', { name: /Electrical/ }));
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Extension cord');
    // Saving needs no trip through a label step.
    await saveAndAddAnother(user);
    expect(await screen.findByText('Saved on device.')).toBeInTheDocument();

    // The form clears and focus returns to the description for the next item.
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Description' })).toHaveFocus());
    expect(screen.getByRole('button', { name: /Action/ })).toHaveTextContent('Add contents');
    expect(screen.getByRole('button', { name: 'Remove category Electrical' })).toBeInTheDocument();
    expect(destination()).toContain('Home › Garage › Winter Box');

    const description = screen.getByRole('textbox', { name: 'Description' });
    await user.type(description, 'Unsaved item');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const discard = await screen.findByRole('alertdialog', { name: 'Discard this draft?' });
    await user.click(within(discard).getByRole('button', { name: 'Cancel' }));
    expect(description).toHaveValue('Unsaved item');
    await user.clear(description);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: 'Add manually' })).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('retries only unsaved box contents after a partial storage failure', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    let boxes = 0;
    vi.spyOn(env.adapters.transport, 'request').mockImplementation(async (conn, path, options) => {
      if (path !== inventoryPaths.things || options?.method !== 'POST')
        return request(conn, path, options);
      const body = options.body as { id: string; name: string };
      const box = { ...env.serverThings.get(env.boxId), ...body, shortCode: 'NEWBOX' };
      boxes += 1;
      env.serverThings.set(body.id, box);
      return box as never;
    });
    const save = env.adapters.outbox.save.bind(env.adapters.outbox);
    const names: string[] = [];
    let attempts = 0;
    vi.spyOn(env.adapters.outbox, 'save').mockImplementation(async (conn, input) => {
      if (++attempts === 2) throw new StorageFullError();
      await save(conn, input);
      names.push((JSON.parse(input.payload) as { name: string }).name);
    });
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    await user.click(await screen.findByRole('button', { name: 'Add container' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Contents (optional)' }),
      'First{Enter}Second',
    );
    await user.click(screen.getByRole('button', { name: 'Create container' }));
    expect(
      await screen.findByText(/container was created, but its contents could not be saved/),
    ).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Contents (optional)' })).toHaveValue('Second');
    await user.click(screen.getByRole('button', { name: 'Save contents' }));
    await waitFor(() => expect(names).toEqual(['First', 'Second']));
    expect(boxes).toBe(1);
  });

  it('creates a home automation container and saves its pairing code through the secrets API', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const fixture = { initialConnection: connection, secrets: false };
    const env = createFakeEnvironment(fixture);
    const locationId = env.rooms[0]?.locationId as string;
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    let id = '';
    let code = '';
    const type = {
      id: 'type-home-automation',
      builtinKey: HOME_AUTOMATION_TYPE_KEY,
      name: null,
      icon: 'lucide:house-wifi',
    };
    const spy = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (conn, path, options) => {
        if (path === inventoryPaths.things && options?.method === 'POST') {
          const body = options.body as CreateThingBody & { id: string };
          id = body.id;
          const box = {
            ...env.serverThings.get(env.boxId),
            ...body,
            type,
            fields: [{ id: 'field-zwave', key: 'zwave_dsk', secret: true, archivedAt: null }],
          };
          env.serverThings.set(id, box);
          return box as never;
        }
        if (
          id &&
          path === inventoryPaths.thingSecret(id, 'zwave_dsk') &&
          options?.method === 'PUT'
        ) {
          code = (options.body as { value: string }).value;
          const box = env.serverThings.get(id);
          if (!box) throw new Error('Missing container');
          box.secrets = [{ fieldKey: 'zwave_dsk', label: null, set: true, canReveal: true }];
          return undefined as never;
        }
        if (id && path === inventoryPaths.thingSecretReveal(id, 'zwave_dsk')) {
          return {
            value: code,
            revealedUntil: new Date(Date.now() + 30_000).toISOString(),
          } as never;
        }
        if (path === paths.locationModules(locationId) && options?.method === 'POST') {
          expect(options.body).toEqual({ module: 'secrets', enabled: true });
          fixture.secrets = true;
          return undefined as never;
        }
        return request(conn, path, options);
      });
    const user = userEvent.setup();
    env.renderApp();
    await openAddFromHome(user);
    const addContainer = await screen.findByRole('button', { name: 'Add container' });
    await waitFor(() => expect(addContainer).toBeEnabled());
    await user.click(addContainer);
    await user.click(await screen.findByRole('button', { name: /Container type/ }));
    await user.click(screen.getByRole('option', { name: 'Home automation' }));
    await user.type(screen.getByLabelText('Container name (optional)'), 'Smart home hub');
    await user.type(screen.getByLabelText('Model'), 'Hub 2');
    await user.click(screen.getByRole('button', { name: /Smart home standards/ }));
    await user.click(screen.getByRole('option', { name: 'Z-Wave' }));
    await user.keyboard('{Escape}');
    await user.type(screen.getByLabelText('Smart home features'), 'Repeater');
    await user.click(screen.getByRole('button', { name: 'Create container' }));
    expect(spy).toHaveBeenCalledWith(
      connection,
      inventoryPaths.things,
      expect.objectContaining({
        body: expect.objectContaining({
          typeId: type.id,
          model: 'Hub 2',
          custom: { smart_home_protocols: ['Z-Wave'], smart_home_features: 'Repeater' },
        }),
      }),
    );
    await screen.findByRole('heading', { name: 'Smart home hub' });
    await user.click(
      await screen.findByRole('button', { name: 'Turn on Passwords and codes here' }),
    );
    const row = await screen.findByRole('listitem', { name: 'Z-Wave DSK or PIN' });
    await user.click(within(row).getByRole('button', { name: 'Set a value' }));
    await user.type(within(row).getByLabelText('Z-Wave DSK or PIN'), '00042');
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    expect(spy).toHaveBeenCalledWith(connection, inventoryPaths.thingSecret(id, 'zwave_dsk'), {
      method: 'PUT',
      body: { value: '00042' },
    });
    expect(screen.queryByText('00042')).toBeNull();
    await user.click(await within(row).findByRole('button', { name: 'Reveal' }));
    expect(await within(row).findByText('00042')).toBeVisible();
    act(() => env.emitAppState(false));
    expect(screen.queryByText('00042')).toBeNull();
    act(() => env.emitAppState(true));
    expect(screen.queryByText('00042')).toBeNull();
  });

  it('creates a container from the list, or goes on to add items from the Add form', async () => {
    const connection = {
      id: 'https://kept.example.com|ibrahim|epoch-1',
      origin: 'https://kept.example.com',
      account: 'ibrahim',
      epoch: 'epoch-1',
    };
    const env = createFakeEnvironment({ initialConnection: connection });
    const request = env.adapters.transport.request.bind(env.adapters.transport);
    let created = 0;
    const spy = vi
      .spyOn(env.adapters.transport, 'request')
      .mockImplementation(async (conn, path, options) => {
        if (path !== inventoryPaths.things || options?.method !== 'POST')
          return request(conn, path, options);
        const body = options.body as { id: string; name: string; placeId?: string };
        const box = {
          ...(env.serverThings.get(env.boxId) as Record<string, unknown>),
          id: body.id,
          name: body.name,
          placeId: body.placeId ?? null,
          shortCode: `NEWB0${++created}`,
        };
        env.serverThings.set(body.id, box);
        return box as never;
      });
    const syncedNames = () =>
      spy.mock.calls.flatMap(([, path, options]) =>
        path === capturePaths.syncOps
          ? ((
              options?.body as
                | { ops: { payload: { name: string; quantity?: string; target: object } }[] }
                | undefined
            )?.ops.map(({ payload }) => [payload.name, payload.quantity ?? null]) ?? [])
          : [],
      );
    const user = userEvent.setup();
    env.renderApp();
    const openBoxForm = async () => {
      await openAddFromHome(user);
      const addBox = await screen.findByRole('button', { name: 'Add container' });
      await waitFor(() => expect(addBox).toBeEnabled());
      await user.click(addBox);
    };

    await user.click(await screen.findByRole('button', { name: '2 Containers' }));
    const header = (await screen.findByRole('heading', { name: 'Containers' })).closest(
      '.kept-screen-header',
    );
    if (!(header instanceof HTMLElement)) throw new Error('Missing Containers header');
    await user.click(within(header).getByRole('button', { name: 'New container' }));
    expect(screen.getByRole('heading', { name: 'New container' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Containers' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'New container' }));
    await user.type(screen.getByRole('textbox', { name: 'Container name (optional)' }), 'Cables');
    await user.click(screen.getByRole('button', { name: /Container type/ }));
    expect(screen.getByRole('option', { name: '27-gallon tote' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Cabinet' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Drawer' })).toBeVisible();
    await user.click(screen.getByRole('option', { name: 'Toolbox' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Contents (optional)' }),
      '3 x HDMI cable{Enter}Power strip',
    );
    expect(screen.getByText('2 items go in the container.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Create container' }));
    expect(
      spy.mock.calls.some(
        ([, path, options]) =>
          path === inventoryPaths.things &&
          options?.method === 'POST' &&
          (options.body as { typeId?: string }).typeId === 'type-toolbox',
      ),
    ).toBe(true);
    expect(await screen.findByRole('heading', { name: 'Cables' })).toBeInTheDocument();
    await waitFor(() =>
      expect(syncedNames()).toEqual(
        expect.arrayContaining([
          ['HDMI cable', '3'],
          ['Power strip', null],
        ]),
      ),
    );

    // Or the box is made and Add item opens with it as the destination; Back returns to it.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Containers' })).toBeVisible();
    await openBoxForm();
    await user.type(screen.getByRole('textbox', { name: 'Container name (optional)' }), 'Tools');
    await user.click(screen.getByRole('button', { name: 'Create container and add items' }));
    expect(await screen.findByRole('heading', { name: 'Adding to container' })).toBeInTheDocument();
    expect(
      (screen.getByText('Destination').closest('.kept-destination') as HTMLElement).textContent,
    ).toContain('Tools');
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'New container' }));
    await user.type(screen.getByRole('textbox', { name: 'Container name' }), 'Hardware');
    await user.click(screen.getByRole('button', { name: /Container type/ }));
    await user.click(screen.getByRole('option', { name: 'Small Parts Bin' }));
    await user.click(screen.getByRole('button', { name: 'Create container' }));
    expect(
      (screen.getByText('Destination').closest('.kept-destination') as HTMLElement).textContent,
    ).toContain('Hardware');
    expect(spy).toHaveBeenCalledWith(
      connection,
      inventoryPaths.things,
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ name: 'Hardware', typeId: 'type-small-parts-bin' }),
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Tools' })).toBeInTheDocument();
  });
});
