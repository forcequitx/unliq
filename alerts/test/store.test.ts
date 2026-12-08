import { describe, expect, it } from "vitest";

import { weekNumber } from "../src/store";

describe("weekNumber", () => {
  it("starts a new week every Monday at 00:00 UTC", () => {
    const monday = Date.UTC(2026, 10, 30) / 1000;
    expect(weekNumber(monday)).toBe(weekNumber(monday - 1) + 1);
    expect(weekNumber(monday + 7 * 86_400 - 1)).toBe(weekNumber(monday));
  });
});
