import { uhfBitsKey } from './identity.ts';
import type { UhfObservation } from './reader.ts';

type Seen = Omit<UhfObservation, 'at' | 'rssiDbm'> & {
  firstSeen: number;
  lastSeen: number;
  rssiDbm?: number;
};
export type UhfSighting = Readonly<
  Seen & { presence: 'recent' | 'stale' | 'offline'; epcAmbiguous: boolean }
>;

type WindowOptions = Readonly<{ recentMs: number; retentionMs: number; maxSightings: number }>;

/** Ephemeral coverage evidence. Expiry and outages only change the diagnostic snapshot. */
export class UhfObservationWindow {
  readonly #seen = new Map<string, Seen>();
  // Keep the first observed TID or a collision marker for this run, even after sightings expire.
  readonly #tidEvidence = new Map<string, string | null>();
  readonly #options: WindowOptions;
  #lastClock = 0;
  #lastCapacityDrop = Number.NEGATIVE_INFINITY;
  #tidEvidenceFull = false;

  constructor(options: WindowOptions) {
    const { recentMs, retentionMs, maxSightings } = options;
    if (
      ![recentMs, retentionMs, maxSightings].every((n) => Number.isSafeInteger(n) && n > 0) ||
      recentMs > retentionMs
    ) {
      throw new RangeError('Invalid UHF observation window.');
    }
    this.#options = { ...options };
  }

  #expire(now: number): void {
    if (!Number.isSafeInteger(now) || now < this.#lastClock) {
      throw new RangeError('UHF observation clock must move forward.');
    }
    if (now === this.#lastClock) return;
    this.#lastClock = now;
    for (const [key, sighting] of this.#seen) {
      if (now - sighting.lastSeen > this.#options.retentionMs) this.#seen.delete(key);
    }
  }

  #recordTid(epc: string, tid: string): void {
    if (this.#tidEvidenceFull) return;
    const previous = this.#tidEvidence.get(epc);
    if (previous !== undefined) {
      if (previous !== tid) this.#tidEvidence.set(epc, null);
    } else if (this.#tidEvidence.size < this.#options.maxSightings) {
      this.#tidEvidence.set(epc, tid);
    } else {
      // Discarding evidence selectively could make an earlier collision look unique.
      this.#tidEvidenceFull = true;
      this.#tidEvidence.clear();
    }
  }

  ingest(
    batch: readonly UhfObservation[],
    now: number,
  ): { droppedAtCapacity: number; ignored: number } {
    this.#expire(now);
    let droppedAtCapacity = 0;
    let ignored = 0;
    for (const { at, ...observation } of batch) {
      if (!Number.isSafeInteger(at) || at < 0 || at > now || now - at > this.#options.retentionMs) {
        ignored++;
        continue;
      }
      const { readerId, antenna, identity } = observation;
      const epc = uhfBitsKey(identity.epc);
      const tid = identity.tid && uhfBitsKey(identity.tid);
      const key = JSON.stringify([readerId, antenna, epc, tid, identity.tid?.serialized]);
      const previous = this.#seen.get(key);
      if (!previous && tid) this.#recordTid(epc, tid);
      if (previous) {
        previous.firstSeen = Math.min(previous.firstSeen, at);
        if (at > previous.lastSeen) {
          previous.lastSeen = at;
          previous.rssiDbm = observation.rssiDbm;
        }
      } else if (this.#seen.size < this.#options.maxSightings) {
        this.#seen.set(key, { ...observation, firstSeen: at, lastSeen: at });
      } else {
        droppedAtCapacity++;
      }
    }
    if (droppedAtCapacity > 0) this.#lastCapacityDrop = now;
    return { droppedAtCapacity, ignored };
  }

  snapshot(now: number, offlineReaders?: ReadonlySet<string>): UhfSighting[] {
    this.#expire(now);
    // A dropped sighting could have been the one carrying a different TID for this EPC.
    const capacityLoss =
      this.#tidEvidenceFull || now - this.#lastCapacityDrop <= this.#options.retentionMs;
    return Array.from(this.#seen.values(), (sighting) => ({
      ...sighting,
      presence: offlineReaders?.has(sighting.readerId)
        ? 'offline'
        : now - sighting.lastSeen <= this.#options.recentMs
          ? 'recent'
          : 'stale',
      epcAmbiguous:
        capacityLoss || this.#tidEvidence.get(uhfBitsKey(sighting.identity.epc)) === null,
    }));
  }
}
