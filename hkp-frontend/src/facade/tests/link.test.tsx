import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { FacadeDescriptor, FacadePanel } from "../types";

/**
 * A link to one panel of a facade, and the state it needs.
 *
 * Pinned here: an address names a panel and the keys a facade declares
 * linkable, and nothing else; the state is set before `init` sends it; the
 * page opens as where the reader arrived, not as a step from the list; and
 * the address follows what is opened afterwards, leaving the host's own part
 * of it alone.
 */

const processService = vi.fn((..._args: unknown[]) => true);
vi.mock("../boardServices", () => ({
  findService: () => null,
  processService: (...args: unknown[]) => processService(...args),
  canReachService: () => true,
  isBuiltInside: () => true,
  whenServiceConnected: async () => {},
}));

const { default: FacadeRenderer } = await import("../FacadeRenderer");
const { default: MobileFacadeView } = await import(
  "hkp-frontend/src/views/playground/mobile/MobileFacadeView"
);
const { facadeLinkSearch, linkableKeys, readFacadeLink } = await import(
  "../link"
);

const boardContext = {
  scopes: {},
  services: {},
  runtimes: [],
} as unknown as BoardContextState;

const LINK = { reserved: ["shared", "owner", "board"] };

const facade = {
  layout: "columns",
  state: { articleId: "", limit: 10, secret: "" },
  linkable: ["articleId", "limit", "board", "panel"],
  init: [
    {
      type: "process",
      serviceUuid: "newsroom",
      payload: { articleId: { $state: "articleId" } },
    },
  ],
  panels: [
    {
      id: "news",
      title: "News",
      layout: {
        direction: "column",
        items: [
          { type: "text", placeholder: "the list" },
          {
            type: "button",
            label: "Open second",
            actions: [
              { type: "set-state", key: "articleId", value: "a2" },
              { type: "show-panel", panel: "article" },
            ],
          },
        ],
      },
    },
    {
      id: "article",
      title: "Article",
      detailOf: "news",
      opens: "page",
      layout: {
        direction: "column",
        items: [{ type: "text", value: { $state: "articleId" } }],
      },
    } as FacadePanel,
  ],
} as unknown as FacadeDescriptor;

/** Whether a node is on screen: hidden by display or by visibility. */
function onScreen(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.style.display === "none" || node.style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

const at = (search: string) => window.history.replaceState(null, "", `/cloud-boards${search}`);
const query = () => new URLSearchParams(window.location.search);

beforeEach(() => processService.mockClear());
afterEach(() => at(""));

describe("reading and writing a link", () => {
  it("lets a link set only the keys a facade declares, never the host's", () => {
    expect(linkableKeys(facade, LINK)).toEqual(["articleId", "limit"]);
    const arrival = readFacadeLink(
      "?board=News&panel=article&articleId=a1&limit=25&secret=x",
      facade,
      LINK,
    );
    expect(arrival).toEqual({
      panel: "article",
      // A number where the key starts as one.
      state: { articleId: "a1", limit: 25 },
    });
  });

  it("ignores a panel the facade does not have", () => {
    expect(readFacadeLink("?panel=nowhere", facade, LINK).panel).toBeUndefined();
  });

  it("replaces the facade's part of an address and keeps the rest in place", () => {
    const next = facadeLinkSearch(
      "?shared=https%3A%2F%2Fc.example&board=News&panel=old&articleId=a1",
      facade,
      { panel: "article", state: { articleId: "a9", limit: 25 } },
      LINK,
    );
    expect(next).toBe(
      "?shared=https%3A%2F%2Fc.example&board=News&panel=article&articleId=a9&limit=25",
    );
    // What the facade starts with anyway is left out.
    expect(
      facadeLinkSearch("?board=News", facade, {
        state: { articleId: "a9", limit: 10 },
      }, LINK),
    ).toBe("?board=News&articleId=a9");
    // Nothing open and nothing set: only the host's part is left.
    expect(
      facadeLinkSearch("?board=News&panel=article&articleId=a1", facade, {
        state: { articleId: "" },
      }, LINK),
    ).toBe("?board=News");
  });
});

describe("arriving at a link on the desktop", () => {
  const show = () =>
    render(
      <FacadeRenderer
        facade={facade}
        boardContext={boardContext}
        boardName="link-board"
        runtimeContent={null}
        link={LINK}
      />,
    );

  it("opens the page with its state set before init sends it", async () => {
    at("?board=News&panel=article&articleId=a1");
    show();
    await waitFor(() => expect(onScreen(screen.getByText("a1"))).toBe(true));
    expect(onScreen(screen.getByText("the list"))).toBe(false);
    await waitFor(() => expect(processService).toHaveBeenCalled());
    expect(processService.mock.calls[0][2]).toEqual({ articleId: "a1" });
    // Arrived at, not stepped into: nothing pushed to go back through.
    expect(window.history.state?.hkpFacadeDetail?.depth).toBe(0);
    expect(window.location.search).toBe("?board=News&panel=article&articleId=a1");
  });

  it("arrives the same where effects run twice", async () => {
    at("?board=News&panel=article&articleId=a1");
    render(
      <StrictMode>
        <FacadeRenderer
          facade={facade}
          boardContext={boardContext}
          boardName="link-board-strict"
          runtimeContent={null}
          link={LINK}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(onScreen(screen.getByText("a1"))).toBe(true));
    expect(window.location.search).toBe("?board=News&panel=article&articleId=a1");
  });

  it("closes in place from the bar, and the address follows", async () => {
    at("?board=News&panel=article&articleId=a1");
    show();
    await waitFor(() => expect(onScreen(screen.getByText("a1"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Back to News" }));
    await waitFor(() =>
      expect(onScreen(screen.getByText("the list"))).toBe(true),
    );
    await waitFor(() => expect(query().get("panel")).toBeNull());
    expect(query().get("board")).toBe("News");
    expect(query().get("articleId")).toBe("a1");
  });

  it("puts an article opened from the list into the address", async () => {
    at("?board=News");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Open second" }));
    await waitFor(() => expect(onScreen(screen.getByText("a2"))).toBe(true));
    await waitFor(() =>
      expect(window.location.search).toBe(
        "?board=News&panel=article&articleId=a2",
      ),
    );
  });

  it("leaves the address alone without a link", async () => {
    at("?board=News&panel=article&articleId=a1");
    render(
      <FacadeRenderer
        facade={facade}
        boardContext={boardContext}
        boardName="unlinked-board"
        runtimeContent={null}
      />,
    );
    expect(onScreen(screen.getByText("the list"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open second" }));
    await waitFor(() => expect(onScreen(screen.getByText("a2"))).toBe(true));
    expect(window.location.search).toBe("?board=News&panel=article&articleId=a1");
  });
});

describe("arriving at a link on a phone", () => {
  it("opens the detail with its state set", async () => {
    at("?board=News&panel=article&articleId=a1");
    render(
      <MobileFacadeView
        facade={facade}
        boardContext={boardContext}
        boardName="link-board-mobile"
        link={LINK}
      />,
    );
    await waitFor(() => expect(onScreen(screen.getByText("a1"))).toBe(true));
    expect(onScreen(screen.getByText("the list"))).toBe(false);
    expect(window.history.state?.hkpFacadeDetail?.depth).toBe(0);
  });
});
