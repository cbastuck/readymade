import { describe, expect, it } from "vitest";

import { createBoardCoordinator } from "../coordinator";
import { LiveReports } from "../liveReports";

const stored = {
  __hkpMount: "http://127.0.0.1:8893",
  __hkpLive: ["connectionStatus"],
  connectionStatus: { state: "free" },
};

function boardWith(state: unknown) {
  const live = new LiveReports();
  const coordinator = createBoardCoordinator(
    () => ({ services: { host: [{ uuid: "endpoint", state }] } }),
    live,
  );
  return { live, read: () => coordinator.getServiceState("host", "endpoint") };
}

describe("live reports", () => {
  it("answers with the live fields as last reported, and the rest as stored", () => {
    const { live, read } = boardWith(stored);
    expect(read()).toBe(stored);

    live.take("host", "endpoint", { connectionStatus: { state: "connected" } });
    // An address that is released stays the one to come back to.
    live.take("host", "endpoint", { __hkpMount: "", listeners: 2 });
    expect(read()).toEqual({
      ...stored,
      connectionStatus: { state: "connected" },
    });
  });

  it("learns from a full report which fields are live", () => {
    const { live, read } = boardWith({});
    live.take("host", "endpoint", stored);
    expect(read()).toEqual({ connectionStatus: { state: "free" } });
  });

  it("ignores call brackets and whatever is no state", () => {
    const { live, read } = boardWith(stored);
    live.take("host", "endpoint", { __internal: {}, connectionStatus: 1 });
    live.take("host", "endpoint", "text");
    live.take("host", "endpoint", null);
    expect(read()).toBe(stored);
  });

  it("forgets one runtime and not another whose id begins the same", () => {
    const { live, read } = boardWith(stored);
    live.take("host", "endpoint", { connectionStatus: 1 });
    live.forget("hos");
    expect(read()).not.toBe(stored);
    live.forget("host");
    expect(read()).toBe(stored);
  });
});
