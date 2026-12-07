/**
 * Returns the URL only when it parses and uses http or https, else null, so a
 * link built from crawled or stored text cannot run script (javascript:) or
 * open other schemes. The catch is a validated rejection: `new URL()` throws on
 * any string it cannot parse, and that is the input to reject.
 */
export function toHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const { protocol } = new URL(raw);
    if (protocol !== "http:" && protocol !== "https:") return null;
    return raw;
  } catch {
    return null;
  }
}
