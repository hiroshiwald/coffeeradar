import { FeedSuggestion } from "@/lib/types";
import { describeSiteCheck } from "@/lib/feedFilters";
import { formatDate } from "@/lib/formatters";
import { toHttpUrl } from "@/lib/httpUrl";
import { PreviewState, useFeedPreview } from "./useFeedPreview";

interface SuggestionCardProps {
  suggestion: FeedSuggestion;
  // The roaster's site, so the owner can check it before acting.
  website: string;
  busy: boolean;
  onApprove?: () => void;
  onDismiss: () => Promise<void>;
  onDelete?: () => void;
  onUndo?: () => void;
}

const NEUTRAL_BUTTON = "px-3 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs";

// Opens in a new tab. Only http(s) addresses become links, because a suggested
// feed comes from crawled HTML; any other address shows as plain text.
function UrlLink({ url, label }: { url: string | null; label: string }) {
  if (!url) return null;
  const href = toHttpUrl(url);
  return (
    <p className="text-xs text-gray-600 dark:text-gray-400 break-all">
      {label}{" "}
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-sky-700 dark:text-sky-400 underline">{url}</a>
      ) : url}
    </p>
  );
}

export function AutoReplacedCard({ suggestion, website, busy, onUndo, onDismiss }: SuggestionCardProps) {
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/60 dark:bg-sky-900/10">
      <p className="text-xs font-medium text-sky-800 dark:text-sky-300 mb-1">Replaced automatically</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">The old feed failed several runs in a row. This feed passed validation.</p>
      <p className="text-xs text-gray-500 break-all">old feed: {suggestion.suggestedFeedUrl}</p>
      <UrlLink label="Site:" url={website} />
      <div className="flex gap-2 mt-2">
        <button onClick={onDismiss} disabled={busy} className="px-3 py-1 rounded-md bg-sky-600 text-white text-xs disabled:opacity-50">Keep new feed</button>
        <button onClick={onUndo} disabled={busy} className={NEUTRAL_BUTTON}>Undo</button>
      </div>
    </div>
  );
}

// The card is written before the feed is turned off, and the owner can turn the
// feed back on, so the text follows the feed's real state.
export function AutoDisabledCard({ suggestion, website, busy, onDismiss, enabled }: SuggestionCardProps & { enabled: boolean }) {
  let title = "Turned off automatically";
  let state = "If you turn the feed back on, automatic repair leaves it alone until you dismiss this card.";
  if (enabled) {
    title = "Site looks dead: automatic repair is off for this feed";
    state = "The feed is on. Automatic repair leaves it alone until you dismiss this card.";
  }
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50/60 dark:bg-red-900/10">
      <p className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">{title}</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">The feed failed 7 or more runs in a row, and the site looked dead on the last two checks. {state}</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">Last check: {describeSiteCheck(suggestion.siteCheck)}</p>
      <UrlLink label="Site:" url={website} />
      <div className="flex gap-2 mt-2">
        <button onClick={onDismiss} disabled={busy} className={NEUTRAL_BUTTON}>Dismiss</button>
      </div>
    </div>
  );
}

export function OwnerKeptCard({ busy, onDismiss }: SuggestionCardProps) {
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40">
      <p className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Original feed restored</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">Automatic repair is off for this feed.</p>
      <div className="flex gap-2 mt-2">
        <button onClick={onDismiss} disabled={busy} className={NEUTRAL_BUTTON}>Turn automatic repair back on</button>
      </div>
    </div>
  );
}

const PREVIEW_BUTTON_LABELS: Record<PreviewState["status"], string> = {
  hidden: "Preview",
  loading: "Loading preview...",
  shown: "Hide preview",
  failed: "Hide preview",
};

// For example "Ethiopia Guji Natural · Dec 6, 2026 · $22.00"; a missing date or price is left out.
function previewLine(item: { coffee: string; date: string; price: string }): string {
  const date = item.date ? formatDate(item.date) : "";
  return [item.coffee, date, item.price].filter((part) => part !== "").join(" · ");
}

function FeedPreviewBox({ state }: { state: PreviewState }) {
  if (state.status === "hidden" || state.status === "loading") return null;
  const box = "mt-2 p-2 rounded-md bg-white dark:bg-gray-900 border border-emerald-200 dark:border-emerald-800";
  if (state.status === "failed") return <p className={`${box} text-xs text-red-700 dark:text-red-400`}>{state.message}</p>;
  const { total, items } = state.preview;
  if (total === 0) return <p className={`${box} text-xs text-gray-700 dark:text-gray-200`}>This feed has no coffees right now.</p>;
  return (
    <div className={box}>
      <p className="text-xs font-medium text-gray-700 dark:text-gray-200 mb-1">Newest coffees in this feed ({items.length} of {total}):</p>
      <ul className="text-xs text-gray-700 dark:text-gray-200">
        {items.map((item, i) => <li key={i}>{previewLine(item)}</li>)}
      </ul>
    </div>
  );
}

export function RecommendAddCard({ suggestion, website, busy, onApprove, onDismiss }: SuggestionCardProps) {
  const { state, toggle } = useFeedPreview(suggestion.suggestedFeedUrl);
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-900/10">
      <p className="text-xs font-medium text-emerald-800 dark:text-emerald-300 mb-1">Recommend add: discovered working feed</p>
      <UrlLink label="New feed:" url={suggestion.suggestedFeedUrl} />
      <UrlLink label="Site:" url={suggestion.suggestedWebsite ?? website} />
      <FeedPreviewBox state={state} />
      <div className="flex gap-2 mt-2">
        <button onClick={onApprove} disabled={busy} className="px-3 py-1 rounded-md bg-emerald-600 text-white text-xs disabled:opacity-50">Approve &amp; replace</button>
        <button onClick={onDismiss} disabled={busy} className="px-3 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs">Dismiss</button>
        <button onClick={toggle} disabled={state.status === "loading"} className={NEUTRAL_BUTTON}>{PREVIEW_BUTTON_LABELS[state.status]}</button>
      </div>
    </div>
  );
}

export function RecommendDeletionCard({ suggestion, website, busy, onDismiss, onDelete }: SuggestionCardProps) {
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50/60 dark:bg-red-900/10">
      <p className="text-xs font-medium text-red-800 dark:text-red-300 mb-1">Recommend deletion: site appears dead</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">{describeSiteCheck(suggestion.siteCheck)}</p>
      <UrlLink label="Site:" url={website} />
      <div className="flex gap-2 mt-2">
        <button onClick={onDelete} disabled={busy} className="px-3 py-1 rounded-md bg-red-600 text-white text-xs disabled:opacity-50">Delete source</button>
        <button onClick={onDismiss} disabled={busy} className="px-3 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs">Dismiss</button>
      </div>
    </div>
  );
}

export function ManualReviewCard({ suggestion, website, busy, onDismiss }: SuggestionCardProps) {
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40">
      <p className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Manual review needed</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">{describeSiteCheck(suggestion.siteCheck)}</p>
      <UrlLink label="Site:" url={website} />
      <div className="flex gap-2 mt-2">
        <button onClick={onDismiss} disabled={busy} className="px-3 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs">Dismiss</button>
      </div>
    </div>
  );
}

export function LegacySuggestionCard({ suggestion, busy, onApprove, onDismiss }: SuggestionCardProps) {
  if (suggestion.suggestedFeedUrl && suggestion.preflightOk) {
    return (
      <div className="mx-4 mb-3 p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-900/10">
        <p className="text-xs font-medium text-amber-800 dark:text-amber-300 mb-1">Suggested replacement feed (preflight passed)</p>
        <p className="text-xs text-gray-700 dark:text-gray-200 break-all">→ {suggestion.suggestedFeedUrl}</p>
        {suggestion.suggestedWebsite && <p className="text-xs text-gray-500 break-all">website: {suggestion.suggestedWebsite}</p>}
        <div className="flex gap-2 mt-2">
          <button onClick={onApprove} disabled={busy} className="px-3 py-1 rounded-md bg-emerald-600 text-white text-xs disabled:opacity-50">Approve &amp; replace</button>
          <button onClick={onDismiss} disabled={busy} className="px-3 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs">Dismiss</button>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-4 mb-3 p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-900/10">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-600 dark:text-gray-400">No valid replacement found{suggestion.reason ? ` (${suggestion.reason})` : ""}.</p>
        <button onClick={onDismiss} disabled={busy} className="px-2 py-1 rounded-md bg-gray-200 dark:bg-gray-700 text-xs">Dismiss</button>
      </div>
    </div>
  );
}
