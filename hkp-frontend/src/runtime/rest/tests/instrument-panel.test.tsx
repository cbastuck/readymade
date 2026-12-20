import { act } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import InstrumentUI from "../ui/InstrumentUI";
import NotificationTargets from "../../NotificationsTargets";
import { ServiceInstance, ServiceUIProps } from "hkp-frontend/src/types";

/** What the board sets and what a DAW plays with are two things in the panel. */
describe("the instrument's panel", () => {
  it("shows what it is played at beside what it is set to, and edits only that", async () => {
    const notifications = new NotificationTargets();
    const configure = vi.fn().mockResolvedValue(undefined);
    const state = {
      availablePlugins: [],
      sampleRate: 44100,
      blockSize: 512,
      channels: 1,
      transport: { bpm: 120, beat: 0, playing: false, numerator: 4, denominator: 4 },
    };
    const service = {
      uuid: "inst",
      serviceId: "instrument",
      serviceName: "Instrument",
      board: "b",
      state,
      configure,
      getConfiguration: async () => state,
      process: async () => {},
      destroy: async () => {},
      app: {
        registerNotificationTarget: (svc: ServiceInstance, cb: any) =>
          notifications.register(svc, cb),
        unregisterNotificationTarget: (svc: ServiceInstance, cb: any) =>
          notifications.unregister(svc, cb),
      },
    } as unknown as ServiceInstance;
    render(<InstrumentUI {...({ service } as unknown as ServiceUIProps)} />);

    expect(await screen.findByDisplayValue("120")).toBeTruthy();
    expect(screen.queryByText(/Played at/)).toBeNull();

    act(() => {
      notifications.notify(service, {
        live: {
          sampleRate: 48000,
          channels: 2,
          offline: true,
          transport: { bpm: 93.456, beat: 12, playing: true, numerator: 3, denominator: 8 },
        },
      });
    });
    expect(
      screen.getByText("Played at 48000 Hz · stereo · 93.46 BPM · 3/8 · offline"),
    ).toBeTruthy();
    expect(screen.getByDisplayValue("120")).toBeTruthy();

    fireEvent.click(screen.getByRole("switch"));
    expect(configure).toHaveBeenCalledWith({ transport: { playing: true } });
  });
});
