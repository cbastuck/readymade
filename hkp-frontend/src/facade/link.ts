import { useEffect, useMemo, useRef } from "react";

import { FacadeDescriptor } from "./types";

/**
 * The window's address as a link into a facade: which panel is open, and the
 * facade state that panel needs — `…&panel=article&articleId=<id>`.
 *
 * A facade says which of its state keys a link may set (`linkable`); anything
 * else in the address is not the facade's and is left alone. The keys are
 * read once, when the facade opens, into the state it starts with, so `init`
 * already sends them — the way a board loads the one article a link names.
 * From then on the address follows the facade: opening a panel or changing a
 * linkable key rewrites it in place, so whatever a reader is looking at is
 * what they copy.
 *
 * Only a host whose address *is* a link to the board turns this on (a shared
 * board's page). The playground's address names a board kept in one browser,
 * which nobody else can open, so it is not written to.
 */

/** Where a host's address is a link to the board it shows. */
export type FacadeLinkOptions = {
  /**
   * Parameters the host's own link is made of, which a facade's keys may not
   * take the place of — a facade naming `board` as linkable would otherwise
   * rewrite which board the link opens.
   */
  reserved?: readonly string[];
};

/** The parameter naming the open panel. */
export const PANEL_PARAM = "panel";

/** The keys a link may set: declared, not the panel's, not the host's. */
export function linkableKeys(
  facade: FacadeDescriptor,
  options: FacadeLinkOptions = {},
): string[] {
  const reserved = new Set([PANEL_PARAM, ...(options.reserved ?? [])]);
  const declared = Array.isArray(facade.linkable) ? facade.linkable : [];
  return [
    ...new Set(
      declared.filter(
        (key): key is string =>
          typeof key === "string" && key !== "" && !reserved.has(key),
      ),
    ),
  ];
}

/**
 * A value from an address as the facade's state holds it: a number where the
 * key starts as one, a boolean likewise, and otherwise the text itself.
 */
function asStateValue(text: string, initial: unknown): unknown {
  if (typeof initial === "number") {
    const n = Number(text);
    return text.trim() !== "" && Number.isFinite(n) ? n : initial;
  }
  if (typeof initial === "boolean") {
    return text === "true" ? true : text === "false" ? false : initial;
  }
  return text;
}

/** A state value as an address says it, or nothing for one it cannot. */
function asParam(value: unknown): string | null {
  if (typeof value === "string") {
    return value === "" ? null : value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return null;
}

export type FacadeArrival = {
  /** The panel to open, if the address names one the facade has. */
  panel?: string;
  /** The linkable keys the address sets. */
  state: Record<string, unknown>;
};

/** What an address asks a facade to open on. */
export function readFacadeLink(
  search: string,
  facade: FacadeDescriptor,
  options: FacadeLinkOptions = {},
): FacadeArrival {
  const query = new URLSearchParams(search);
  const state: Record<string, unknown> = {};
  for (const key of linkableKeys(facade, options)) {
    const text = query.get(key);
    if (text !== null) {
      state[key] = asStateValue(text, facade.state?.[key]);
    }
  }
  const named = query.get(PANEL_PARAM);
  const panel =
    named && facade.panels.some((p) => p.id === named) ? named : undefined;
  return { panel, state };
}

/**
 * An address's query with the facade's part replaced: the panel open, and
 * every linkable key that holds something other than what the facade starts
 * with. What the host's link is made of
 * stays as it was, and in its place.
 */
export function facadeLinkSearch(
  search: string,
  facade: FacadeDescriptor,
  shown: { panel?: string; state: Record<string, unknown> },
  options: FacadeLinkOptions = {},
): string {
  const query = new URLSearchParams(search);
  const keys = linkableKeys(facade, options);
  query.delete(PANEL_PARAM);
  keys.forEach((key) => query.delete(key));
  if (shown.panel) {
    query.set(PANEL_PARAM, shown.panel);
  }
  for (const key of keys) {
    const value = shown.state[key];
    // A key the facade starts with anyway is said by leaving it out.
    const param = value === facade.state?.[key] ? null : asParam(value);
    if (param !== null) {
      query.set(key, param);
    }
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

/** The state a facade opens with: its own, and what its link sets. */
export function initialFacadeState(
  facade: FacadeDescriptor,
  link: FacadeLinkOptions | undefined,
): Record<string, unknown> {
  const own = facade.state ?? {};
  if (!link) {
    return own;
  }
  return {
    ...own,
    ...readFacadeLink(window.location.search, facade, link).state,
  };
}

/**
 * Keeps a host's facade and its address in step: opens the panel the address
 * names when the facade opens, and rewrites the address whenever the open
 * panel or a linkable key changes. Does nothing without `link`.
 *
 * The state is the host's to seed, from `initialFacadeState`; this only opens
 * the panel. It is called after the host's detail stack, whose own opening
 * closes every detail and would otherwise close the one opened here.
 */
export function useFacadeLink({
  facade,
  boardName,
  link,
  state,
  openPanel,
  showPanel,
}: {
  facade: FacadeDescriptor;
  boardName: string;
  link?: FacadeLinkOptions;
  state: Record<string, unknown>;
  /** The innermost panel open over the facade, if any. */
  openPanel: string | undefined;
  /** Brings a panel on screen as arriving there: no step to go back through. */
  showPanel: (id: string) => void;
}): void {
  // Read while rendering, before any effect has had the chance to write the
  // address: what the reader arrived with, once per board.
  const arrival = useMemo(
    () =>
      link ? readFacadeLink(window.location.search, facade, link) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardName, !!link],
  );

  useEffect(() => {
    if (arrival?.panel) {
      showPanel(arrival.panel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrival]);

  const keys = link ? linkableKeys(facade, link) : [];
  const shown = {
    panel: openPanel,
    state: Object.fromEntries(keys.map((key) => [key, state[key]])),
  };
  const signature = JSON.stringify(shown);
  // What the address was last made to say, per board. A board's first render
  // is what the address already says — the panel it names is not open yet —
  // so it is only noted.
  const written = useRef<{ board: string; signature: string } | null>(null);
  useEffect(() => {
    if (!link) {
      written.current = null;
      return;
    }
    if (written.current?.board !== boardName) {
      written.current = { board: boardName, signature };
      return;
    }
    if (written.current.signature === signature) {
      return;
    }
    written.current.signature = signature;
    const { pathname, search, hash } = window.location;
    const next = facadeLinkSearch(search, facade, shown, link);
    if (next !== search) {
      // The entry's state is the router's and the detail stack's: kept.
      window.history.replaceState(
        window.history.state,
        "",
        `${pathname}${next}${hash}`,
      );
    }
  });
}
