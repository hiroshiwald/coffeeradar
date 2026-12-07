// Resolves the /login ?redirect= value against a placeholder origin and keeps
// it only if it stays on that origin. The URL parser applies the same rules a
// browser does (it treats a backslash as a slash and drops tabs and newlines),
// so "//evil.com", "/\evil.com" and "https://evil.com" all fall back to "/".
// Dot segments are removed after the host is set, so "/.//evil.com" stays on
// the placeholder origin with the path "//evil.com", which a browser reads as
// another host. A path that starts with "//" therefore also falls back to "/".
const PLACEHOLDER_ORIGIN = "http://same-origin.invalid";

export function safeRedirectPath(value: string | null): string {
  if (!value || !value.startsWith("/")) return "/";
  let resolved: URL;
  try {
    resolved = new URL(value, PLACEHOLDER_ORIGIN);
  } catch {
    return "/";
  }
  if (resolved.origin !== PLACEHOLDER_ORIGIN) return "/";
  if (resolved.pathname.startsWith("//")) return "/";
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
