type ImageOperation = 'pick' | 'stage' | 'save' | 'preview' | 'ai-prepare' | 'cover';

export function measureImage(operation: ImageOperation) {
  let enabled = false;
  try {
    enabled = sessionStorage.getItem('keptImageProfile') === '1';
  } catch {
    // A restricted WebView may disable storage.
  }
  const started = enabled ? performance.now() : 0;
  return (calls = 0, bytes = 0) => {
    if (!enabled) return;
    const name = `kept.image.${operation}`;
    // Bound the optional diagnostic buffer. Measurements contain counts and durations only.
    if (performance.getEntriesByName(name).length >= 1_000) performance.clearMeasures(name);
    performance.measure(name, { start: started, detail: { calls, bytes } });
  };
}
