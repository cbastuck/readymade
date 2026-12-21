import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { LayoutNode } from "../panels/LayoutNode";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { LayoutItem } from "../types";
import { webAddress } from "../panels/renderers/markdown/MarkdownBody";

/**
 * An article's text, written in Markdown, shown formatted.
 *
 * What is pinned here is less the formatting than what the document cannot
 * do: it is somebody's writing, arriving through a service, so HTML in it is
 * text, and a link or a picture in it is kept only with a web address.
 */

let notified: unknown;

vi.mock("../panels/renderers/StatusIndicatorRenderer", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../panels/renderers/StatusIndicatorRenderer")
  >()),
  useNotificationValue: (_ctx: unknown, source: { path?: string } | undefined) =>
    source ? notified : undefined,
}));

const boardContext = { scopes: {}, services: {}, runtimes: [] } as unknown as BoardContextState;

function renderNode(item: Record<string, unknown>) {
  return render(
    <LayoutNode
      item={{ type: "markdown", ...item } as unknown as LayoutItem}
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

describe("the markdown widget", () => {
  it("formats what a service says", async () => {
    notified = "# Sports day\n\nThe **relay** was won by:\n\n- Class 4a\n- Class 4b";
    const { container } = renderNode({
      source: { serviceUuid: "open-article", path: "rows.0.body" },
    });
    expect(
      (await screen.findByRole("heading", { level: 1 })).textContent,
    ).toBe("Sports day");
    expect(container.querySelector("strong")?.textContent).toBe("relay");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Class 4a",
      "Class 4b",
    ]);
  });

  it("shows HTML in the document as the text it is", async () => {
    notified = undefined;
    const { container } = renderNode({
      value: 'Before\n\n<script>alert(1)</script>\n\nSome <b onclick="x()">bold</b> words',
    });
    await screen.findByText("Before");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain('<b onclick="x()">bold</b>');
  });

  it("links only to web addresses, in a new tab", async () => {
    notified = undefined;
    const { container } = renderNode({
      value:
        "[school](https://school.example/) [trap](javascript:alert(1)) [here](/relative)",
    });
    const link = await screen.findByRole("link");
    expect(link.getAttribute("href")).toBe("https://school.example/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    // The others keep their words and lose their address.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(container.textContent).toContain("trap");
    expect(container.textContent).toContain("here");
  });

  it("shows pictures from web addresses only", async () => {
    notified = undefined;
    const { container } = renderNode({
      value:
        "![The team](https://pics.example/team.jpg)\n\n![a file](file:///etc/passwd)",
    });
    await screen.findByAltText("The team");
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute("src")).toBe("https://pics.example/team.jpg");
    expect(container.textContent).toContain("a file");
  });

  it("reads facade state in place of the source", async () => {
    notified = "from the service";
    renderNode({
      source: { serviceUuid: "svc" },
      value: "from *state*",
    });
    expect((await screen.findByText("state")).tagName).toBe("EM");
  });

  it("stands a placeholder in for no document, and is otherwise nothing", () => {
    notified = "   ";
    const first = renderNode({
      source: { serviceUuid: "svc" },
      placeholder: "Nothing published yet",
    });
    expect(screen.getByText("Nothing published yet")).toBeTruthy();
    first.unmount();
    const { container } = renderNode({ source: { serviceUuid: "svc" } });
    expect(container.textContent).toBe("");
  });
});

describe("webAddress", () => {
  it("is http and https, and nothing else", () => {
    expect(webAddress(" https://a.example/x ")).toBe("https://a.example/x");
    expect(webAddress("HTTP://a.example")).toBe("HTTP://a.example");
    expect(webAddress("javascript:alert(1)")).toBeUndefined();
    expect(webAddress("data:text/html,hi")).toBeUndefined();
    expect(webAddress("//a.example")).toBeUndefined();
    expect(webAddress(undefined)).toBeUndefined();
  });
});
