export const FEED_CONCURRENCY = 25;
export const FEED_TIMEOUT_MS = 5000;

// Coffees released within this many days are captured from feeds and shown on
// the site. Stored coffees are kept after they leave the window.
export const RELEASE_WINDOW_DAYS = 30;

// Product-page checks after each refresh: how many stores are checked at once
// (one request at a time per store), and how long after the refresh starts the
// last check may begin.
export const AVAILABILITY_CONCURRENCY = 10;
export const AVAILABILITY_BUDGET_MS = 40_000;
