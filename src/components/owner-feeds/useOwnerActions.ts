import { Dispatch, SetStateAction, useState } from "react";
import { FeedSource, FeedSuggestion } from "@/lib/types";

interface UseOwnerActionsParams {
  setSources: (s: FeedSource[]) => void;
  setSuggestions: Dispatch<SetStateAction<FeedSuggestion[]>>;
}

export function useOwnerActions({ setSources, setSuggestions }: UseOwnerActionsParams) {
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Never rejects: errors become a status message, so callers can await it in
  // click handlers. Resolves true when the server accepted the action.
  async function doAction(action: string, payload: Record<string, string>): Promise<boolean> {
    setBusy(true);
    setStatusMessage("");
    try {
      const res = await fetch("/api/admin/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = await res.json();
      if (data.sources) setSources(data.sources);
      if (data.suggestions) setSuggestions(data.suggestions);
      if (!res.ok) setStatusMessage(data.error ?? "Action failed.");
      else if (data.discovery?.message) setStatusMessage(data.discovery.message);
      else setStatusMessage("Saved.");
      return res.ok;
    } catch (err) {
      console.error(`Owner action ${action} failed:`, err);
      setStatusMessage("Action failed: the server did not return a valid response.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Deletes the card on the server, so it stays gone after a reload.
  async function dismissSuggestion(oldUrl: string) {
    await doAction("dismiss_suggestion", { oldUrl });
  }

  return { busy, statusMessage, setStatusMessage, doAction, dismissSuggestion };
}
