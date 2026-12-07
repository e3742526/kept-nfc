import { newId, parseScan, stickerIdentifier } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  ChevronRight,
  Keyboard,
  MapPin,
  Nfc,
  Package,
  QrCode as QrCodeIcon,
  Radar,
  Square,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { capturePaths } from '@/api/capture/paths';
import { inventoryPaths } from '@/api/inventory/paths';
import type { LabelResult } from '@/api/inventory/types';
import { appDetect } from '@/camera/scanner';
import { QueueLabelButton } from '@/components/labels/queue-label-button';
import { RecordLabelTemplatesButton } from '@/components/labels/thermal/record-templates';
import { useErrorText } from '@/components/page';
import type { Read } from '@/components/scan/resolve';
import { ScannerView } from '@/components/scan/scanner-view';
import { Button } from '@/components/ui/button';
import { QrCode } from '@/components/ui/qr-code';
import { TextField } from '@/components/ui/text-field';
import { isolate } from '@/lib/bidi';
import { usePlatform } from './adapters';
import { ScreenHeader } from './back-button';
import type { Connection, FindTagEvent, LabelPdf, TagReading } from './bridge';
import { ClaimBinLabel } from './claim-bin-label';
import type { InventoryCache } from './inventory';
import { LabelPdfControls } from './label-pdf-controls';
import {
  describeTargetFromCache,
  FIND_TARGET_KEY,
  inspectTagOwner,
  isTarget,
  labelUrl,
  loadLabelAddress,
  type ReadResult,
  resolveLabel,
  type ScanCandidate,
  type Target,
  useLabelBase,
} from './labels';
import { useNfcStatusText } from './nfc-status';
import { isAuthRefusal, isRestoreEpochMismatch } from './outbox';
import { useNativePrintQueue } from './print-queue';
import { appFrameDecoder } from './scan-decoder';
import { NativeThermalPrint, usePreferredNiimbot } from './thermal-print';

export type LabelBox = {
  id: string;
  kind?: Target['kind'];
  name: string;
  locationId: string;
  shortCode: string | null;
  /** False for an item that is not a box (its label opens the item; there is no Find). */
  isContainer?: boolean;
};

/** A place that can be given an NFC tag from the picker: never Unplaced, never read-only. */
export type TagPlace = { id: string; name: string; locationId: string };

type ScanMode = 'qr' | 'qr-result' | 'nfc';

export function LabelPanel({
  connection,
  cache,
  action,
  box,
  canEnroll = false,
  online = true,
  placeOnly = false,
  onOpen,
  onOpenUpc,
  onAddUpc,
  onClose,
  onOpenPrintQueue,
  onProgram,
  onSearchInventory,
  onClearFindTarget,
  onAuthError,
  onBlankTag,
  onNfcDraft,
  tagPlace,
}: {
  connection: Connection;
  cache: InventoryCache | undefined;
  action: 'identify' | 'find' | 'enroll';
  box?: LabelBox;
  canEnroll?: boolean;
  online?: boolean;
  placeOnly?: boolean;
  /**
   * Place picker only: the place a blank NFC tag scanned here is written for. Undefined means
   * this picker does not write tags; null means it could, but nothing eligible is chosen yet.
   */
  tagPlace?: TagPlace | null;
  onOpen: ((target: Target) => void) | ((target: Target) => Promise<string | undefined>);
  onOpenUpc?: (target: Target) => void;
  onAddUpc?: (code: string) => void;
  onClose: () => void;
  onOpenPrintQueue?: () => void;
  onProgram?: () => void;
  onSearchInventory?: () => void;
  onClearFindTarget?: () => void;
  onAuthError?: (reason: 'expired' | 'restored') => void;
  /** Scan found a blank NFC tag: start adding an item that gets it as its label. */
  onBlankTag?: (reading: TagReading) => void;
  onNfcDraft?: (url: string, signal?: AbortSignal) => Promise<boolean>;
}) {
  const { t } = useLingui();
  const adapters = usePlatform();
  const printQueue = useNativePrintQueue(connection);
  const preferredPrinter = usePreferredNiimbot(
    connection.id,
    action === 'enroll' && !!adapters.niimbot,
  );
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  const [findPausedState, setFindPausedState] = useState<'timeout' | 'interrupted' | null>(null);
  const [scanMode, setScanMode] = useState<ScanMode>(action === 'identify' ? 'qr' : 'nfc');
  const [superseded, setSuperseded] = useState<Target>();
  const [claim, setClaim] = useState<{ code: string; locationId: string }>();
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState('');
  const [offerTextSearch, setOfferTextSearch] = useState(false);
  const [candidates, setCandidates] = useState<ScanCandidate[]>([]);
  const [upcCandidates, setUpcCandidates] = useState(false);
  const [unmatchedUpc, setUnmatchedUpc] = useState<string>();
  const [inspection, setInspection] = useState<TagReading>();
  const [existingOwner, setExistingOwner] = useState<string | null>(null);
  const [unverifiedWrite, setUnverifiedWrite] = useState(false);
  // The combined flow uses the exact link shared in the PDF, even if the label host changes.
  const [sharedQrUrl, setSharedQrUrl] = useState<string>();
  const [nfcRegistrationPending, setNfcRegistrationPending] = useState(false);
  const [tagVersion, setTagVersion] = useState(0);
  const [matched, setMatched] = useState(false);
  // A blank tag read by the place picker, waiting for a choice to write it to the chosen place.
  const [blankForPlace, setBlankForPlace] = useState<TagReading>();
  // Identify listens for an NFC tag while the camera looks for a QR code; the first read wins.
  const [nfcListening, setNfcListening] = useState(false);
  // No NFC reader (iPad, Simulator): Scan offers the camera and the typed code only.
  const [nfcUnavailable, setNfcUnavailable] = useState(false);
  const listensBoth = action === 'identify' && !placeOnly;
  const inFlight = useRef(false);
  const alreadyAlerted = useRef(false);
  const live = useRef(true);
  const identifyRead = useRef<AbortController | null>(null);
  const findSessionId = useRef<string | null>(null);
  const findGeneration = useRef(0);
  const invalidateFindSession = useCallback(() => {
    findGeneration.current += 1;
    findSessionId.current = null;
  }, []);
  const isCurrentFindSession = useCallback(
    (sessionId: string) => live.current && findSessionId.current === sessionId,
    [],
  );
  const base = useLabelBase(connection);
  const labelNotes = box && box.kind !== 'place' ? cache?.details[box.id]?.notes : undefined;
  const cachedCode = cache?.codes.find((entry) => entry.code === box?.shortCode);
  const labelAlias = cachedCode?.alias ?? cachedCode?.printAlias;
  const identifier = box?.shortCode ? stickerIdentifier(labelAlias ?? box.shortCode) : undefined;
  const url = box?.shortCode ? labelUrl(base, box.shortCode) : null;
  const activeLabelUrl = sharedQrUrl ?? url;
  // The URL a tag gets: on the label address once the server (or the remembered answer) names it.
  const tagUrl = async () =>
    box?.shortCode
      ? labelUrl(await loadLabelAddress(connection, adapters).catch(() => base), box.shortCode)
      : null;
  const messages = {
    scan: t`Hold the top of your iPhone near one NFC tag.`,
    multiple: t`Move other tags away and scan one tag.`,
    written: t`SheepKeep tag verified.`,
    matched: box ? t`Found ${isolate(box.name)}.` : t`Found box.`,
    retry: t`Hold steady against the tag and try again.`,
  };

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const sessionId = findSessionId.current ?? undefined;
      invalidateFindSession();
      void adapters.nfc.cancelTag(sessionId).catch(() => {});
    };
  }, [adapters, invalidateFindSession]);

  // Backgrounding ends the native reader; drop the React generation so a late
  // resolution or native event from that run cannot act on a later session.
  useEffect(() => {
    let remove: (() => Promise<void> | void) | undefined;
    let cancelled = false;
    void adapters.lifecycle
      .onAppStateChange(({ active }) => {
        if (active || !findSessionId.current) return;
        const sessionId = findSessionId.current;
        invalidateFindSession();
        setFinding(false);
        setFindPausedState('interrupted');
        void adapters.nfc.cancelTag(sessionId).catch(() => {});
      })
      .then((fn) => {
        if (cancelled) void fn();
        else remove = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      void remove?.();
    };
  }, [adapters, invalidateFindSession]);

  // Persist the active Find target across restarts so timeouts/relaunch keep the selected target.
  useEffect(() => {
    if (action !== 'find' || !box) return;
    void adapters.outbox
      .setValue(
        connection,
        FIND_TARGET_KEY,
        JSON.stringify({
          id: box.id,
          name: box.name,
          locationId: box.locationId,
          shortCode: box.shortCode,
        }),
      )
      .catch(() => {});
  }, [action, adapters, box, connection]);

  const nfcStatus = useNfcStatusText();

  const nonMatchText = useCallback(
    (result: ReadResult): { text: string; verifyDifferent: boolean } => {
      switch (result.status) {
        case 'resolved': {
          const other = describeTargetFromCache(cache, result.target);
          return {
            text: other
              ? t`That is ${isolate(other)}, not this box. Scan another tag.`
              : t`This is a different label. Scan another tag.`,
            verifyDifferent: true,
          };
        }
        case 'ambiguous':
          return {
            text: t`That code matches more than one item, so SheepKeep cannot confirm whether it is this box. Scan another tag.`,
            verifyDifferent: false,
          };
        case 'foreign':
          return {
            text: t`This tag belongs to a different SheepKeep server.`,
            verifyDifferent: false,
          };
        case 'malformed':
          return {
            text: t`This tag does not contain a SheepKeep label URL.`,
            verifyDifferent: false,
          };
        case 'unassigned':
          return { text: t`This label has not been assigned.`, verifyDifferent: true };
        case 'not_kept':
          return { text: t`Not a SheepKeep label.`, verifyDifferent: false };
        case 'unresolved':
          return {
            text: t`This label could not be checked offline, so it is not confirmed as a different box.`,
            verifyDifferent: false,
          };
        default:
          return { text: t`This label is unavailable in your SheepKeep.`, verifyDifferent: false };
      }
    },
    [cache, t],
  );

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus('');
    setOfferTextSearch(false);
    setCandidates([]);
    setUnmatchedUpc(undefined);
    setMatched(false);
    setBlankForPlace(undefined);
    try {
      await operation();
    } catch (error) {
      if (onAuthError && isAuthRefusal(error)) {
        onAuthError('expired');
        return;
      }
      if (onAuthError && isRestoreEpochMismatch(error)) {
        onAuthError('restored');
        return;
      }
      if (live.current) setStatus(errorText(error));
    } finally {
      inFlight.current = false;
      if (live.current) setBusy(false);
    }
  }

  const handleFindResult = useCallback(
    async (result: ReadResult, continuousNfc: boolean, sessionId?: string) => {
      if (!live.current) return;
      if (continuousNfc && (!sessionId || !isCurrentFindSession(sessionId))) return;
      if (box && isTarget(result, box.id)) {
        setMatched(true);
        setFindPausedState(null);
        const announcement = t`Found ${isolate(box.name)}.`;
        setStatus(announcement);
        if (!alreadyAlerted.current) {
          alreadyAlerted.current = true;
          void adapters.feedback.match(connection, announcement).catch(() => {});
        }
        if (continuousNfc && sessionId) {
          if (!isCurrentFindSession(sessionId)) return;
          await adapters.nfc.finishFind(connection, sessionId, announcement).catch(() => {});
        }
        return;
      }
      // Unknown, inaccessible and ambiguous results are never target matches and
      // must not be presented as a definitively different box.
      const { text, verifyDifferent } = nonMatchText(result);
      if (continuousNfc && sessionId && !isCurrentFindSession(sessionId)) return;
      setStatus(text);
      if (verifyDifferent || (result.status !== 'unresolved' && result.status !== 'ambiguous')) {
        void adapters.feedback.nonMatch(connection, text).catch(() => {});
      }
      if (continuousNfc && sessionId) {
        if (!isCurrentFindSession(sessionId)) return;
        await adapters.nfc.continueFind(connection, sessionId, text).catch(() => {});
      }
    },
    [adapters, box, connection, isCurrentFindSession, nonMatchText, t],
  );

  async function chooseTarget(target: Target, fromUpc = false) {
    if (placeOnly && target.kind !== 'place') {
      setStatus(t`Scan a place label.`);
      return;
    }
    if (fromUpc && onOpenUpc) {
      onOpenUpc(target);
      return;
    }
    const message = await onOpen(target);
    if (message && live.current) setStatus(message);
  }

  async function read(text: string, mode: 'qr' | 'nfc', format?: string, signal?: AbortSignal) {
    setClaim(undefined);
    setSuperseded(undefined);
    if (mode === 'nfc' && (await onNfcDraft?.(text, signal))) return;
    const parsed = mode === 'qr' && action === 'identify' && !placeOnly && parseScan(text, format);
    const upc =
      parsed &&
      parsed.kind === 'barcode' &&
      (parsed.symbology === 'upc_a' || parsed.symbology === 'upc_e')
        ? parsed.code
        : undefined;
    const result = await resolveLabel(connection, cache, text, mode, format, false, adapters);
    if (!live.current || signal?.aborted) return;
    if (action === 'find') {
      await handleFindResult(result, false);
      // The match card replaces the camera; another box's label leaves it looking.
      if (box && isTarget(result, box.id) && live.current) setScanMode('nfc');
      return;
    }
    if (result.status === 'resolved') {
      if (result.superseded) {
        setSuperseded(result.target);
        setStatus(t`Superseded label`);
        return;
      }
      await chooseTarget(result.target, !!upc);
      return;
    }
    if (result.status === 'ambiguous') {
      const choices = placeOnly
        ? result.candidates.filter((candidate) => candidate.kind === 'place')
        : result.candidates;
      if (choices.length === 0) {
        setStatus(t`Scan a place label.`);
        return;
      }
      if (choices.length === 1 && choices[0]) {
        const { id, kind, locationId } = choices[0];
        await chooseTarget({ id, kind, locationId }, !!upc);
        return;
      }
      setCandidates(choices);
      setUpcCandidates(!!upc);
      setStatus(t`Multiple records match this code. Choose one to open.`);
      return;
    }
    if (result.status !== 'unassigned' || !result.claim) setOfferTextSearch(true);
    if (upc && result.status === 'not_kept' && onAddUpc) {
      setUnmatchedUpc(upc);
      setStatus(t`No matching inventory.`);
    } else if (result.status === 'foreign')
      setStatus(t`This tag belongs to a different SheepKeep server.`);
    else if (result.status === 'malformed')
      setStatus(t`This tag does not contain a SheepKeep label URL.`);
    else if (result.status === 'unassigned') {
      setStatus(t`This label has not been assigned.`);
      setClaim(result.claim);
    } else if (result.status === 'not_kept') setStatus(t`Not a SheepKeep label.`);
    else if (result.status === 'unresolved') setStatus(t`This label could not be checked offline.`);
    else setStatus(t`This label is unavailable in your SheepKeep.`);
  }

  /** Stop listening for an NFC tag; a reading already on its way is dropped. */
  function stopNfc() {
    if (!identifyRead.current) return;
    identifyRead.current.abort();
    identifyRead.current = null;
    setNfcListening(false);
    void adapters.nfc.cancelTag().catch(() => {});
  }

  /** Listen for an NFC tag alongside the camera, until a tag, a QR code or a typed code answers. */
  function listenNfc() {
    if (identifyRead.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    identifyRead.current = controller;
    setNfcListening(true);
    const done = () => {
      if (identifyRead.current === controller) identifyRead.current = null;
      setNfcListening(false);
    };
    void adapters.nfc
      .scanTag(connection, { mode: 'read', messages })
      .then(async (result) => {
        if (!live.current || signal.aborted) return;
        done();
        if (result.status === 'read' && result.url) {
          const url = result.url;
          setScanMode('qr-result');
          await run(() => read(url, 'nfc', undefined, signal));
        } else if (result.status === 'blank' && onBlankTag) {
          setScanMode('qr-result');
          onBlankTag(result);
        } else if (result.status === 'unavailable') {
          // Listening alongside the camera is quiet about a device with no NFC reader.
          setNfcUnavailable(true);
        } else if (result.status !== 'cancelled') {
          // Cancelled is the person closing the NFC sheet: the camera carries on, quietly.
          setStatus(nfcStatus(result));
        }
      })
      .catch((error: unknown) => {
        if (!live.current || signal.aborted) return;
        done();
        setStatus(errorText(error));
      });
  }

  function scanIdentify() {
    if (inFlight.current) return;
    // Release the camera before asking iOS to start its NFC reader.
    if (scanMode === 'qr') flushSync(() => setScanMode('nfc'));
    else setScanMode('nfc');
    return run(async () => {
      const controller = new AbortController();
      const { signal } = controller;
      identifyRead.current = controller;
      setClaim(undefined);
      try {
        const result = await adapters.nfc.scanTag(connection, { mode: 'read', messages });
        if (!live.current || signal.aborted) return;
        if (result.status === 'read' && result.url)
          await read(result.url, 'nfc', undefined, signal);
        else if (result.status === 'blank' && tagPlace !== undefined) offerBlankTag(result);
        else setStatus(nfcStatus(result));
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        identifyRead.current = null;
      }
    });
  }

  /** A blank tag in the place picker: offer it to the chosen place, or say why it cannot be. */
  function offerBlankTag(reading: TagReading) {
    if (reading.writable === false) {
      setStatus(nfcStatus({ status: 'read_only' }));
    } else if (!tagPlace || !reading.fingerprint) {
      setStatus(
        t`This NFC tag is blank. Choose a room or place (not Unplaced) while connected, then scan it again to write it.`,
      );
    } else {
      setBlankForPlace(reading);
    }
  }

  /** Give the place its label, write it to the blank tag, read it back, then pick the place. */
  function writeBlankTag() {
    const fingerprint = blankForPlace?.fingerprint;
    const place = tagPlace;
    if (!fingerprint || !place) return;
    return run(async () => {
      // Issuing is idempotent: a place that already has a label gets that code back.
      const { code } = await adapters.transport.request<LabelResult>(
        connection,
        inventoryPaths.placeLabel(place.id),
        { method: 'POST' },
      );
      const url = labelUrl(await loadLabelAddress(connection, adapters).catch(() => base), code);
      if (!live.current) return;
      const assigned = await checkAssignment(url, { id: place.id, kind: 'place' });
      // The scanner may have been closed while the server answered: do not reopen the NFC sheet.
      if (!assigned || !live.current) return;
      const result = await adapters.nfc.scanTag(connection, {
        mode: 'write',
        url,
        fingerprint,
        messages,
      });
      if (!live.current) return;
      if (result.status !== 'written') {
        setStatus(nfcStatus(result));
        return;
      }
      setStatus(t`SheepKeep tag verified.`);
      await registerVerifiedTag(url, place.locationId);
      if (live.current) {
        await chooseTarget({ id: place.id, kind: 'place', locationId: place.locationId });
      }
    });
  }

  function startQr() {
    if (identifyRead.current) {
      identifyRead.current.abort();
      void adapters.nfc.cancelTag().catch(() => {});
    }
    setStatus('');
    setOfferTextSearch(false);
    setCandidates([]);
    setUnmatchedUpc(undefined);
    setClaim(undefined);
    setScanMode('qr');
  }

  /** Scan again: the camera and the NFC reader both start afresh. */
  function scanBoth() {
    startQr();
    if (!nfcUnavailable) listenNfc();
  }

  // The Scan screen opens listening for both; leaving it stops the NFC reader.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per visit to the screen.
  useEffect(() => {
    if (!listensBoth) return;
    listenNfc();
    return () => {
      identifyRead.current?.abort();
      identifyRead.current = null;
    };
  }, []);

  function startContinuousFind() {
    return run(async () => {
      alreadyAlerted.current = false;
      setFindPausedState(null);
      // Mint a fresh scan-session identity for this run and invalidate any prior one.
      invalidateFindSession();
      const sessionId = newId();
      findSessionId.current = sessionId;
      const generation = findGeneration.current;
      const isCurrent = () =>
        live.current &&
        findSessionId.current === sessionId &&
        findGeneration.current === generation;
      const remove = await adapters.nfc.onFindReading((event: FindTagEvent) => {
        if (!isCurrent()) return;
        if (event.sessionId !== sessionId) return;
        if (event.status === 'repeated') {
          setStatus(t`Same tag scanned again. Move to another box.`);
          return;
        }
        if (
          event.status === 'blank' ||
          event.status === 'malformed' ||
          event.status === 'unsupported'
        ) {
          const message = nfcStatus(event);
          setStatus(message);
          void adapters.feedback.nonMatch(connection, message).catch(() => {});
          void adapters.nfc.continueFind(connection, sessionId, message).catch(() => {});
          return;
        }
        if (event.status === 'read' && event.url) {
          void resolveLabel(connection, cache, event.url, 'nfc', undefined, false, adapters)
            .then((resolved) => {
              // The server may answer after this session ends or another starts:
              // only the still-current session may act on the result.
              if (isCurrent()) return handleFindResult(resolved, true, sessionId);
            })
            .catch((error: unknown) => {
              if (!isCurrent()) return;
              if (isAuthRefusal(error)) {
                onAuthError?.('expired');
                invalidateFindSession();
                void adapters.nfc.cancelTag(sessionId).catch(() => {});
                return;
              }
              if (isRestoreEpochMismatch(error)) {
                onAuthError?.('restored');
                invalidateFindSession();
                void adapters.nfc.cancelTag(sessionId).catch(() => {});
                return;
              }
              const message = errorText(error);
              setStatus(message);
              void adapters.nfc.continueFind(connection, sessionId, message).catch(() => {});
            });
        }
      });

      try {
        if (!isCurrent()) return;
        setFinding(true);
        const terminal = await adapters.nfc.startFind(connection, { sessionId, messages });
        if (!live.current) return;
        if (terminal.sessionId && terminal.sessionId !== sessionId) return;
        if (findSessionId.current !== sessionId) return;
        // This session has terminated natively; invalidate before surfacing state
        // so no in-flight resolution from it can act afterwards.
        invalidateFindSession();
        if (terminal.status === 'matched') {
          setMatched(true);
        } else if (terminal.status === 'timeout' || terminal.status === 'interrupted') {
          setFindPausedState(terminal.status);
          setStatus(
            terminal.status === 'timeout'
              ? t`The scan timed out. Tap Continue scanning to keep looking for this box.`
              : t`The NFC scan was interrupted. Tap Continue scanning to keep looking.`,
          );
        } else {
          setStatus(nfcStatus(terminal));
        }
      } finally {
        if (findSessionId.current === sessionId) invalidateFindSession();
        if (live.current) setFinding(false);
        await remove();
      }
    });
  }

  async function checkAssignment(
    url: string,
    of: Pick<LabelBox, 'id' | 'kind' | 'isContainer'> | undefined = box,
  ) {
    if (!of) return false;
    const result = await resolveLabel(connection, cache, url, 'nfc', undefined, true, adapters);
    if (isTarget(result, of.id, of.kind)) return true;
    if (of.kind === 'place') {
      setStatus(
        t`The server could not confirm this place’s label. Reopen the place and try again.`,
      );
      return false;
    }
    setStatus(
      of.isContainer === false
        ? t`The server could not confirm this item’s label. Reopen the item and try again.`
        : t`The server could not confirm this box’s label. Reopen the box and try again.`,
    );
    return false;
  }

  async function registerVerifiedTag(label: string, locationId = box?.locationId) {
    if (!locationId) return;
    try {
      await adapters.transport.request(connection, capturePaths.labelTags, {
        method: 'POST',
        body: { locationId, label, kind: 'nfc' },
      });
      if (live.current) {
        setNfcRegistrationPending(false);
        setTagVersion((value) => value + 1);
      }
    } catch {
      if (live.current) setNfcRegistrationPending(true);
    }
  }

  function shareAndWrite(size: Pick<LabelPdf, 'widthMm' | 'heightMm'>) {
    return run(async () => {
      const link = await tagUrl();
      if (!box || !identifier || !link?.startsWith('https://') || !(await checkAssignment(link)))
        return;
      await adapters.media.shareLabelPdf(connection, {
        url: link,
        identifier,
        name: box.name,
        ...size,
      });
      if (!live.current) return;
      setInspection(undefined);
      setExistingOwner(null);
      setSharedQrUrl(link);
    });
  }

  function cancelNfcSetup() {
    setSharedQrUrl(undefined);
    setInspection(undefined);
    setExistingOwner(null);
    setUnverifiedWrite(false);
    setStatus('');
  }

  /** A tag holding another label of this box (its numbered label's link, say) is already it. */
  async function holdsThisBox(tag: string) {
    if (!box) return false;
    const result = await resolveLabel(connection, cache, tag, 'nfc', undefined, true, adapters);
    return (
      !(result.status === 'resolved' && result.superseded) && isTarget(result, box.id, box.kind)
    );
  }

  function inspect() {
    return run(async () => {
      setInspection(undefined);
      setExistingOwner(null);
      const url = sharedQrUrl ?? (await tagUrl());
      if (!url || !(await checkAssignment(url))) return;
      const result = await adapters.nfc.scanTag(connection, { mode: 'inspect', url, messages });
      if (!live.current) return;
      if (result.status !== 'inspected') {
        setStatus(nfcStatus(result));
      } else if (
        result.url === url ||
        (!sharedQrUrl && result.url && (await holdsThisBox(result.url).catch(() => false)))
      ) {
        if (!live.current) return;
        setUnverifiedWrite(false);
        setSharedQrUrl(undefined);
        setStatus(t`This tag already contains the verified SheepKeep label.`);
        await registerVerifiedTag(result.url ?? url);
      } else if (!result.writable) {
        setStatus(nfcStatus({ status: 'read_only' }));
      } else if ((result.required ?? 1) > (result.capacity ?? 0)) {
        setStatus(nfcStatus({ status: 'too_small' }));
      } else {
        setUnverifiedWrite(false);
        setInspection(result);
        if (result.url) {
          const owner = await inspectTagOwner(connection, cache, result.url, adapters);
          if (live.current && owner) setExistingOwner(owner);
        }
      }
    });
  }

  function write() {
    return run(async () => {
      const url = sharedQrUrl ?? (await tagUrl());
      if (!url || !inspection?.fingerprint || !(await checkAssignment(url))) return;
      const result = await adapters.nfc.scanTag(connection, {
        mode: 'write',
        url,
        fingerprint: inspection.fingerprint,
        messages,
      });
      if (!live.current) return;
      setInspection(undefined);
      setExistingOwner(null);
      if (result.status === 'written') {
        setUnverifiedWrite(false);
        setSharedQrUrl(undefined);
        setStatus(t`SheepKeep tag verified.`);
        await registerVerifiedTag(url);
      } else {
        if (result.status === 'write_unverified') setUnverifiedWrite(true);
        setStatus(nfcStatus(result));
      }
    });
  }

  function openMatchedBox() {
    if (!box) return;
    void adapters.outbox.deleteValue(connection, FIND_TARGET_KEY).catch(() => {});
    onClearFindTarget?.();
    onOpen({ id: box.id, kind: 'thing', locationId: box.locationId });
  }

  function clearTarget() {
    void adapters.outbox.deleteValue(connection, FIND_TARGET_KEY).catch(() => {});
    onClearFindTarget?.();
    onClose();
  }

  const readCamera = (readout: Read) => {
    if (inFlight.current) return;
    stopNfc();
    // Find keeps the camera on another box's label; a match shows its card instead.
    if (action === 'identify') setScanMode('qr-result');
    void run(() => read(readout.text, 'qr', readout.format));
  };

  const heading =
    action === 'identify'
      ? t`Identify a label`
      : action === 'find'
        ? t`Find this box`
        : t`QR and NFC label`;

  const headingIcon =
    action === 'identify' ? (
      <QrCodeIcon size={18} aria-hidden />
    ) : action === 'find' ? (
      <Radar size={18} aria-hidden />
    ) : (
      <Nfc size={18} aria-hidden />
    );

  const pdfControls = url?.startsWith('https://') && box && identifier && (
    <div className="w-full max-w-xs" hidden={!!sharedQrUrl}>
      <LabelPdfControls
        disabled={busy}
        onShare={(size) =>
          void run(() =>
            adapters.media.shareLabelPdf(connection, { url, identifier, name: box.name, ...size }),
          )
        }
        onShareAndWrite={
          canEnroll && online && !inspection && !unverifiedWrite ? shareAndWrite : undefined
        }
      />
    </div>
  );
  const templateOutput = adapters.media.thermalPdf;

  return (
    <section className="grid gap-4">
      {!placeOnly && (
        <ScreenHeader
          title={heading}
          onBack={onClose}
          icon={headingIcon}
          trailing={
            action === 'find' &&
            box && (
              <Button variant="ghost" size="small" onPress={clearTarget}>
                <X size={15} aria-hidden />
                <Trans>Clear target</Trans>
              </Button>
            )
          }
        />
      )}
      {box && (
        <div className="kept-card">
          <div className="flex items-center gap-3">
            <span className="kept-row-lead" aria-hidden>
              {box.kind === 'place' ? <MapPin size={18} /> : <Package size={18} />}
            </span>
            <div className="grid min-w-0 gap-0.5">
              <p className="font-semibold">
                <bdi>{box.name}</bdi>
              </p>
              {box.shortCode && (
                <p className="kept-chip justify-self-start">
                  <QrCodeIcon size={13} aria-hidden />
                  <span className="sr-only">
                    <Trans>Label code:</Trans>{' '}
                  </span>
                  <bdi className="ltr">{box.shortCode}</bdi>
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      {action === 'identify' && !placeOnly && cache && claim && (
        <ClaimBinLabel
          key={claim.code}
          connection={connection}
          cache={cache}
          code={claim.code}
          locationId={claim.locationId}
          onOpen={onOpen}
          onAuthError={onAuthError}
        />
      )}
      {superseded && (
        <Button variant="secondary" onPress={() => void chooseTarget(superseded)}>
          <Trans>Open the current inventory record</Trans>
        </Button>
      )}
      {nfcRegistrationPending && (
        <p role="status">
          <Trans>
            NFC readback succeeded. Inspect the tag again to save verification when connected.
          </Trans>
        </p>
      )}
      {action === 'enroll' ? (
        <div className="kept-card justify-items-center">
          {online && canEnroll && box && !sharedQrUrl && onOpenPrintQueue && (
            <QueueLabelButton
              key={box.id}
              target={{ kind: box.kind ?? 'thing', recordId: box.id, locationId: box.locationId }}
              request={printQueue}
              onOpenQueue={onOpenPrintQueue}
            />
          )}
          {activeLabelUrl && <QrCode value={activeLabelUrl} label={t`SheepKeep QR label`} />}
          {box && identifier && url?.startsWith('https://') && !sharedQrUrl && (
            <RecordLabelTemplatesButton
              key={`preview:${box.id}`}
              record={{
                kind: box.kind === 'place' ? 'place' : 'thing',
                label: {
                  identifier,
                  url,
                  name: box.name,
                  location: cache?.locations.find((location) => location.id === box.locationId)
                    ?.name,
                },
              }}
              nativeOutput={
                templateOutput
                  ? (document, share) =>
                      templateOutput(connection, document, share, t`SheepKeep labels`)
                  : undefined
              }
            />
          )}
          {!preferredPrinter && pdfControls}
          <div className="flex w-full flex-wrap justify-center gap-2">
            {box && !sharedQrUrl && (
              <details className="kept-details" open={!!preferredPrinter || undefined}>
                <summary>
                  <Trans>Thermal printing</Trans>
                </summary>
                <NativeThermalPrint
                  key={tagVersion}
                  connection={connection}
                  locationId={box.locationId}
                  canManageLabels={canEnroll}
                  thingId={box.kind !== 'place' ? box.id : undefined}
                  placeId={box.kind === 'place' ? box.id : undefined}
                  cachedLabel={
                    url?.startsWith('https://') && box.shortCode
                      ? {
                          code: box.shortCode,
                          ...(labelAlias ? { alias: labelAlias } : {}),
                          url,
                          name: box.name,
                          ...(labelNotes ? { notes: labelNotes } : {}),
                          kind: box.kind === 'place' ? 'place' : 'thing',
                          targetId: box.id,
                        }
                      : undefined
                  }
                />
              </details>
            )}
            {preferredPrinter && pdfControls && !sharedQrUrl && (
              <details className="kept-details">
                <summary>
                  <Trans>Export PDF</Trans>
                </summary>
                {pdfControls}
              </details>
            )}
            {canEnroll &&
              activeLabelUrl?.startsWith('https://') &&
              (!sharedQrUrl || !inspection) && (
                <Button
                  isPending={busy}
                  isDisabled={!online && !!sharedQrUrl}
                  onPress={() => void inspect()}
                >
                  <Nfc size={16} aria-hidden />
                  {unverifiedWrite ? (
                    <Trans>Verify tag now</Trans>
                  ) : sharedQrUrl ? (
                    <Trans>Continue to NFC</Trans>
                  ) : (
                    <Trans>Inspect NFC tag</Trans>
                  )}
                </Button>
              )}
            {(sharedQrUrl || inspection || unverifiedWrite) && (
              <Button variant="secondary" isDisabled={busy} onPress={cancelNfcSetup}>
                <Trans>Skip NFC</Trans>
              </Button>
            )}
          </div>
          {canEnroll && !url?.startsWith('https://') && (
            <p className="text-small text-ink-2">
              <Trans>Connect to your SheepKeep server over HTTPS to enroll NFC tags.</Trans>
            </p>
          )}
          {inspection && (
            <div className="grid w-full gap-3 rounded-xl border border-line bg-sunken p-4">
              {inspection.occupied ? (
                <p>
                  <Trans>
                    This tag already holds information. Writing will replace its contents.
                  </Trans>
                </p>
              ) : (
                <p>
                  <Trans>This tag is blank and ready to write.</Trans>
                </p>
              )}
              {existingOwner && (
                <p className="font-semibold">{t`Currently linked to: ${isolate(existingOwner)}`}</p>
              )}
              {inspection.url && (
                <p className="break-all text-small text-ink-2">
                  <bdi>{inspection.url}</bdi>
                </p>
              )}
              <Button
                isPending={busy}
                isDisabled={!online && !!sharedQrUrl}
                onPress={() => void write()}
              >
                <Nfc size={16} aria-hidden />
                {inspection.occupied ? (
                  <Trans>Overwrite NFC tag</Trans>
                ) : (
                  <Trans>Write and verify</Trans>
                )}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="kept-card">
            {listensBoth && scanMode === 'qr' && nfcListening ? (
              <p className="text-small text-ink-2">
                <Trans>
                  Point the camera at a QR label, or hold the top of your iPhone near an NFC tag.
                </Trans>
              </p>
            ) : listensBoth && scanMode === 'qr' ? (
              <p className="text-small text-ink-2">
                <Trans>Point the camera at a QR label.</Trans>
              </p>
            ) : (
              (action === 'find' || scanMode === 'nfc') && (
                <p className="text-small text-ink-2">
                  <Trans>Hold the top of your iPhone close to one tag at a time.</Trans>
                </p>
              )
            )}
            <div className="flex flex-wrap gap-2">
              {listensBoth ? (
                scanMode === 'qr' ? (
                  !nfcListening &&
                  !nfcUnavailable && (
                    <Button isDisabled={busy} onPress={listenNfc}>
                      <Nfc size={18} aria-hidden />
                      <Trans>Scan NFC tag</Trans>
                    </Button>
                  )
                ) : (
                  <Button isDisabled={busy} onPress={scanBoth}>
                    <Trans>Scan again</Trans>
                  </Button>
                )
              ) : action === 'identify' ? (
                <>
                  <Button
                    isDisabled={scanMode !== 'nfc' && busy}
                    onPress={scanMode === 'nfc' ? startQr : () => void scanIdentify()}
                  >
                    {scanMode === 'nfc' ? (
                      <>
                        <Camera size={18} aria-hidden />
                        <Trans>Scan QR code</Trans>
                      </>
                    ) : (
                      <>
                        <Nfc size={18} aria-hidden />
                        <Trans>Scan NFC tag</Trans>
                      </>
                    )}
                  </Button>
                  {scanMode !== 'qr' && (
                    <Button
                      variant="secondary"
                      isDisabled={busy}
                      onPress={scanMode === 'nfc' ? () => void scanIdentify() : startQr}
                    >
                      <Trans>Scan again</Trans>
                    </Button>
                  )}
                </>
              ) : (
                <Button isPending={busy} onPress={() => void startContinuousFind()}>
                  <Nfc size={18} aria-hidden />
                  {finding ? (
                    <Trans>Scanning…</Trans>
                  ) : findPausedState ? (
                    <Trans>Continue scanning</Trans>
                  ) : (
                    <Trans>Scan NFC tag</Trans>
                  )}
                </Button>
              )}
              {finding && (
                <Button
                  variant="secondary"
                  onPress={() => {
                    const sessionId = findSessionId.current ?? undefined;
                    invalidateFindSession();
                    setStatus(t`Scan cancelled.`);
                    void adapters.nfc.cancelTag(sessionId).catch(() => {});
                  }}
                >
                  <Square size={15} aria-hidden />
                  <Trans>Stop scanning</Trans>
                </Button>
              )}
              {action === 'find' && scanMode !== 'qr' && (
                <Button variant="secondary" isDisabled={busy} onPress={() => setScanMode('qr')}>
                  <Camera size={18} aria-hidden />
                  <Trans>Scan QR code</Trans>
                </Button>
              )}
              {action === 'identify' && onProgram && !nfcUnavailable && (
                <Button variant="secondary" isDisabled={busy} onPress={onProgram}>
                  <Nfc size={18} aria-hidden />
                  <Trans>Write NFC tag</Trans>
                </Button>
              )}
            </div>
          </div>
          {matched && box && (
            <div className="kept-match-card grid gap-3" role="status">
              <p className="flex items-center gap-2 text-title font-semibold text-ok">
                <CheckCircle2 size={22} aria-hidden />
                <span>{t`Found ${isolate(box.name)}.`}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onPress={openMatchedBox}>
                  <Trans>Open box</Trans>
                  <ArrowRight size={16} className="rtl:rotate-180" aria-hidden />
                </Button>
              </div>
            </div>
          )}
          {scanMode === 'qr' && (
            <div className="relative min-h-52 overflow-hidden rounded-xl bg-charcoal">
              <ScannerView
                detect={appDetect()}
                decoder={appFrameDecoder()}
                paused={busy}
                onRead={readCamera}
              />
              {action === 'find' && (
                <div className="relative z-10 p-2">
                  <Button variant="secondary" onPress={() => setScanMode('nfc')}>
                    <X size={16} aria-hidden />
                    <Trans>Close camera</Trans>
                  </Button>
                </div>
              )}
            </div>
          )}
          <form
            className="kept-card"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!typed.trim()) return;
              stopNfc();
              void run(() => read(typed.trim(), 'qr'));
            }}
          >
            <TextField label={t`Type the code`} value={typed} onChange={setTyped} />
            <Button type="submit" variant="secondary" isDisabled={!typed.trim() || busy}>
              <Keyboard size={16} aria-hidden />
              <Trans>Open label</Trans>
            </Button>
          </form>
        </>
      )}
      {candidates.length > 0 && (
        <ul className="grid gap-2">
          {candidates.map((candidate) => (
            <li key={`${candidate.kind}:${candidate.id}`}>
              <Button
                variant="secondary"
                className="kept-phone-row"
                onPress={() =>
                  void run(() =>
                    chooseTarget(
                      {
                        id: candidate.id,
                        kind: candidate.kind,
                        locationId: candidate.locationId,
                      },
                      upcCandidates,
                    ),
                  )
                }
              >
                <span className="kept-row-lead" aria-hidden>
                  <Package size={18} />
                </span>
                <span className="kept-row-body">
                  <bdi className="font-semibold">{candidate.name || t`Untitled`}</bdi>
                  <bdi className="text-small font-normal text-ink-2">{candidate.locationName}</bdi>
                </span>
                <ChevronRight size={18} className="kept-row-chevron rtl:rotate-180" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {blankForPlace && tagPlace && (
        <div className="kept-card grid gap-3">
          <p>
            <Trans>This NFC tag is blank. Write it for {isolate(tagPlace.name)}?</Trans>
          </p>
          <Button isPending={busy} onPress={() => void writeBlankTag()}>
            <Nfc size={16} aria-hidden />
            <Trans>Write and verify</Trans>
          </Button>
        </div>
      )}
      {!matched && status && (
        <p role="status" className="rounded-xl bg-sunken p-3 text-ink-2">
          {status}
        </p>
      )}
      {unmatchedUpc && onAddUpc && (
        <Button onPress={() => onAddUpc(unmatchedUpc)}>
          <Trans>Add item</Trans>
        </Button>
      )}
      {action === 'identify' && offerTextSearch && onSearchInventory && (
        <Button
          variant="secondary"
          onPress={() => {
            stopNfc();
            onSearchInventory();
          }}
        >
          <Trans>Search inventory</Trans>
        </Button>
      )}
    </section>
  );
}
