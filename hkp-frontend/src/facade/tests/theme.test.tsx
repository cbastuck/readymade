import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import FacadeRenderer from "../FacadeRenderer";
import MobileFacadeView from "hkp-frontend/src/views/playground/mobile/MobileFacadeView";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import {
  DEFAULT_FACADE_FONT,
  FACADE_ACCENTS,
  FACADE_FONTS,
  facadeColumnStyle,
  facadeRootProps,
} from "../theme";
import type { FacadeDescriptor, FacadeTheme } from "../types";

/**
 * A facade's own look. What is pinned here is that a theme is a choice among
 * names the host knows — anything else is ignored rather than written onto the
 * page — and that a facade without one looks the way it always has.
 */

vi.mock("../boardServices", () => ({
  findService: () => null,
  processService: () => {},
}));

const boardContext = {
  scopes: {},
  services: {},
  runtimes: [],
} as unknown as BoardContextState;

const facadeWith = (theme?: FacadeTheme) =>
  ({
    layout: "single",
    theme,
    panels: [
      {
        id: "main",
        layout: {
          direction: "column",
          items: [{ type: "text", placeholder: "the page" }],
        },
      },
    ],
  }) as unknown as FacadeDescriptor;

/** The facade's root: the element carrying its font. */
function rootOf(el: HTMLElement): HTMLElement {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.style.fontFamily) {
      return node;
    }
  }
  throw new Error("no facade root");
}

describe("the theme's properties", () => {
  it("leaves a facade without one as it was", () => {
    const root = facadeRootProps(undefined);
    expect(root["data-facade-accent"]).toBeUndefined();
    expect(root.style).toEqual({ fontFamily: DEFAULT_FACADE_FONT });
    expect(facadeColumnStyle(undefined)).toEqual({});
  });

  it("gives a named accent both its light and dark colour", () => {
    const root = facadeRootProps({ accent: "teal" });
    expect(root["data-facade-accent"]).toBe("teal");
    const style = root.style as Record<string, string>;
    expect(style["--facade-accent-light"]).toBe(FACADE_ACCENTS.teal.light);
    expect(style["--facade-accent-dark"]).toBe(FACADE_ACCENTS.teal.dark);
    expect(style["--facade-accent-on"]).toBe(FACADE_ACCENTS.teal.on);
  });

  it("ignores what is not one of its names", () => {
    const root = facadeRootProps({
      accent: "red; background: url(x)" as never,
      font: "Comic Sans" as never,
      maxWidth: "100vw" as never,
    });
    expect(root["data-facade-accent"]).toBeUndefined();
    expect(root.style).toEqual({ fontFamily: DEFAULT_FACADE_FONT });
    expect(facadeColumnStyle({ maxWidth: "100vw" as never })).toEqual({});
    // Not a name a board could reach through the prototype either.
    expect(facadeRootProps({ accent: "toString" as never })).toEqual({
      style: { fontFamily: DEFAULT_FACADE_FONT },
    });
  });

  it("hands its font to the widgets that ask for one", () => {
    const style = facadeRootProps({ font: "serif" }).style as Record<
      string,
      string
    >;
    expect(style.fontFamily).toBe(FACADE_FONTS.serif);
    expect(style["--hkp-facade-font"]).toBe(FACADE_FONTS.serif);
  });

  it("keeps a column no narrower than a phone", () => {
    expect(facadeColumnStyle({ maxWidth: 880 })).toMatchObject({
      maxWidth: 880,
      marginInline: "auto",
    });
    expect(facadeColumnStyle({ maxWidth: 40 })).toMatchObject({
      maxWidth: 320,
    });
  });
});

describe("a themed facade", () => {
  const theme: FacadeTheme = { accent: "rose", font: "sans", maxWidth: 720 };

  it("is drawn in it on the desktop", () => {
    render(
      <FacadeRenderer
        facade={facadeWith(theme)}
        boardContext={boardContext}
        boardName="theme-board"
        runtimeContent={null}
      />,
    );
    const root = rootOf(screen.getByText("the page"));
    expect(root.dataset.facadeAccent).toBe("rose");
    expect(root.style.fontFamily).toContain("DM Sans");
    expect(
      root.querySelector<HTMLElement>("[style*='max-width: 720px']"),
    ).not.toBeNull();
  });

  it("is drawn in it on a phone", () => {
    render(
      <MobileFacadeView
        facade={facadeWith(theme)}
        boardContext={boardContext}
        boardName="theme-board"
      />,
    );
    const root = rootOf(screen.getByText("the page"));
    expect(root.dataset.facadeAccent).toBe("rose");
    expect(root.style.fontFamily).toContain("DM Sans");
  });
});
