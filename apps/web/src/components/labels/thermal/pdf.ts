import type { ThermalDocument } from './document';

type RenderResult = { bytes: ArrayBuffer } | { error: string };

async function workerPdf(
  document: ThermalDocument,
  signal?: AbortSignal,
): Promise<RenderResult | null> {
  if (typeof Worker === 'undefined') return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  let abort: (() => void) | undefined;
  try {
    return await new Promise<RenderResult | null>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = (event: MessageEvent<RenderResult>) => resolve(event.data);
      worker.onerror = () => resolve(null);
      worker.onmessageerror = () => resolve(null);
      worker.postMessage(document);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}

export async function thermalPdf(
  document: ThermalDocument,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const result = await workerPdf(document, signal);
  if (result && 'error' in result) throw new Error(result.error);
  if (result) return new Uint8Array(result.bytes);
  const { renderThermalPdf } = await import('./pdf-renderer');
  signal?.throwIfAborted();
  return renderThermalPdf(document);
}
