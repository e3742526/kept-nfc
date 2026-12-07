import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { inventoryPaths } from '@/api/inventory/paths';
import type { RevealResult, ThingView } from '@/api/inventory/types';
import { paths } from '@/api/paths';
import { useErrorText } from '@/components/page';
import SecretList from '@/components/things/secret-list';
import { Button } from '@/components/ui/button';
import type { ToastContentData } from '@/components/ui/toast';
import { usePlatform } from './adapters';
import type { Connection, NativeRequestOptions } from './bridge';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';

export function RecordSecrets({
  connection,
  thing,
  canEdit,
  enabled,
  canEnable,
  refresh,
  onAuthError,
}: {
  connection: Connection;
  thing: ThingView;
  canEdit: boolean;
  enabled: boolean;
  canEnable: boolean;
  refresh: () => void;
  onAuthError?: ((reason: 'expired' | 'restored') => void) | undefined;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const { transport, lifecycle } = usePlatform();
  const [notice, setNotice] = useState<ToastContentData>();
  const [foreground, setForeground] = useState(true);
  const [enabling, setEnabling] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const listener = lifecycle.onAppStateChange(({ active }) => setForeground(active));
    return () => void listener.then((remove) => remove()).catch(() => {});
  }, [enabled, lifecycle]);
  const request = async <T,>(path: string, options: NativeRequestOptions) => {
    try {
      return await transport.request<T>(connection, path, options);
    } catch (error) {
      if (isAuthRefusal(error)) onAuthError?.('expired');
      if (isRestoreEpochMismatch(error)) onAuthError?.('restored');
      throw error;
    }
  };
  const enable = async () => {
    setEnabling(true);
    setNotice(undefined);
    try {
      await request(paths.locationModules(thing.locationId), {
        method: 'POST',
        body: { module: 'secrets', enabled: true },
      });
      refresh();
    } catch (error) {
      setNotice({ title: errorText(error), tone: 'danger' });
    } finally {
      setEnabling(false);
    }
  };
  const label = t`Passwords and codes`;
  return (
    <section className="kept-card">
      <h3 className="kept-card-title">
        <Trans>Passwords and codes</Trans>
      </h3>
      {enabled && foreground && (
        <SecretList
          thing={thing}
          canEdit={canEdit}
          refresh={refresh}
          notify={setNotice}
          actions={{
            set: (key, value) =>
              request<void>(inventoryPaths.thingSecret(thing.id, key), {
                method: 'PUT',
                body: { value },
              }),
            reveal: (key) =>
              request<RevealResult>(inventoryPaths.thingSecretReveal(thing.id, key), {
                method: 'POST',
              }),
            copied: (key) =>
              request<void>(inventoryPaths.thingSecretCopied(thing.id, key), { method: 'POST' }),
          }}
        />
      )}
      {!enabled && (
        <>
          <p className="m-0 text-small text-ink-2">
            <Trans>Off in this location</Trans>
          </p>
          {canEnable ? (
            <Button size="small" isPending={enabling} onPress={() => void enable()}>
              <Trans>Turn on {label} here</Trans>
            </Button>
          ) : (
            <p className="m-0 text-small text-ink-2">
              <Trans>Ask an admin of this location to turn it on.</Trans>
            </p>
          )}
        </>
      )}
      {notice && (
        <p className="m-0 text-small" role={notice.tone === 'danger' ? 'alert' : 'status'}>
          {notice.title}
          {notice.description && <span className="block">{notice.description}</span>}
        </p>
      )}
    </section>
  );
}
