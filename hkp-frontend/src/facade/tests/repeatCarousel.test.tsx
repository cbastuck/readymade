import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { LayoutNode } from "../panels/LayoutNode";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { LayoutItem } from "../types";

/**
 * A repeat shown as a carousel: one item at a time, moved by the person.
 *
 * The carousel library measures a layout jsdom does not have, so it is stood
 * in for by one that remembers which slide was asked for. What is pinned is
 * the widget's side: a slide per item, built from the template like any
 * repeat's; a dot per item; arrows and keys that move; nothing to move between
 * with one item; nothing at all with none.
 */

let notified: unknown;

vi.mock("../panels/renderers/StatusIndicatorRenderer", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../panels/renderers/StatusIndicatorRenderer")
  >()),
  useNotificationValue: (_ctx: unknown, source: { path?: string } | undefined) =>
    source ? notified : undefined,
}));

const embla = vi.hoisted(() => {
  const listeners = new Map<string, Set<(api: unknown) => void>>();
  const state = { selected: 0, count: 0, loop: false };
  const api = {
    selectedScrollSnap: () => state.selected,
    canScrollPrev: () => state.loop || state.selected > 0,
    canScrollNext: () => state.loop || state.selected < state.count - 1,
    scrollTo: (i: number) => {
      state.selected = (i + state.count) % state.count;
      listeners.get("select")?.forEach((fn) => fn(api));
    },
    scrollPrev: () => api.scrollTo(state.selected - 1),
    scrollNext: () => api.scrollTo(state.selected + 1),
    on: (event: string, fn: (api: unknown) => void) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event)!.add(fn);
    },
    off: (event: string, fn: (api: unknown) => void) => {
      listeners.get(event)?.delete(fn);
    },
  };
  return { api, state, listeners };
});

vi.mock("embla-carousel-react", () => ({
  default: (opts: { loop?: boolean }) => {
    embla.state.loop = !!opts?.loop;
    return [() => {}, embla.api];
  },
}));

const boardContext = { scopes: {}, services: {}, runtimes: [] } as unknown as BoardContextState;

function renderCarousel(items: unknown[], extra: Record<string, unknown> = {}) {
  notified = items;
  embla.state.count = items.length;
  return render(
    <LayoutNode
      item={
        {
          type: "repeat",
          display: "carousel",
          source: { serviceUuid: "headlines", path: "rows" },
          template: { type: "text", placeholder: "{{item.title}}" },
          ...extra,
        } as unknown as LayoutItem
      }
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

const three = [{ title: "First" }, { title: "Second" }, { title: "Third" }];

function currentDot() {
  return screen
    .getAllByRole("button", { name: /^Show / })
    .findIndex((dot) => dot.getAttribute("aria-current") === "true");
}

beforeEach(() => {
  embla.state.selected = 0;
  embla.listeners.clear();
});

describe("a repeat as a carousel", () => {
  it("makes a slide of every item, and a dot for each", () => {
    renderCarousel(three);
    expect(screen.getAllByRole("group").map((slide) => slide.textContent)).toEqual([
      "First",
      "Second",
      "Third",
    ]);
    expect(screen.getAllByRole("button", { name: /^Show / })).toHaveLength(3);
    expect(currentDot()).toBe(0);
  });

  it("moves with the arrows, the dots and the arrow keys", () => {
    renderCarousel(three);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(currentDot()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 of 3" }));
    expect(currentDot()).toBe(2);
    expect(
      (screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole("region"), { key: "ArrowLeft" });
    expect(currentDot()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(currentDot()).toBe(0);
    expect(
      (screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("goes round from the last to the first when it loops", () => {
    renderCarousel(three, { loop: true });
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(currentDot()).toBe(2);
  });

  it("is focusable, so the keys reach it", () => {
    renderCarousel(three);
    expect(screen.getByRole("region").getAttribute("tabindex")).toBe("0");
  });

  it("offers nothing to move between with one item", () => {
    renderCarousel([{ title: "Only" }]);
    expect(screen.getByText("Only")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("region").getAttribute("tabindex")).toBeNull();
  });

  it("is nothing at all with no items", () => {
    const { container } = renderCarousel([]);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("region")).toBeNull();
  });
});
