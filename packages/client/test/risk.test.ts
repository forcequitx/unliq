import { describe, expect, it } from "vitest";

import { liquidationPriceAfterDeposit } from "../src";

describe("liquidationPriceAfterDeposit", () => {
  it("matches Hawkeye's before/after prices from the program test", () => {
    const maintenanceRate = 49.02 / (0.015 * 97_554);
    const after = liquidationPriceAfterDeposit(97_122, 0.015, maintenanceRate, 60);
    expect(Math.round(after)).toBe(92_983);
  });

  it("moves a short's liquidation price up", () => {
    expect(liquidationPriceAfterDeposit(100, -10, 0.05, 21)).toBeCloseTo(102, 6);
  });
});
