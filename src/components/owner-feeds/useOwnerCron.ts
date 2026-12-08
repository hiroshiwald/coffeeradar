import { useState } from "react";

interface UseOwnerCronParams {
  fetchSources: () => Promise<void>;
  setStatusMessage: (msg: string) => void;
}

export function useOwnerCron({ fetchSources, setStatusMessage }: UseOwnerCronParams) {
  const [cronRunning, setCronRunning] = useState(false);

  async function handleRunCron() {
    setCronRunning(true);
    setStatusMessage("Running cron job...");
    try {
      // /api/admin/refresh, not /api/cron: the browser cannot send CRON_SECRET.
      const res = await fetch("/api/admin/refresh", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setStatusMessage(
          `Cron done: ${data.inserted} coffees inserted, ${data.unavailable} of ${data.checked} checked not for sale, ${data.healthy}/${data.total} feeds healthy.`,
        );
        // Intentional detach: refresh sources in background so cron button re-enables immediately
        fetchSources().catch(err => console.error("Post-cron source refresh failed:", err));
      } else {
        setStatusMessage(data.error ?? "Cron failed.");
      }
    } catch (err) {
      console.error("Run cron failed:", err);
      setStatusMessage("Cron failed: the server did not return a valid response.");
    } finally {
      setCronRunning(false);
    }
  }

  return { cronRunning, handleRunCron };
}
