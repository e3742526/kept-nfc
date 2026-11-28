import { DEFAULT_DIGEST_TIME, newId } from '@kept/shared';
import type pg from 'pg';
import { withSystem } from '../db/scope.js';
import { JOB_POLICIES } from '../jobs/policies.js';
import {
  type ChannelMessage,
  type ChannelSender,
  type ChannelTarget,
  errorCode,
  type ReminderItem,
  type ReminderRecipient,
  type SendOutcome,
} from './channel.js';
import type { DeliverDeps } from './deliver.js';
import { OCCURRENCE_COLUMNS, type OccurrenceRow, reminderItems } from './items.js';
import { loadUsers } from './recipients.js';

// `reminder-digest` (every 15 minutes, kept_system; D29, D122): each
// person's daily digest, once their own clock has reached their digest time (08:00 unless they
// chose, in user_profiles.timezone). One message per channel listing every item waiting for it,
// across all their locations, each with its location's own due date.
//
// Once per person, local day and channel: notification_digests' key. A pass leases the digest
// row (send_claim, 0202) and builds the message in one short transaction, sends with no
// transaction open, and records the outcome in another, fenced by the lease: the deliveries it
// listed become `sent` with the digest. A failed send releases the lease and the next pass tries
// again. Like reminder-deliver, external channels are at-least-once across a crash after the
// provider accepted the send but before the outcome was recorded. A webhook sends in the claiming
// transaction, since its enqueue commits with the outcome. The rule is "the first pass at or past the digest
// time on that local date", so a digest time inside the spring-forward gap goes out at the first
// minute after it (01:00 on 24 April 2026 in Cairo), and one inside the autumn overlap goes out
// once. Quiet hours don't delay a digest: the person chose its time.

export type DigestOptions = { now?: Date };

export type DigestResult = { sent: number; skipped: number; failed: number };

type Due = { user_id: string; channel_id: string; digest_on: string };

/** Who is due a digest on which channel, at `now`. */
async function dueDigests(client: pg.ClientBase, now: Date): Promise<Due[]> {
  const { rows } = await client.query<Due>(
    `SELECT d.user_id, d.channel_id, (($1::timestamptz) AT TIME ZONE p.timezone)::date::text AS digest_on
       FROM (SELECT DISTINCT user_id, channel_id FROM public.reminder_deliveries
              WHERE status = 'digest') d
       JOIN public.user_profiles p ON p.user_id = d.user_id
      WHERE (($1::timestamptz) AT TIME ZONE p.timezone)::time
              >= coalesce(p.digest_time, $2::time)
        AND NOT EXISTS (
          SELECT 1 FROM public.notification_digests g
           WHERE g.user_id = d.user_id AND g.channel_id = d.channel_id
             AND g.digest_on = (($1::timestamptz) AT TIME ZONE p.timezone)::date
             AND g.sent_at IS NOT NULL)
      ORDER BY d.user_id, d.channel_id`,
    [now.toISOString(), DEFAULT_DIGEST_TIME],
  );
  return rows;
}

type Waiting = OccurrenceRow & { state: string; member: boolean };

/** How long a pass holds a digest it is sending before another pass may take it over: the
 * job's own expiry, renewed every third of it while the provider call runs. */
const LEASE_SECONDS = JOB_POLICIES['reminder-digest'].expireInSeconds;

type DigestKey = [userId: string, digestOn: string, channelId: string, claim: string];

/** What a claimed digest sends: built in the claiming transaction, sent after it commits. */
type DigestPlan = {
  sender: ChannelSender;
  target: ChannelTarget;
  user: ReminderRecipient;
  message: ChannelMessage;
  /** The deliveries it lists, marked `sent` with the digest. */
  ids: string[];
};

type Settled = 'sent' | 'skipped' | 'nothing' | { failed: string };

/** Releases the lease with no send recorded (nothing to send, or skipped). */
async function release(client: pg.ClientBase, key: DigestKey): Promise<void> {
  await client.query(
    `UPDATE public.notification_digests SET send_claim = NULL, send_claimed_at = NULL
      WHERE user_id = $1 AND digest_on = $2 AND channel_id = $3 AND send_claim = $4`,
    key,
  );
}

const markDeliveries = (
  client: pg.ClientBase,
  due: Due,
  ids: string[],
  status: string,
  error: string | null,
) =>
  ids.length === 0
    ? Promise.resolve()
    : client.query(
        `UPDATE public.reminder_deliveries
            SET status = $4, error = $5, sent_at = CASE WHEN $4 = 'sent' THEN now() END
          WHERE user_id = $1 AND channel_id = $2 AND occurrence_id = ANY($3::uuid[])
            AND status = 'digest'`,
        [due.user_id, due.channel_id, ids, status, error],
      );

/** Records a send's outcome, fenced by the lease: a pass whose lease another pass took over
 * records nothing (that pass sends and records its own). */
async function settle(
  deps: DeliverDeps,
  client: pg.ClientBase,
  due: Due,
  key: DigestKey,
  ids: string[],
  outcome: SendOutcome,
): Promise<Settled> {
  if (outcome.status === 'failed') {
    // The deliveries stay waiting and the lease goes: the next pass tries again. Returned, not
    // thrown, so the release commits.
    await release(client, key);
    return { failed: errorCode(outcome.error) };
  }
  if (outcome.status === 'skipped') {
    const { rowCount } = await client.query(
      `UPDATE public.notification_digests SET send_claim = NULL, send_claimed_at = NULL
        WHERE user_id = $1 AND digest_on = $2 AND channel_id = $3 AND send_claim = $4`,
      key,
    );
    if (!rowCount) return 'nothing';
    await markDeliveries(client, due, ids, 'skipped', errorCode(outcome.error));
    return 'skipped';
  }
  const { rowCount } = await client.query(
    `UPDATE public.notification_digests
        SET sent_at = now(), send_claim = NULL, send_claimed_at = NULL
      WHERE user_id = $1 AND digest_on = $2 AND channel_id = $3 AND send_claim = $4
        AND sent_at IS NULL`,
    key,
  );
  if (!rowCount) {
    deps.log?.error({ userId: due.user_id, channelId: due.channel_id }, 'digest lease lost');
    return 'nothing';
  }
  await markDeliveries(client, due, ids, 'sent', null);
  return 'sent';
}

async function sendPlan(plan: DigestPlan, client?: pg.ClientBase): Promise<SendOutcome> {
  try {
    const out = await plan.sender.send(plan.target, plan.user, plan.message, client);
    return out.status === 'sent' ? out : { status: out.status, error: errorCode(out.error) };
  } catch {
    return { status: 'failed', error: 'send_error' };
  }
}

/** One person's digest on one channel. */
async function sendDigest(deps: DeliverDeps, due: Due): Promise<Settled> {
  const key: DigestKey = [due.user_id, due.digest_on, due.channel_id, newId()];
  const prepared = await withSystem(deps.pools.system, async (_tx, client) => {
    await client.query(
      `INSERT INTO public.notification_digests (user_id, digest_on, channel_id)
       VALUES ($1, $2, $3) ON CONFLICT ON CONSTRAINT notification_digests_pk DO NOTHING`,
      key.slice(0, 3),
    );
    const claim = await client.query(
      `UPDATE public.notification_digests
          SET send_claim = $4, send_claimed_at = now()
        WHERE user_id = $1 AND digest_on = $2 AND channel_id = $3 AND sent_at IS NULL
          AND (send_claimed_at IS NULL OR send_claimed_at <= now() - make_interval(secs => $5))
        RETURNING 1`,
      [...key, LEASE_SECONDS],
    );
    // Sent already, or another pass is sending it now: the next pass looks again.
    if (!claim.rowCount) return 'nothing' as const;
    const { rows: waiting } = await client.query<Waiting>(
      `SELECT ${OCCURRENCE_COLUMNS}, o.state,
              EXISTS (SELECT 1 FROM public.memberships m
                       WHERE m.location_id = o.location_id AND m.user_id = d.user_id
                         AND (m.expires_at IS NULL OR m.expires_at > now())) AS member
         FROM public.reminder_deliveries d
         JOIN public.reminder_occurrences o ON o.id = d.occurrence_id
        WHERE d.user_id = $1 AND d.channel_id = $2 AND d.status = 'digest'
        ORDER BY o.due_on NULLS LAST, o.created_at, o.id`,
      [due.user_id, due.channel_id],
    );
    const closed = waiting.filter((w) => w.state !== 'open').map((w) => w.id);
    const gone = waiting.filter((w) => w.state === 'open' && !w.member).map((w) => w.id);
    await markDeliveries(client, due, closed, 'skipped', 'closed');
    await markDeliveries(client, due, gone, 'skipped', 'not_member');
    const live = waiting.filter((w) => w.state === 'open' && w.member);
    if (live.length === 0) {
      await release(client, key);
      return 'nothing' as const;
    }
    const ids = live.map((w) => w.id);

    const { rows: channels } = await client.query<{
      id: string;
      kind: ChannelTarget['kind'];
      user_id: string;
    }>('SELECT id, kind, user_id FROM public.notification_channels WHERE id = $1', [
      due.channel_id,
    ]);
    const ch = channels[0];
    const sender = ch ? deps.channels?.[ch.kind] : undefined;
    const user = (await loadUsers(deps, client, [due.user_id])).get(due.user_id);
    if (!ch || ch.user_id !== due.user_id || !sender || !user || user.banned) {
      const why = !sender && ch ? 'channel_off' : 'channel_gone';
      return settle(deps, client, due, key, ids, { status: 'skipped', error: why });
    }
    const items: ReminderItem[] = await reminderItems(client, live, deps.publicUrl);
    const plan: DigestPlan = {
      sender,
      target: { id: ch.id, kind: ch.kind, userId: ch.user_id },
      user,
      message: { mode: 'digest', digestOn: due.digest_on, items },
      ids,
    };
    // A webhook's send enqueues its job: it commits with the digest it records.
    if (ch.kind === 'webhook')
      return settle(deps, client, due, key, ids, await sendPlan(plan, client));
    return plan;
  });
  if (typeof prepared === 'string' || !('ids' in prepared)) return prepared;

  // The provider call runs with no transaction open and no row locked (DF-3); the lease keeps
  // other passes off this digest, renewed while a slow provider is still sending.
  let renewing = false;
  const timer = setInterval(
    () => {
      if (renewing) return;
      renewing = true;
      void withSystem(deps.pools.system, (_tx, client) =>
        client.query(
          `UPDATE public.notification_digests SET send_claimed_at = now()
            WHERE user_id = $1 AND digest_on = $2 AND channel_id = $3 AND send_claim = $4`,
          key,
        ),
      )
        .catch(() => deps.log?.error({ userId: due.user_id }, 'digest lease update failed'))
        .finally(() => {
          renewing = false;
        });
    },
    (LEASE_SECONDS * 1000) / 3,
  );
  timer.unref();
  try {
    const outcome = await sendPlan(prepared);
    return await withSystem(deps.pools.system, (_tx, client) =>
      settle(deps, client, due, key, prepared.ids, outcome),
    );
  } finally {
    clearInterval(timer);
  }
}

class DigestFailed extends Error {
  constructor(readonly code: string) {
    super(`digest not sent: ${code}`);
    this.name = 'DigestFailed';
  }
}

/** One pass: every digest due now. Throws after the pass if any failed (the next pass, or
 * pg-boss's retry, tries those again; the sent ones stay sent). */
export async function runDigests(
  deps: DeliverDeps & {
    log?: { error: (obj: object, msg: string) => void };
  },
  opts: DigestOptions = {},
): Promise<DigestResult> {
  const now = opts.now ?? new Date();
  const due = await withSystem(deps.pools.system, (_tx, client) => dueDigests(client, now));
  const result: DigestResult = { sent: 0, skipped: 0, failed: 0 };
  for (const d of due) {
    try {
      const done = await sendDigest(deps, d);
      if (typeof done === 'object') throw new DigestFailed(done.failed);
      if (done === 'sent') result.sent += 1;
      else if (done === 'skipped') result.skipped += 1;
    } catch (err) {
      result.failed += 1;
      deps.log?.error({ err, userId: d.user_id, channelId: d.channel_id }, 'digest not sent');
    }
  }
  return result;
}
