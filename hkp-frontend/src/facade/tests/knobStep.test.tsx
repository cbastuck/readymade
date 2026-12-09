import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { LayoutNode } from "../panels/LayoutNode";
import {
  applyValue,
  snapToStep,
  stepDecimals,
} from "../panels/renderers/KnobRenderer";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { LayoutItem } from "../types";

/**
 * A knob moves in steps: whole numbers unless it says otherwise, so a knob
 * over 0.2 … 3 can send 0.3 rather than only 0, 1, 2 or 3.
 */

vi.mock("../boardServices", () => ({
  findService: () => null,
  processService: () => {},
}));

const boardContext = { scopes: {}, services: {}, runtimes: [] } as unknown as BoardContextState;

function renderKnob(extra: Record<string, unknown>) {
  return render(
    <LayoutNode
      item={
        {
          type: "knob",
          min: 0.2,
          max: 3,
          defaultValue: 1,
          action: { serviceUuid: "svc", configure: { speed: "{{value}}" } },
          ...extra,
        } as unknown as LayoutItem
      }
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

describe("knob steps", () => {
  it("snaps to the step without float noise, within the range", () => {
    expect(snapToStep(0.3333, 0.1, 0.2, 3)).toBe(0.3);
    expect(snapToStep(0.7, 0.1, 0.2, 3)).toBe(0.7);
    expect(snapToStep(1.37, 0.05, 0, 3)).toBe(1.35);
    expect(snapToStep(0.04, 0.1, 0.2, 3)).toBe(0.2);
    expect(snapToStep(41.6, 1, 0, 100)).toBe(42);
    expect(snapToStep(37, 5, 0, 100)).toBe(35);
  });

  it("counts the decimals a step is written with", () => {
    expect(stepDecimals(1)).toBe(0);
    expect(stepDecimals(0.1)).toBe(1);
    expect(stepDecimals(0.05)).toBe(2);
    expect(stepDecimals(1e-7)).toBe(7);
  });

  it("fills {{value}} with the snapped value as it is", () => {
    expect(applyValue("{{value}}", 0.3)).toBe("0.3");
    expect(applyValue(["x", "{{value}}"], 2)).toEqual(["x", "2"]);
  });

  it("shows the value with the step's decimals, and whole numbers by default", () => {
    const { unmount } = renderKnob({ step: 0.1 });
    expect(screen.getByText("1.0")).toBeTruthy();
    unmount();
    renderKnob({});
    expect(screen.getByText("1")).toBeTruthy();
  });
});
