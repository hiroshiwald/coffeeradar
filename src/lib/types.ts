export interface FeedSource {
  name: string;
  url: string;
  website: string;
  enabled?: boolean;
}

export interface CoffeeEntry {
  id: string;
  roaster: string;
  coffee: string;
  type: "Single Origin" | "Blend" | "Unknown";
  process: string;
  tastingNotes: string[];
  price: string;
  date: string;
  link: string;
  imageUrl: string;
  isMerch: boolean;
}

// Whether the store still sells a coffee, from its product page. "unknown"
// (blocked, timed out, unexpected answer) changes nothing.
export type Availability = "available" | "unavailable" | "unknown";

export interface AvailabilityResult {
  id: string;
  availability: Availability;
}

// Why a feed's last run failed and how many runs in a row it has failed.
export interface FeedFailure {
  reason: string;
  count: number;
}

// What the feed repair runner did with one failed feed. auto_replaced and
// auto_disabled change the source; "incomplete" means the time budget ran out
// before the feed was fully checked, so nothing was written for it.
export type RepairAction =
  | "recovered"
  | "auto_replaced"
  | "auto_disabled"
  | "recommend_add"
  | "site_dead"
  | "manual_review"
  | "incomplete";

export interface RepairOutcome {
  sourceUrl: string;
  name: string;
  action: RepairAction;
  newUrl?: string;
  // What the home-page check found; see describeSiteCheck.
  siteCheck?: string;
}

export interface SiteUser {
  username: string;
  passwordHash: string;
  salt: string;
  createdAt: string;
}

export interface ApiResponse {
  coffees: CoffeeEntry[];
  meta: {
    healthy: number;
    failed: number;
    total: number;
    lastRefresh: string;
    isFallback: boolean;
    backgroundRefresh?: boolean;
  };
}

export type FilterMode = "all" | "healthy" | "failed" | "unknown";

export interface SiteUserInfo {
  username: string;
  createdAt: string;
}

// The newest coffees in a suggested feed, for the owner to judge it before approving.
export interface FeedPreviewItem {
  coffee: string;
  // ISO date, or "" when the feed gives none.
  date: string;
  price: string;
}

export interface FeedPreview {
  // Coffees in the whole feed; items holds the newest few.
  total: number;
  items: FeedPreviewItem[];
}

export interface FeedSuggestion {
  sourceUrl: string;
  suggestedFeedUrl: string | null;
  suggestedWebsite: string | null;
  preflightOk: boolean;
  reason: string | null;
  // What the home-page check found; null on cards that store none.
  siteCheck: string | null;
  checkedAt: string;
}
