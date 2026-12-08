import { useState } from "react";
import { FeedPreview } from "@/lib/types";
import { isFeedPreview } from "@/lib/apiResponse";

export type PreviewState =
  | { status: "hidden" }
  | { status: "loading" }
  | { status: "shown"; preview: FeedPreview }
  | { status: "failed"; message: string };

function errorText(data: unknown): string {
  if (typeof data === "object" && data !== null) {
    const error = (data as Record<string, unknown>).error;
    if (typeof error === "string") return error;
  }
  return "Preview failed.";
}

// Never rejects: any failure becomes a message on the card.
async function loadPreview(feedUrl: string): Promise<PreviewState> {
  try {
    const res = await fetch("/api/admin/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview_feed", url: feedUrl }),
    });
    const data: unknown = await res.json();
    if (!res.ok) return { status: "failed", message: errorText(data) };
    const preview = (data as Record<string, unknown> | null)?.preview;
    if (!isFeedPreview(preview)) throw new Error("preview_feed returned a malformed body");
    return { status: "shown", preview };
  } catch (err) {
    console.error("Feed preview failed:", err);
    return { status: "failed", message: "Preview failed: the server did not return a valid response." };
  }
}

/** Shows or hides the newest coffees in a suggested feed. */
export function useFeedPreview(feedUrl: string | null) {
  const [state, setState] = useState<PreviewState>({ status: "hidden" });

  async function toggle() {
    if (state.status === "loading") return;
    if (state.status !== "hidden") {
      setState({ status: "hidden" });
      return;
    }
    if (!feedUrl) return;
    setState({ status: "loading" });
    setState(await loadPreview(feedUrl));
  }

  return { state, toggle };
}
