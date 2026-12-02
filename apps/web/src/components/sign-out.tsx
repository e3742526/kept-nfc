import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { signOut } from '@/api/auth';
import { useMe } from '@/api/queries';
import { LeaveIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { currentOffline, wipeOffline } from '@/offline/open';
import { LOCAL_REQUEST_TOO_LARGE } from '@/offline/store';
import { TRY } from '@/try/flag';

/** Unanswered changes and refused changes whose local recovery data sign-out deletes (D36). */
async function unsyncedCount(): Promise<number> {
  const offline = await currentOffline().catch(() => null);
  if (!offline) return 0;
  try {
    const [pending, notices] = await Promise.all([
      offline.store.pending(),
      offline.store.notices(),
    ]);
    return (
      pending.length +
      notices.filter(
        (notice) => notice.hasLocalFiles || notice.result?.reason === LOCAL_REQUEST_TOO_LARGE,
      ).length
    );
  } catch {
    return 0;
  }
}

/**
 * Signs out, then clears every cached response and the phone's offline copy (D36, D181: nothing
 * stays behind on logout). Unsynced captures would go with it, so it asks first (D36). Resolves
 * false when the person chose to stay. `next`: where the sign-in page returns to (a fresh sign-in
 * to re-authenticate, e.g. the recovery kit's download).
 */
export function useSignOut() {
  const { t } = useLingui();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const userId = useMe().data?.user.id ?? null;
  return async (opts: { next?: string } = {}): Promise<boolean> => {
    const unsynced = await unsyncedCount();
    if (
      unsynced > 0 &&
      !(await confirm({
        title: plural(unsynced, {
          one: "# capture hasn't synced. Signing out deletes it.",
          other: "# captures haven't synced. Signing out deletes them.",
        }),
        body: t`Stay signed in to finish syncing or recover any files still on this device first.`,
        confirmLabel: t`Sign out anyway`,
        destructive: true,
      }))
    )
      return false;
    try {
      await signOut();
    } catch {
      // Signed out or not, the local state goes.
    }
    await wipeOffline(userId).catch(() => {});
    qc.clear();
    void navigate({ to: '/signin', search: opts.next ? { next: opts.next } : {} });
    return true;
  };
}

/** Try SheepKeep (D246) has no account to leave: its banner's Reset starts the household again. */
export function SignOutButton() {
  return TRY ? null : <SignOut />;
}

function SignOut() {
  const signOutAndLeave = useSignOut();
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="secondary"
      className="w-full"
      isPending={pending}
      onPress={async () => {
        setPending(true);
        try {
          await signOutAndLeave();
        } finally {
          setPending(false);
        }
      }}
    >
      <LeaveIcon />
      <Trans>Sign out</Trans>
    </Button>
  );
}
