/**
 * What the service worker (src/sw.ts) routes where, as plain functions so they can be tested
 * without a worker. Nothing here touches `self`.
 */

/** An ingress prefix names the add-on, then the same paths as a direct install. */
export function withoutIngressPrefix(pathname: string): string {
  return pathname.replace(/^\/api\/hassio_ingress\/[^/]+(?=\/|$)/, '') || '/';
}

/**
 * Authenticated paths: the API and file downloads. They always go to the network and are never
 * put in the Cache API (D181), so a signed-out phone keeps nothing of them.
 */
export function isAuthenticatedPath(pathname: string): boolean {
  return /^\/(?:api|f)(?:\/|$)/.test(withoutIngressPrefix(pathname));
}

/**
 * lucide's per-icon chunks and its DynamicIcon map (vite.config.ts moves them to assets/icons/).
 * They are public and fingerprinted, so the worker keeps each one once it has been seen instead
 * of precaching 1,800 icons and a 290 KB map.
 */
export function isIconChunk(pathname: string): boolean {
  return withoutIngressPrefix(pathname).startsWith('/assets/icons/');
}

/**
 * The Lingui catalogues (assets/locales/; the interface ships English only). Kept when first
 * loaded rather than precached.
 */
export function isLocaleChunk(pathname: string): boolean {
  return withoutIngressPrefix(pathname).startsWith('/assets/locales/');
}

/**
 * The on-demand chunks (assets/household/, vite.config.ts): step 4's sections and screens,
 * settings, admin, the import and the rest that read the server. They are kept when first used
 * rather than precached (the precache budget).
 */
export function isHouseholdChunk(pathname: string): boolean {
  return withoutIngressPrefix(pathname).startsWith('/assets/household/');
}

/** Optional IBM Plex subsets outside the offline font set. */
export function isOptionalFont(pathname: string): boolean {
  const path = withoutIngressPrefix(pathname);
  return (
    /^\/assets\/ibm-plex-[^/]+-(?:cyrillic-ext|greek)-[^/]+\.woff2$/.test(path) ||
    /^\/assets\/ibm-plex-sans-arabic-latin-(?:ext-)?[^/]+\.woff2$/.test(path)
  );
}

/** Chunks the worker caches on first use rather than at install. */
export function isRuntimeCachedChunk(pathname: string): boolean {
  return isIconChunk(pathname) || isLocaleChunk(pathname) || isHouseholdChunk(pathname);
}

/** The shell leaves API, files, the share target, notices, and iPhone consent to the server. */
export const NAVIGATE_FALLBACK_DENYLIST = [
  /^\/api(?!\/hassio_ingress\/)(?:\/|$)/,
  /^\/f(?:\/|$)/,
  /^\/share/,
  /^\/notices\.txt$/,
  /^\/native\/connect(?:\?|$)/,
].map((pattern) => new RegExp(`^(?:/api/hassio_ingress/[^/]+)?${pattern.source.slice(1)}`));
