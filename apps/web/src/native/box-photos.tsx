import { Trans, useLingui } from '@lingui/react/macro';
import { Archive, Camera, Check, Image, Plus, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { inventoryPaths, qs } from '@/api/inventory/paths';
import type { AttachmentView, Page, ThingView, UpdateAttachmentBody } from '@/api/inventory/types';
import { useErrorText } from '@/components/page';
import { PhotoImage } from '@/components/photo-image';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { Dialog, Modal } from '@/components/ui/dialog';
import { useFormat } from '@/lib/format';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import type { Connection } from './bridge';
import { previewUrl } from './inventory';
import type { Target } from './labels';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';

type View = 'current' | 'archived' | 'location';
type AlbumPage = Page<AttachmentView> & { locationPhotos?: AttachmentView[] };

function count(page: AlbumPage | undefined) {
  return page?.next_cursor ? `${page.items.length}+` : (page?.items.length ?? 0);
}

export function BoxPhotos({
  connection,
  target,
  name,
  online,
  canEdit,
  onBack,
  onAdd,
  onChanged,
  onAuthError,
}: {
  connection: Connection;
  target: Target;
  name: string;
  online: boolean;
  canEdit: boolean;
  onBack: () => void;
  onAdd: (kind: 'photos' | 'location-photo') => void;
  onChanged: () => void;
  onAuthError: (reason: 'expired' | 'restored') => void;
}) {
  const { t } = useLingui();
  const format = useFormat();
  const { transport, media } = usePlatform();
  const errorText = useErrorText();
  const confirm = useConfirm();
  const [view, setView] = useState<View>('current');
  const [current, setCurrent] = useState<AlbumPage>();
  const [archived, setArchived] = useState<AlbumPage>();
  const [cover, setCover] = useState<string>();
  const [viewing, setViewing] = useState<string>();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState('');
  const latest = useRef({ errorText, onAuthError });
  latest.current = { errorText, onAuthError };

  const path = inventoryPaths.thingAttachments(target.id);
  const fail = useCallback((error: unknown) => {
    if (isAuthRefusal(error)) latest.current.onAuthError('expired');
    else if (isRestoreEpochMismatch(error)) latest.current.onAuthError('restored');
    else setStatus(latest.current.errorText(error));
  }, []);

  const page = useCallback(
    (archived: boolean, cursor?: string) =>
      transport.request<AlbumPage>(
        connection,
        path +
          qs({
            role: 'photo',
            limit: 100,
            archivedPhotos: archived || undefined,
            includeLocationPhotos: !archived && !cursor ? true : undefined,
            cursor,
          }),
      ),
    [connection, path, transport],
  );
  const load = useCallback(async () => {
    if (!online || target.kind !== 'thing') return;
    const [now, before, thing] = await Promise.all([
      page(false),
      page(true),
      transport.request<ThingView>(connection, inventoryPaths.thing(target.id)),
    ]);
    setCurrent(now);
    setArchived(before);
    setCover(thing.thumbnailAttachmentId ?? undefined);
  }, [connection, online, page, target.id, target.kind, transport]);

  useEffect(() => {
    void load().catch(fail);
  }, [fail, load]);

  const shown =
    (view === 'current'
      ? current?.items
      : view === 'archived'
        ? archived?.items
        : current?.locationPhotos) ?? [];
  const cursor =
    view === 'current' ? current?.next_cursor : view === 'archived' ? archived?.next_cursor : null;
  const chosen = shown.filter((photo) => photo.canManage !== false && selected.has(photo.id));
  const index = shown.findIndex((photo) => photo.id === viewing);
  const photo = shown[index];
  const photoLabel = photo?.name || t`Photo ${index + 1}`;
  const preview =
    photo && previewUrl(photo.file?.displayUrl ?? photo.file?.thumbUrl, connection.origin);
  const canManage = canEdit && online && photo?.canManage !== false;
  const takenAt = photo?.locationPhotoTakenAt ?? photo?.createdAt;

  function switchView(next: View) {
    setView(next);
    setSelected(new Set());
    setSelecting(false);
    setStatus('');
    setNotice('');
  }

  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function finishSelection() {
    setSelecting(false);
    setSelected(new Set());
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      await work();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  const patch = (photo: AttachmentView, body: UpdateAttachmentBody) =>
    transport.request<AttachmentView>(connection, inventoryPaths.attachment(photo.id), {
      method: 'PATCH',
      ifMatch: photo.rowVersion,
      body,
    });

  async function changePhoto(photo: AttachmentView, change: UpdateAttachmentBody) {
    await run(async () => {
      const saved = await patch(photo, change);
      const replace = (entry: AttachmentView) => (entry.id === saved.id ? saved : entry);
      setCurrent(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.map(replace),
            ...(previous.locationPhotos && {
              locationPhotos: previous.locationPhotos.map(replace),
            }),
          },
      );
      if (change.selectThumbnail) setCover(saved.id);
      onChanged();
    });
  }

  function changeMembership(work: () => Promise<void>, message?: string) {
    return run(async () => {
      try {
        await work();
        setNotice(message ?? '');
      } finally {
        // Refresh after a partial batch as well, so the remaining rows carry current versions.
        setViewing(undefined);
        finishSelection();
        await load().catch(fail);
        onChanged();
      }
    });
  }

  function setArchivedState(photos: AttachmentView[], value: boolean) {
    return changeMembership(
      async () => {
        for (const entry of photos) await patch(entry, { photoArchived: value });
      },
      photos.length === 1 ? (value ? t`Photo archived.` : t`Photo restored.`) : undefined,
    );
  }

  async function remove(photos: AttachmentView[]) {
    const count = photos.length;
    const ok = await confirm({
      title:
        count === 1 ? t`Delete this photo permanently?` : t`Delete ${count} photos permanently?`,
      body: t`This cannot be undone. Archive them instead to keep them.`,
      confirmLabel: t`Delete`,
      cancelLabel: t`Cancel`,
      destructive: true,
    });
    if (!ok) return;
    await changeMembership(async () => {
      for (const entry of photos)
        await transport.request(connection, inventoryPaths.attachment(entry.id), {
          method: 'DELETE',
        });
    });
  }

  async function showMore() {
    if (!cursor || view === 'location') return;
    await run(async () => {
      const next = await page(view === 'archived', cursor);
      const setPage = view === 'archived' ? setArchived : setCurrent;
      setPage(
        (previous) =>
          previous && {
            ...previous,
            next_cursor: next.next_cursor,
            items: [...previous.items, ...next.items],
          },
      );
    });
  }

  return (
    <section className="grid gap-3">
      <ScreenHeader
        title={<Trans>Photos</Trans>}
        onBack={onBack}
        icon={<Image size={18} aria-hidden />}
        trailing={
          canEdit && view !== 'archived' ? (
            <Button
              variant="ghost"
              size="small"
              isDisabled={busy}
              onPress={() => onAdd(view === 'location' ? 'location-photo' : 'photos')}
            >
              {view === 'location' ? (
                <Camera size={16} aria-hidden />
              ) : (
                <Plus size={16} aria-hidden />
              )}
              {view === 'location' ? <Trans>Add location photo</Trans> : <Trans>Add photos</Trans>}
            </Button>
          ) : undefined
        }
      />
      <p className="m-0 text-small text-ink-2">
        <bdi>{name}</bdi>
      </p>
      <div className="flex flex-wrap justify-between gap-2">
        <div className="kept-chips">
          {(
            [
              ['current', t`Current (${count(current)})`],
              ['archived', t`Archived (${count(archived)})`],
              ['location', t`Location photos (${current?.locationPhotos?.length ?? 0})`],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              variant="secondary"
              size="small"
              className="kept-chip"
              aria-pressed={view === key}
              isDisabled={busy}
              onPress={() => switchView(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        {online &&
          canEdit &&
          view !== 'location' &&
          (selecting || shown.some((photo) => photo.canManage !== false)) && (
            <Button
              variant="ghost"
              size="small"
              isDisabled={busy}
              onPress={() => (selecting ? finishSelection() : setSelecting(true))}
            >
              {selecting ? <Trans>Done</Trans> : <Trans>Select</Trans>}
            </Button>
          )}
      </div>
      {!online && (
        <p className="text-ink-2" role="status">
          <Trans>Connect to SheepKeep to manage photos.</Trans>
        </p>
      )}
      {status && !photo && <p role="alert">{status}</p>}
      {notice && <p role="status">{notice}</p>}
      {online && !current && !status && (
        <p role="status" className="text-small text-ink-2">
          <Trans>Loading…</Trans>
        </p>
      )}
      {online && current && shown.length === 0 && (
        <p className="text-ink-2">
          {view === 'archived' ? <Trans>Nothing archived.</Trans> : <Trans>No photos yet.</Trans>}
        </p>
      )}
      <ul className="kept-photo-grid">
        {shown.map((entry, index) => {
          const src = previewUrl(entry.file?.thumbUrl, connection.origin);
          const isSelected = selected.has(entry.id);
          return (
            <li key={entry.id}>
              <Button
                variant="secondary"
                className="kept-photo"
                aria-pressed={selecting ? isSelected : undefined}
                aria-label={entry.name || t`Photo ${index + 1}`}
                isDisabled={busy || (selecting && entry.canManage === false)}
                onPress={() => (selecting ? toggle(entry.id) : setViewing(entry.id))}
              >
                {src ? (
                  <PhotoImage
                    src={src}
                    rotation={entry.photoRotation}
                    className="absolute inset-0"
                  />
                ) : (
                  <Image size={28} aria-hidden />
                )}
                {isSelected && (
                  <span className="kept-photo-check" aria-hidden>
                    <Check size={14} />
                  </span>
                )}
              </Button>
            </li>
          );
        })}
      </ul>
      {online && cursor && (
        <Button variant="secondary" size="small" isPending={busy} onPress={() => void showMore()}>
          <Trans>Show more</Trans>
        </Button>
      )}
      {online && canEdit && chosen.length > 0 && (
        <div className="kept-photo-actions" role="toolbar" aria-label={t`Selected photos`}>
          <Button
            variant="secondary"
            isPending={busy}
            onPress={() => void setArchivedState(chosen, view === 'current')}
          >
            {view === 'current' ? (
              <Archive size={16} aria-hidden />
            ) : (
              <RotateCcw size={16} aria-hidden />
            )}
            {view === 'current' ? <Trans>Archive</Trans> : <Trans>Restore</Trans>}
          </Button>
          <Button variant="secondary" isDisabled={busy} onPress={() => void remove(chosen)}>
            <Trash2 size={16} aria-hidden />
            <Trans>Delete</Trans>
          </Button>
        </div>
      )}
      {photo && (
        <Modal
          isOpen
          onOpenChange={(open) => {
            if (!open) setViewing(undefined);
          }}
        >
          <Dialog title={t`Photo ${index + 1} of ${shown.length}`}>
            {preview && (
              <PhotoImage
                src={preview}
                alt={photoLabel}
                rotation={photo.photoRotation}
                contain
                loading="eager"
                className="h-[min(50dvh,26rem)] w-full rounded-lg bg-sunken"
              />
            )}
            {takenAt && (
              <time dateTime={takenAt} className="text-small text-ink-2">
                {format.dateTime(takenAt)}
              </time>
            )}
            {shown.length > 1 && (
              <div className="flex flex-wrap justify-between gap-2">
                <Button
                  variant="secondary"
                  size="small"
                  isDisabled={busy || index === 0}
                  onPress={() => setViewing(shown[index - 1]?.id)}
                >
                  <Trans>Previous photo</Trans>
                </Button>
                <Button
                  variant="secondary"
                  size="small"
                  isDisabled={busy || index === shown.length - 1}
                  onPress={() => setViewing(shown[index + 1]?.id)}
                >
                  <Trans>Next photo</Trans>
                </Button>
              </div>
            )}
            {canManage && (
              <div className="flex flex-wrap gap-2">
                {view === 'archived' ? (
                  <Button
                    variant="secondary"
                    size="small"
                    isDisabled={busy}
                    onPress={() => void setArchivedState([photo], false)}
                  >
                    <Trans>Restore photo</Trans>
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="small"
                      isDisabled={busy || !photo.file?.mime.startsWith('image/')}
                      onPress={() =>
                        void changePhoto(photo, {
                          photoRotation: ((photo.photoRotation ?? 0) + 90) % 360,
                        })
                      }
                    >
                      <RotateCw size={16} aria-hidden />
                      <Trans>Rotate clockwise</Trans>
                    </Button>
                    {view === 'current' && photo.file?.thumbUrl && (
                      <Button
                        variant="secondary"
                        size="small"
                        isDisabled={busy || cover === photo.id}
                        onPress={() => void changePhoto(photo, { selectThumbnail: true })}
                      >
                        {cover === photo.id ? (
                          <Trans>Current thumbnail</Trans>
                        ) : (
                          <Trans>Use as thumbnail</Trans>
                        )}
                      </Button>
                    )}
                    {view === 'current' && (
                      <Button
                        variant="secondary"
                        size="small"
                        isDisabled={busy}
                        onPress={() => void setArchivedState([photo], true)}
                      >
                        <Trans>Archive photo</Trans>
                      </Button>
                    )}
                  </>
                )}
                {photo.file && (
                  <Button
                    variant="ghost"
                    size="small"
                    isDisabled={busy}
                    onPress={() => {
                      const file = photo.file;
                      if (file)
                        void run(() =>
                          media.openRemote(connection, {
                            thing: target.id,
                            file: file.id,
                            mime: file.mime,
                          }),
                        );
                    }}
                  >
                    <Trans>Open original photo</Trans>
                  </Button>
                )}
                {view !== 'location' && (
                  <Button
                    variant="ghost"
                    size="small"
                    isDisabled={busy}
                    onPress={() => void remove([photo])}
                  >
                    <Trans>Delete</Trans>
                  </Button>
                )}
              </div>
            )}
            {status && <p role="alert">{status}</p>}
          </Dialog>
        </Modal>
      )}
    </section>
  );
}
