import { useCallback, useEffect, useRef, useState } from "react";

import { BoardContextState } from "../../../BoardContext";
import { FacadeStateContext } from "../../../facade/FacadeStateContext";
import { FacadeBoardActionsProvider } from "../../../facade/FacadeBoardActions";
import { FacadePanelNavigationContext } from "../../../facade/FacadePanelNavigation";
import { FacadeNotices } from "../../../facade/FacadeNotices";
import { FacadeTabBar } from "../../../facade/FacadeTabBar";
import { useFacadeInit } from "../../../facade/useFacadeInit";
import { useFacadeIdentity } from "../../../facade/FacadeIdentity";
import { PanelRenderer } from "../../../facade/panels/PanelRenderer";
import { currentFace, defaultFaceId, resolveFaces } from "../../../facade/tabs";
import {
  detailChain,
  isDetail,
  rootMasterOf,
} from "../../../facade/details";
import { FacadeDescriptor, FacadePanel } from "../../../facade/types";
import { SwimlaneDragProvider } from "../../../facade/SwimlaneDragContext";
import { DetailBar, useDetailStack } from "../../../facade/detailStack";
import {
  facadeColumnStyle,
  facadeRootProps,
} from "../../../facade/theme";
import {
  FacadeLinkOptions,
  initialFacadeState,
  useFacadeLink,
} from "../../../facade/link";

/**
 * Touch-friendly facade renderer for the mobile board view. Mirrors the core of
 * the desktop `FacadeRenderer` (facade state store, `facade.init`, tabs,
 * notices, panel rendering) without its mouse-driven splitters / side-by-side
 * editor. Panels stack vertically and scroll.
 *
 * Tabs matter more here than on the desktop, not less: a phone shows one panel's
 * worth of screen, so a facade that puts its setting-up controls in the way
 * costs a reader the whole view rather than a column of it.
 *
 * Details (`FacadePanel.detailOf`) are the exception to stacking: a detail under
 * its master is a whole list's scroll away, so it is opened over the master
 * instead, by a `show-panel` action, and closed again by its back bar or by the
 * system's back gesture.
 */
export default function MobileFacadeView({
  facade,
  boardContext,
  boardName,
  link,
}: {
  facade: FacadeDescriptor;
  boardContext: BoardContextState;
  boardName: string;
  /**
   * Set where the window's address is a link to this board: the facade opens
   * on the panel and state it names, and keeps it up to date.
   */
  link?: FacadeLinkOptions;
}) {
  const [facadeState, setFacadeStateRaw] = useState<Record<string, unknown>>(
    () => initialFacadeState(facade, link),
  );

  useEffect(() => {
    setFacadeStateRaw(initialFacadeState(facade, link));
  }, [boardName]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFacadeStateEntry = useCallback((key: string, value: unknown) => {
    setFacadeStateRaw((prev) => ({ ...prev, [key]: value }));
  }, []);

  // Keep a ref so the init effect always sees the latest state at fire time.
  const facadeStateRef = useRef(facadeState);
  facadeStateRef.current = facadeState;
  const identity = useFacadeIdentity(boardContext);

  useFacadeInit({
    facade,
    boardContext,
    boardName,
    setState: setFacadeStateEntry,
    stateRef: facadeStateRef,
    identity,
  });

  // The board says which tab opens; switching is not remembered, and a facade
  // with no tabs is one face holding every panel.
  const { shared, faces } = resolveFaces(facade);
  const [chosenTab, setChosenTab] = useState<string | null>(() =>
    defaultFaceId(facade),
  );
  useEffect(() => {
    setChosenTab(defaultFaceId(facade));
  }, [boardName]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownFace = currentFace(faces, chosenTab);

  const details = useDetailStack(boardName);
  const detailPanels = facade.panels.filter((panel) =>
    isDetail(facade.panels, panel.id),
  );
  const stacked = (panels: FacadePanel[]) =>
    panels.filter((panel) => !isDetail(facade.panels, panel.id));
  const topId = details.opened[details.opened.length - 1];
  const shownDetail = detailPanels.find((panel) => panel.id === topId) ?? null;
  const masterOfShown = shownDetail
    ? facade.panels.find((panel) => panel.id === shownDetail.detailOf)
    : undefined;

  // A detail opened for something new starts at its top, not wherever the
  // last one was left.
  const detailScroller = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    detailScroller.current?.scrollTo?.({ top: 0 });
  }, [topId, details.openings]);

  const root = facadeRootProps(facade.theme);
  // On a tablet the column is narrower than the screen; the scrollers stay
  // the screen's width, so a reader can scroll from anywhere on it.
  const column = facadeColumnStyle(facade.theme);

  const navigation = {
    showPanel: (id: string, { arriving = false } = {}) => {
      // Back from a detail lands on its master, so the master's tab is the one
      // to be on — and for a panel that is no detail, its own.
      const root = rootMasterOf(facade.panels, id);
      const face = faces.find((f) => f.panels.some((p) => p.id === root));
      if (face) {
        setChosenTab(face.tab.id);
      }
      details.open(detailChain(facade.panels, id), { arriving });
    },
  };

  useFacadeLink({
    facade,
    boardName,
    link,
    state: facadeState,
    openPanel: topId,
    showPanel: (id) => navigation.showPanel(id, { arriving: true }),
  });

  return (
    <FacadeStateContext.Provider
      value={{ state: facadeState, setState: setFacadeStateEntry }}
    >
      <SwimlaneDragProvider>
        <FacadePanelNavigationContext.Provider value={navigation}>
        <FacadeBoardActionsProvider boardContext={boardContext}>
        {/* Draws nothing: what these have to say arrives as a toast. */}
        <FacadeNotices notices={facade.notices} boardContext={boardContext} />
        <div
          data-facade-accent={root["data-facade-accent"]}
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background: "hsl(var(--background))",
            ...root.style,
          }}
        >
          {/* Outside the scroller: the tabs are how a reader gets back, and a
              bar that scrolls away takes that with it. While a detail is open
              its back bar is the way back, and a tab would leave the detail
              open over a face it was not opened from. */}
          {faces.length > 0 && !shownDetail && (
            <FacadeTabBar
              tabs={faces.map((face) => face.tab)}
              active={shownFace?.tab.id ?? null}
              onSelect={setChosenTab}
            />
          )}
          <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
            {/* Hidden rather than unmounted under an open detail, and by
                visibility rather than display, so the list is still scrolled
                to the story a reader came from when they come back. */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                overflowY: "auto",
                overflowX: "hidden",
                WebkitOverflowScrolling: "touch",
                display: "flex",
                flexDirection: "column",
                visibility: shownDetail ? "hidden" : undefined,
              }}
            >
              <div
                style={{ display: "flex", flexDirection: "column", ...column }}
              >
                {stacked(shared).length > 0 && (
                  <PanelStack
                    panels={stacked(shared)}
                    boardContext={boardContext}
                  />
                )}
                {faces.map((face) => (
                  <PanelStack
                    key={face.tab.id}
                    panels={stacked(face.panels)}
                    boardContext={boardContext}
                    hidden={face.tab.id !== shownFace?.tab.id}
                  />
                ))}
              </div>
            </div>
            {/* Every detail stays mounted, like a hidden tab: what it reads
                is still being read while nobody is looking at it. */}
            {detailPanels.length > 0 && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: shownDetail ? "flex" : "none",
                  flexDirection: "column",
                  background: "hsl(var(--background))",
                }}
              >
                <DetailBar
                  title={shownDetail?.title}
                  back={masterOfShown?.title || "Back"}
                  onBack={details.back}
                />
                <div
                  ref={detailScroller}
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    overflowX: "hidden",
                    WebkitOverflowScrolling: "touch",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {detailPanels.map((panel) => (
                    <div
                      key={panel.id}
                      style={{
                        display: panel.id === shownDetail?.id ? "flex" : "none",
                        flexDirection: "column",
                        ...column,
                      }}
                    >
                      <PanelRenderer
                        panel={panel}
                        boardContext={boardContext}
                        showTitle={false}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        </FacadeBoardActionsProvider>
        </FacadePanelNavigationContext.Provider>
      </SwimlaneDragProvider>
    </FacadeStateContext.Provider>
  );
}

/**
 * Panels one under another. Kept mounted while hidden, so a tab comes back the
 * way it was left — the same bargain the desktop `PanelRow` makes.
 */
function PanelStack({
  panels,
  boardContext,
  hidden,
}: {
  panels: FacadePanel[];
  boardContext: BoardContextState;
  hidden?: boolean;
}) {
  const multiPanel = panels.length > 1;
  return (
    <div
      style={{
        display: hidden ? "none" : "flex",
        flexDirection: "column",
      }}
    >
      {panels.map((panel) => (
        <div
          key={panel.id}
          style={{
            display: "flex",
            flexDirection: "column",
            borderBottom: multiPanel
              ? "1px solid hsl(var(--border))"
              : undefined,
          }}
        >
          <PanelRenderer
            panel={panel}
            boardContext={boardContext}
            showTitle={multiPanel}
          />
        </div>
      ))}
    </div>
  );
}
