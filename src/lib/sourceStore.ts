import { FeedFailure, FeedSource } from "./types";
import {
  getFeedFailures,
  getFeedResults,
  getFeedSources,
  ensureDbInit,
  hasTurso,
  removeFeedSource,
  toggleFeedSource,
  updateFeedSource,
  upsertFeedSource,
} from "./db";
import { createInMemoryStore, InMemoryStore } from "./sources";

// Private singleton — state is owned here, not exported from sources.ts.
let memStore: InMemoryStore | null = null;
function getMemStore(): InMemoryStore {
  if (!memStore) memStore = createInMemoryStore();
  return memStore;
}

// Exposed for tests so they can reset cached state between runs.
export function __resetSourceStoreForTests(): void {
  memStore = null;
}

export async function listMasterSources(): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    return getFeedSources(false);
  }
  return getMemStore().getSources();
}

export async function listEnabledMasterSources(): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    return getFeedSources(true);
  }
  return getMemStore().getSources().filter((s) => s.enabled !== false);
}

export async function addOrUpdateMasterSource(source: FeedSource): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    await upsertFeedSource(source);
    return getFeedSources(false);
  }

  const store = getMemStore();
  const existing = store.getSources().find((s) => s.url === source.url);
  if (existing) {
    return store.updateSource(source.url, {
      name: source.name,
      website: source.website,
      enabled: source.enabled,
    });
  }
  return store.addSource(source);
}

// Changes the listing at oldUrl in place; whether it is on does not change.
// The caller checks that oldUrl exists and that no other listing has the new URL.
export async function editMasterSource(oldUrl: string, source: FeedSource): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    await updateFeedSource(oldUrl, source);
    return getFeedSources(false);
  }
  return getMemStore().updateSource(oldUrl, { name: source.name, url: source.url, website: source.website });
}

export async function removeMasterSource(url: string): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    await removeFeedSource(url);
    return getFeedSources(false);
  }
  return getMemStore().removeSource(url);
}

export async function toggleMasterSource(url: string): Promise<FeedSource[]> {
  if (hasTurso()) {
    await ensureDbInit();
    await toggleFeedSource(url);
    return getFeedSources(false);
  }
  return getMemStore().toggleSource(url);
}

export async function getSourceHealth(): Promise<Record<string, string>> {
  if (hasTurso()) {
    await ensureDbInit();
    return getFeedResults();
  }
  return getMemStore().getHealth();
}

// Failure reasons and streaks are stored only in the database. The in-memory
// store used without Turso keeps the last status and nothing else.
export async function getSourceFailures(): Promise<Record<string, FeedFailure>> {
  if (!hasTurso()) return {};
  await ensureDbInit();
  return getFeedFailures();
}

export async function setSourceHealth(h: Record<string, string>): Promise<void> {
  if (hasTurso()) return;
  getMemStore().setHealth(h);
}
