import { FeedFailure, FeedSource, FilterMode, RepairOutcome } from "./types";
import { FEED_TIMEOUT_MS } from "./constants";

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

const SITE_CHECK_TEXT: Record<string, string> = {
  ok: "The home page loads, but no working feed was found.",
  dns_not_found: "The site's domain name does not exist.",
  connection_refused: "The site's server refused the connection.",
  http_404: "The home page is missing (HTTP 404).",
  http_410: "The home page is gone (HTTP 410).",
  timeout: `The site did not answer within ${FEED_TIMEOUT_MS / 1000} seconds. It may be slow, or it may block automated checks.`,
  network_error: "The connection failed, for example on a security certificate. The site may still work in a browser.",
  redirected_offsite: "The home page sends visitors to a different domain. The roaster may have moved or closed.",
  redirect_target_failed: "The home page redirects to an address that does not answer. The roaster may have moved or closed.",
  http_401: "The home page asks for a password (HTTP 401). The store may be closed to the public.",
  bad_url: "The feed's address is not a valid web address.",
};

// Owner-facing text for what the home-page check found, for example "timeout".
export function describeSiteCheck(siteCheck: string | null): string {
  if (siteCheck === null) return "The reason was not recorded.";
  const text = SITE_CHECK_TEXT[siteCheck];
  if (text) return text;
  if (siteCheck.startsWith("http_")) {
    return `The site answered with an error (HTTP ${siteCheck.slice(5)}). It may be down for a while, or it may block automated checks.`;
  }
  return siteCheck;
}

const REPAIR_LABELS: Array<[RepairOutcome["action"], string]> = [
  ["recovered", "work again"],
  ["auto_replaced", "replaced"],
  ["auto_disabled", "turned off"],
  ["recommend_add", "have a replacement to approve"],
  ["site_dead", "look dead"],
  ["manual_review", "need manual review"],
];

// Owner-facing summary of one bounded repair run.
export function describeRepairRun(run: { total: number; outcomes: RepairOutcome[]; notYetChecked: number }): string {
  if (run.total === 0) return "No failed feeds to check.";
  const done = run.outcomes.filter((o) => o.action !== "incomplete");
  const parts = REPAIR_LABELS
    .map(([action, label]) => [done.filter((o) => o.action === action).length, label] as const)
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  const detail = parts.length > 0 ? `: ${parts.join(", ")}` : "";
  return `Checked ${done.length} of ${run.total} failed feeds${detail}.${nextStep(run.notYetChecked, done.length < run.total)}`;
}

// The queue puts never-checked feeds first, so another click reaches them next.
function nextStep(notYetChecked: number, stoppedEarly: boolean): string {
  if (notYetChecked > 0) return ` ${notYetChecked} not checked yet. Click again to continue.`;
  if (stoppedEarly) return " The rest were checked on an earlier run. Click again to recheck them.";
  return "";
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
