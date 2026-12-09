import { NextRequest, NextResponse } from "next/server";
import {
  hasTurso,
  listFeedSuggestions,
  deleteFeedSuggestion,
  upsertFeedSuggestion,
} from "@/lib/db";
import {
  addOrUpdateMasterSource,
  editMasterSource,
  getSourceFailures,
  getSourceHealth,
  listMasterSources,
  removeMasterSource,
  toggleMasterSource,
} from "@/lib/sourceStore";
import { discoverFeedFromStoreUrl } from "@/lib/feedDiscovery";
import { REPAIR_BUDGET_MS, runRepair, undoAutoReplace } from "@/lib/feedRepair";
import { previewFeed } from "@/lib/feedPreview";
import { logger } from "@/lib/logger";

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isValidUrl(v: unknown): v is string {
  if (!isNonEmptyString(v)) return false;
  try { new URL(v); return true; } catch { return false; }
}

export const dynamic = "force-dynamic";
// rescan_failed runs for up to REPAIR_BUDGET_MS plus one in-flight check.
export const maxDuration = 60;

export async function GET() {
  const health = await getSourceHealth();
  const failures = await getSourceFailures();
  const sources = await listMasterSources();
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ sources, health, failures, suggestions });
}

async function handleAddFromStore(body: Record<string, unknown>) {
  const { name, storeUrl } = body;
  if (!isNonEmptyString(name) || !isValidUrl(storeUrl)) {
    return NextResponse.json({ error: "name must be a non-empty string and storeUrl must be a valid URL" }, { status: 400 });
  }

  const discovery = await discoverFeedFromStoreUrl(storeUrl);
  if (!discovery.ok || !discovery.feedUrl) {
    return NextResponse.json({ error: discovery.message, discovery }, { status: 422 });
  }

  const sources = await addOrUpdateMasterSource({
    name,
    url: discovery.feedUrl,
    website: discovery.website,
    enabled: true,
  });
  return NextResponse.json({ sources, discovery });
}

// Owner's "Rescan failed feeds": suggestions only, never automatic changes.
// With Turso the run stops starting feeds after REPAIR_BUDGET_MS, to stay
// inside the 60-second limit, and each click continues with the least recently
// checked feeds. Without Turso nothing records which feeds were checked, so a
// bounded run would repeat the same first feeds; it checks them all instead.
async function handleRescanFailed() {
  const deadline = hasTurso() ? Date.now() + REPAIR_BUDGET_MS : Infinity;
  try {
    // The page reloads sources and suggestions after every Rescan, so the reply holds only the run.
    const run = await runRepair({ autoApply: false, minFailures: 1, now: Date.now, deadline });
    return NextResponse.json(run);
  } catch (err) {
    logger.error("[admin/sources] rescan failed", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: `Rescan failed: ${message}` }, { status: 500 });
  }
}

async function handleUndoAutoReplace(body: Record<string, unknown>) {
  const { currentUrl, originalUrl, name, website } = body;
  if (!isValidUrl(currentUrl) || !isValidUrl(originalUrl) || !isNonEmptyString(name) || !isValidUrl(website)) {
    return NextResponse.json({ error: "currentUrl, originalUrl and website must be valid URLs, name must be a non-empty string" }, { status: 400 });
  }
  // Equal URLs would restore the feed and then remove it.
  if (currentUrl === originalUrl) {
    return NextResponse.json({ error: "currentUrl and originalUrl must differ" }, { status: 400 });
  }
  await undoAutoReplace({ currentUrl, originalUrl, name, website });
  const sources = await listMasterSources();
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ sources, suggestions });
}

async function handleDeleteDeadSource(body: Record<string, unknown>) {
  const { url } = body;
  if (!isValidUrl(url)) return NextResponse.json({ error: "url must be a valid URL" }, { status: 400 });
  await removeMasterSource(url);
  if (hasTurso()) await deleteFeedSuggestion(url);
  const sources = await listMasterSources();
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ sources, suggestions });
}

async function handleApproveSuggestion(body: Record<string, unknown>) {
  const { oldUrl, newUrl, newWebsite, name } = body;
  if (!isValidUrl(oldUrl) || !isValidUrl(newUrl) || !isNonEmptyString(name)) {
    return NextResponse.json({ error: "oldUrl and newUrl must be valid URLs, name must be a non-empty string" }, { status: 400 });
  }
  if (newWebsite !== undefined && !isValidUrl(newWebsite)) {
    return NextResponse.json({ error: "newWebsite must be a valid URL if provided" }, { status: 400 });
  }
  await addOrUpdateMasterSource({
    name,
    url: newUrl,
    website: (newWebsite as string) || newUrl,
    enabled: true,
  });
  if (oldUrl !== newUrl) {
    await removeMasterSource(oldUrl as string);
  }
  if (hasTurso()) {
    await deleteFeedSuggestion(oldUrl as string);
  }
  const sources = await listMasterSources();
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ sources, suggestions });
}

async function handleDismissSuggestion(body: Record<string, unknown>) {
  const { oldUrl } = body;
  if (!isValidUrl(oldUrl)) return NextResponse.json({ error: "oldUrl must be a valid URL" }, { status: 400 });
  if (hasTurso()) await deleteFeedSuggestion(oldUrl);
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ suggestions });
}

// Only a feed that a recommend_add card offers can be previewed, so this
// endpoint never fetches an address it was simply given.
async function handlePreviewFeed(body: Record<string, unknown>) {
  const { url } = body;
  if (!isValidUrl(url)) return NextResponse.json({ error: "url must be a valid URL" }, { status: 400 });
  const cards = hasTurso() ? await listFeedSuggestions() : [];
  const offered = cards.some((c) => c.reason === "recommend_add" && c.suggestedFeedUrl === url);
  if (!offered) return NextResponse.json({ error: "This feed is not a current suggestion. Reload the page." }, { status: 404 });
  const result = await previewFeed(url);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });
  return NextResponse.json({ preview: result.preview });
}

async function handleAdd(body: Record<string, unknown>) {
  const { name, url, website } = body;
  if (!isNonEmptyString(name) || !isValidUrl(url)) {
    return NextResponse.json({ error: "name must be a non-empty string and url must be a valid URL" }, { status: 400 });
  }
  if (website !== undefined && !isValidUrl(website)) {
    return NextResponse.json({ error: "website must be a valid URL if provided" }, { status: 400 });
  }
  const sources = await addOrUpdateMasterSource({ name, url, website: (website as string) || url, enabled: true });
  return NextResponse.json({ sources });
}

// Before a listing moves to newUrl. A card at newUrl was left by a removed
// listing and does not apply. Moving an automatically replaced feed back to
// its original feed is an Undo, so it gets Undo's hands-off card first, as
// undoAutoReplace writes it; otherwise the next repair run replaces it again.
async function prepareCardsForMove(oldUrl: string, newUrl: string): Promise<void> {
  const cards = await listFeedSuggestions();
  const undoes = cards.some((c) => c.sourceUrl === oldUrl && c.reason === "auto_replaced" && c.suggestedFeedUrl === newUrl);
  if (undoes) await upsertFeedSuggestion({ sourceUrl: newUrl, preflightOk: false, reason: "owner_kept" });
  else await deleteFeedSuggestion(newUrl);
}

const LISTING_GONE = "This listing no longer exists. Reload the page.";

// Changes a listing's feed URL, name and website in place, so the owner does
// not have to remove it and add it again. A card about the old feed no longer
// applies, so it is deleted. An empty website means the feed URL, as in Add.
async function handleEdit(body: Record<string, unknown>) {
  const { oldUrl, newUrl, name, website } = body;
  if (!isValidUrl(oldUrl) || !isValidUrl(newUrl) || !isNonEmptyString(name)) {
    return NextResponse.json({ error: "oldUrl and newUrl must be valid URLs, name must be a non-empty string" }, { status: 400 });
  }
  if (website !== undefined && website !== "" && !isValidUrl(website)) {
    return NextResponse.json({ error: "website must be a valid URL if provided" }, { status: 400 });
  }
  const current = await listMasterSources();
  if (!current.some((s) => s.url === oldUrl)) return NextResponse.json({ error: LISTING_GONE }, { status: 404 });
  const urlChanged = newUrl !== oldUrl;
  if (urlChanged && current.some((s) => s.url === newUrl)) {
    return NextResponse.json({ error: "Another listing already uses this feed URL." }, { status: 409 });
  }
  if (urlChanged && hasTurso()) await prepareCardsForMove(oldUrl, newUrl);
  const sources = await editMasterSource(oldUrl, { name, url: newUrl, website: (website as string) || newUrl });
  // A repair run can remove the listing between the check above and the write.
  if (!sources.some((s) => s.url === newUrl)) return NextResponse.json({ error: LISTING_GONE }, { status: 404 });
  if (urlChanged && hasTurso()) await deleteFeedSuggestion(oldUrl);
  const suggestions = hasTurso() ? await listFeedSuggestions() : [];
  return NextResponse.json({ sources, suggestions });
}

async function handleRemove(body: Record<string, unknown>) {
  if (!isValidUrl(body.url)) {
    return NextResponse.json({ error: "url must be a valid URL" }, { status: 400 });
  }
  const sources = await removeMasterSource(body.url);
  // A card left behind would show on, and steer repair for, a later listing at this URL.
  if (hasTurso()) await deleteFeedSuggestion(body.url);
  return NextResponse.json({ sources });
}

async function handleToggle(body: Record<string, unknown>) {
  if (!isValidUrl(body.url)) {
    return NextResponse.json({ error: "url must be a valid URL" }, { status: 400 });
  }
  const sources = await toggleMasterSource(body.url);
  return NextResponse.json({ sources });
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid or missing JSON body" }, { status: 400 });
  }
  const { action } = body;

  if (!isNonEmptyString(action)) {
    return NextResponse.json({ error: "action must be a non-empty string" }, { status: 400 });
  }

  switch (action) {
    case "add_from_store":     return handleAddFromStore(body);
    case "rescan_failed":      return handleRescanFailed();
    case "delete_dead_source": return handleDeleteDeadSource(body);
    case "approve_suggestion": return handleApproveSuggestion(body);
    case "dismiss_suggestion": return handleDismissSuggestion(body);
    case "undo_auto_replace":  return handleUndoAutoReplace(body);
    case "preview_feed":       return handlePreviewFeed(body);
    case "add":                return handleAdd(body);
    case "edit":               return handleEdit(body);
    case "remove":             return handleRemove(body);
    case "toggle":             return handleToggle(body);
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
