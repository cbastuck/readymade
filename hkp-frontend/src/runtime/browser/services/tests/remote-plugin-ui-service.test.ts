import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RemotePluginUIDescriptor, {
  mapPointerToPlugin,
  resolveBaseUrl,
} from "../RemotePluginUI";

function createService() {
  const app = {
    notify: vi.fn(),
    next: vi.fn(),
    sendAction: vi.fn(),
  };
  const svc = RemotePluginUIDescriptor.create(
    app as any,
    "test-board",
    {} as any,
    "remote-ui",
  );
  return { svc: svc as any, app };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:mock-frame"),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RemotePluginUI helpers", () => {
  it("resolves __hkpMount over unresolved hkp-mount:// url and trims slashes", () => {
    expect(resolveBaseUrl("hkp-mount://remote/endpoint", "")).toBe("");
    expect(
      resolveBaseUrl(
        "hkp-mount://remote/endpoint",
        "http://192.168.1.20:8892/",
      ),
    ).toBe("http://192.168.1.20:8892");
    expect(resolveBaseUrl("http://127.0.0.1:8892///", "")).toBe(
      "http://127.0.0.1:8892",
    );
    const coordinator = {
      resolveMountUrl: (ref: string | null | undefined) =>
        ref === "hkp-mount://remote/endpoint"
          ? "http://192.168.1.50:8892/"
          : null,
    };
    expect(
      resolveBaseUrl("hkp-mount://remote/endpoint", "", coordinator),
    ).toBe("http://192.168.1.50:8892");
  });

  it("maps scaled browser pointer coordinates into native plugin coordinates", () => {
    const rect = { left: 100, top: 50, width: 300, height: 200 };
    expect(mapPointerToPlugin(250, 150, rect, 600, 400)).toEqual({
      x: 300,
      y: 200,
    });
    expect(mapPointerToPlugin(50, 0, rect, 600, 400)).toEqual({ x: 0, y: 0 });
    expect(mapPointerToPlugin(500, 400, rect, 600, 400)).toEqual({
      x: 600,
      y: 400,
    });
  });
});

describe("RemotePluginUI service", () => {
  it("fetches /ui metadata and /ui/frame snapshots once mount URL resolves", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/ui")) {
        return new Response(
          JSON.stringify({
            hasEditor: true,
            open: true,
            width: 640,
            height: 420,
            pluginName: "DLSMusicDevice",
            parameters: [
              {
                address: "0",
                identifier: "gain",
                name: "Gain",
                value: 0.5,
                min: 0,
                max: 1,
                unit: "dB",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "x-ui-width": "640",
          "x-ui-height": "420",
        },
      });
    });

    const { svc, app } = createService();
    svc.configure({
      url: "hkp-mount://remote/endpoint",
      __hkpMount: "http://127.0.0.1:8892",
      active: false,
    });
    await svc.fetchInfoAndFrame();

    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8892/ui", {
      cache: "no-store",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8892/ui/frame?format=jpeg&quality=0.8",
      { cache: "no-store" },
    );

    const frameNotif = app.notify.mock.calls.find(
      (call: any[]) => call[1]?.frameUrl === "blob:mock-frame",
    );
    expect(frameNotif).toBeDefined();
    expect(frameNotif[1].width).toBe(640);
    expect(frameNotif[1].height).toBe(420);

    svc.destroy();
  });

  it("posts UI input events and parameter updates to the remote endpoint", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { svc } = createService();
    svc.configure({
      url: "http://127.0.0.1:8892",
      active: false,
    });

    await svc.sendInput({ type: "click", x: 120, y: 80 });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8892/ui/input", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "click", x: 120, y: 80 }),
    });

    await svc.setParameter("42", 0.75);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8892/ui/parameter",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: "42", value: 0.75 }),
      },
    );

    svc.destroy();
  });
});

describe("following the client of the endpoint", () => {
  const frames = () =>
    fetchMock.mock.calls.filter(([url]) => url.includes("/ui/frame")).length;

  function connected(active = true) {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      async () => new Response("{}", { status: 200 }),
    );
    let connectionStatus: Record<string, unknown> = { state: "free" };
    const { svc, app } = createService();
    (app as any).coordinator = {
      resolveMountUrl: () => "http://127.0.0.1:8893",
      getServiceState: (runtimeId: string, serviceUuid: string) =>
        runtimeId === "host" && serviceUuid === "endpoint"
          ? { connectionStatus }
          : undefined,
    };
    svc.configure({ url: "hkp-mount://host/endpoint", active });
    return {
      svc,
      app,
      /** Frames fetched in the second after the endpoint reports this. */
      after: async (status: Record<string, unknown>) => {
        connectionStatus = status;
        await vi.advanceTimersByTimeAsync(300);
        const before = frames();
        await vi.advanceTimersByTimeAsync(1000);
        return frames() - before;
      },
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("captures only while the client shows the plugin's UI", async () => {
    const { svc, app, after } = connected();
    expect(await after({ state: "free" })).toBeGreaterThan(0);
    expect(await after({ state: "connected", showsUi: false })).toBe(0);
    expect(app.notify).toHaveBeenLastCalledWith(svc, { active: false });
    expect(await after({ state: "connected", showsUi: true })).toBeGreaterThan(0);
    expect(await after({ state: "connected", showsUi: false })).toBe(0);
    // Leaving is no reason to start again.
    expect(await after({ state: "free" })).toBe(0);
    svc.destroy();
  });

  it("leaves the board's own setting, which is what is saved", async () => {
    const { svc, after } = connected();
    await after({ state: "connected", showsUi: false });
    expect((await svc.getConfiguration()).active).toBe(true);
    svc.destroy();

    const paused = connected(false);
    expect(
      await paused.after({ state: "connected", showsUi: true }),
    ).toBeGreaterThan(0);
    expect((await paused.svc.getConfiguration()).active).toBe(false);
    paused.svc.destroy();
  });

  it("lets the button decide until the client changes its mind", async () => {
    const { svc, after } = connected();
    const hidden = { state: "connected", showsUi: false };
    await after(hidden);
    svc.configure({ active: true });
    expect(await after(hidden)).toBeGreaterThan(0);
    await after({ state: "connected", showsUi: true });
    expect(await after(hidden)).toBe(0);
    svc.destroy();
  });

  it("goes by the button alone with a client that does not say", async () => {
    const { svc, after } = connected();
    expect(await after({ state: "connected" })).toBeGreaterThan(0);
    svc.configure({ active: false });
    expect(await after({ state: "connected" })).toBe(0);
    svc.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
