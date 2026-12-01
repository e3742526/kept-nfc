import type { UhfIdentity } from './identity.ts';

export type UhfReaderStatus = 'unavailable' | 'disconnected' | 'ready' | 'inventory';
export type UhfReaderCapabilities = Readonly<{
  inventory: boolean;
  tid: boolean;
  antennaAttribution: boolean;
  rssi: boolean;
}>;

export type UhfObservation = Readonly<{
  readerId: string;
  identity: UhfIdentity;
  /** Epoch milliseconds on the gateway clock. */
  at: number;
  antenna?: number;
  rssiDbm?: number;
}>;

export type UhfObservationSink = (batch: readonly UhfObservation[]) => void;

/** Experimental and read-only. Adapters normalize input before delivering bounded batches. */
export interface UhfReader {
  readonly id: string;
  readonly status: UhfReaderStatus;
  readonly capabilities: UhfReaderCapabilities;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  startInventory(onBatch: UhfObservationSink): Promise<string>;
  stopInventory(): Promise<void>;
}

export class UhfReaderError extends Error {
  readonly code: 'disabled' | 'unavailable' | 'disconnected' | 'busy' | 'no-inventory';

  constructor(code: UhfReaderError['code'], message: string) {
    super(message);
    this.name = 'UhfReaderError';
    this.code = code;
  }
}
