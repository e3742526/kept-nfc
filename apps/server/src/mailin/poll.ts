import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newId } from '@kept/shared';
import { allowPrivateAddresses } from '../ai/runtime.js';
import { capture } from '../capture/service.js';
import type { Keyring, Sealed } from '../crypto/envelope.js';
import type { Pools } from '../db/pools.js';
import { type Scope, withScope, withSystem } from '../db/scope.js';
import { ingestFile } from '../files/ingest.js';
import { AppError } from '../http/errors.js';
import type { JobQueue } from '../jobs/queue.js';
import type { SystemJobDeps } from '../jobs/system.js';
import { renderPdf, writeData } from '../reports/render/render.js';
import type { FileStorage } from '../storage/blob-store.js';
import { ImageLimiter } from '../storage/derivatives.js';
import { type MailboxConfig, openMailboxConfig } from './config.js';
import { type ReadMail, readMail } from './read.js';
import { MAX_MESSAGE_BYTES, type MailSession, type MailSource, MailSourceError } from './source.js';

// The `mail-in` job (1.4, D231): every 10 minutes, each active mailbox's new mail becomes draft
// receipts, as a RECEIPT capture made by the person who connected the mailbox.
//
// - The first poll of a folder (or one whose UIDVALIDITY changed) only sets the mark: mail that
//   was already there is never read, only mail that arrives after.
// - At most MAX_PER_POLL messages a poll, oldest first; the rest wait for the next one.
// - A message's attached photos and PDFs are its receipt's pages. With none, its body becomes a
//   one-page PDF (reports/template/email.typ), so the receipt prompt reads its text (pdf-text).
//   A message with neither, from a sender the mailbox doesn't allow, or past MAX_MESSAGE_BYTES,
//   is recorded and skipped.
// - The capture runs in the creator's scope: their rights, the location's AI budget (D121), and
//   the capture's own audit (`purchase.capture`). If they no longer administer the location
//   (they can't see the mailbox), the mailbox turns off (`creator_left`, as D180 does for a
//   webhook); a refused sign-in turns it off too (`auth_failed`), so a wrong password isn't tried
//   every 10 minutes until the server locks the account. Saving the mailbox turns it back on.
// - A completed message is recorded in mailbox_messages (the page's recent mail) together with
//   the cursor update. A failed connection or write leaves the current UID for the next poll.

export const MAIL_IN_JOB = 'mail-in';
export const MAX_PER_POLL = 20;
const UID_WINDOW = 512;

export { MAX_MESSAGE_BYTES } from './source.js';

/** A mailbox polled more recently than this is left for the next run. */
const POLL_GAP_MINUTES = 9;
const MAIL_IN_LOCK = 0x6b6d6169; // kmai

export type MailInDeps = {
  pools: Pick<Pools, 'app' | 'system'>;
  files: FileStorage | null;
  keyring: Keyring | null;
  source: MailSource;
  /** The worker's tenant sender: the receipt's extraction and a PDF's text. */
  sendTenant?: SystemJobDeps['sendTenant'];
  log: { info: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
};

type Due = {
  id: string;
  location_id: string;
  created_by: string;
  allowed_senders: string[];
  uid_validity: number | null;
  last_uid: number | null;
};

export type PollOutcome = { mailbox: string; read: number; receipts: number; error?: string };

/** The jobs' sender as a JobQueue, for capture() and ingestFile(). */
function queueOf(deps: MailInDeps): JobQueue | null {
  const send = deps.sendTenant;
  if (!send) return null;
  return {
    send: async () => {
      throw new Error('mail-in sends only tenant jobs');
    },
    sendTenant: (client, name, data, dedupe) =>
      send(client, name, data, {
        startAfter: new Date(Date.now() + (dedupe?.startAfter ?? 0) * 1000),
        ...(dedupe && {
          singletonKey: dedupe.singletonKey,
          singletonSeconds: dedupe.singletonSeconds,
          singletonNextSlot: true,
        }),
      }),
  };
}

async function setMailbox(
  deps: MailInDeps,
  id: string,
  u: {
    uidValidity?: number;
    lastUid?: number;
    error?: string | null;
    off?: 'creator_left' | 'auth_failed';
    polled?: boolean;
  },
): Promise<void> {
  await withSystem(deps.pools.system, (_tx, c) =>
    c.query(
      `UPDATE public.mailboxes
          SET uid_validity = coalesce($2::bigint, uid_validity),
              last_uid = coalesce($3::bigint, last_uid),
              last_error = CASE WHEN $4::boolean THEN $5 ELSE last_error END,
              active = CASE WHEN $6::text IS NULL THEN active ELSE false END,
              disabled_reason = coalesce($6, disabled_reason),
              last_polled_at = CASE WHEN $7::boolean THEN now() ELSE last_polled_at END
        WHERE id = $1`,
      [
        id,
        u.uidValidity ?? null,
        u.lastUid ?? null,
        u.error !== undefined,
        u.error ?? null,
        u.off ?? null,
        u.polled === true,
      ],
    ),
  );
}

type MessageResult = {
  mail: ReadMail | null;
  outcome: 'receipt' | 'no_receipt' | 'sender_not_allowed' | 'too_large' | 'failed';
  purchaseId: string | null;
};

async function checkpoint(
  deps: MailInDeps,
  m: Due,
  uidValidity: number,
  uid: number,
  result: MessageResult,
): Promise<void> {
  await withSystem(deps.pools.system, async (_tx, c) => {
    const advanced = await c.query(
      `UPDATE public.mailboxes SET last_uid = $2
        WHERE id = $1 AND uid_validity = $3 AND last_uid < $2`,
      [m.id, uid, uidValidity],
    );
    if (!advanced.rowCount) throw new Error('mail-in: mailbox cursor changed during the poll');
    await c.query(
      `INSERT INTO public.mailbox_messages (location_id, mailbox_id, uid_validity, uid,
                                            from_address, subject, received_at, outcome,
                                            purchase_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (mailbox_id, uid_validity, uid) DO NOTHING`,
      [
        m.location_id,
        m.id,
        uidValidity,
        uid,
        result.mail?.from ?? null,
        result.mail?.subject ?? null,
        result.mail?.date ?? null,
        result.outcome,
        result.purchaseId,
      ],
    );
  });
}

/** A receipt keeps its identity across a retry between capture and the UID checkpoint. */
function mailReceiptId(
  mailbox: string,
  config: MailboxConfig,
  uidValidity: number,
  uid: number,
): string {
  const hash = createHash('sha256')
    .update('kept:mail-in:')
    .update(
      JSON.stringify([
        mailbox,
        config.host,
        config.port,
        config.username,
        config.folder,
        uidValidity,
        uid,
      ]),
    )
    .digest('hex');
  const variant = ((Number.parseInt(hash[16] as string, 16) & 3) | 8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** The files one message gives its receipt, written to `dir`: its attachments, or its body. */
async function receiptFiles(
  mail: ReadMail,
  dir: string,
): Promise<{ file: string; bytes: Buffer }[]> {
  if (mail.files.length > 0) {
    return Promise.all(
      mail.files.map(async (f) => {
        const file = path.join(dir, newId());
        await writeFile(file, f.bytes);
        return { file, bytes: f.bytes };
      }),
    );
  }
  if (!mail.body) return [];
  const job = await mkdtemp(path.join(dir, 'email-'));
  await writeData(job, {
    subject: mail.subject ?? '',
    from: mail.from ?? '',
    date: mail.date ? mail.date.toUTCString() : '',
    paragraphs: mail.body,
  });
  const out = await renderPdf(job, {}, 'email');
  const { readFile } = await import('node:fs/promises');
  return [{ file: out.file, bytes: await readFile(out.file) }];
}

/** One message: its files ingested and its receipt captured, as the mailbox's creator. */
async function captureMail(
  deps: MailInDeps & { files: FileStorage },
  scope: Scope,
  m: Due,
  id: string,
  mail: ReadMail,
  dir: string,
): Promise<string | null> {
  const exists = await withScope(deps.pools.app, scope, async (_tx, client) => {
    const { rowCount } = await client.query(
      'SELECT 1 FROM public.purchases WHERE id = $1 AND location_id = $2',
      [id, m.location_id],
    );
    return (rowCount ?? 0) > 0;
  });
  if (exists) return id;
  const parts = await receiptFiles(mail, dir);
  if (parts.length === 0) return null;
  const jobs = queueOf(deps);
  const limiter =
    deps.files.imageLimiter ?? new ImageLimiter(Math.max(1, deps.files.imageConcurrency));
  const fileIds: string[] = [];
  for (const p of parts) {
    const up = await ingestFile(
      { pools: deps.pools, files: deps.files, limiter, waitForImage: true, log: deps.log, jobs },
      scope,
      {
        file: p.file,
        sha256: createHash('sha256').update(p.bytes).digest('hex'),
        bytes: p.bytes.length,
        fileId: newId(),
        locationId: m.location_id,
        class: 'evidence',
      },
      { requestId: null },
    );
    fileIds.push(up.body.id);
  }
  const result = await withScope(deps.pools.app, scope, (tx, client) =>
    capture(
      { tx, client, scope, requestId: `mail-in-${m.id}`.slice(0, 64), jobs, files: deps.files },
      {
        id,
        locationId: m.location_id,
        target: { unplaced: true },
        mode: 'receipt',
        batchId: newId(),
        files: [...new Set(fileIds)].map((fileId) => ({ fileId, role: 'receipt' as const })),
        ...(mail.subject ? { note: mail.subject.slice(0, 500) } : {}),
      },
      { via: 'op' },
    ),
  );
  return result.purchaseId ?? id;
}

async function mailboxVisible(deps: MailInDeps, scope: Scope, id: string): Promise<boolean> {
  return withScope(deps.pools.app, scope, async (_tx, c) => {
    const { rows } = await c.query('SELECT 1 FROM public.mailboxes WHERE id = $1', [id]);
    return rows.length > 0;
  });
}

/** Poll one mailbox, leaving its first uncompleted UID in place on failure. */
async function pollMailbox(deps: MailInDeps, m: Due, signal: AbortSignal): Promise<PollOutcome> {
  signal.throwIfAborted();
  const out: PollOutcome = { mailbox: m.id, read: 0, receipts: 0 };
  const scope: Scope = { userId: m.created_by, mfa: false };
  const disable = async (code: 'auth_failed' | 'creator_left') => {
    await setMailbox(deps, m.id, { off: code, error: code, polled: true });
    return { ...out, error: code };
  };
  let session: MailSession | undefined;
  let dir: string | undefined;
  try {
    // The creator still administers the location: the mailbox is visible to them (0120).
    if (!(await mailboxVisible(deps, scope, m.id))) return await disable('creator_left');
    if (!deps.keyring || !deps.files) return { ...out, error: 'not_configured' };
    const files = deps.files;
    const sealed = await withSystem(deps.pools.system, async (_tx, c) => {
      const { rows } = await c.query<{ config_ciphertext: Sealed }>(
        'SELECT config_ciphertext FROM kept.mailbox_config($1)',
        [m.id],
      );
      return rows[0]?.config_ciphertext ?? null;
    });
    if (!sealed) return { ...out, error: 'missing' };
    const config = openMailboxConfig(deps.keyring, m.id, sealed);
    session = await deps.source(config, { allowPrivate: await allowPrivateAddresses(deps.pools) });
    signal.throwIfAborted();
    await mkdir(files.tmpDir, { recursive: true });
    dir = await mkdtemp(path.join(files.tmpDir, 'mail-in-'));
    signal.throwIfAborted();
    const folder = session.folder();
    if (m.uid_validity !== folder.uidValidity || m.last_uid === null) {
      // The first poll, or the folder was recreated: from now on.
      await setMailbox(deps, m.id, {
        uidValidity: folder.uidValidity,
        lastUid: Math.max(0, folder.uidNext - 1),
        error: null,
        polled: true,
      });
      return out;
    }
    const lastScanned = Math.min(m.last_uid + UID_WINDOW, folder.uidNext - 1);
    const listed = lastScanned > m.last_uid ? await session.list(m.last_uid + 1, lastScanned) : [];
    const refs = listed.slice(0, MAX_PER_POLL);
    for (const ref of refs) {
      signal.throwIfAborted();
      out.read += 1;
      let mail: ReadMail | null = null;
      let outcome: MessageResult['outcome'] = 'no_receipt';
      let purchaseId: string | null = null;
      try {
        if (ref.size > MAX_MESSAGE_BYTES) outcome = 'too_large';
        else {
          const raw = await session.source(ref.uid, MAX_MESSAGE_BYTES);
          if (raw && raw.length > MAX_MESSAGE_BYTES) outcome = 'too_large';
          else if (raw) {
            mail = await readMail(raw).catch(() => {
              deps.log.error({ mailbox: m.id, uid: ref.uid }, 'mail-in: malformed message');
              return null;
            });
            if (!mail) outcome = 'failed';
            else if (
              m.allowed_senders.length > 0 &&
              !(mail.from && m.allowed_senders.includes(mail.from))
            ) {
              outcome = 'sender_not_allowed';
            } else {
              signal.throwIfAborted();
              const id = mailReceiptId(m.id, config, folder.uidValidity, ref.uid);
              purchaseId = await captureMail({ ...deps, files }, scope, m, id, mail, dir);
              outcome = purchaseId ? 'receipt' : 'no_receipt';
            }
          }
        }
      } catch (e) {
        signal.throwIfAborted();
        if (
          e instanceof AppError &&
          (e.status === 403 || e.status === 404) &&
          !(await mailboxVisible(deps, scope, m.id))
        ) {
          return await disable('creator_left');
        }
        // Only a definitively unsupported file is terminal for this message.
        if (!(e instanceof AppError) || e.code !== 'unsupported_media_type') throw e;
        outcome = 'failed';
        deps.log.error({ err: e, mailbox: m.id, uid: ref.uid }, 'mail-in: unsupported attachment');
      }
      signal.throwIfAborted();
      await checkpoint(deps, m, folder.uidValidity, ref.uid, { mail, outcome, purchaseId });
      if (purchaseId) out.receipts += 1;
    }
    // When the window is exhausted, advance beyond UID gaps left by expunged messages.
    await setMailbox(deps, m.id, {
      ...(listed.length <= MAX_PER_POLL && lastScanned > m.last_uid
        ? { lastUid: lastScanned }
        : {}),
      error: null,
      polled: true,
    });
    return out;
  } catch (e) {
    signal.throwIfAborted();
    const code = e instanceof MailSourceError ? e.code : 'failed';
    if (code === 'auth_failed') return disable(code);
    deps.log.error({ err: e, mailbox: m.id }, 'mail-in: the poll failed');
    await setMailbox(deps, m.id, { error: code, polled: true });
    return { ...out, error: code };
  } finally {
    await session?.close().catch(() => {});
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

/** One run: every active mailbox due a poll, one at a time; then the old records go. */
export async function runMailIn(deps: MailInDeps): Promise<PollOutcome[]> {
  // Job expiry does not stop an already running handler. Hold a database session lock from
  // the due scan through the last UID update, across processes and worker restarts.
  const lock = await deps.pools.system.connect();
  const controller = new AbortController();
  const onError = (error: Error) => controller.abort(error);
  lock.on('error', onError);
  try {
    const { rows } = await lock.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [
      MAIL_IN_LOCK,
    ]);
    if (!rows[0]?.ok) return [];
    return await pollDueMailboxes(deps, controller.signal);
  } finally {
    // Destroy the dedicated lock connection so it cannot return to the pool holding a lock.
    lock.release(true);
    lock.off('error', onError);
  }
}

async function pollDueMailboxes(deps: MailInDeps, signal: AbortSignal): Promise<PollOutcome[]> {
  const due = await withSystem(deps.pools.system, async (_tx, c) => {
    const { rows } = await c.query<Due>(
      `SELECT m.id, m.location_id, m.created_by, m.allowed_senders,
              m.uid_validity::float8 AS uid_validity, m.last_uid::float8 AS last_uid
         FROM public.mailboxes m JOIN public.locations l ON l.id = m.location_id
        WHERE m.active AND l.deleted_at IS NULL
          AND (m.last_polled_at IS NULL
               OR m.last_polled_at < now() - make_interval(mins => $1))
        ORDER BY m.last_polled_at NULLS FIRST, m.id
        LIMIT 100`,
      [POLL_GAP_MINUTES],
    );
    return rows;
  });
  const outcomes: PollOutcome[] = [];
  for (const m of due) outcomes.push(await pollMailbox(deps, m, signal));
  signal.throwIfAborted();
  await withSystem(deps.pools.system, (_tx, c) =>
    c.query(`DELETE FROM public.mailbox_messages WHERE created_at < now() - interval '90 days'`),
  );
  return outcomes;
}
