import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { LayoutNode } from "../panels/LayoutNode";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { LayoutItem } from "../types";
import { aspectRatio, pictureAddress } from "../panels/renderers/ImageRenderer";

/**
 * A picture from an address, with a title over it, that can be opened.
 *
 * The address is usually a service's or a row's, so what is pinned is which
 * addresses are drawn; and since a list of articles has some with pictures and
 * some without, what a picture that is not there looks like.
 */

let notified: unknown;

vi.mock("../panels/renderers/StatusIndicatorRenderer", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../panels/renderers/StatusIndicatorRenderer")
  >()),
  useNotificationValue: (_ctx: unknown, source: { path?: string } | undefined) =>
    source ? notified : undefined,
}));

const processed: unknown[] = [];

vi.mock("../boardServices", () => ({
  findService: () => null,
  processService: (_ctx: unknown, uuid: string, payload: unknown) => {
    processed.push({ uuid, payload });
  },
}));

const boardContext = { scopes: {}, services: {}, runtimes: [] } as unknown as BoardContextState;

function renderNode(item: Record<string, unknown>) {
  return render(
    <LayoutNode
      item={item as unknown as LayoutItem}
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

beforeEach(() => {
  notified = undefined;
  processed.length = 0;
});

describe("the image widget", () => {
  it("draws the address it is given", () => {
    renderNode({ type: "image", src: "https://pics.example/a.jpg", alt: "The yard" });
    const img = screen.getByAltText("The yard");
    expect(img.getAttribute("src")).toBe("https://pics.example/a.jpg");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("asks the source where `src` is empty, as a row without a picture leaves it", () => {
    // What the hook hands over has already been read at the source's path.
    notified = "https://pics.example/b.png";
    const { container } = renderNode({
      type: "image",
      src: "",
      source: { serviceUuid: "open-article", path: "rows.0.imageUrl" },
    });
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://pics.example/b.png",
    );
  });

  it("draws nothing for an address that is not a picture's", () => {
    for (const src of [
      "javascript:alert(1)",
      "hkp-mount://node/images/a.jpg",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "/relative.jpg",
    ]) {
      const { container, unmount } = renderNode({ type: "image", src });
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toBe("");
      unmount();
    }
  });

  it("keeps a title on a tinted ground where there is no picture", () => {
    const { container } = renderNode({
      type: "image",
      src: "",
      title: "Sports day",
      subtitle: "2026-12-20 · Ms Berg",
    });
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Sports day")).toBeTruthy();
    expect(screen.getByText("2026-12-20 · Ms Berg")).toBeTruthy();
  });

  it("is no picture once its address fails to load", async () => {
    const { container } = renderNode({
      type: "image",
      src: "https://pics.example/gone.jpg",
      title: "Still here",
    });
    fireEvent.error(container.querySelector("img")!);
    await waitFor(() => expect(container.querySelector("img")).toBeNull());
    expect(screen.getByText("Still here")).toBeTruthy();
  });

  it("opens with a click or a key when it has actions, and is otherwise not a control", () => {
    const opening = {
      type: "image",
      src: "https://pics.example/a.jpg",
      title: "Sports day",
      actions: [
        { type: "process", serviceUuid: "newsroom", payload: { articleId: "a1" } },
      ],
    };
    const first = renderNode(opening);
    const control = screen.getByRole("button", { name: "Sports day" });
    expect(control.getAttribute("tabindex")).toBe("0");
    fireEvent.click(control);
    fireEvent.keyDown(control, { key: "Enter" });
    return waitFor(() => {
      expect(processed).toEqual([
        { uuid: "newsroom", payload: { articleId: "a1" } },
        { uuid: "newsroom", payload: { articleId: "a1" } },
      ]);
    }).then(() => {
      first.unmount();
      renderNode({ ...opening, actions: undefined });
      expect(screen.queryByRole("button")).toBeNull();
    });
  });

  it("takes its address and title from a repeat's item", () => {
    notified = [
      { title: "One", imageUrl: "https://pics.example/1.jpg" },
      { title: "Two", imageUrl: "" },
    ];
    const { container } = renderNode({
      type: "repeat",
      source: { serviceUuid: "headlines", path: "rows" },
      template: { type: "image", src: "{{item.imageUrl}}", title: "{{item.title}}" },
    });
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(screen.getByText("One")).toBeTruthy();
    expect(screen.getByText("Two")).toBeTruthy();
  });
});

describe("pictureAddress", () => {
  it("is a web address or an inline raster picture", () => {
    expect(pictureAddress(" https://a.example/x.jpg ")).toBe("https://a.example/x.jpg");
    expect(pictureAddress("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
    expect(pictureAddress("data:image/jpeg;base64,AAAA")).toBeDefined();
    expect(pictureAddress("data:image/svg+xml;base64,AAAA")).toBeUndefined();
    expect(pictureAddress("data:text/html;base64,AAAA")).toBeUndefined();
    expect(pictureAddress(42)).toBeUndefined();
  });
});

describe("aspectRatio", () => {
  it("reads a number, w/h and w:h, and refuses the rest", () => {
    expect(aspectRatio(1.5)).toBe("1.5");
    expect(aspectRatio("16/9")).toBe("16 / 9");
    expect(aspectRatio("4:3")).toBe("4 / 3");
    expect(aspectRatio("2")).toBe("2");
    expect(aspectRatio("0/1")).toBeUndefined();
    expect(aspectRatio(-1)).toBeUndefined();
    expect(aspectRatio("16/9; background:red")).toBeUndefined();
    expect(aspectRatio(undefined)).toBeUndefined();
  });
});
