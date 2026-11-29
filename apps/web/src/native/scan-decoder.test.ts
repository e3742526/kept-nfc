import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Detect } from '@/camera/label-recogniser';
import { type FrameDecoder, ScannerUnavailable, startScanLoop } from '@/camera/scanner';
import { recoverableDecoder, WORKER_ANSWER_MS } from './scan-decoder';

const qr = { rawValue: 'https://kept.example/l/7KQ4MZ', format: 'qr_code' };
const video = {} as HTMLVideoElement;
const size = { width: 960, height: 540 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('recoverableDecoder', () => {
  it('answers with what the worker read', async () => {
    const inner = vi.fn<FrameDecoder>(async () => [qr]);
    expect(await recoverableDecoder(inner)(video, size)).toEqual([qr]);
    expect(inner).toHaveBeenCalledWith(video, size);
  });

  it('never says there is no scanner, and stops asking a worker that has none', async () => {
    const inner = vi.fn<FrameDecoder>(async () => {
      throw new ScannerUnavailable();
    });
    const decode = recoverableDecoder(inner);
    for (let i = 0; i < 2; i++) {
      const error = await decode(video, size).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ScannerUnavailable);
    }
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('gives up on a worker that does not answer', async () => {
    vi.useFakeTimers();
    const inner = vi.fn<FrameDecoder>(() => new Promise(() => {}));
    const decode = recoverableDecoder(inner);
    const first = expect(decode(video, size)).rejects.toThrow('did not answer');
    await vi.advanceTimersByTimeAsync(WORKER_ANSWER_MS);
    await first;
    await expect(decode(video, size)).rejects.toThrow('did not answer');
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('asks again after any other failure, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const inner = vi
      .fn<FrameDecoder>()
      .mockRejectedValueOnce(new Error('the frame was not ready'))
      .mockResolvedValue([qr]);
    const decode = recoverableDecoder(inner);
    await expect(decode(video, size)).rejects.toThrow('not ready');
    expect(await decode(video, size)).toEqual([qr]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets the scan loop read on the main thread when the worker has no decoder', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: () => {},
    } as unknown as ReturnType<HTMLCanvasElement['getContext']>);
    let next: (() => void) | undefined;
    const frames = {
      videoWidth: 1920,
      videoHeight: 1080,
      requestVideoFrameCallback: (cb: () => void) => {
        next = cb;
        return 1;
      },
      cancelVideoFrameCallback: () => {},
    } as unknown as HTMLVideoElement;
    let clock = 0;
    const detect = vi.fn<Detect>(async () => [qr]);
    const onRead = vi.fn();
    const onUnavailable = vi.fn();
    const stop = startScanLoop(frames, detect, onRead, {
      now: () => clock,
      onUnavailable,
      decoder: recoverableDecoder(async () => {
        throw new ScannerUnavailable();
      }),
    });
    for (let i = 0; i < 4; i++) {
      clock += 200;
      next?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    stop();
    expect(onRead).toHaveBeenCalledWith([qr]);
    expect(onUnavailable).not.toHaveBeenCalled();
  });
});
