/**
 * The sync status line (D36, D148, D188): what the phone's queue and copy
 * are doing, in one quiet line that appears only when there is something to say.
 *
 * - "Offline · 12 waiting to sync", or "Offline · as of last sync, 14:02" (D188). The queue holds
 *   more than captures (a label claim, a move, "seen"), so it never says "captures";
 * - on iOS, "Open to finish syncing (12)": the queue moves only while Kept is open (D36);
 * - "Update Kept to finish syncing" / "…ask your admin" when the server refused the queue (D148);
 * - a full phone, a partial copy, and a denied persistent-storage request;
 * - "A change couldn't apply: the drill was trashed by Alfred" for each drop whose answer names
 *   what changed (D35, T14's `result.notice`), with Restore
 *   (the inbox's dropped changes, where the op can be applied again) and × to dismiss it;
 * - "2 changes need a look", to the inbox, for the other drops and reviews (D35).
 *
 * A polite live region says "12 waiting to sync" when the queue grows; the capture
 * screen says "Captured." itself, for its own shutter.
 */
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { AlertIcon, InfoIcon, XIcon } from '@/components/icons';
import { Pill, type PillTone } from '@/components/page';
import { originalName } from '@/components/things/original-file';
import { useConfirm } from '@/components/ui/confirm';
import { toast } from '@/components/ui/toast';
import { downloadsWork, saveFile, shareFiles } from '@/lib/files';
import { formatLocale, usePrefs } from '@/lib/prefs';
import { asOfTime } from '@/offline/as-of';
import { useOffline, useSyncStatus } from '@/offline/provider';
import { LOCAL_REQUEST_TOO_LARGE } from '@/offline/send-queue';
import {
  hasRecoverableChange,
  LOCAL_SYNC_FAILED,
  RESTORE_EPOCH_MISMATCH,
  type SyncNotice,
} from '@/offline/store';

/** Notices spelled out one by one; more than this and the rest are counted. */
const SHOWN_NOTICES = 3;

function RecoveryActions({
  notice,
  dismiss,
}: {
  notice: SyncNotice;
  dismiss: () => Promise<void>;
}) {
  const { t } = useLingui();
  const offline = useOffline();
  const confirm = useConfirm();
  const [files, setFiles] = useState<File[]>([]);
  const download = downloadsWork();
  const recoverable = hasRecoverableChange(notice.result?.reason);
  const recover = async () => {
    try {
      const originals = (await offline?.engine.noticeFiles(notice.id)) ?? [];
      const recovered = originals
        .filter((file) => file.kind === 'original')
        .map(
          ({ id, blob }, index) =>
            new File([blob], originalName(id, blob.type, `file-${index + 1}`), {
              type: blob.type,
            }),
        );
      const change = recoverable ? await offline?.engine.recoveryNoticeItem(notice.id) : undefined;
      if (change) {
        recovered.unshift(
          new File([JSON.stringify(change, null, 2)], 'sync-change.json', {
            type: 'application/json',
          }),
        );
      }
      setFiles(recovered);
    } catch {
      toast({ title: t`Couldn't get the file ready. Try again.`, tone: 'danger' });
    }
  };
  const discard = async () => {
    if (
      await confirm({
        title: recoverable ? t`Discard the saved change?` : t`Discard the files on this device?`,
        body: t`Save a copy first if you want to keep them.`,
        confirmLabel: recoverable ? t`Discard change` : t`Discard files`,
        destructive: true,
      })
    )
      await dismiss();
  };
  const link = 'font-semibold underline underline-offset-2';
  return (
    <span className="flex flex-wrap items-center gap-2">
      {!recoverable && <Trans>Files are still on this device.</Trans>}
      {notice.result?.reason === LOCAL_SYNC_FAILED && offline && (
        <AriaButton
          className={link}
          onPress={() =>
            void offline.engine.retryHeldChange(notice.id).catch(() => {
              toast({ title: t`A change couldn't sync.`, tone: 'danger' });
            })
          }
        >
          <Trans>Retry</Trans>
        </AriaButton>
      )}
      {files.length === 0 ? (
        <AriaButton className={link} onPress={() => void recover()}>
          {recoverable ? t`Recover change` : t`Recover files`}
        </AriaButton>
      ) : (
        files.map((file) => (
          <AriaButton
            key={file.name}
            className={link}
            onPress={() => {
              if (download) saveFile(file);
              else
                void shareFiles([file]).then((result) => {
                  if (result === 'refused')
                    toast({ title: t`Couldn't share the file. Try again.`, tone: 'danger' });
                });
            }}
          >
            {file.name}
          </AriaButton>
        ))
      )}
      <AriaButton className={link} onPress={() => void discard()}>
        {recoverable ? t`Discard change` : t`Discard files`}
      </AriaButton>
    </span>
  );
}

/** "A change couldn't apply: the drill was trashed by Alfred" (D35). */
function ChangeNotice({
  notice,
  onDismiss,
}: {
  notice: SyncNotice;
  onDismiss: (discardFiles?: boolean) => Promise<void>;
}) {
  const { t } = useLingui();
  const n = notice.result?.notice;
  const name = n?.name;
  const by = n?.by.displayName;
  const recoverable = hasRecoverableChange(notice.result?.reason);
  const text =
    notice.result?.reason === RESTORE_EPOCH_MISMATCH ? (
      t`SheepKeep was restored or replaced. This change is saved on this device for review.`
    ) : notice.result?.reason === LOCAL_REQUEST_TOO_LARGE ? (
      t`This change exceeds the server’s sync limit. A copy is saved on this device.`
    ) : !n ? (
      notice.kind === 'needs_review' ? (
        t`A synced change needs review.`
      ) : (
        t`A change couldn't sync.`
      )
    ) : n.action === 'trashed' ? (
      <Trans>
        A change couldn't apply: <bdi>{name}</bdi> was trashed by <bdi>{by}</bdi>.
      </Trans>
    ) : n.action === 'moved' ? (
      <Trans>
        A change couldn't apply: <bdi>{name}</bdi> was moved by <bdi>{by}</bdi>.
      </Trans>
    ) : (
      <Trans>
        A change couldn't apply: <bdi>{name}</bdi> was removed by <bdi>{by}</bdi>.
      </Trans>
    );
  return (
    <Pill tone="warn" icon={<AlertIcon />} className="max-w-full rounded-[12px]">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {text}{' '}
        {(n || notice.result?.inboxItemId) && (
          <Link
            to="/inbox"
            search={n ? { 'f.kind': 'sync_drop' } : {}}
            className="font-semibold underline underline-offset-2"
          >
            {n ? t`Restore` : t`Inbox`}
          </Link>
        )}
      </span>
      {notice.hasLocalFiles || recoverable ? (
        <RecoveryActions notice={notice} dismiss={() => onDismiss(true)} />
      ) : (
        <AriaButton
          aria-label={t`Dismiss`}
          onPress={() => void onDismiss()}
          className="-me-1 grid size-7 shrink-0 place-items-center rounded-full outline-none hover:bg-sunken data-focus-visible:outline-2 data-focus-visible:outline-info [&_svg]:size-3.5"
        >
          <XIcon aria-hidden="true" />
        </AriaButton>
      )}
    </Pill>
  );
}

/** iPhone, iPad, and an iPad that says it is a Mac (it has touch). */
function appleMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
}

export function SyncStatus() {
  const { t } = useLingui();
  const status = useSyncStatus();
  const offline = useOffline();
  const { locale, digits, region } = usePrefs();
  const [announcement, setAnnouncement] = useState('');
  const [showAllNotices, setShowAllNotices] = useState(false);
  const lastWaiting = useRef<number | null>(null);

  const waiting = status ? status.counts.waiting + status.counts.uploading : 0;
  const queue = plural(waiting, { one: '# waiting to sync', other: '# waiting to sync' });
  useEffect(() => {
    if (lastWaiting.current !== null && waiting > lastWaiting.current) setAnnouncement(queue);
    // Synced: nothing left to say.
    if (waiting === 0) setAnnouncement('');
    lastWaiting.current = waiting;
  }, [waiting, queue]);

  const lines: { key: string; tone: PillTone; text: ReactNode }[] = [];
  const notices: SyncNotice[] = [];
  if (status) {
    const time = status.asOf ? asOfTime(status.asOf, formatLocale(locale, digits, region)) : null;
    if (status.problem === 'client_outdated')
      lines.push({ key: 'outdated', tone: 'warn', text: t`Update SheepKeep to finish syncing.` });
    else if (status.problem === 'server_outdated')
      lines.push({
        key: 'outdated',
        tone: 'warn',
        text: t`SheepKeep on the server is older than this app; ask your admin.`,
      });
    else if (status.problem === 'storage_full')
      lines.push({
        key: 'full',
        tone: 'danger',
        text: t`This phone is out of space for SheepKeep. Free some space to keep capturing offline.`,
      });
    if (status.problem === 'offline')
      lines.push({
        key: 'offline',
        tone: 'neutral',
        text:
          waiting > 0
            ? t`Offline, ${queue}`
            : time
              ? t`Offline, as of last sync, ${time}`
              : t`Offline`,
      });
    else if (waiting > 0 && appleMobile())
      lines.push({ key: 'open', tone: 'info', text: t`Open to finish syncing (${waiting})` });
    notices.push(...(showAllNotices ? status.notices : status.notices.slice(0, SHOWN_NOTICES)));
    const remaining = status.notices.length - notices.length;
    if (remaining > 0)
      lines.push({
        key: 'attention',
        tone: 'warn',
        text: (
          <AriaButton
            className="underline underline-offset-2"
            onPress={() => setShowAllNotices(true)}
          >
            {plural(remaining, { one: '# more sync notice', other: '# more sync notices' })}
          </AriaButton>
        ),
      });
    if (status.truncated)
      lines.push({
        key: 'truncated',
        tone: 'neutral',
        text: t`Only part of your SheepKeep is on this phone.`,
      });
    if (status.persisted === false && waiting > 0)
      lines.push({
        key: 'persist',
        tone: 'neutral',
        text: t`This browser may clear SheepKeep's offline copy after weeks unused. Open SheepKeep to sync soon.`,
      });
  }

  // No store (still loading, or no IndexedDB): online-only, nothing to say or announce.
  if (!status) return null;
  return (
    <>
      {lines.length + notices.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3 md:px-6" data-testid="sync-status">
          {notices.map((n) => (
            <ChangeNotice
              key={n.id}
              notice={n}
              onDismiss={async (discardFiles) => {
                if (discardFiles) await offline?.engine.dismissNotice(n.id, true);
                else await offline?.engine.dismissNotice(n.id);
              }}
            />
          ))}
          {lines.map((l) => (
            <Pill
              key={l.key}
              tone={l.tone}
              icon={l.tone === 'neutral' || l.tone === 'info' ? <InfoIcon /> : <AlertIcon />}
            >
              {l.text}
            </Pill>
          ))}
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
