import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { LayoutNode } from "../panels/LayoutNode";
import { applyColor } from "../panels/renderers/ColorPickerRenderer";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { LayoutItem } from "../types";

/**
 * The color-picker widget: a swatch that configures a service with the colour
 * picked, the way a knob configures one with its number.
 */

const reported: { value?: unknown } = {};
const service = { uuid: "paint", configure: vi.fn() };

vi.mock("../panels/renderers/StatusIndicatorRenderer", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../panels/renderers/StatusIndicatorRenderer")
  >()),
  useNotificationValue: () => reported.value,
}));

vi.mock("../boardServices", () => ({
  findService: () => service,
  processService: () => {},
}));

const boardContext = { scopes: {}, services: {}, runtimes: [] } as unknown as BoardContextState;

function renderPicker() {
  return render(
    <LayoutNode
      item={
        {
          type: "color-picker",
          label: "Background",
          defaultValue: "#07090f",
          source: { serviceUuid: "paint", path: "background" },
          palette: ["#123456", "#abcdef"],
          action: { serviceUuid: "paint", configure: { background: "{{value}}" } },
        } as unknown as LayoutItem
      }
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

describe("the color-picker widget", () => {
  beforeEach(() => {
    reported.value = undefined;
    service.configure.mockClear();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
  });

  it("shows its default until the service says which colour is in force", () => {
    const { rerender, unmount } = renderPicker();
    expect(screen.getByText("#07090f")).toBeTruthy();
    unmount();
    reported.value = "#ffffff";
    renderPicker();
    expect(screen.getByText("#ffffff")).toBeTruthy();
    void rerender;
  });

  it("configures the service with the colour picked from the palette", () => {
    renderPicker();
    fireEvent.click(screen.getByRole("button", { name: "Background colour" }));
    const swatch = Array.from(document.querySelectorAll("button")).find(
      (b) => b.style.background === "rgb(18, 52, 86)",
    )!;
    fireEvent.click(swatch);
    expect(service.configure).toHaveBeenCalledWith({ background: "#123456" });
    expect(screen.getAllByText("#123456").length).toBeGreaterThan(0);
  });

  it("fills {{value}} wherever it occurs in the payload", () => {
    expect(
      applyColor({ theme: { ink: "{{value}}" }, list: ["{{value}}", 3], keep: true }, "#fff"),
    ).toEqual({ theme: { ink: "#fff" }, list: ["#fff", 3], keep: true });
  });
});
