import { FeedFailure, FeedSource, RepairAction, RepairOutcome } from "./types";
import { triageFailedFeed, TriageStatus } from "./feedTriage";
import { validateFeedUrl } from "./feedValidator";
import {
  FeedSuggestionRow,
  deleteFeedSuggestion,
  ensureDbInit,
  hasTurso,
  listFeedSuggestions,
  saveFeedResults,
  upsertFeedSuggestion,
} from "./db";
import {
  addOrUpdateMasterSource,
  getSourceFailures,
  getSourceHealth,
  listMasterSources,
  removeMasterSource,
} from "./sourceStore";

// Consecutive failed runs before the cron may act on its own.
export const AUTO_REPLACE_MIN_FAILURES = 3;
export const AUTO_DISABLE_MIN_FAILURES = 7;

// Stop starting new work after this long. One in-flight probe (HEAD + GET at
// FEED_TIMEOUT_MS each) and a candidate validation can still run after it, so
// a run ends well inside the 60-second function limit.
export const REPAIR_BUDGET_MS = 35_000;

const REPAIR_CONCURRENCY = 4;

// Feeds with one of these cards are skipped until the owner dismisses the card:
// "auto_replaced" keeps the Undo data, "owner_kept" follows an Undo, and
// "auto_disabled" covers a feed the owner turned back on.
const HANDS_OFF_REASONS = new Set(["auto_replaced", "owner_kept", "auto_disabled"]);

export interface RepairOptions {
  autoApply: boolean;
  minFailures: number;
  shouldStop: () => boolean;
}

export interface RepairCandidate {
  source: FeedSource;
  failures: number;
}

export interface RepairRun {
  total: number;
  outcomes: RepairOutcome[];
}

export function decideRepair(
  triage: TriageStatus,
  candidateValid: boolean,
  failures: number,
  autoApply: boolean,
): RepairAction {
  if (triage === "incomplete") return "incomplete";
  if (triage === "recommend_add") {
    if (!candidateValid) return "manual_review";
    if (autoApply && failures >= AUTO_REPLACE_MIN_FAILURES) return "auto_replaced";
    return "recommend_add";
  }
  if (triage === "recommend_deletion") {
    if (autoApply && failures >= AUTO_DISABLE_MIN_FAILURES) return "auto_disabled";
    return "site_dead";
  }
  return "manual_review";
}

/**
 * Enabled feeds whose last run failed at least minFailures times in a row,
 * skipping feeds the owner took over. Never-checked feeds come first, then the
 * least recently checked, so repeated bounded runs work through the whole list.
 */
export function selectCandidates(
  sources: FeedSource[],
  health: Record<string, string>,
  failures: Record<string, FeedFailure>,
  suggestions: FeedSuggestionRow[],
  minFailures: number,
): RepairCandidate[] {
  const rows = new Map(suggestions.map((s) => [s.sourceUrl, s]));
  const lastChecked = (url: string): string => rows.get(url)?.checkedAt ?? "";
  return sources
    .filter((s) => s.enabled !== false && health[s.url] === "error")
    .filter((s) => !HANDS_OFF_REASONS.has(rows.get(s.url)?.reason ?? ""))
    // Health says the last run failed, so the streak is at least 1. Rows from
    // before streaks were recorded, and the no-Turso store, report 0 or none.
    .map((s) => ({ source: s, failures: Math.max(1, failures[s.url]?.count ?? 1) }))
    .filter((c) => c.failures >= minFailures)
    .sort((a, b) => lastChecked(a.source.url).localeCompare(lastChecked(b.source.url)));
}

async function repairOne(candidate: RepairCandidate, opts: RepairOptions): Promise<RepairOutcome> {
  const { source, failures } = candidate;
  const base = { sourceUrl: source.url, name: source.name };
  // A failure that does not repeat now needs no repair.
  if ((await validateFeedUrl(source.url)).ok) return { ...base, action: "recovered" };

  const triage = await triageFailedFeed(source, opts.shouldStop);
  const newUrl = triage.discoveredFeedUrl;
  // Triage accepts any feed with one entry; require what the site shows.
  const candidateValid = newUrl ? (await validateFeedUrl(newUrl)).ok : false;
  const action = decideRepair(triage.status, candidateValid, failures, opts.autoApply);
  return { ...base, action, newUrl };
}

async function replaceSource(source: FeedSource, newUrl: string): Promise<void> {
  await addOrUpdateMasterSource({ name: source.name, url: newUrl, website: source.website, enabled: true });
  await removeMasterSource(source.url);
  await deleteFeedSuggestion(source.url);
  // Keyed by the new URL so the card shows on the replaced feed; it keeps the
  // original URL and website for Undo.
  await upsertFeedSuggestion({
    sourceUrl: newUrl,
    suggestedFeedUrl: source.url,
    suggestedWebsite: source.website,
    preflightOk: true,
    reason: "auto_replaced",
  });
}

// The feed passed validation just now, so record it as healthy. Without this it
// stays "error" until the next refresh and every rescan would check it first.
async function markRecovered(source: FeedSource): Promise<void> {
  await saveFeedResults([{ url: source.url, status: "ok" }]);
  await deleteFeedSuggestion(source.url);
}

async function applyOutcome(source: FeedSource, outcome: RepairOutcome): Promise<void> {
  const { action, newUrl } = outcome;
  if (action === "incomplete") return;
  if (action === "recovered") return markRecovered(source);
  if (action === "auto_replaced" && newUrl) return replaceSource(source, newUrl);
  if (action === "auto_disabled") {
    await addOrUpdateMasterSource({ ...source, enabled: false });
  }
  const offersFeed = action === "recommend_add";
  await upsertFeedSuggestion({
    sourceUrl: source.url,
    suggestedFeedUrl: offersFeed ? newUrl : null,
    preflightOk: offersFeed,
    reason: action,
  });
}

async function loadCandidates(minFailures: number): Promise<RepairCandidate[]> {
  await ensureDbInit();
  const [sources, health, failures, suggestions] = await Promise.all([
    listMasterSources(),
    getSourceHealth(),
    getSourceFailures(),
    hasTurso() ? listFeedSuggestions() : Promise.resolve([]),
  ]);
  return selectCandidates(sources, health, failures, suggestions, minFailures);
}

/**
 * Check failed feeds until the queue is empty or shouldStop() is true, saving
 * each result as it finishes. A thrown error (a database write, for example)
 * fails the run, but only after every worker has settled.
 */
export async function runRepair(opts: RepairOptions): Promise<RepairRun> {
  const queue = await loadCandidates(opts.minFailures);
  const outcomes: RepairOutcome[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length && !opts.shouldStop()) {
      const candidate = queue[next++];
      const outcome = await repairOne(candidate, opts);
      await applyOutcome(candidate.source, outcome);
      outcomes.push(outcome);
    }
  };
  const workers = Array.from({ length: Math.min(REPAIR_CONCURRENCY, queue.length) }, worker);
  const settled = await Promise.allSettled(workers);
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (failed) throw failed.reason;
  return { total: queue.length, outcomes };
}

/** Owner's Undo on an automatic replacement: restore the original feed and stop automatic repair on it. */
export async function undoAutoReplace(args: {
  currentUrl: string;
  originalUrl: string;
  name: string;
  website: string;
}): Promise<void> {
  await addOrUpdateMasterSource({ name: args.name, url: args.originalUrl, website: args.website, enabled: true });
  await removeMasterSource(args.currentUrl);
  await deleteFeedSuggestion(args.currentUrl);
  await upsertFeedSuggestion({ sourceUrl: args.originalUrl, preflightOk: false, reason: "owner_kept" });
}
