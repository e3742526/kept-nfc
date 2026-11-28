/// <reference lib="webworker" />
import type { ThermalDocument } from './document';
import { renderThermalPdf } from './pdf-renderer';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async ({ data }: MessageEvent<ThermalDocument>) => {
  try {
    const bytes = await renderThermalPdf(data);
    self.postMessage({ bytes: bytes.buffer }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
