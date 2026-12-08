import { FeedPreviewItem } from "./types";

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "";
  }
}

/** Display hostname for a website URL, without the www prefix. "" if unparseable. */
export function formatHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// One line of the owner's feed preview, for example
// "Ethiopia Guji Natural · Dec 6, 2026 · $22.00". A missing date or price is
// left out; formatDate("") would give "Invalid Date".
export function formatPreviewLine(item: FeedPreviewItem): string {
  let date = "";
  if (item.date) date = formatDate(item.date);
  return [item.coffee, date, item.price].filter((part) => part !== "").join(" · ");
}
