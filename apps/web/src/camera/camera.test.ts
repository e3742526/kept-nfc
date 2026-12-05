/**
 * The device helpers behind capture: the camera's failure names, the photo policy's
 * sizes, the on-device location suggestion (D153: never a request), and the label reader.
 */
import type { SnapLocation } from '@kept/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  currentPosition,
  distanceM,
  nearestLocation,
  setSuggestWhere,
  suggestWhereOn,
} from './geo';
import { capForUpload, fitWithin, fromFile, fromFrame, UPLOAD_MAX_PX } from './image';
import { keptCodeIn } from './label-recogniser';
import { classifyCameraError, openCamera, problemUpfront } from './session';
import { cameraMaxPx, setCameraMaxPx } from './settings';

const loc = (id: string, lat?: number, lon?: number, radius = 150): SnapLocation => ({
  id,
  name: id,
  kind: 'apartment',
  timezone: 'Africa/Cairo',
  languages: ['en'],
  role: 'owner',
  effectiveModules: [],
  unplacedPlaceId: `${id}-unplaced`,
  ...(lat !== undefined && lon !== undefined ? { latitude: lat, longitude: lon } : {}),
  suggestRadiusM: radius,
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the camera session', () => {
  it('names each reason the camera can’t open', () => {
    expect(problemUpfront({ secure: false, media: null })).toBe('insecure');
    expect(problemUpfront({ secure: true, media: null })).toBe('unsupported');
    expect(classifyCameraError(new DOMException('no', 'NotAllowedError'))).toBe('denied');
    expect(classifyCameraError(new DOMException('no', 'NotFoundError'))).toBe('no_camera');
    expect(classifyCameraError(new DOMException('no', 'NotReadableError'))).toBe('busy');
    expect(classifyCameraError(new Error('?'))).toBe('failed');
  });

  it('asks for the back camera at the camera-setting size (2048 by default), and reports a refusal', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    expect(await openCamera({ secure: true, media: { getUserMedia } })).toEqual({
      ok: false,
      problem: 'denied',
    });
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 2048 }, height: { ideal: 1152 } },
    });
  });

  const fakeStream = (deviceId: string) =>
    ({
      getTracks: () => [{ stop: vi.fn() }],
      getVideoTracks: () => [{ getSettings: () => ({ deviceId }) }],
    }) as unknown as MediaStream;

  it('opens a chosen camera by its id, at the same size, and says which one is open (#516)', async () => {
    const getUserMedia = vi.fn(async () => fakeStream('b2'));
    const r = await openCamera({ secure: true, media: { getUserMedia } }, { deviceId: 'b2' });
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: { deviceId: { exact: 'b2' }, width: { ideal: 2048 }, height: { ideal: 1152 } },
    });
    expect(r).toMatchObject({ ok: true, deviceId: 'b2', fellBack: false });
  });

  it('opens the usual back camera when the chosen one fails, but not when the camera is refused', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('gone', 'OverconstrainedError'))
      .mockResolvedValueOnce(fakeStream('b0'));
    const r = await openCamera({ secure: true, media: { getUserMedia } }, { deviceId: 'old' });
    expect(r).toMatchObject({ ok: true, deviceId: 'b0', fellBack: true });
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 2048 }, height: { ideal: 1152 } },
    });

    const denied = vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    expect(
      await openCamera({ secure: true, media: { getUserMedia: denied } }, { deviceId: 'b2' }),
    ).toEqual({ ok: false, problem: 'denied' });
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it('never keeps a chosen camera that faces the person, and opens the usual one instead', async () => {
    const stopFront = vi.fn();
    const front = {
      getTracks: () => [{ stop: stopFront }],
      getVideoTracks: () => [{ getSettings: () => ({ deviceId: 'f1', facingMode: 'user' }) }],
    } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(front)
      .mockResolvedValueOnce(fakeStream('b0'));
    const r = await openCamera({ secure: true, media: { getUserMedia } }, { deviceId: 'f1' });
    expect(stopFront).toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, deviceId: 'b0', fellBack: true, facedUser: true });
    expect(getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ facingMode: 'environment' }) }),
    );
  });
});

describe('the photo policy (D34, D36)', () => {
  it('shrinks to fit the long edge, never enlarging', () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600, 2048)).toEqual({ width: 800, height: 600 });
  });

  it('keeps a file it can’t decode as it is, with "preview unavailable"', async () => {
    const heic = new Blob(['heic'], { type: 'image/heic' });
    const decode = vi.fn().mockRejectedValue(new Error('no HEIC here'));
    const receipt = await fromFile(heic, 'receipt', decode);
    expect(receipt).toEqual({ original: heic, display: null, previewUnavailable: true });
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    expect((await fromFile(pdf, 'receipt', decode)).original).toBe(pdf);
    expect(decode).toHaveBeenCalledTimes(1);
  });
});

describe('the camera size and the upload cap', () => {
  const big = { source: {} as CanvasImageSource, width: 6000, height: 4000 };

  it.each([
    [2048, [[2048, 1365]]],
    [
      3000,
      [
        [3000, 2000],
        [2048, 1365],
      ],
    ],
  ] as const)(
    'draws each required evidence size once at a camera limit of %s',
    async (maxPx, sizes) => {
      const drawImage = vi.fn();
      using context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage,
      } as unknown as CanvasRenderingContext2D);
      using encode = vi
        .spyOn(HTMLCanvasElement.prototype, 'toBlob')
        .mockImplementation((cb, type) => cb(new Blob(['frame'], { type: type ?? 'image/png' })));

      const shot = await fromFrame(big, 'receipt', maxPx);
      expect(context).toHaveBeenCalledTimes(sizes.length);
      expect(drawImage.mock.calls.map((call) => call.slice(3))).toEqual(sizes);
      expect(encode.mock.calls.map(([, type, quality]) => [type, quality])).toEqual([
        ['image/jpeg', 0.92],
        ['image/jpeg', 0.85],
      ]);
      expect(shot.original.type).toBe('image/jpeg');
      expect(shot.display?.type).toBe('image/jpeg');
    },
  );

  it('defaults to 2048, remembers a smaller choice, and ignores anything else', () => {
    localStorage.clear();
    expect(cameraMaxPx()).toBe(2048);
    setCameraMaxPx(1024);
    expect(cameraMaxPx()).toBe(1024);
    localStorage.setItem('kept.camera.maxPx', '9999');
    expect(cameraMaxPx()).toBe(2048);
    setCameraMaxPx(2048);
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('leaves a non-image, an image within 4096 px and an undecodable image as they are', async () => {
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    const small = new Blob(['jpg'], { type: 'image/jpeg' });
    const decodeSmall = vi.fn().mockResolvedValue({ ...big, width: UPLOAD_MAX_PX, height: 100 });
    expect(await capForUpload(pdf, decodeSmall)).toBe(pdf);
    expect(decodeSmall).not.toHaveBeenCalled();
    expect(await capForUpload(small, decodeSmall)).toBe(small);
    expect(await capForUpload(small, vi.fn().mockRejectedValue(new Error('no')))).toBe(small);
  });

  it('shrinks an image over 4096 px, and keeps an evidence file byte for byte otherwise', async () => {
    const drawn: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: (_s: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) =>
      cb(new Blob(['small'], { type: type ?? 'image/png' })),
    );
    const file = new Blob(['huge'], { type: 'image/jpeg' });
    const out = await capForUpload(file, vi.fn().mockResolvedValue(big));
    expect(out).not.toBe(file);
    expect(out.type).toBe('image/jpeg');
    expect(drawn[0]).toEqual([4096, 2731]);
    const receipt = await fromFile(file, 'receipt', vi.fn().mockResolvedValue(big));
    expect(receipt.original).not.toBe(file);
    // The display is drawn after the original is read; the original (4096) is the last draw.
    expect(drawn.at(-2)).toEqual([2048, 1365]);
    const ok = await fromFile(file, 'receipt', vi.fn().mockResolvedValue({ ...big, width: 3000 }));
    expect(ok.original).toBe(file);
    vi.restoreAllMocks();
  });
});

describe('"Suggest where I am" (D153)', () => {
  const home = loc('home', 30.0444, 31.2357);
  const garage = loc('garage', 30.05, 31.24, 150);
  const personal = loc('personal');

  it('measures on the device and picks the nearest location within its radius', () => {
    expect(
      Math.round(distanceM({ latitude: 30, longitude: 31 }, { latitude: 30.001, longitude: 31 })),
    ).toBe(111);
    expect(
      nearestLocation({ latitude: 30.0445, longitude: 31.2358 }, [garage, home, personal])?.id,
    ).toBe('home');
    expect(nearestLocation({ latitude: 29, longitude: 31 }, [home, garage, personal])).toBeNull();
  });

  it('reads the position once, and never sends it anywhere', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const geo = {
      getCurrentPosition: vi.fn((ok: PositionCallback) =>
        ok({ coords: { latitude: 30.0444, longitude: 31.2357 } } as GeolocationPosition),
      ),
    };
    expect(await currentPosition(geo)).toEqual({
      ok: true,
      position: { latitude: 30.0444, longitude: 31.2357 },
    });
    const denied = {
      getCurrentPosition: vi.fn((_ok: PositionCallback, err?: PositionErrorCallback | null) =>
        err?.({ code: 1 } as GeolocationPositionError),
      ),
    };
    expect(await currentPosition(denied)).toEqual({ ok: false, reason: 'denied' });
    expect(await currentPosition(null)).toEqual({ ok: false, reason: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('remembers only the on/off choice', () => {
    expect(suggestWhereOn()).toBe(false);
    setSuggestWhere(true);
    expect(suggestWhereOn()).toBe(true);
    expect(Object.keys(localStorage)).toEqual(['kept.capture.suggestWhere']);
    setSuggestWhere(false);
    expect(suggestWhereOn()).toBe(false);
  });
});

describe('label recognition (D137)', () => {
  it('finds a SheepKeep code in what the scanner read, from any host', () => {
    expect(keptCodeIn([{ rawValue: 'https://kept.example.org/l/3KD7PX', format: 'qr_code' }])).toBe(
      '3KD7PX',
    );
    expect(keptCodeIn([{ rawValue: 'WIFI:S:home;;', format: 'qr_code' }])).toBeNull();
    expect(keptCodeIn([])).toBeNull();
  });
});
