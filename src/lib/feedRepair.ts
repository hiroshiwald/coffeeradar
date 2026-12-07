import { FeedFailure, FeedSource, RepairAction, RepairOutcome } from "./types";
import { triageFailedFeed, TriageResult, TriageStatus } from "./feedTriage";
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

// Stop starting new work after this long. Every fetch, body included, ends
// within FEED_TIMEOUT_MS, so the work still in flight (one probe's HEAD and
// GET, then the candidate's validation) ends about 15 seconds later, well
// inside the 60-second function limit.
export const REPAIR_BUDGET_MS = 35_000;

// One feed's own limit, shorter than the run's, so a slow site cannot hold a
// worker for the whole run and stay first in the queue on every run.
export const FEED_REPAIR_BUDGET_MS = 20_000;

const REPAIR_CONCURRENCY = 4;

// Feeds with one of these cards are skipped until the owner dismisses the card:
// "auto_replaced" keeps the Undo data, "owner_kept" follows an Undo, and
// "auto_disabled" covers a feed the owner turned back on.
const HANDS_OFF_REASONS = new Set(["auto_replaced", "owner_kept", "auto_disabled"]);

export interface RepairOptions {
  autoApply: boolean;
  minFailures: number;
  // The clock is passed in so tests can control it. No new feed starts after deadline.
  now: () => number;
  deadline: number;
}

export interface RepairCandidate {
  source: FeedSource;
  failures: number;
  // When the feed's current card was written; "" if it has none.
  checkedAt: string;
  // The reason on the feed's current card, if any.
  prevReason: string | null;
  // The feed a recommend_add card offers; null for every other card.
  prevFeedUrl: string | null;
}

export interface RepairRun {
  total: number;
  outcomes: RepairOutcome[];
  // Feeds with no card that this run did not finish.
  notYetChecked: number;
}

export interface RepairInputs {
  triage: TriageStatus;
  candidateValid: boolean;
  failures: number;
  autoApply: boolean;
  prevReason: string | null;
}

export function decideRepair({ triage, candidateValid, failures, autoApply, prevReason }: RepairInputs): RepairAction {
  if (triage === "incomplete") return "incomplete";
  if (triage === "recommend_add") {
    if (!candidateValid) return "manual_review";
    if (autoApply && failures >= AUTO_REPLACE_MIN_FAILURES) return "auto_replaced";
    return "recommend_add";
  }
  if (triage === "recommend_deletion") {
    // One failed root check can be a blip, so the previous check must agree.
    const deadTwice = prevReason === "site_dead";
    if (autoApply && failures >= AUTO_DISABLE_MIN_FAILURES && deadTwice) return "auto_disabled";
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
  return sources
    .filter((s) => s.enabled !== false && health[s.url] === "error")
    .filter((s) => !HANDS_OFF_REASONS.has(rows.get(s.url)?.reason ?? ""))
    .map((s) => ({
      source: s,
      // Health says the last run failed, so the streak is at least 1. Rows from
      // before streaks were recorded, and the no-Turso store, report 0 or none.
      failures: Math.max(1, failures[s.url]?.count ?? 1),
      checkedAt: rows.get(s.url)?.checkedAt ?? "",
      prevReason: rows.get(s.url)?.reason ?? null,
      prevFeedUrl: offeredFeed(rows.get(s.url)),
    }))
    .filter((c) => c.failures >= minFailures)
    .sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
}

// Other cards keep other URLs in suggested_feed_url (Undo's original feed).
function offeredFeed(row: FeedSuggestionRow | undefined): string | null {
  if (row?.reason !== "recommend_add") return null;
  return row.suggestedFeedUrl;
}

// Out of this feed's own time is a final result, so the feed gets a card and
// moves back in the queue. A feed found on an earlier check stays the
// suggestion if it still validates. Only the run's deadline leaves a feed unfinished.
function settleTriage(
  triage: TriageResult,
  prevFeedUrl: string | null,
  runStopped: boolean,
): { status: TriageStatus; newUrl?: string } {
  if (triage.status !== "incomplete" || runStopped) return { status: triage.status, newUrl: triage.discoveredFeedUrl };
  if (prevFeedUrl) return { status: "recommend_add", newUrl: prevFeedUrl };
  return { status: "manual_review" };
}

async function repairOne(candidate: RepairCandidate, opts: RepairOptions): Promise<RepairOutcome> {
  const { source, failures, prevReason } = candidate;
  const base = { sourceUrl: source.url, name: source.name };
  const feedDeadline = opts.now() + FEED_REPAIR_BUDGET_MS;
  const runStopped = (): boolean => opts.now() > opts.deadline;
  // A failure that does not repeat now needs no repair.
  if ((await validateFeedUrl(source.url)).ok) return { ...base, action: "recovered" };

  const triage = await triageFailedFeed(source, () => runStopped() || opts.now() > feedDeadline);
  const { status, newUrl } = settleTriage(triage, candidate.prevFeedUrl, runStopped());
  // Triage accepts any feed with one entry; require what the site shows.
  const candidateValid = newUrl ? (await validateFeedUrl(newUrl)).ok : false;
  const action = decideRepair({ triage: status, candidateValid, failures, autoApply: opts.autoApply, prevReason });
  return { ...base, action, newUrl, siteCheck: triage.siteCheck };
}

// A replacement must not land on a URL that is already a source, or that
// another worker took in this run: the upsert would rename that source, and
// Undo would then delete it. Such a find becomes a card for the owner.
function claimTarget(outcome: RepairOutcome, taken: Set<string>): RepairOutcome {
  if (outcome.action !== "auto_replaced" || !outcome.newUrl) return outcome;
  if (taken.has(outcome.newUrl)) return { ...outcome, action: "recommend_add" };
  taken.add(outcome.newUrl);
  return outcome;
}

// Each step is a separate request. The card goes first, so a failure partway
// leaves either the old feed with no hands-off card (the next run redoes the
// replace) or the new feed with its Undo card.
async function replaceSource(source: FeedSource, newUrl: string): Promise<void> {
  // Keyed by the new URL so the card shows on the replaced feed; it keeps the
  // original URL and website for Undo.
  await upsertFeedSuggestion({
    sourceUrl: newUrl,
    suggestedFeedUrl: source.url,
    suggestedWebsite: source.website,
    preflightOk: true,
    reason: "auto_replaced",
  });
  await addOrUpdateMasterSource({ name: source.name, url: newUrl, website: source.website, enabled: true });
  await removeMasterSource(source.url);
  await deleteFeedSuggestion(source.url);
}

// The feed passed validation just now, so record it as healthy. Without this it
// stays "error" until the next refresh and every rescan would check it first.
async function markRecovered(source: FeedSource): Promise<void> {
  await saveFeedResults([{ url: source.url, status: "ok" }]);
  await deleteFeedSuggestion(source.url);
}

async function applyOutcome(source: FeedSource, outcome: RepairOutcome): Promise<void> {
  const { action, newUrl, siteCheck } = outcome;
  if (action === "incomplete") return;
  if (action === "recovered") return markRecovered(source);
  if (action === "auto_replaced" && newUrl) return replaceSource(source, newUrl);
  const offersFeed = action === "recommend_add";
  await upsertFeedSuggestion({
    sourceUrl: source.url,
    suggestedFeedUrl: offersFeed ? newUrl : null,
    preflightOk: offersFeed,
    reason: action,
    siteCheck: siteCheck ?? null,
  });
  // The hands-off card goes first, so a failed disable leaves the feed on and alone.
  if (action === "auto_disabled") await addOrUpdateMasterSource({ ...source, enabled: false });
}

async function loadCandidates(minFailures: number): Promise<{ candidates: RepairCandidate[]; sourceUrls: string[] }> {
  await ensureDbInit();
  const [sources, health, failures, suggestions] = await Promise.all([
    listMasterSources(),
    getSourceHealth(),
    getSourceFailures(),
    hasTurso() ? listFeedSuggestions() : Promise.resolve([]),
  ]);
  const candidates = selectCandidates(sources, health, failures, suggestions, minFailures);
  return { candidates, sourceUrls: sources.map((s) => s.url) };
}

function countNotYetChecked(queue: RepairCandidate[], outcomes: RepairOutcome[]): number {
  const finished = new Set(outcomes.filter((o) => o.action !== "incomplete").map((o) => o.sourceUrl));
  return queue.filter((c) => c.checkedAt === "" && !finished.has(c.source.url)).length;
}

/**
 * Check failed feeds until the queue is empty or the deadline passes, saving
 * each result as it finishes. A thrown error (a database write, for example)
 * fails the run, but only after every worker has settled. Problems on a
 * roaster's site are results for that feed, never thrown errors.
 */
export async function runRepair(opts: RepairOptions): Promise<RepairRun> {
  const { candidates: queue, sourceUrls } = await loadCandidates(opts.minFailures);
  const taken = new Set(sourceUrls);
  const outcomes: RepairOutcome[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length && opts.now() <= opts.deadline) {
      const candidate = queue[next++];
      const outcome = claimTarget(await repairOne(candidate, opts), taken);
      await applyOutcome(candidate.source, outcome);
      outcomes.push(outcome);
    }
  };
  const workers = Array.from({ length: Math.min(REPAIR_CONCURRENCY, queue.length) }, worker);
  const settled = await Promise.allSettled(workers);
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (failed) throw failed.reason;
  return { total: queue.length, outcomes, notYetChecked: countNotYetChecked(queue, outcomes) };
}

/**
 * Owner's Undo on an automatic replacement: restore the original feed and stop
 * automatic repair on it. The hands-off card goes first, so a failure partway
 * cannot leave the original feed open to another automatic replacement.
 */
export async function undoAutoReplace(args: {
  currentUrl: string;
  originalUrl: string;
  name: string;
  website: string;
}): Promise<void> {
  await upsertFeedSuggestion({ sourceUrl: args.originalUrl, preflightOk: false, reason: "owner_kept" });
  await addOrUpdateMasterSource({ name: args.name, url: args.originalUrl, website: args.website, enabled: true });
  await removeMasterSource(args.currentUrl);
  await deleteFeedSuggestion(args.currentUrl);
}
