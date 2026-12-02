import { LOST_AND_FOUND_MIN_PHOTOS, LOST_AND_FOUND_TYPE_KEY } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { Camera, Images, X } from 'lucide-react';
import { type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { TextField as AriaTextField, TextArea } from 'react-aria-components';
import { PhotoImage } from '@/components/photo-image';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { Description, inputClass, Label } from '@/components/ui/field';
import { TextField } from '@/components/ui/text-field';
import { hashBlob } from '@/lib/sha256';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import { type Connection, type PhotoInput, StorageFullError } from './bridge';
import { LocationPicker, writableLocations } from './destination';
import type { InventoryCache } from './inventory';
import { mobileFileLimit, saveOnPhone } from './outbox';
import { PhotoTrigger, photoPreview, releasePhoto, revokePhotoPreview } from './photo-input';

const MAX_PHOTOS = 20;

type Photo = { file: PhotoInput; hash: string; url?: string };

export function ItemReportForm({
  kind,
  connection,
  cache,
  leaveRef,
  onBack,
  onSaved,
}: {
  kind: 'found' | 'missing';
  connection: Connection;
  cache: InventoryCache;
  leaveRef: Ref<() => Promise<boolean>>;
  onBack: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const missing = kind === 'missing';
  const adapters = usePlatform();
  const confirm = useConfirm();
  const [description, setDescription] = useState('');
  const [foundAt, setFoundAt] = useState('');
  const [keptAt, setKeptAt] = useState('');
  const [details, setDetails] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [locationId, setLocationId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const saveHintId = useId();
  const inFlight = useRef(false);
  const previews = useRef(new Set<string>());
  const mounted = useRef(true);
  const selected = useRef(new Set<PhotoInput>());
  const locations = writableLocations(cache);
  const location = locationId ? locations.find(({ id }) => id === locationId) : locations[0];
  const type = cache.types.find(
    (entry) => entry.builtinKey === LOST_AND_FOUND_TYPE_KEY && !entry.copiedFromId,
  );
  const name = description.trim();
  const found = foundAt.trim();
  const kept = keptAt.trim();
  let saveHint: string | undefined;
  if (!missing && !type) {
    saveHint = t`Refresh after updating your SheepKeep server to use Lost and Found.`;
  } else if (!location) {
    saveHint = t`Choose a location you can edit to save.`;
  } else if (missing) {
    if (!name) saveHint = t`Enter a name or short description to save.`;
  } else if (photos.length < LOST_AND_FOUND_MIN_PHOTOS) {
    saveHint = t`Add a photo to save.`;
  } else if (!name || !found || !kept) {
    saveHint = t`Complete all three fields to save.`;
  }

  useEffect(() => {
    const urls = previews.current;
    const assets = selected.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const url of urls) revokePhotoPreview(url);
      for (const file of assets) releasePhoto(adapters.images, connection, file);
      urls.clear();
      assets.clear();
    };
  }, [adapters, connection]);

  async function canLeave() {
    if (inFlight.current) return false;
    if (!(description || foundAt || keptAt || details || photos.length)) return true;
    return confirm({
      title: t`Discard this draft?`,
      confirmLabel: t`Discard draft`,
      destructive: true,
    });
  }
  useImperativeHandle(leaveRef, () => canLeave);

  async function addPhotos(files: PhotoInput[]) {
    if (inFlight.current) {
      for (const file of files) releasePhoto(adapters.images, connection, file);
      return;
    }
    if (
      files.some(
        (file) =>
          (!!file.type && !file.type.startsWith('image/')) ||
          file.size === 0 ||
          file.size > mobileFileLimit,
      ) ||
      files.length + photos.length > MAX_PHOTOS
    ) {
      for (const file of files) releasePhoto(adapters.images, connection, file);
      setStatus(t`Choose up to 20 photos, each no larger than 25 MB.`);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setStatus('');
    let adopted = false;
    try {
      const hashes = new Set(photos.map(({ hash }) => hash));
      const accepted: Photo[] = [];
      for (const file of files) {
        const hash =
          'assetId' in file ? await adapters.images?.hash(connection, file) : await hashBlob(file);
        if (!hash) throw new Error('Photo could not be read');
        if (!hashes.has(hash)) {
          hashes.add(hash);
          accepted.push({ file, hash });
        } else releasePhoto(adapters.images, connection, file);
      }
      if (!mounted.current) return;
      for (const photo of accepted) {
        const url = await photoPreview(adapters.images, connection, photo.file, 160).catch(
          () => undefined,
        );
        if (!mounted.current) {
          revokePhotoPreview(url);
          return;
        }
        selected.current.add(photo.file);
        if (url) {
          photo.url = url;
          previews.current.add(url);
        }
      }
      setPhotos([...photos, ...accepted]);
      adopted = true;
      if (accepted.length !== files.length) {
        setStatus(
          missing
            ? t`This image is already attached.`
            : t`This photo is already attached. Take a photo from another angle.`,
        );
      }
    } catch {
      setStatus(t`Could not read these photos. Try choosing them again.`);
    } finally {
      if (!adopted) for (const file of files) releasePhoto(adapters.images, connection, file);
      inFlight.current = false;
      setBusy(false);
    }
  }

  function pickError(error: unknown) {
    setStatus(
      error instanceof StorageFullError
        ? t`Your iPhone storage is full. Free up space and try again.`
        : t`Could not read these photos. Try choosing them again.`,
    );
  }

  async function save() {
    if (saveHint || !location || (!missing && !type) || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus('');
    const note = missing ? details.trim() : `${t`Found at ${found}`}\n${t`Kept at ${kept}`}`;
    try {
      await saveOnPhone(
        connection,
        {
          locationId: location.id,
          ...(!missing && type ? { typeId: type.id } : {}),
          name,
          captureIntent: missing ? 'report_missing' : 'add',
          skipServerSuggestions: true,
          ...(note ? { note } : {}),
        },
        photos.map(({ file }) => ({ file, role: 'photo' })),
        adapters,
      );
      if (mounted.current) onSaved();
    } catch (error) {
      setStatus(
        error instanceof StorageFullError
          ? t`Your iPhone storage is full. Free up space and try again.`
          : t`SheepKeep could not save on this iPhone. Check available storage and try again.`,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const photosSection = (
    <section className="kept-card">
      <h3 className="kept-card-title">
        {missing ? <Trans>Reference images (optional)</Trans> : <Trans>Photos</Trans>}
      </h3>
      <p className="text-small text-ink-2">
        {missing ? (
          <Trans>Add a photo, drawing, or screenshot if you have one.</Trans>
        ) : (
          <Trans>Add one photo. Extra angles can help identify the item.</Trans>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <PhotoTrigger
          connection={connection}
          camera
          onSelect={addPhotos}
          onError={pickError}
          variant="secondary"
          isDisabled={busy || photos.length >= MAX_PHOTOS}
        >
          <Camera size={18} aria-hidden />
          <Trans>Take a photo</Trans>
        </PhotoTrigger>
        <PhotoTrigger
          allowFiles
          connection={connection}
          limit={MAX_PHOTOS - photos.length}
          onSelect={addPhotos}
          onError={pickError}
          variant="secondary"
          isDisabled={busy || photos.length >= MAX_PHOTOS}
        >
          <Images size={18} aria-hidden />
          {missing ? <Trans>Choose images</Trans> : <Trans>Choose photos</Trans>}
        </PhotoTrigger>
      </div>
      {photos.length > 0 && (
        <ul aria-label={t`Photos`} className="m-0 grid list-none grid-cols-2 gap-2 p-0">
          {photos.map(({ file, hash, url }, index) => (
            <li
              key={hash}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
            >
              {url ? (
                <PhotoImage src={url} className="aspect-square w-full rounded-lg" />
              ) : (
                <bdi className="truncate">{file.name}</bdi>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label={t`Remove photo ${index + 1}`}
                isDisabled={busy}
                onPress={() => {
                  if (url) {
                    revokePhotoPreview(url);
                    previews.current.delete(url);
                  }
                  releasePhoto(adapters.images, connection, file);
                  selected.current.delete(file);
                  setPhotos(photos.filter((photo) => photo.hash !== hash));
                  setStatus('');
                }}
              >
                <X size={16} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={missing ? t`Report missing item` : t`Add found item`}
        onBack={() =>
          void canLeave().then((ok) => {
            if (ok) onBack();
          })
        }
        backDisabled={busy}
      />
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {!missing && photosSection}
        <section className="kept-card">
          <TextField
            label={missing ? t`Item name or short description` : t`Description`}
            value={description}
            onChange={setDescription}
            isRequired
            isDisabled={busy}
            inputProps={{ maxLength: 200 }}
          />
          {missing ? (
            <AriaTextField
              className="grid gap-1"
              value={details}
              onChange={setDetails}
              isDisabled={busy}
            >
              <Label>
                <Trans>Details (optional)</Trans>
              </Label>
              <TextArea className={inputClass} rows={4} maxLength={500} />
              <Description>
                <Trans>Include identifying details and where or when you last saw it.</Trans>
              </Description>
            </AriaTextField>
          ) : (
            <>
              <TextField
                label={t`Where was it found?`}
                value={foundAt}
                onChange={setFoundAt}
                isRequired
                isDisabled={busy}
                inputProps={{ maxLength: 180 }}
              />
              <TextField
                label={t`Where is it kept?`}
                value={keptAt}
                onChange={setKeptAt}
                isRequired
                isDisabled={busy}
                inputProps={{ maxLength: 180 }}
              />
            </>
          )}
          {locations.length > 0 && (!location || locations.length > 1) && (
            <LocationPicker
              cache={cache}
              value={location?.id ?? null}
              onChange={setLocationId}
              disabled={busy}
            />
          )}
        </section>
        {missing && photosSection}
        <p role="status" className="m-0 text-ink-2 empty:sr-only">
          {status}
        </p>
        <p id={saveHintId} role="status" className="m-0 text-small text-ink-2 empty:sr-only">
          {busy ? undefined : saveHint}
        </p>
        <Button
          type="submit"
          isPending={busy}
          isDisabled={!!saveHint}
          aria-describedby={saveHint && !busy ? saveHintId : undefined}
        >
          {missing ? <Trans>Save missing item</Trans> : <Trans>Save found item</Trans>}
        </Button>
      </form>
    </section>
  );
}
