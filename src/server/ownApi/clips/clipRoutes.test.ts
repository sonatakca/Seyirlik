import { describe, expect, it } from "vitest";
import type { RouteContext, RouteDefinition } from "../api/router";
import type { ClipRequest, ClipService } from "./clipService";
import { createClipRoutes } from "./clipRoutes";

const SESSION = "11111111-1111-4111-8111-111111111111";

function post(body: unknown, isAdministrator = false) {
  const received: ClipRequest[] = [];
  const service = {
    request: async (input: ClipRequest) => {
      received.push(input);
      throw new Error("stop");
    },
  } as unknown as ClipService;
  const route = createClipRoutes(service, {
    getPublic: async () => null,
  }).find(
    (entry) => entry.method === "POST" && entry.path === "/clips",
  ) as RouteDefinition;
  const context = {
    request: { headers: {} },
    response: { setHeader: () => undefined, end: () => undefined },
    requestId: "req",
    url: new URL("http://localhost/ownAPI/v1/clips"),
    params: {},
    method: "POST",
    requirePrincipal: () => ({ userId: "u", isAdministrator }),
    readJson: async () => body,
  } as unknown as RouteContext;
  return {
    received,
    result: Promise.resolve(route.handle(context)).catch(
      (error: unknown) =>
        error as { code?: string; statusCode?: number; message: string },
    ),
  };
}

describe("POST /clips", () => {
  it("accepts a downloaded subtitle, numbered past the embedded streams", async () => {
    const { received, result } = post({
      sessionId: SESSION,
      startMs: 0,
      endMs: 10_000,
      subtitleStreamIndex: 10_000,
    });
    await result;
    expect(received[0]?.subtitleStreamIndex).toBe(10_000);
  });

  it("passes the lifetime and who is asking on to the service", async () => {
    const { received, result } = post(
      { sessionId: SESSION, startMs: 0, endMs: 10_000, lifetime: "never" },
      true,
    );
    await result;
    expect(received[0]).toMatchObject({
      lifetime: "never",
      isAdministrator: true,
    });
  });

  it("refuses a lifetime it does not know", async () => {
    const { received, result } = post({
      sessionId: SESSION,
      startMs: 0,
      endMs: 10_000,
      lifetime: "1y",
    });
    expect(await result).toMatchObject({
      code: "VALIDATION_FAILED",
      statusCode: 422,
    });
    expect(received).toHaveLength(0);
  });
});
