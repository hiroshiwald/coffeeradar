import { describe, it, expect } from "vitest";
import { toHttpUrl } from "../httpUrl";

describe("toHttpUrl", () => {
  it.each(["https://roaster.example/collections/all.atom", "http://roaster.example"])("keeps %s", (url) => {
    expect(toHttpUrl(url)).toBe(url);
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://roaster.example", "not a url", "", null, undefined])(
    "rejects %s",
    (url) => {
      expect(toHttpUrl(url)).toBeNull();
    },
  );
});
