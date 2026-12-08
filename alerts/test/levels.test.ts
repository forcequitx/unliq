import { describe, expect, it } from "vitest";

import { nextLevel } from "../src/levels";

describe("nextLevel", () => {
  it("rises with the score and alerts each level once", () => {
    expect(nextLevel(0, 500n)).toBe(0);
    expect(nextLevel(0, 720n)).toBe(1);
    expect(nextLevel(1, 900n)).toBe(2);
    expect(nextLevel(0, 960n)).toBe(3);
    expect(nextLevel(2, null)).toBe(3);
  });

  it("keeps a level until the score is 50 below its threshold", () => {
    expect(nextLevel(2, 820n)).toBe(2);
    expect(nextLevel(2, 799n)).toBe(1);
    expect(nextLevel(3, 600n)).toBe(0);
    expect(nextLevel(1, 650n)).toBe(1);
  });
});
