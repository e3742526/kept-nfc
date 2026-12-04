import { can, newId, type Role } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { UserPlus, Users } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ApiError } from '@/api/client';
import { paths } from '@/api/paths';
import type {
  CreateInviteBody,
  CreateInviteResult,
  LocationDetail,
  Member,
  MembersPage,
  PendingInvite,
} from '@/api/types';
import { useErrorText } from '@/components/page';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { CopyButton } from '@/components/ui/copy-button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogFooter, Modal } from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { isolate } from '@/lib/bidi';
import { dayOf, endOfDay } from '@/lib/day-end';
import { useFormat } from '@/lib/format';
import { useRoleLabels } from '@/lib/labels';
import { grantableRoles } from '@/lib/roles';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import type { Connection } from './bridge';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';

type AccessEditor = { kind: 'invite' } | { kind: 'member'; member: Member };
type MembersData = MembersPage & { location: LocationDetail };
type AuthError = (reason: 'expired' | 'restored') => void;

export function LocationMembers({
  locationId,
  connection,
  online,
  onBack,
  onAuthError,
}: {
  locationId: string;
  connection: Connection;
  online: boolean;
  onBack: () => void;
  onAuthError: AuthError;
}) {
  const { t } = useLingui();
  const { transport } = usePlatform();
  const roles = useRoleLabels();
  const format = useFormat();
  const errorText = useErrorText();
  const confirm = useConfirm();
  const [data, setData] = useState<MembersData>();
  const [editor, setEditor] = useState<AccessEditor>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const writing = useRef(false);
  const location = data?.location;
  const manage = !!location && can(location.role, 'members.manage');
  const disabled = !online || loading || busy;

  const handleLoadError = useEffectEvent((failure: unknown) => {
    setData(undefined);
    setEditor(undefined);
    if (isAuthRefusal(failure)) onAuthError('expired');
    else if (isRestoreEpochMismatch(failure)) onAuthError('restored');
    else setError(errorText(failure));
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload after membership and invite writes.
  useEffect(() => {
    if (!online) {
      setData(undefined);
      setEditor(undefined);
      setError('');
      setNotice('');
      return;
    }
    let active = true;
    setLoading(true);
    void Promise.all([
      transport.request<LocationDetail>(connection, paths.location(locationId)),
      transport.request<MembersPage>(connection, paths.locationMembers(locationId)),
    ])
      .then(([location, page]) => {
        if (!active) return;
        setData({ location, ...page });
      })
      .catch((failure: unknown) => {
        if (active) handleLoadError(failure);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [connection, locationId, online, revision, transport]);

  function refresh() {
    setLoading(true);
    setRevision((value) => value + 1);
  }

  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (disabled || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      return await work();
    } catch (failure) {
      if (isAuthRefusal(failure)) onAuthError('expired');
      else if (isRestoreEpochMismatch(failure)) onAuthError('restored');
      else if (failure instanceof ApiError && failure.status === 412) {
        setEditor(undefined);
        setError(t`Access changed. Review the latest settings and try again.`);
        refresh();
      } else {
        setError(errorText(failure));
        if (failure instanceof ApiError && (failure.status === 403 || failure.status === 404)) {
          setEditor(undefined);
          refresh();
        }
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function loadMore() {
    if (!data?.nextCursor) return;
    const query = new URLSearchParams({ cursor: data.nextCursor });
    void run(async () => {
      const page = await transport.request<MembersPage>(
        connection,
        `${paths.locationMembers(locationId)}?${query}`,
      );
      setData((current) => {
        if (!current) return current;
        const seen = new Set(current.members.map((member) => member.membershipId));
        return {
          ...current,
          ...page,
          members: [
            ...current.members,
            ...page.members.filter((member) => !seen.has(member.membershipId)),
          ],
        };
      });
    });
  }

  function openEditor(next: AccessEditor) {
    setError('');
    setEditor(next);
  }

  function createInvite(body: CreateInviteBody, idempotencyKey: string) {
    return run(async () => {
      const result = await transport.request<CreateInviteResult>(
        connection,
        paths.locationInvites(locationId),
        { method: 'POST', body, idempotencyKey },
      );
      refresh();
      return result;
    });
  }

  function updateAccess(member: Member, role: Role, expiresAt: string | null) {
    return run(async () => {
      await transport.request<Member>(
        connection,
        paths.locationMember(locationId, member.membershipId),
        {
          method: 'PATCH',
          ifMatch: member.rowVersion,
          body: { role, ...(expiresAt === member.expiresAt ? {} : { expiresAt }) },
        },
      );
      setEditor(undefined);
      setNotice(t`Access updated.`);
      refresh();
    });
  }

  function removeMember(member: Member) {
    void run(async () => {
      const name = isolate(member.displayName);
      if (
        !(await confirm({
          title: t`Remove ${name}?`,
          body: t`They will lose access to this location.`,
          confirmLabel: t`Remove`,
          destructive: true,
        }))
      )
        return;
      await transport.request(connection, paths.locationMember(locationId, member.membershipId), {
        method: 'DELETE',
      });
      setEditor(undefined);
      setNotice(t`Member removed.`);
      refresh();
    });
  }

  function revokeInvite(invite: PendingInvite) {
    void run(async () => {
      if (
        !(await confirm({
          title: t`Revoke this invite?`,
          body: t`The invite link will stop working.`,
          confirmLabel: t`Revoke`,
          destructive: true,
        }))
      )
        return;
      await transport.request(connection, paths.locationInvite(locationId, invite.id), {
        method: 'DELETE',
      });
      setNotice(t`Invite revoked.`);
      refresh();
    });
  }

  function setViewerMoney(moneyVisibleToViewers: boolean) {
    if (location?.rowVersion === undefined) return;
    const version = location.rowVersion;
    void run(async () => {
      await transport.request<LocationDetail>(connection, paths.location(locationId), {
        method: 'PATCH',
        ifMatch: version,
        body: { moneyVisibleToViewers },
      });
      refresh();
    });
  }

  const live = online && data && location?.kind !== 'personal';
  return (
    <section className="grid gap-4">
      <ScreenHeader
        title={<Trans>Members</Trans>}
        onBack={onBack}
        icon={<Users size={18} aria-hidden />}
      />
      {!online && (
        <p role="status">
          <Trans>Connect to the server to see and manage members.</Trans>
        </p>
      )}
      {online && loading && !data && (
        <p role="status">
          <Trans>Loading members…</Trans>
        </p>
      )}
      {online && error && (!editor || !manage) && (
        <div className="grid gap-2">
          <p role="alert">{error}</p>
          {!data && !loading && (
            <Button
              variant="secondary"
              onPress={() => {
                setError('');
                refresh();
              }}
            >
              <Trans>Try again</Trans>
            </Button>
          )}
        </div>
      )}
      {online && notice && <p role="status">{notice}</p>}
      {live && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">
              <bdi>{data.location.name}</bdi>
            </h2>
            {manage && (
              <Button isDisabled={disabled} onPress={() => openEditor({ kind: 'invite' })}>
                <UserPlus size={16} aria-hidden />
                <Trans>Invite</Trans>
              </Button>
            )}
          </div>
          <ul className="kept-rows" aria-label={t`Location members`}>
            {data.members.map((member) => {
              const editable =
                manage &&
                !member.isYou &&
                member.role !== 'owner' &&
                (member.role !== 'admin' || can(data.location.role, 'admins.manage'));
              const name = member.displayName;
              return (
                <li
                  key={member.membershipId}
                  className="kept-row flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0 break-words">
                    <div className="font-semibold">
                      <bdi>{name}</bdi>
                      {member.isYou && (
                        <>
                          {' '}
                          <Trans>(you)</Trans>
                        </>
                      )}
                    </div>
                    <div className="text-small text-ink-2">{roles.one[member.role]}</div>
                    {member.expiresAt && (
                      <div className="text-small text-ink-2">
                        <Trans>
                          Access until {format.day(dayOf(member.expiresAt, data.location.timezone))}
                        </Trans>
                      </div>
                    )}
                  </div>
                  {editable && (
                    <Button
                      variant="secondary"
                      isDisabled={disabled}
                      aria-label={t`Edit access for ${name}`}
                      onPress={() => openEditor({ kind: 'member', member })}
                    >
                      <Trans>Edit access</Trans>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {data.nextCursor && (
            <Button variant="secondary" isDisabled={disabled} onPress={loadMore}>
              <Trans>Load more</Trans>
            </Button>
          )}
          {manage && data.invites.length > 0 && (
            <section className="grid gap-2">
              <h3 className="font-semibold">
                <Trans>Pending invites</Trans>
              </h3>
              <ul className="kept-rows">
                {data.invites.map((invite) => (
                  <li
                    key={invite.id}
                    className="kept-row flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 break-words">
                      {invite.email && <bdi className="block">{invite.email}</bdi>}
                      <div>{roles.one[invite.role]}</div>
                      <div className="text-small text-ink-2">
                        <Trans>
                          Link expires {format.day(dayOf(invite.expiresAt, data.location.timezone))}
                        </Trans>
                      </div>
                      {invite.membershipExpiresAt && (
                        <div className="text-small text-ink-2">
                          <Trans>
                            Access until{' '}
                            {format.day(dayOf(invite.membershipExpiresAt, data.location.timezone))}
                          </Trans>
                        </div>
                      )}
                    </div>
                    <Button
                      variant="secondary"
                      isDisabled={disabled}
                      onPress={() => revokeInvite(invite)}
                    >
                      <Trans>Revoke</Trans>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {manage &&
            data.location.rowVersion !== undefined &&
            typeof data.location.moneyVisibleToViewers === 'boolean' && (
              <section className="kept-card">
                <Switch
                  isSelected={data.location.moneyVisibleToViewers}
                  isDisabled={disabled}
                  onChange={setViewerMoney}
                >
                  <Trans>Viewers can see purchase and value details</Trans>
                </Switch>
                <p className="text-small text-ink-2">
                  <Trans>Applies to every viewer of this location.</Trans>
                </p>
              </section>
            )}
          {manage && editor && (
            <AccessDialog
              editor={editor}
              location={data.location}
              busy={busy}
              disabled={disabled}
              error={error}
              onClose={() => {
                setEditor(undefined);
                setError('');
              }}
              onInvite={createInvite}
              onUpdate={updateAccess}
              onRemove={removeMember}
            />
          )}
        </>
      )}
    </section>
  );
}

function AccessDialog({
  editor,
  location,
  busy,
  disabled,
  error,
  onClose,
  onInvite,
  onUpdate,
  onRemove,
}: {
  editor: AccessEditor;
  location: LocationDetail;
  busy: boolean;
  disabled: boolean;
  error: string;
  onClose: () => void;
  onInvite: (body: CreateInviteBody, key: string) => Promise<CreateInviteResult | undefined>;
  onUpdate: (member: Member, role: Role, expiresAt: string | null) => Promise<void>;
  onRemove: (member: Member) => void;
}) {
  const { t } = useLingui();
  const roles = useRoleLabels();
  const format = useFormat();
  const member = editor.kind === 'member' ? editor.member : undefined;
  const cap = location.membershipExpiresAt;
  const capDay = cap ? dayOf(cap, location.timezone) : null;
  const existing = member?.expiresAt ?? null;
  const existingDay = existing ? dayOf(existing, location.timezone) : null;
  const today = dayOf(new Date().toISOString(), location.timezone);
  const [role, setRole] = useState<Role>(member?.role ?? 'member');
  const [limited, setLimited] = useState(!!existing || !!cap);
  const [day, setDay] = useState(existingDay ?? capDay);
  const [invite, setInvite] = useState<CreateInviteResult>();
  const attempt = useRef<{ request: string; key: string }>(undefined);
  const expiresAt =
    !limited || !day
      ? null
      : day === capDay
        ? cap
        : day === existingDay
          ? existing
          : endOfDay(day, location.timezone);
  const dateInvalid =
    limited &&
    (!expiresAt || (cap !== null && expiresAt > cap) || Date.parse(expiresAt) <= Date.now());
  async function submit() {
    if (disabled || dateInvalid) return;
    if (member) {
      await onUpdate(member, role, expiresAt);
    } else {
      const body = { role, membershipExpiresAt: expiresAt };
      const request = JSON.stringify(body);
      if (attempt.current?.request !== request) attempt.current = { request, key: newId() };
      const result = await onInvite(body, attempt.current.key);
      if (result) setInvite(result);
    }
  }

  return (
    <Modal
      isOpen
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog
        showClose={false}
        title={
          member ? (
            <Trans>
              Edit access for <bdi>{member.displayName}</bdi>
            </Trans>
          ) : (
            <Trans>
              Invite to <bdi>{location.name}</bdi>
            </Trans>
          )
        }
      >
        {invite ? (
          <div className="grid gap-3">
            {invite.url ? (
              <>
                <p className="text-small text-ink-2">
                  <Trans>
                    This link works once and expires{' '}
                    {format.day(dayOf(invite.expiresAt, location.timezone))}.
                  </Trans>
                </p>
                <bdi className="break-all">{invite.url}</bdi>
                <CopyButton text={invite.url} label={t`Copy invite link`} variant="primary" />
              </>
            ) : (
              <p role="status">
                <Trans>
                  The invite was created. To get a fresh link, revoke it and create another.
                </Trans>
              </p>
            )}
            <DialogFooter>
              <Button variant="secondary" onPress={onClose}>
                <Trans>Done</Trans>
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Segmented<Role>
              label={t`Role`}
              value={role}
              onChange={setRole}
              description={roles.what[role]}
              options={grantableRoles(location.role).map((value) => ({
                id: value,
                label: roles.one[value],
                isDisabled: busy,
              }))}
            />
            <Switch isSelected={limited} isDisabled={busy || cap !== null} onChange={setLimited}>
              <Trans>Set an access end date</Trans>
            </Switch>
            {limited && (
              <DatePicker
                label={t`Last day`}
                value={day}
                onChange={setDay}
                minValue={today}
                maxValue={capDay}
              />
            )}
            {capDay && (
              <p className="text-small text-ink-2">
                <Trans>Access can’t extend past your own end date, {format.day(capDay)}.</Trans>
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {member && (
              <Button
                variant="secondary"
                className="text-danger"
                isDisabled={disabled}
                onPress={() => onRemove(member)}
              >
                <Trans>Remove member</Trans>
              </Button>
            )}
            <DialogFooter>
              <Button variant="secondary" isDisabled={busy} onPress={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                type="submit"
                isDisabled={
                  disabled || dateInvalid || (member?.role === role && existing === expiresAt)
                }
                isPending={busy}
              >
                {member ? <Trans>Save access</Trans> : <Trans>Create invite link</Trans>}
              </Button>
            </DialogFooter>
          </form>
        )}
      </Dialog>
    </Modal>
  );
}
