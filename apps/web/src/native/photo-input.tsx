import { useLingui } from '@lingui/react/macro';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import { Button } from '@/components/ui/button';
import { type PlatformImages, usePlatform } from './adapters';
import type { Connection, ImageCapabilities, NativePhoto, PhotoInput } from './bridge';
import { measureImage } from './image-performance';

const capabilities = new WeakMap<Connection, Promise<ImageCapabilities>>();

function photoCapabilities(images: PlatformImages, connection: Connection) {
  let result = capabilities.get(connection);
  if (!result) {
    result = images.capabilities(connection).catch((error: unknown) => {
      capabilities.delete(connection);
      throw error;
    });
    capabilities.set(connection, result);
  }
  return result;
}

export function PhotoTrigger({
  connection,
  camera = false,
  limit = 1,
  onSelect,
  onError,
  disposable = false,
  allowFiles = false,
  forceFile = false,
  ...button
}: ComponentProps<typeof Button> & {
  connection: Connection;
  camera?: boolean;
  limit?: number;
  onSelect(files: PhotoInput[]): void | Promise<void>;
  onError(error: unknown): void;
  disposable?: boolean;
  allowFiles?: boolean;
  forceFile?: boolean;
}) {
  const { t } = useLingui();
  const { images } = usePlatform();
  const [supported, setSupported] = useState<{
    connection: Connection;
    value: ImageCapabilities;
  }>();
  const [opening, setOpening] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!images || forceFile) return;
    let current = true;
    void photoCapabilities(images, connection)
      .then((value) => {
        if (current) setSupported({ connection, value });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [connection, forceFile, images]);

  async function pick() {
    if (!images || pending.current || limit < 1) return;
    pending.current = true;
    setOpening(true);
    const measure = measureImage('pick');
    let assets: NativePhoto[] = [];
    let accepted = false;
    try {
      const sources =
        !camera && allowFiles
          ? { photos: t`Photos`, files: t`Files`, cancel: t`Cancel` }
          : undefined;
      assets = await images.pick(connection, camera, Math.min(limit, 20), sources);
      measure(1, 0);
      if (mounted.current && assets.length) {
        await onSelect(assets);
        accepted = true;
      }
    } catch (error) {
      if (mounted.current) onError(error);
    } finally {
      if (disposable || !accepted)
        for (const photo of assets) void images.release(connection, photo).catch(() => {});
      pending.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  return !forceFile &&
    images &&
    supported?.connection === connection &&
    supported.value[camera ? 'camera' : 'library'] ? (
    <Button
      {...button}
      isDisabled={button.isDisabled || opening || limit < 1}
      onPress={() => void pick()}
    />
  ) : (
    <FileTrigger
      acceptedFileTypes={['image/*']}
      {...(camera ? { defaultCamera: 'environment' as const } : {})}
      allowsMultiple={limit > 1}
      onSelect={(files) => {
        if (files?.length) void Promise.resolve(onSelect(Array.from(files))).catch(onError);
      }}
    >
      <Button {...button} isDisabled={button.isDisabled || limit < 1} />
    </FileTrigger>
  );
}

export function releasePhoto(
  images: PlatformImages | undefined,
  connection: Connection,
  file: PhotoInput,
) {
  if ('assetId' in file) void images?.release(connection, file).catch(() => {});
}

export async function photoPreview(
  images: PlatformImages | undefined,
  connection: Connection,
  file: PhotoInput,
  points: number,
) {
  if ('assetId' in file)
    return images?.preview(
      connection,
      file,
      Math.ceil(points * (globalThis.devicePixelRatio || 1)),
    );
  if (typeof URL.createObjectURL === 'function') return URL.createObjectURL(file);
}

export function revokePhotoPreview(url: string | undefined) {
  if (url?.startsWith('blob:') && typeof URL.revokeObjectURL === 'function')
    URL.revokeObjectURL(url);
}
