/** Browser destinations from stored inventory, including data written by earlier imports. */
export function safeHttpUrl(value: string | null | undefined): string | undefined {
  const url = value?.trim();
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch {
    // A malformed stored URL remains plain text.
  }
}
