import { useState } from "react";
import { describeRepairRun } from "@/lib/feedFilters";

interface UseOwnerRescanParams {
  fetchSources: () => Promise<void>;
  setStatusMessage: (msg: string) => void;
}

export function useOwnerRescan({ fetchSources, setStatusMessage }: UseOwnerRescanParams) {
  const [rescanning, setRescanning] = useState(false);

  async function handleRescanFailed() {
    setRescanning(true);
    setStatusMessage("Checking failed feeds (up to about 40 seconds)...");
    try {
      const res = await fetch("/api/admin/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rescan_failed" }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatusMessage(describeRepairRun(data));
      } else {
        setStatusMessage(data.error ?? "Rescan failed.");
      }
    } catch (err) {
      console.error("Rescan failed:", err);
      setStatusMessage("Rescan failed: the server did not return a valid response.");
    } finally {
      // A failed run can still have saved results, so reload the list every time.
      // fetchSources catches and logs its own errors.
      await fetchSources();
      setRescanning(false);
    }
  }

  return { rescanning, handleRescanFailed };
}
