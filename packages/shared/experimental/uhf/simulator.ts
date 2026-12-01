import type { UhfIdentity } from './identity.ts';
import {
  type UhfObservation,
  type UhfObservationSink,
  type UhfReader,
  UhfReaderError,
  type UhfReaderStatus,
} from './reader.ts';

export type SimulatedTag = UhfIdentity & {
  antenna?: number;
  firstFrame?: number;
  endFrame?: number;
};
type SimulatorOptions = { readerId: string; seed: number; tags: readonly SimulatedTag[] };
const MAX_BATCH = 1000;

/** The caller advances the clock. No timers, I/O or queued observations are needed. */
class SimulatedUhfReader implements UhfReader {
  readonly capabilities = Object.freeze({
    inventory: true,
    tid: true,
    antennaAttribution: true,
    rssi: true,
  });
  readonly id: string;
  readonly #tags: readonly SimulatedTag[];
  readonly #seed: number;
  #connected = false;
  #session = 0;
  #frame = 0;
  #random = 0;
  #sink?: UhfObservationSink;

  constructor({ readerId, tags, seed }: SimulatorOptions) {
    if (
      !readerId ||
      readerId.length > 128 ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff ||
      tags.length > MAX_BATCH
    ) {
      throw new RangeError('Invalid UHF simulator configuration.');
    }
    this.id = readerId;
    this.#tags = structuredClone(tags);
    this.#seed = seed;
  }

  get status(): UhfReaderStatus {
    if (!this.#connected) return 'disconnected';
    return this.#sink ? 'inventory' : 'ready';
  }

  async connect(): Promise<void> {
    this.#connected = true;
  }

  async disconnect(): Promise<void> {
    this.#sink = undefined;
    this.#connected = false;
  }

  async startInventory(onBatch: UhfObservationSink): Promise<string> {
    if (!this.#connected) throw new UhfReaderError('disconnected', 'Connect the simulator first.');
    if (this.#sink) throw new UhfReaderError('busy', 'An inventory session is already running.');
    this.#sink = onBatch;
    this.#random = this.#seed;
    this.#frame = 0;
    return `${this.id}:${++this.#session}`;
  }

  async stopInventory(): Promise<void> {
    this.#sink = undefined;
  }

  advance(at: number, repeats = 1): void {
    if (!this.#sink) throw new UhfReaderError('no-inventory', 'Start an inventory session first.');
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      !Number.isInteger(repeats) ||
      repeats < 1 ||
      repeats > MAX_BATCH
    ) {
      throw new RangeError('Invalid UHF simulation frame.');
    }
    const visible = this.#tags.filter(
      (tag) => (tag.firstFrame ?? 0) <= this.#frame && this.#frame < (tag.endFrame ?? Infinity),
    );
    if (visible.length * repeats > MAX_BATCH)
      throw new RangeError('UHF simulation frame is too large.');

    const batch: UhfObservation[] = [];
    for (let i = 0; i < repeats; i++) {
      for (const { epc, tid, antenna } of visible) {
        this.#random = (Math.imul(this.#random, 1664525) + 1013904223) >>> 0;
        batch.push({
          readerId: this.id,
          at,
          identity: { epc, tid },
          antenna: antenna ?? 1,
          rssiDbm: -75 + (this.#random % 35),
        });
      }
    }
    this.#frame++;
    if (batch.length > 0) this.#sink(batch);
  }
}

/** The checkout-only driver must be selected explicitly. Nothing registers it at startup. */
export function openUhfSimulator(options: SimulatorOptions, enabled = false): SimulatedUhfReader {
  if (enabled !== true)
    throw new UhfReaderError('disabled', 'The experimental UHF simulator is disabled.');
  return new SimulatedUhfReader(options);
}
