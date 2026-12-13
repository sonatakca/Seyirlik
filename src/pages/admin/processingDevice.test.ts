import { describe, expect, it } from "vitest";
import { machineActivity, processingDeviceLabel } from "./processingDevice";

describe("processingDeviceLabel", () => {
  it("names the machine and its encoder once a worker has planned the job", () => {
    expect(
      processingDeviceLabel({
        processedBy: "MSI laptop",
        hardwareAdapter: "nvenc",
        state: "running",
      }),
    ).toBe("MSI laptop · NVIDIA NVENC");
  });

  it("says nothing for a queued job, whose adapter is only the queue-time guess", () => {
    expect(
      processingDeviceLabel({
        processedBy: null,
        hardwareAdapter: "qsv",
        state: "queued",
      }),
    ).toBeNull();
  });

  it("falls back to the encoder for a job planned before machines were recorded", () => {
    expect(
      processingDeviceLabel({
        processedBy: null,
        hardwareAdapter: "nvenc",
        state: "running",
      }),
    ).toBe("NVIDIA NVENC");
  });
});

describe("machineActivity", () => {
  it("says freed before anything else, even for a machine that is off", () => {
    expect(
      machineActivity({ enabled: false, online: false, mediaSlotsFree: 1 }),
    ).toBe("freed");
  });

  it("tells off, encoding and waiting apart for a machine at work", () => {
    expect(
      machineActivity({ enabled: true, online: false, mediaSlotsFree: 1 }),
    ).toBe("offline");
    expect(
      machineActivity({ enabled: true, online: true, mediaSlotsFree: 0 }),
    ).toBe("busy");
    expect(
      machineActivity({ enabled: true, online: true, mediaSlotsFree: 1 }),
    ).toBe("idle");
    // A machine that does not encode reports no slots; it is not busy.
    expect(
      machineActivity({ enabled: true, online: true, mediaSlotsFree: null }),
    ).toBe("idle");
  });
});
