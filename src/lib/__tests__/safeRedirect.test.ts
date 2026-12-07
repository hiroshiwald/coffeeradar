import { describe, it, expect } from "vitest";
import { safeRedirectPath } from "../safeRedirect";

describe("safeRedirectPath", () => {
  it("keeps a same-origin path with query and hash", () => {
    expect(safeRedirectPath("/roasters?x=1#b")).toBe("/roasters?x=1#b");
  });

  it("falls back to / when the value is missing or empty", () => {
    expect(safeRedirectPath(null)).toBe("/");
    expect(safeRedirectPath("")).toBe("/");
  });

  it.each([
    "https://evil.com",
    "//evil.com",
    "/\\evil.com",
    "/\t/evil.com",
    "javascript:alert(1)",
    "evil.com",
  ])("rejects %j", (value) => {
    expect(safeRedirectPath(value)).toBe("/");
  });
});
