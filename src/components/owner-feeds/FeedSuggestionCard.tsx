import { FeedSource, FeedSuggestion } from "@/lib/types";
import {
  AutoDisabledCard,
  AutoReplacedCard,
  LegacySuggestionCard,
  ManualReviewCard,
  OwnerKeptCard,
  RecommendAddCard,
  RecommendDeletionCard,
} from "./SuggestionCards";

interface FeedSuggestionCardProps {
  suggestion: FeedSuggestion;
  source: FeedSource;
  busy: boolean;
  doAction: (action: string, payload: Record<string, string>) => Promise<boolean>;
  onDismiss: () => Promise<void>;
  fetchSources: () => Promise<void>;
}

export function FeedSuggestionCard({
  suggestion, source, busy, doAction, onDismiss, fetchSources,
}: FeedSuggestionCardProps) {
  async function handleApprove() {
    if (!suggestion.suggestedFeedUrl) return;
    await doAction("approve_suggestion", {
      oldUrl: source.url,
      newUrl: suggestion.suggestedFeedUrl,
      newWebsite: suggestion.suggestedWebsite ?? source.website,
      name: source.name,
    });
    await fetchSources();
  }

  async function handleDelete() {
    const confirmed = window.confirm(
      `The site at ${source.website} appears to be dead. Delete this source permanently?`,
    );
    if (!confirmed) return;
    // The response carries the updated suggestions, so no separate dismiss.
    await doAction("delete_dead_source", { url: source.url });
  }

  async function handleUndo() {
    if (!suggestion.suggestedFeedUrl) return;
    await doAction("undo_auto_replace", {
      currentUrl: source.url,
      originalUrl: suggestion.suggestedFeedUrl,
      name: source.name,
      website: suggestion.suggestedWebsite ?? source.website,
    });
    await fetchSources();
  }

  const props = {
    suggestion, website: source.website, busy, onDismiss, onApprove: handleApprove, onDelete: handleDelete, onUndo: handleUndo,
  };

  if (suggestion.reason === "auto_replaced") return <AutoReplacedCard {...props} />;
  if (suggestion.reason === "auto_disabled") return <AutoDisabledCard {...props} enabled={source.enabled !== false} />;
  if (suggestion.reason === "owner_kept") return <OwnerKeptCard {...props} />;

  if (suggestion.reason === "recommend_add" && suggestion.preflightOk && suggestion.suggestedFeedUrl) {
    // Keyed by the feed, so a preview of an earlier suggested feed is dropped when the card changes.
    return <RecommendAddCard key={suggestion.suggestedFeedUrl} {...props} />;
  }
  if (suggestion.reason === "site_dead") return <RecommendDeletionCard {...props} />;
  if (suggestion.reason === "manual_review") return <ManualReviewCard {...props} />;
  return <LegacySuggestionCard {...props} />;
}
