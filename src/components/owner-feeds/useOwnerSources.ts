import { useCallback, useEffect, useMemo, useState } from "react";
import { FeedFailure, FeedSource, FeedSuggestion } from "@/lib/types";

export function useOwnerSources() {
  const [sources, setSources] = useState<FeedSource[]>([]);
  const [health, setHealth] = useState<Record<string, string>>({});
  const [failures, setFailures] = useState<Record<string, FeedFailure>>({});
  const [suggestions, setSuggestions] = useState<FeedSuggestion[]>([]);
  // True until the first load ends. A reload replaces the rows in place, so an
  // open Edit form and what the owner typed in it survive a Rescan or Run Cron.
  const [loading, setLoading] = useState(true);

  const fetchSources = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/sources");
      const data = await res.json();
      setSources(data.sources ?? []);
      if (data.health) setHealth(data.health);
      if (data.failures) setFailures(data.failures);
      if (data.suggestions) setSuggestions(data.suggestions);
    } catch (err) {
      console.error("Failed to fetch sources:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  const suggestionsByUrl = useMemo(() => {
    const map: Record<string, FeedSuggestion> = {};
    for (const s of suggestions) map[s.sourceUrl] = s;
    return map;
  }, [suggestions]);

  return {
    sources, health, failures, suggestions, loading, suggestionsByUrl,
    setSources, setSuggestions, fetchSources,
  };
}
