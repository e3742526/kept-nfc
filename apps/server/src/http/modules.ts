import {
  effectiveModules,
  isModuleId,
  MODULES,
  type ModuleId,
  type Preset,
  presetModules,
} from '@kept/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { Pools } from '../db/pools.js';
import { locationModules, locations } from '../db/schema/index.js';
import { type Scope, type Tx, withScope } from '../db/scope.js';
import { AppError, notFound, unauthenticated } from './errors.js';

// Module gating. A route declares `config: { module: 'vehicles' }`; this
// preHandler resolves the target location and refuses the request when that module is off
// there: 404 `module_off` for a read, 409 `module_off` for a write. A location the user can't
// see is a plain 404 `not_found`, so gating never tells an outsider which modules a location has.

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The module this route belongs to; absent for core routes. */
    module?: ModuleId;
    /** For routes whose location isn't in `params.locationId`, the body's `location_id` /
     * `locationId` or `query.locationId` (direct access such as `/api/v1/things/{id}`): resolve
     * it, or return null when there is none the user can see. See locationOfThing() and co. */
    moduleLocation?: (req: FastifyRequest, tx?: Tx) => string | null | Promise<string | null>;
  }
  interface FastifyRequest {
    /** The signed-in user's scope, set by the session preHandler; null when none. */
    scope: Scope | null;
  }
}

/** The location's effective modules, or null when the user can't see the location. */
export type ModuleLoader = (
  req: FastifyRequest,
  module: ModuleId,
  resolve: (tx?: Tx) => Promise<string | null>,
) => Promise<ReadonlySet<ModuleId> | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ModuleLocation = NonNullable<import('fastify').FastifyContextConfig['moduleLocation']>;
const txAwareLocations = new WeakSet<ModuleLocation>();
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The location a gated request is about: the route's own resolver, else `params.locationId`,
 * then the body's `location_id` or `locationId` (step 2's JSON is camelCase), then
 * `query.locationId` (a list filtered to one location). */
async function targetLocation(req: FastifyRequest, tx?: Tx): Promise<string | null> {
  const custom = req.routeOptions.config.moduleLocation;
  if (custom) return custom(req, tx);
  const params = req.params as { locationId?: unknown } | undefined;
  const body = req.body as { location_id?: unknown; locationId?: unknown } | undefined;
  const query = req.query as { locationId?: unknown } | undefined;
  const found = params?.locationId ?? body?.location_id ?? body?.locationId ?? query?.locationId;
  return typeof found === 'string' ? found : null;
}

/** Tables whose rows name their location, for the moduleLocation resolvers below. */
const LOCATED = {
  things: sql`public.things`,
  places: sql`public.places`,
  meters: sql`public.meters`,
} as const;

/**
 * A `moduleLocation` resolver for routes addressed by a row id (`/api/v1/things/:id`): reads the
 * row's location as the request's user, so a row the user
 * can't see resolves to null (a plain 404, never `module_off`). `param` names the route param
 * holding the id.
 */
export function locationOf(
  pools: Pick<Pools, 'app'>,
  table: keyof typeof LOCATED,
  param = 'id',
): ModuleLocation {
  const resolve: ModuleLocation = async (req, txn) => {
    const id = (req.params as Record<string, unknown> | undefined)?.[param];
    if (!req.scope || typeof id !== 'string' || !UUID.test(id)) return null;
    const read = async (tx: Tx) => {
      const { rows } = await tx.execute<{ location_id: string }>(
        sql`SELECT location_id FROM ${LOCATED[table]} WHERE id = ${id.toLowerCase()}`,
      );
      return rows[0]?.location_id ?? null;
    };
    return txn ? read(txn) : withScope(pools.app, req.scope, read);
  };
  txAwareLocations.add(resolve);
  return resolve;
}

export const locationOfThing = (pools: Pick<Pools, 'app'>, param = 'id') =>
  locationOf(pools, 'things', param);
export const locationOfPlace = (pools: Pick<Pools, 'app'>, param = 'id') =>
  locationOf(pools, 'places', param);
export const locationOfMeter = (pools: Pick<Pools, 'app'>, param = 'id') =>
  locationOf(pools, 'meters', param);

export function modulePreHandler(load: ModuleLoader): preHandlerAsyncHookHandler {
  return async function moduleGate(req) {
    const module = req.routeOptions.config.module;
    if (!module) return;
    if (!isModuleId(module)) {
      throw new Error(`route ${req.routeOptions.url} declares unknown module ${module}`);
    }
    const on = await load(req, module, async (tx) => {
      const locationId = await targetLocation(req, tx);
      return locationId && UUID.test(locationId) ? locationId.toLowerCase() : null;
    });
    if (!on) throw notFound();
    if (!on.has(module)) {
      throw READS.has(req.method)
        ? new AppError('module_off', 404)
        : new AppError('module_off', 409);
    }
  };
}

/** Whether an AI provider is resolved for a location. */
/** Whether a provider resolves for the caller in the location for an AI task: extraction (a photo
 * model, AI capture) when `task` is left out, or the assistant's chat model. */
export type ProviderResolver = (
  tx: Tx,
  locationId: string,
  task?: 'extraction' | 'assistant',
) => Promise<boolean>;

const noProvider: ProviderResolver = async () => false;

/** Step 3 (D191): a provider resolves for the caller in the location (the provider cascade,
 * `kept.ai_provider_resolved`, 0201): AI capture follows a photo model and the assistant a chat
 * model, in any preset. */
export const dbProviderResolved: ProviderResolver = async (tx, locationId, task = 'extraction') => {
  const { rows } = await tx.execute<{ ok: boolean }>(
    sql`SELECT kept.ai_provider_resolved(${locationId}, ${task}) AS ok`,
  );
  return rows[0]?.ok === true;
};

/** Apply the location's configured overrides before resolving module dependencies. */
export function configuredLocationModules(
  preset: Preset,
  overrides: readonly { module: string; enabled: boolean }[],
): Set<string> {
  const enabled = presetModules(preset) as Set<string>;
  for (const row of overrides) {
    if (row.enabled) enabled.add(row.module);
    else enabled.delete(row.module);
  }
  return enabled;
}

/** The location's enabled set: its preset's modules, then its `location_modules` rows on top. */
export async function locationModuleSet(
  tx: Tx,
  locationId: string,
  providerResolved: ProviderResolver = noProvider,
): Promise<Set<ModuleId> | null> {
  const rows = await tx
    .select({
      preset: locations.preset,
      module: locationModules.module,
      enabled: locationModules.enabled,
    })
    .from(locations)
    .leftJoin(locationModules, eq(locationModules.locationId, locations.id))
    .where(eq(locations.id, locationId));
  const loc = rows[0];
  if (!loc) return null;
  const overrides = rows.flatMap((row) =>
    row.module === null || row.enabled === null
      ? []
      : [{ module: row.module, enabled: row.enabled }],
  );
  return effectiveModules(configuredLocationModules(loc.preset as Preset, overrides), {
    providerResolved: await providerResolved(tx, locationId, 'extraction'),
    assistantResolved: await providerResolved(tx, locationId, 'assistant'),
  });
}

/** Resolve the record and its module gate under the same scoped transaction. Provider cascades
 * are asked only for the gated module and its dependencies, so the set it returns answers for
 * that module, not for other provider-backed ones. */
export function dbModuleLoader(
  pools: Pick<Pools, 'app'>,
  providerResolved: ProviderResolver = dbProviderResolved,
): ModuleLoader {
  return async (req, module, resolve) => {
    if (!req.scope) throw unauthenticated();
    // Existing custom resolvers may acquire their own connection. Let those finish before
    // opening the gate's transaction so a busy pool can't deadlock on nested acquisitions.
    const custom = req.routeOptions.config.moduleLocation;
    const resolved = custom && !txAwareLocations.has(custom) ? await resolve() : undefined;
    if (resolved === null) return null;
    return withScope(pools.app, req.scope, async (tx) => {
      const locationId = resolved ?? (await resolve(tx));
      if (!locationId) return null;
      const tasks = new Set<'extraction' | 'assistant'>();
      const pending = [module];
      const visited = new Set<ModuleId>();
      for (const id of pending) {
        if (visited.has(id)) continue;
        visited.add(id);
        const { deps, providerTask } = MODULES[id];
        if (providerTask) tasks.add(providerTask);
        pending.push(...deps);
      }
      return locationModuleSet(tx, locationId, (db, id, task = 'extraction') =>
        tasks.has(task) ? providerResolved(db, id, task) : Promise.resolve(false),
      );
    });
  };
}
