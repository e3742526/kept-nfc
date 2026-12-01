import { type UhfObservationSink, type UhfReader, UhfReaderError } from './reader.ts';

/** Intel 338088-002 names the sensor commands. The wire schemas and authenticated gateway
 * setup need confirmation before this adapter can open a connection. See docs/rfid/README.md. */
export class H3000Reader implements UhfReader {
  readonly status = 'unavailable';
  readonly capabilities = Object.freeze({
    inventory: false,
    tid: false,
    antennaAttribution: false,
    rssi: false,
  });
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  async connect(): Promise<never> {
    throw new UhfReaderError(
      'unavailable',
      'H3000 provisioning and message schemas are unverified.',
    );
  }

  async startInventory(_onBatch: UhfObservationSink): Promise<never> {
    throw new UhfReaderError('unavailable', 'H3000 inventory is unavailable.');
  }

  async disconnect(): Promise<void> {
    // There is no connection to tear down.
  }

  async stopInventory(): Promise<void> {
    // There is no session to stop.
  }
}
