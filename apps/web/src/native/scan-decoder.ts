/**
 * The iPhone scanners decode in the scan worker (camera/worker-detect.ts). WebKit has no
 * `BarcodeDetector`, so every frame goes through the ZXing wasm, which would otherwise hold up
 * the screen while the camera is open.
 *
 * One decoder serves every scanner, since each `workerDecoder()` starts its own worker and wasm.
 * A worker can't be the reason scanning fails: when it can't read, the scan loop decodes on the
 * main thread, which alone decides that there is no scanner.
 */
import type { FrameDecoder } from '@/camera/scanner';
import { ScannerUnavailable } from '@/camera/scanner';
import { workerDecoder } from '@/camera/worker-detect';

/** How long a frame may take, the first one's wasm load included. */
export const WORKER_ANSWER_MS = 8000;

export function recoverableDecoder(
  decoder: FrameDecoder & { dispose?: (reason: Error) => void },
  wait: number = WORKER_ANSWER_MS,
): FrameDecoder {
  // Set once the worker has no decoder or stops answering: later scans don't ask it again.
  let givenUp: Error | null = null;
  return async (video, size) => {
    if (givenUp) throw givenUp;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        givenUp = new Error('The scan worker did not answer.');
        decoder.dispose?.(givenUp);
        reject(givenUp);
      }, wait);
    });
    try {
      return await Promise.race([decoder(video, size), silence]);
    } catch (e) {
      if (!(e instanceof ScannerUnavailable)) throw e;
      givenUp = new Error('The scan worker has no decoder.', { cause: e });
      decoder.dispose?.(givenUp);
      throw givenUp;
    } finally {
      clearTimeout(timer);
    }
  };
}

let shared: FrameDecoder | null | undefined;

/** The app's one off-thread decoder; null where the WebView can't run one. */
export function appFrameDecoder(): FrameDecoder | null {
  if (shared === undefined) {
    const decoder = workerDecoder();
    shared = decoder && recoverableDecoder(decoder);
  }
  return shared;
}
