import { describe, expect, it } from "vitest";

import { withoutLiveState } from "../live";

describe("state without what is live in it", () => {
  it("leaves out what a service lists, nested services included", () => {
    const endpoint = {
      port: 8893,
      connectionStatus: { state: "connected", label: "Track 3" },
      __hkpLive: ["connectionStatus"],
      __hkpMount: "http://127.0.0.1:8893/",
      onRequest: [
        {
          instanceId: "instrument",
          state: {
            pluginId: "aumu dls  appl",
            transport: { bpm: 120 },
            live: { transport: { bpm: 93 } },
            __hkpLive: ["live"],
          },
        },
      ],
    };
    const before = structuredClone(endpoint);

    expect(withoutLiveState(endpoint)).toEqual({
      port: 8893,
      __hkpMount: "http://127.0.0.1:8893/",
      onRequest: [
        {
          instanceId: "instrument",
          state: { pluginId: "aumu dls  appl", transport: { bpm: 120 } },
        },
      ],
    });
    expect(endpoint).toEqual(before);
  });

  it("gives back the same state where nothing is live", () => {
    // A field called `live` is a service's own until it is listed.
    const state = {
      live: true,
      items: [1, null, { a: undefined }],
      bytes: new Uint8Array([1, 2]),
      at: new Date(0),
    };
    expect(withoutLiveState(state)).toBe(state);
    expect(withoutLiveState(undefined)).toBeUndefined();
    expect(withoutLiveState(null)).toBeNull();
  });
});
