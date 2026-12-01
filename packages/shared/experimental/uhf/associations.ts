import { type UhfIdentity, uhfBitsKey } from './identity.ts';
import type { UhfSighting } from './observations.ts';

export type UhfFixtureTarget = Readonly<{
  kind: 'thing' | 'place';
  id: string;
  locationId: string;
}>;
export type UhfResolution =
  | { status: 'registered'; target: UhfFixtureTarget }
  | { status: 'unregistered' | 'ambiguous' };
type IdentifierKind = 'epc' | 'serialized-tid';

function associationKey(identity: UhfIdentity, kind: IdentifierKind): string | null {
  const bits =
    kind === 'epc' ? identity.epc : identity.tid?.serialized === true ? identity.tid : null;
  return bits ? `${kind}:${uhfBitsKey(bits)}` : null;
}

function sameTarget(a: UhfFixtureTarget, b: UhfFixtureTarget): boolean {
  return a.kind === b.kind && a.id === b.id && a.locationId === b.locationId;
}

/** Fixture-only associations for a single location's simulation. Discarded when the run ends. */
export class UhfAssociations {
  readonly #targets = new Map<string, UhfFixtureTarget>();

  register(sighting: UhfSighting, kind: IdentifierKind, target: UhfFixtureTarget): void {
    const key = associationKey(sighting.identity, kind);
    if (!key || sighting.presence !== 'recent' || (kind === 'epc' && sighting.epcAmbiguous)) {
      throw new Error('Registration requires a recent, unambiguous identifier.');
    }
    const previous = this.#targets.get(key);
    if (previous && !sameTarget(previous, target))
      throw new Error('Identifier already registered.');
    this.#targets.set(key, Object.freeze({ ...target }));
  }

  resolve({ identity, epcAmbiguous }: UhfSighting): UhfResolution {
    const epcKey = associationKey(identity, 'epc');
    const tidKey = associationKey(identity, 'serialized-tid');
    const epcTarget = epcKey ? this.#targets.get(epcKey) : undefined;
    const tidTarget = tidKey ? this.#targets.get(tidKey) : undefined;
    if (tidTarget) {
      if (epcTarget && !epcAmbiguous && !sameTarget(epcTarget, tidTarget))
        return { status: 'ambiguous' };
      return { status: 'registered', target: tidTarget };
    }
    if (epcAmbiguous) return { status: 'ambiguous' };
    return epcTarget ? { status: 'registered', target: epcTarget } : { status: 'unregistered' };
  }
}
