import {
  DEVICE_PHOTO_PROPOSAL_LIMIT,
  type DeviceItemLookup,
  type DevicePhotoProposal,
  DevicePhotoProposals,
  gtinShort,
  gtinValid,
  isProductCode,
  normalize,
  parseScan,
  upcEToUpcA,
} from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Checkbox, Link } from 'react-aria-components';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { usePlatform } from './adapters';
import type { PhotoInput } from './bridge';
import {
  type CaptureAIModel,
  type CaptureAIProvider,
  type CaptureAIStatus,
  type Connection,
  nativeErrorCode,
} from './bridge';
import type { CaptureAIPreferences } from './capture-ai-preferences';
import { leadSuggestion } from './capture-details';

export type PhotoSuggestion = DevicePhotoProposal & { evidence?: number[] };

export function mergePhotoSuggestions(photos: readonly DevicePhotoProposal[][]): PhotoSuggestion[] {
  const merged = new Map<string, PhotoSuggestion>();
  for (const [index, items] of photos.entries()) {
    for (const item of items) {
      const key = normalize(item.name);
      const previous = merged.get(key);
      if (!previous) {
        if (merged.size < DEVICE_PHOTO_PROPOSAL_LIMIT)
          merged.set(key, { ...item, evidence: [index] });
        continue;
      }
      const categories = new Map(
        [...(previous.categories ?? []), ...(item.categories ?? [])].map((name) => [
          normalize(name),
          name,
        ]),
      );
      previous.categories = [...categories.values()].slice(0, 4);
      if (previous.quantity !== item.quantity) previous.quantity = null;
      previous.description ??= item.description;
      if (previous.barcode === undefined) previous.barcode = item.barcode;
      else if (item.barcode && previous.barcode !== item.barcode) previous.barcode = null;
      if (!previous.evidence?.includes(index)) previous.evidence?.push(index);
    }
  }
  return [...merged.values()];
}

export function useCaptureAI(connection: Connection) {
  const { captureAI, lifecycle } = usePlatform();
  const [status, setStatus] = useState<CaptureAIStatus>();
  useEffect(() => {
    if (!captureAI) return;
    let live = true;
    let remove: (() => void | Promise<void>) | undefined;
    const refresh = () => {
      void captureAI
        .status(connection)
        .then((result) => {
          if (live) setStatus(result);
        })
        .catch(() => {});
    };
    refresh();
    void lifecycle
      .onAppStateChange(({ active }) => {
        if (active) refresh();
      })
      .then((dispose) => {
        if (live) remove = dispose;
        else void dispose();
      })
      .catch(() => {});
    return () => {
      live = false;
      void remove?.();
    };
  }, [captureAI, connection, lifecycle]);

  return {
    status,
    setAccount(account: string | undefined) {
      setStatus((current) => ({ apple: current?.apple ?? 'unsupported', chatGPT: account }));
    },
  };
}

export function ChatGPTConnection({
  connection,
  account,
  onChange,
  canDisconnect,
  isDisabled,
}: {
  connection: Connection;
  account?: string;
  onChange: (account: string | undefined) => void;
  canDisconnect?: boolean;
  isDisabled?: boolean;
}) {
  const { captureAI } = usePlatform();
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function connect() {
    if (!captureAI || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await captureAI.connect(connection);
      onChange(result.account);
    } catch (error) {
      setMessage(
        nativeErrorCode(error) === 'cancelled'
          ? t`Sign-in cancelled.`
          : t`Could not connect to ChatGPT. Try again.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!captureAI || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const { revoked } = await captureAI.disconnect(connection);
      onChange(undefined);
      if (!revoked)
        setMessage(t`Disconnected on this iPhone. End the session in ChatGPT settings.`);
    } catch {
      setMessage(t`Could not disconnect from ChatGPT. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2">
      {account && <bdi className="break-all text-small text-ink-2">{account}</bdi>}
      <div className="flex flex-wrap gap-2">
        <Button
          size="small"
          variant="secondary"
          isPending={busy}
          isDisabled={isDisabled}
          onPress={() => void connect()}
        >
          {account ? <Trans>Reconnect ChatGPT</Trans> : <Trans>Continue with ChatGPT</Trans>}
        </Button>
        {canDisconnect && account && (
          <Button size="small" variant="ghost" isDisabled={busy} onPress={() => void disconnect()}>
            <Trans>Disconnect</Trans>
          </Button>
        )}
      </div>
      {message && (
        <p role="status" className="text-small text-ink-2">
          {message}
        </p>
      )}
    </div>
  );
}

function useChatGPTModels(connection: Connection, status?: CaptureAIStatus) {
  const { captureAI } = usePlatform();
  const [result, setResult] = useState<{
    connection: Connection;
    status: CaptureAIStatus;
    models?: CaptureAIModel[];
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!captureAI || !status?.chatGPT) {
      setResult(undefined);
      return;
    }
    let live = true;
    void captureAI
      .models(connection)
      .then((models) => {
        if (live) setResult({ connection, status, models });
      })
      .catch(() => {
        if (live) setResult({ connection, status, failed: true });
      });
    return () => {
      live = false;
    };
  }, [captureAI, connection, status]);
  return result?.connection === connection && result.status === status ? result : undefined;
}

export function CaptureAISettings({
  connection,
  preferences,
  preferenceLoaded,
  onSave,
}: {
  connection: Connection;
  preferences: CaptureAIPreferences;
  preferenceLoaded: boolean;
  onSave: (preferences: CaptureAIPreferences) => Promise<void>;
}) {
  const { t } = useLingui();
  const { captureAI } = usePlatform();
  const { status, setAccount } = useCaptureAI(connection);
  const [draft, setDraft] = useState<CaptureAIPreferences>();
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<'saved' | 'failed'>();
  const selected = draft ?? preferences;
  const plan = useChatGPTModels(connection, selected.provider === 'chatgpt' ? status : undefined);
  const models = plan?.models;
  const modelChoices = [
    { id: 'automatic', name: t`Automatic` },
    ...(models ?? []),
    ...(selected.model && !models?.some(({ id }) => id === selected.model)
      ? [{ id: selected.model, name: t`Saved model (unavailable)` }]
      : []),
  ];
  const changed =
    selected.provider !== preferences.provider ||
    selected.model !== preferences.model ||
    selected.searchOnline !== preferences.searchOnline;

  function change(patch: Partial<CaptureAIPreferences>) {
    setDraft({ ...selected, ...patch });
    setSaveMessage(undefined);
  }

  async function save() {
    if (!changed || saving) return;
    setSaving(true);
    setSaveMessage(undefined);
    try {
      await onSave(selected);
      setDraft(undefined);
      setSaveMessage('saved');
    } catch {
      setSaveMessage('failed');
    } finally {
      setSaving(false);
    }
  }

  // The ChatGPT plan first: it is the default; the server's API key is the alternative.
  const choices: { id: CaptureAIProvider; name: string }[] = [
    ...(captureAI ? [{ id: 'chatgpt' as const, name: t`ChatGPT plan` }] : []),
    ...(status?.apple === 'available' || selected.provider === 'apple'
      ? [{ id: 'apple' as const, name: t`Apple Intelligence` }]
      : []),
    ...(captureAI?.serverProposals ? [{ id: 'server' as const, name: t`Server API` }] : []),
  ];

  return (
    <section className="kept-card">
      <h3 className="kept-card-title text-small text-ink-2">
        <Trans>AI settings</Trans>
      </h3>
      {choices.length > 0 && (
        <>
          <Select
            label={t`Default photo AI`}
            items={choices}
            isDisabled={saving || !preferenceLoaded}
            selectedKey={
              choices.some(({ id }) => id === selected.provider) ? selected.provider : null
            }
            onSelectionChange={(key) => {
              const choice = choices.find(({ id }) => id === key);
              if (!choice) return;
              change({ provider: choice.id });
            }}
          >
            {(choice) => <SelectItem id={choice.id}>{choice.name}</SelectItem>}
          </Select>
          {selected.provider === 'chatgpt' && (
            <>
              <p className="text-small text-ink-2">
                <Trans>
                  ChatGPT receives copies of the photos you ask it to analyze and uses your plan
                  allowance.
                </Trans>
              </p>
              {status?.chatGPT && (
                <Select
                  label={t`Model`}
                  items={modelChoices}
                  selectedKey={selected.model || 'automatic'}
                  isDisabled={saving || !preferenceLoaded || !models?.length}
                  onSelectionChange={(key) => {
                    if (key) change({ model: key === 'automatic' ? '' : String(key) });
                  }}
                >
                  {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
                </Select>
              )}
              {plan?.failed && (
                <p role="status">
                  <Trans>Could not load ChatGPT models. Reconnect and try again.</Trans>
                </p>
              )}
              {models?.length === 0 && (
                <p role="status">
                  <Trans>No ChatGPT models are available for this account.</Trans>
                </p>
              )}
            </>
          )}
          <Checkbox
            className="flex min-h-11 items-center gap-2"
            isSelected={selected.searchOnline}
            onChange={(searchOnline) => change({ searchOnline })}
            isDisabled={saving || !preferenceLoaded}
          >
            {({ isSelected }) => (
              <>
                <span aria-hidden>{isSelected ? '☑' : '☐'}</span>
                <Trans>Search online for details</Trans>
              </>
            )}
          </Checkbox>
          <Button
            size="small"
            className="justify-self-start"
            isPending={saving}
            isDisabled={!preferenceLoaded || !changed}
            onPress={() => void save()}
          >
            <Trans>Save</Trans>
          </Button>
          {saveMessage === 'saved' && (
            <p role="status" className="text-small text-ink-2">
              <Trans>AI settings saved.</Trans>
            </p>
          )}
          {saveMessage === 'failed' && (
            <p role="alert" className="text-small text-danger">
              <Trans>Could not save AI settings. Try again.</Trans>
            </p>
          )}
        </>
      )}
      {status && (
        <ChatGPTConnection
          connection={connection}
          account={status.chatGPT}
          onChange={setAccount}
          canDisconnect
        />
      )}
      <Link
        href={new URL('/settings/ai', connection.origin).href}
        target="_blank"
        rel="noopener noreferrer"
        className="justify-self-start text-small text-ink underline"
      >
        <Trans>Manage API keys</Trans>
      </Link>
    </section>
  );
}

export function CaptureSuggestion({
  connection,
  files,
  locationId,
  online,
  provider,
  preferredModel,
  onSuggestions,
  disabled,
  lookup,
}: {
  connection: Connection;
  files: readonly PhotoInput[];
  locationId?: string;
  online: boolean;
  provider: CaptureAIProvider;
  preferredModel: string;
  onSuggestions: (items: PhotoSuggestion[], lookup?: DeviceItemLookup) => void;
  disabled: boolean;
  lookup?: {
    name: string;
    barcode?: string;
    typeId?: string;
  };
}) {
  const { t } = useLingui();
  const { captureAI, images } = usePlatform();
  const { status } = useCaptureAI(connection);
  const plan = useChatGPTModels(connection, online && provider === 'chatgpt' ? status : undefined);
  const models = plan?.models;
  const model = preferredModel || models?.[0]?.id;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const selection = useMemo(
    () => ({ context: connection.id, locationId, online, provider, model }),
    [connection.id, locationId, online, provider, model],
  );
  const active = useRef<{ selection: typeof selection; controller: AbortController }>(null);
  useEffect(
    () => () => {
      if (active.current?.selection === selection) active.current.controller.abort();
    },
    [selection],
  );
  const lookupItem = captureAI?.lookupItem;
  const canLookup = Boolean(online && locationId && lookup && lookupItem);
  const canAnalyze =
    files.length > 0 &&
    (provider === 'apple'
      ? status?.apple === 'available'
      : online &&
        (provider === 'chatgpt'
          ? models?.some(({ id }) => id === model)
          : Boolean(locationId && captureAI?.serverProposals)));
  const canSuggest =
    canAnalyze ||
    (canLookup && lookup && (files.length > 0 || Boolean(lookup.name.trim() || lookup.barcode)));

  async function suggest() {
    if (!captureAI || active.current || !canSuggest) return;
    const run = { selection, controller: new AbortController() };
    active.current = run;
    const { signal } = run.controller;
    const current = () => !signal.aborted;
    setBusy(true);
    setMessage('');
    let items: PhotoSuggestion[] = [];
    try {
      try {
        if (canAnalyze) {
          const modelId = provider === 'chatgpt' ? model : undefined;
          const results: DevicePhotoProposal[][] = [];
          for (const file of files) {
            let value: unknown;
            if (provider === 'server') {
              if (!locationId || !captureAI.serverProposals) break;
              value = await captureAI.serverProposals(connection, locationId, file, signal);
            } else {
              const { name } = await captureAI.suggest(
                connection,
                provider,
                file,
                modelId,
                true,
                signal,
              );
              value = JSON.parse(name.replace(/^\s*\x60{3}(?:json)?\s*|\s*\x60{3}\s*$/gi, ''));
            }
            if (!current()) return;
            results.push(DevicePhotoProposals.parse(value).items);
          }
          items = mergePhotoSuggestions(results);
        }
      } catch (error) {
        const code = nativeErrorCode(error);
        if (!current()) return;
        setMessage(
          code === 'quota'
            ? t`Your ChatGPT plan reached a usage limit.`
            : code === 'ai_unavailable'
              ? t`AI isn't set up here`
              : code === 'ai_paused'
                ? t`AI paused`
                : code === 'reconnect'
                  ? t`Reconnect ChatGPT and try again.`
                  : t`Could not analyze these photos.`,
        );
      }
      if (canLookup && lookup && lookupItem && locationId) {
        const photo = leadSuggestion(items);
        let barcode = lookup.barcode;
        if (!barcode) {
          const { productCodesIn } = await import('@/camera/still-codes');
          const codes = new Set(
            await productCodesIn(files.filter((file): file is File => !('assetId' in file))),
          );
          for (const file of files) {
            if (!current()) return;
            if (!('assetId' in file) || !images || codes.size > 1) continue;
            const matches = await images.productCodes(connection, file).catch(() => []);
            for (const { text, format } of matches) {
              const scan = parseScan(text, format);
              if (scan.kind !== 'barcode' || !isProductCode(scan)) continue;
              const code = scan.symbology === 'upc_e' ? upcEToUpcA(scan.code) : scan.code;
              if (code && gtinValid(code)) codes.add(gtinShort(code.padStart(14, '0')));
            }
          }
          const distinct = [...codes];
          if (distinct.length === 1 && items.length <= 1) barcode = distinct[0];
          else if (
            photo?.barcode &&
            gtinValid(photo.barcode) &&
            (distinct.length === 0 || codes.has(gtinShort(photo.barcode)))
          ) {
            barcode = gtinShort(photo.barcode);
          }
        }
        if (!current()) return;
        const name = lookup.name.trim() || photo?.name;
        if (!name && !barcode) {
          setMessage(t`Enter an item name or scan a UPC to search online.`);
          return;
        }
        const result = await lookupItem(
          connection,
          {
            locationId,
            ...(name ? { name } : {}),
            ...(barcode ? { barcode } : {}),
            ...(lookup.typeId ? { typeId: lookup.typeId } : {}),
          },
          signal,
        );
        if (!current()) return;
        if (result.facts.length) {
          onSuggestions(items, result);
          return;
        }
        setMessage(t`No sourced details found for this item.`);
      }
      if (items.length) onSuggestions(items);
    } catch (error) {
      if (!current()) return;
      if (items.length) onSuggestions(items);
      const code = nativeErrorCode(error);
      setMessage(
        code === 'ai_unavailable'
          ? t`Online search needs OpenAI or OpenRouter configured for this location.`
          : code === 'ai_paused'
            ? t`AI paused`
            : code === 'not_found'
              ? t`Update the SheepKeep server to use online search.`
              : t`Could not look up this item online.`,
      );
    } finally {
      if (active.current === run) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  let unavailable = '';
  if (!disabled && !canSuggest) {
    if (!captureAI) unavailable = t`AI assist is unavailable on this device.`;
    else if (!online && provider !== 'apple') unavailable = t`Connect to use AI assist.`;
    else if (provider === 'apple' && status?.apple === 'disabled')
      unavailable = t`Turn on Apple Intelligence in your iPhone settings.`;
    else if (provider === 'apple' && status?.apple === 'notReady')
      unavailable = t`Apple Intelligence is still getting ready.`;
    else if (provider === 'apple' && status?.apple === 'unsupported')
      unavailable = t`Photo suggestions need Apple Intelligence on iOS 27 or later.`;
    else if (provider === 'chatgpt' && status && !status.chatGPT)
      unavailable = t`Connect your ChatGPT account in AI and photo suggestions settings.`;
    else if (provider === 'chatgpt' && (plan?.failed || models))
      unavailable = t`Check your ChatGPT account and model in AI and photo suggestions settings.`;
    else if (provider === 'server')
      unavailable = t`Check your AI provider in AI and photo suggestions settings.`;
  }

  return (
    <div className="grid gap-1">
      <Button
        variant="secondary"
        isPending={busy}
        isDisabled={disabled || !canSuggest}
        onPress={() => void suggest()}
      >
        <Trans>AI assist</Trans>
      </Button>
      {unavailable && !message && (
        <p role="status" className="m-0 text-small text-ink-2">
          {unavailable}
        </p>
      )}
      {busy && (
        <Button
          variant="ghost"
          onPress={() => {
            active.current?.controller.abort();
            active.current = null;
            setBusy(false);
          }}
        >
          <Trans>Cancel suggestions</Trans>
        </Button>
      )}
      {message && (
        <p role="status" className="text-small text-ink-2">
          {message}
        </p>
      )}
    </div>
  );
}
