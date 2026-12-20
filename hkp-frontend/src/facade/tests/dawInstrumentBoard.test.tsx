import { act } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import board from "../../../../boards/daw-instrument-board.json";
import { GenericPanel } from "../panels/GenericPanel";
import type { FacadeDescriptor } from "../types";

/**
 * The board a DAW track plays: what its facade says while nobody is connected,
 * while a track is, and after it has gone.
 */

type Listener = (notification: unknown) => void;
const listeners: Record<string, Listener[]> = {};
const configured: unknown[] = [];

vi.mock("../boardServices", () => {
  const found: Record<string, unknown> = {};
  return {
    findService: (_ctx: unknown, uuid: string) =>
      (found[uuid] ??= {
        uuid,
        state:
          uuid === "endpoint"
            ? {
                status: "online",
                __hkpMount: "http://192.168.1.5:8893/",
                connectionStatus: { state: "free", label: "" },
              }
            : { pluginName: "DLSMusicDevice" },
        configure: async (config: unknown) => {
          configured.push({ uuid, config });
        },
        app: {
          registerNotificationTarget: (_svc: unknown, listener: Listener) => {
            (listeners[uuid] ??= []).push(listener);
          },
          unregisterNotificationTarget: () => {},
        },
      }),
    processService: () => {},
  };
});

const says = (uuid: string, notification: unknown) =>
  act(() => listeners[uuid].forEach((listener) => listener(notification)));

describe("the DAW Instrument board", () => {
  beforeEach(() => {
    configured.length = 0;
    const panel = (board.facade as unknown as FacadeDescriptor).panels[0];
    render(
      <GenericPanel
        panel={panel}
        boardContext={{ scopes: {}, services: {}, runtimes: [] } as any}
      />,
    );
  });

  it("gives the address to copy, and says who plays it and how", async () => {
    expect(await screen.findByText("http://192.168.1.5:8893/")).toBeTruthy();
    expect(screen.getByText("Copy")).toBeTruthy();
    expect(screen.getByText("DLSMusicDevice")).toBeTruthy();
    expect(screen.getByText("Nobody is connected")).toBeTruthy();
    expect(screen.getAllByText("the DAW decides").length).toBe(4);

    says("endpoint", {
      connectionStatus: { state: "connected", label: "Logic Pro – Bass" },
    });
    says("endpoint.instrument", {
      live: {
        sampleRate: 48000,
        channels: 2,
        offline: false,
        transport: { bpm: 93.5, numerator: 3, denominator: 8 },
      },
    });
    expect(screen.getByText("Logic Pro – Bass")).toBeTruthy();
    for (const value of ["48000", "2", "93.5", "3", "8"]) {
      expect(screen.getByText(value)).toBeTruthy();
    }

    says("endpoint", { connectionStatus: { state: "free", label: "" } });
    expect(screen.getByText("Nobody is connected")).toBeTruthy();
    expect(screen.queryByText("Logic Pro – Bass")).toBeNull();
  });

  it("closes the connection once that is confirmed", async () => {
    fireEvent.click(await screen.findByText("Close connection"));
    expect(configured).toEqual([]);
    fireEvent.click(await screen.findByText("Yes, do it"));
    await waitFor(() =>
      expect(configured).toEqual([
        { uuid: "endpoint", config: { closeConnection: true } },
      ]),
    );
  });

  it("keeps closing, and the instrument's window, for its owner", () => {
    const { panels } = board.facade;
    expect(panels.find((p) => p.id === "instrument-window")).toMatchObject({
      visibleTo: "owner",
    });
    expect(JSON.stringify(panels)).toMatch(
      /"label":"Close connection","visibleTo":"owner"/,
    );
  });
});
