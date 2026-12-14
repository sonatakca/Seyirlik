// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createImportSpaceCheck } from "./importSpace";

const GB = 1024 ** 3;

describe("the import space check", () => {
  const check = (free: number | null) =>
    createImportSpaceCheck({
      volumePath: "C:\\",
      reserveBytes: 30 * GB,
      freeBytes: async () => free,
    });

  it("lets a copy through that leaves the reserve", async () => {
    expect(await check(52 * GB)(20 * GB)).toBeNull();
  });

  it("holds a copy that would go below the reserve, and says why", async () => {
    const reason = await check(52 * GB)(29.7 * GB);
    expect(reason).toContain("29.7 GB");
    expect(reason).toContain("52.0 GB");
    expect(reason).toContain("30.0 GB");
  });

  it("does not hold a copy when the volume cannot be measured", async () => {
    expect(await check(null)(500 * GB)).toBeNull();
  });
});
