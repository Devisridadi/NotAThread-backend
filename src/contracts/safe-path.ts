const HERE = 'http://site.invalid';

/**
 * The page to open after signing in: only an address on this same site is accepted.
 * Returns the cleaned path, or null for anything else (other sites, `//host`, `/\host` and the like).
 */
export function safeInternalPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith('/')) return null;
  // Browsers read a backslash as a slash and drop control characters, which can disguise another site.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, HERE);
  } catch {
    return null;
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  // `/..//host` tidies up to `//host`, which a browser treats as another site.
  return url.origin === HERE && !path.startsWith('//') ? path : null;
}
