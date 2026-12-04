import { useEffect, useRef, useState } from 'react';
import type { PlatformOutbox } from './adapters';
import type { Connection } from './bridge';
import type { Target } from './labels';

export type BrowsePin = Pick<Target, 'id' | 'kind'>;

export const BROWSE_PIN_LIMIT = 5;

function isPin(value: unknown): value is BrowsePin {
  return (
    !!value &&
    typeof value === 'object' &&
    'id' in value &&
    typeof value.id === 'string' &&
    'kind' in value &&
    (value.kind === 'place' || value.kind === 'thing')
  );
}

export function isPinned(pins: readonly BrowsePin[], target: BrowsePin) {
  return pins.some(({ id, kind }) => target.id === id && target.kind === kind);
}

export function useBrowsePins(outbox: PlatformOutbox, connection: Connection) {
  // Keep record identity only. The current snapshot supplies its name, path and access.
  const [pins, setPins] = useState<BrowsePin[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const writing = useRef(false);
  useEffect(() => {
    let current = true;
    void outbox
      .getValue(connection, 'browsePins')
      .then((raw) => {
        const value: unknown = raw ? JSON.parse(raw) : [];
        if (!current) return;
        setPins(Array.isArray(value) ? value.filter(isPin).slice(0, BROWSE_PIN_LIMIT) : []);
        setReady(true);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [connection, outbox]);
  async function toggle({ id, kind }: BrowsePin) {
    if (!ready || writing.current) return;
    const target = { id, kind };
    const next = isPinned(pins, target)
      ? pins.filter((pin) => pin.id !== id || pin.kind !== kind)
      : [...pins, target];
    if (next.length > BROWSE_PIN_LIMIT) return;
    writing.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await outbox.setValue(connection, 'browsePins', JSON.stringify(next));
      setPins(next);
    } catch {
      setFailed(true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return { pins, ready, busy, failed, toggle };
}
