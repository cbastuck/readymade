import { useEffect, useRef, useState } from "react";

import { usePressFeedback } from "./pressFeedback";

/**
 * Details opened in place of their masters, and the way back to them — shared
 * by the hosts that open one: the mobile view, which opens every detail that
 * way, and the desktop renderer, which opens a detail that way only when the
 * board asks for a page (`FacadePanel.opens`).
 */

/** What a host keeps in a history entry it pushed for an open detail. */
export const HISTORY_KEY = "hkpFacadeDetail";

type DetailEntry = {
  board: string;
  // The details open at this entry, outermost first.
  opened: string[];
  // How many of the entries up to and including this one were pushed for
  // details, which is how far back closing all of them has to go.
  depth: number;
};

function entryIn(state: unknown, board: string): DetailEntry | null {
  const entry =
    state && typeof state === "object"
      ? (state as Record<string, unknown>)[HISTORY_KEY]
      : undefined;
  if (
    !entry ||
    typeof entry !== "object" ||
    (entry as DetailEntry).board !== board ||
    !Array.isArray((entry as DetailEntry).opened)
  ) {
    return null;
  }
  return entry as DetailEntry;
}

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The details open over their masters, kept in step with the window's history.
 *
 * Opening a detail is a step a reader expects to take back with the phone's
 * back gesture or the browser's back button, and without an entry of its own
 * that step leaves the board altogether. So each opened detail pushes one — on the same address, carrying
 * whatever the router keeps there — and the stack is read back from the entry a
 * pop lands on, which is what keeps the two agreeing however far a reader goes
 * back at once.
 */
export function useDetailStack(boardName: string) {
  const [opened, setOpenedRaw] = useState<string[]>([]);
  // Bumped when the open detail is opened again, which is a new thing to read
  // even though nothing in the stack changed.
  const [openings, setOpenings] = useState(0);
  const openedRef = useRef(opened);
  const setOpened = (next: string[]) => {
    openedRef.current = next;
    setOpenedRaw(next);
  };

  useEffect(() => {
    // An entry left from before a reload names a detail nothing has filled
    // since; it is dropped rather than opened empty. Where the address is a
    // link, it is the address that opens it again, filled (`facade/link.ts`).
    const state = window.history.state;
    if (entryIn(state, boardName)) {
      const rest = { ...(state as Record<string, unknown>) };
      delete rest[HISTORY_KEY];
      window.history.replaceState(rest, "");
    }
    setOpened([]);
    const onPop = (event: PopStateEvent) => {
      setOpened(entryIn(event.state, boardName)?.opened ?? []);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [boardName]); // eslint-disable-line react-hooks/exhaustive-deps

  const write = (next: string[], how: "push" | "replace") => {
    const state = (window.history.state ?? {}) as Record<string, unknown>;
    const depth = entryIn(state, boardName)?.depth ?? 0;
    const entry: DetailEntry = {
      board: boardName,
      opened: next,
      depth: how === "push" ? depth + 1 : depth,
    };
    const value = { ...state, [HISTORY_KEY]: entry };
    if (how === "push") {
      window.history.pushState(value, "");
    } else {
      window.history.replaceState(value, "");
    }
  };

  /**
   * Opens the details named, outermost first; none closes them all.
   *
   * `arriving` opens them as where the reader came in — from a link — rather
   * than as a step taken from the master: no entry is pushed, so the back bar
   * closes it in place and the browser's back button leaves as it came.
   */
  const open = (chain: string[], { arriving = false } = {}) => {
    const current = openedRef.current;
    if (sameIds(current, chain)) {
      setOpenings((n) => n + 1);
      return;
    }
    if (arriving && chain.length) {
      write(chain, "replace");
      setOpened(chain);
      return;
    }
    if (!chain.length) {
      const depth = entryIn(window.history.state, boardName)?.depth ?? 0;
      if (depth > 0) {
        window.history.go(-depth);
      }
      setOpened([]);
      return;
    }
    if (current.every((id, i) => chain[i] === id)) {
      // Deeper along the same chain: one entry for each detail it passes.
      for (let n = current.length + 1; n <= chain.length; n++) {
        write(chain.slice(0, n), "push");
      }
    } else {
      // A different chain from inside an open detail: going back still steps
      // through what was open before, so this one takes the place of the top.
      write(chain, "replace");
    }
    setOpened(chain);
  };

  const back = () => {
    const entry = entryIn(window.history.state, boardName);
    if (entry && entry.depth > 0 && sameIds(entry.opened, openedRef.current)) {
      // The pop sets what is open, the same way the system's gesture does.
      window.history.back();
    } else {
      setOpened(openedRef.current.slice(0, -1));
    }
  };

  return { opened, openings, open, back };
}

/**
 * The strip across an open detail: the way back to its master, named, and what
 * is being read.
 */
export function DetailBar({
  title,
  back,
  onBack,
}: {
  title?: string;
  back: string;
  onBack: () => void;
}) {
  const press = usePressFeedback("neutral", false);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        flexShrink: 0,
        padding: "0 8px",
        borderBottom: "1px solid hsl(var(--border))",
        minHeight: 40,
      }}
    >
      <button
        {...press.handlers}
        onClick={onBack}
        aria-label={`Back to ${back}`}
        style={{
          appearance: "none",
          backgroundColor: "transparent",
          borderStyle: "none",
          padding: "9px 6px",
          cursor: "pointer",
          whiteSpace: "nowrap",
          fontFamily: "inherit",
          fontSize: 13,
          fontWeight: 500,
          color: "var(--hkp-accent)",
          ...press.style,
        }}
      >
        ‹ {back}
      </button>
      {title && (
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 13,
            fontWeight: 600,
            color: "hsl(var(--foreground))",
          }}
        >
          {title}
        </span>
      )}
    </div>
  );
}

