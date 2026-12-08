"use client";

import { startTransition, useEffect } from "react";
import { useRouter } from "next/navigation";

// Shown when a page fails to render, for example while the database is down.
// The server logs the cause; in production the browser gets only a digest.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();

  useEffect(() => {
    console.error(error);
  }, [error]);

  // The failed render came from the server, so fetch it again before re-rendering.
  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-sm text-center">
        <h1 className="text-lg font-semibold mb-2">This page could not load.</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">Try again in a few minutes.</p>
        <button onClick={retry} className="px-4 py-2 rounded-lg bg-gray-900 text-white dark:bg-white dark:text-gray-900 text-sm">
          Try again
        </button>
      </div>
    </main>
  );
}
