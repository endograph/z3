import { describe, expect, it } from "vite-plus/test";

import { isQuietUpdateStatus } from "./foxnetQuietUpdate";

describe("foxnet quiet update", () => {
  it("quiets a waiting update", () => {
    expect(isQuietUpdateStatus("available", false)).toBe(true);
    expect(isQuietUpdateStatus("downloaded", false)).toBe(true);
    expect(isQuietUpdateStatus("everything", false)).toBe(true);
  });

  it("quiets a background download but not one the user started", () => {
    expect(isQuietUpdateStatus("downloading", false)).toBe(true);
    expect(isQuietUpdateStatus("downloading", true)).toBe(false);
  });

  it("leaves idle and checking alone", () => {
    expect(isQuietUpdateStatus("idle", false)).toBe(false);
    expect(isQuietUpdateStatus("checking", true)).toBe(false);
  });
});
