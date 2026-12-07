import { FeedFailure, FeedSource, FilterMode } from "./types";

const FAILURE_LABELS: Record<string, string> = {
  timeout: "Timed out",
  network: "Network error",
  zero_entries: "Feed has no entries",
};

// Owner-facing text for a failed feed, for example "HTTP 404, 3 runs in a row".
export function describeFailure(failure: FeedFailure): string {
  if (failure.count < 1) return "Failed before reasons were recorded";
  const label = FAILURE_LABELS[failure.reason] ?? failure.reason.replace(/^http_/, "HTTP ");
  const runs = failure.count === 1 ? "1 run" : `${failure.count} runs in a row`;
  return `${label}, ${runs}`;
}

export function getHealthStatus(health: Record<string, string>, url: string): string {
  return health[url] ?? "unknown";
}

export function computeHealthCounts(sources: FeedSource[], health: Record<string, string>) {
  const healthy = sources.filter((s) => getHealthStatus(health, s.url) === "ok").length;
  const failed = sources.filter((s) => getHealthStatus(health, s.url) === "error").length;
  return { healthy, failed, unknown: sources.length - healthy - failed };
}

export function filterSources(
  sources: FeedSource[],
  health: Record<string, string>,
  search: string,
  filterMode: FilterMode,
): FeedSource[] {
  let filtered = search
    ? sources.filter(
        (s) =>
          s.name.toLowerCase().includes(search.toLowerCase()) ||
          s.url.toLowerCase().includes(search.toLowerCase()),
      )
    : sources;
  if (filterMode === "healthy") filtered = filtered.filter((s) => getHealthStatus(health, s.url) === "ok");
  if (filterMode === "failed") filtered = filtered.filter((s) => getHealthStatus(health, s.url) === "error");
  if (filterMode === "unknown") filtered = filtered.filter((s) => getHealthStatus(health, s.url) === "unknown");
  return filtered;
}
