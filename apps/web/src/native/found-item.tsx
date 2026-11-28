import { LOST_AND_FOUND_MIN_PHOTOS, LOST_AND_FOUND_TYPE_KEY } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { Camera, Images, X } from 'lucide-react';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { FileTrigger } from 'react-aria-components';
import { PhotoImage } from '@/components/photo-image';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { TextField } from '@/components/ui/text-field';
import { hashBlob } from '@/lib/sha256';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import { type Connection, StorageFullError } from './bridge';
import { LocationPicker, writableLocations } from './destination';
import type { InventoryCache } from './inventory';
import { mobileFileLimit, saveOnPhone } from './outbox';

const MAX_PHOTOS = 20;

type Photo = { file: File; hash: string; url?: string };

export function FoundItemForm({
  connection,
  cache,
  leaveRef,
  onBack,
  onSaved,
}: {
  connection: Connection;
  cache: InventoryCache;
  leaveRef: Ref<() => Promise<boolean>>;
  onBack: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const confirm = useConfirm();
  const [description, setDescription] = useState('');
  const [foundAt, setFoundAt] = useState('');
  const [keptAt, setKeptAt] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [locationId, setLocationId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const inFlight = useRef(false);
  const previews = useRef(new Set<string>());
  const mounted = useRef(true);
  const locations = writableLocations(cache);
  const location = locationId ? locations.find(({ id }) => id === locationId) : locations[0];
  const type = cache.types.find(
    (entry) => entry.builtinKey === LOST_AND_FOUND_TYPE_KEY && !entry.copiedFromId,
  );
  const canSave = !!location && !!type && photos.length >= LOST_AND_FOUND_MIN_PHOTOS;

  useEffect(() => {
    const urls = previews.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  async function canLeave() {
    if (inFlight.current) return false;
    if (!(description || foundAt || keptAt || photos.length)) return true;
    return confirm({
      title: t`Discard this draft?`,
      confirmLabel: t`Discard draft`,
      destructive: true,
    });
  }
  useImperativeHandle(leaveRef, () => canLeave);

  async function addPhotos(source: FileList | null) {
    if (!source?.length || inFlight.current) return;
    const files = Array.from(source);
    if (
      files.some(
        (file) =>
          (!!file.type && !file.type.startsWith('image/')) ||
          file.size === 0 ||
          file.size > mobileFileLimit,
      ) ||
      files.length + photos.length > MAX_PHOTOS
    ) {
      setStatus(t`Choose up to 20 photos, each no larger than 25 MB.`);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setStatus('');
    try {
      const hashes = new Set(photos.map(({ hash }) => hash));
      const accepted: Photo[] = [];
      for (const file of files) {
        const hash = await hashBlob(file);
        if (!hashes.has(hash)) {
          hashes.add(hash);
          accepted.push({ file, hash });
        }
      }
      if (!mounted.current) return;
      for (const photo of accepted) {
        if (typeof URL.createObjectURL !== 'function') break;
        photo.url = URL.createObjectURL(photo.file);
        previews.current.add(photo.url);
      }
      setPhotos([...photos, ...accepted]);
      if (accepted.length !== files.length) {
        setStatus(t`This photo is already attached. Take a photo from another angle.`);
      }
    } catch {
      setStatus(t`Could not read these photos. Try choosing them again.`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!canSave || !type || !location || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus('');
    const found = foundAt.trim();
    const kept = keptAt.trim();
    const note = [
      ...(found ? [t`Found at ${found}`] : []),
      ...(kept ? [t`Kept at ${kept}`] : []),
    ].join('\n');
    try {
      await saveOnPhone(
        connection,
        {
          locationId: location.id,
          typeId: type.id,
          name: description.trim() || t`Unidentified item`,
          captureIntent: 'add',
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

  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={t`Add found item`}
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
        <section className="kept-card">
          <h3 className="kept-card-title">
            <Trans>Photos</Trans>
          </h3>
          <p className="text-small text-ink-2">
            <Trans>Take at least two photos of the item from different angles.</Trans>
          </p>
          <div className="flex flex-wrap gap-2">
            <FileTrigger
              acceptedFileTypes={['image/*']}
              defaultCamera="environment"
              onSelect={addPhotos}
            >
              <Button variant="secondary" isDisabled={busy || photos.length >= MAX_PHOTOS}>
                <Camera size={18} aria-hidden />
                <Trans>Take a photo</Trans>
              </Button>
            </FileTrigger>
            <FileTrigger acceptedFileTypes={['image/*']} allowsMultiple onSelect={addPhotos}>
              <Button variant="secondary" isDisabled={busy || photos.length >= MAX_PHOTOS}>
                <Images size={18} aria-hidden />
                <Trans>Choose photos</Trans>
              </Button>
            </FileTrigger>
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
                        URL.revokeObjectURL(url);
                        previews.current.delete(url);
                      }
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
        <section className="kept-card">
          <TextField
            label={t`Description (optional)`}
            value={description}
            onChange={setDescription}
            isDisabled={busy}
            inputProps={{ maxLength: 200 }}
          />
          <TextField
            label={t`Where was it found? (optional)`}
            value={foundAt}
            onChange={setFoundAt}
            isDisabled={busy}
            inputProps={{ maxLength: 180 }}
          />
          <TextField
            label={t`Where is it kept? (optional)`}
            value={keptAt}
            onChange={setKeptAt}
            isDisabled={busy}
            inputProps={{ maxLength: 180 }}
          />
          {locations.length > 1 && (
            <LocationPicker
              cache={cache}
              value={location?.id ?? null}
              onChange={setLocationId}
              disabled={busy}
            />
          )}
        </section>
        <p role="status" className="m-0 text-ink-2 empty:sr-only">
          {status}
        </p>
        <Button type="submit" isPending={busy} isDisabled={!canSave}>
          <Trans>Save found item</Trans>
        </Button>
      </form>
    </section>
  );
}
