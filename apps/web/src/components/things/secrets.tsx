import { HOME_AUTOMATION_TYPE_KEY } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { lazy, Suspense } from 'react';
import { thingApi } from '@/api/inventory/thing-api';
import { LoadingRows, Notice, Section } from '@/components/page';
import { useOnline } from '@/lib/online';
import { ModuleOff, useThingCtx } from './context';

function SecretsOffline() {
  return <Notice title={<Trans>Needs a connection</Trans>} />;
}

// Reading and changing a code both need the server, so keep the form out of the offline precache.
const SecretList = lazy(() => import('./secret-list').catch(() => ({ default: SecretsOffline })));

export function SecretsSection() {
  const { thing, moduleOn, can, refresh } = useThingCtx();
  const { t } = useLingui();
  const hasSecretFields = thing.secrets.length > 0 || thing.fields.some((f) => f.secret);
  const homeAutomation = thing.type?.builtinKey === HOME_AUTOMATION_TYPE_KEY;
  const enabled = moduleOn('secrets');
  const online = useOnline();
  if (!hasSecretFields || (!enabled && !homeAutomation && !thing.secrets.some((s) => s.set)))
    return null;
  return (
    <Section title={<Trans>Passwords and codes</Trans>}>
      {enabled && online && (
        <Suspense fallback={<LoadingRows rows={1} />}>
          <SecretList
            key={thing.id}
            thing={thing}
            canEdit={can('things.edit')}
            actions={{
              set: (key, value) => thingApi.setSecret(thing.id, key, value),
              reveal: (key) => thingApi.reveal(thing.id, key),
              copied: (key) => thingApi.copied(thing.id, key),
            }}
            refresh={refresh}
          />
        </Suspense>
      )}
      {enabled && !online && <SecretsOffline />}
      {!enabled && (
        <ModuleOff
          what={t`Passwords and codes`}
          {...(homeAutomation ? { module: 'secrets' } : {})}
        />
      )}
    </Section>
  );
}
