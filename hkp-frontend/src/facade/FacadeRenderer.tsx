import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  FacadeStateContext,
  StateWrite,
  recordWrite,
} from "./FacadeStateContext";
import { BindingSite } from "./bindings";
import { createSendLog } from "./sentCalls";
import { MAX_HISTORY } from "hkp-frontend/src/ui-components/service/flowRecords";
import { useFacadeInit } from "./useFacadeInit";
import { useFacadeIdentity } from "./FacadeIdentity";
import { BoardContextState } from "hkp-frontend/src/BoardContext";
import { FacadeDescriptor } from "./types";
import { PanelRow } from "./panels/PanelRow";
import { FacadeEditor } from "./editor/FacadeEditor";
import { FacadeNotices } from "./FacadeNotices";
import { FacadeTabBar } from "./FacadeTabBar";
import { currentFace, defaultFaceId, resolveFaces } from "./tabs";
import { useFacadeView } from "./FacadeViewContext";
import { FacadeBoardActionsProvider } from "./FacadeBoardActions";
import { FacadePanelNavigationContext } from "./FacadePanelNavigation";
import { FacadeBindingsProvider } from "./FacadeBindingsContext";
import { SwimlaneDragProvider } from "./SwimlaneDragContext";
import { pageChain, pageOf } from "./details";
import { DetailBar, useDetailStack } from "./detailStack";
import { facadeColumnStyle, facadeRootProps } from "./theme";
import { FacadeLinkOptions, initialFacadeState, useFacadeLink } from "./link";

type FacadeRendererProps = {
  facade: FacadeDescriptor;
  boardContext: BoardContextState;
  boardName: string;
  runtimeContent: React.ReactNode;
  /**
   * Where the facade editor's changes go to be kept — the board's own facade.
   * Absent where a change cannot be kept: the editor's changes then last only
   * as long as the board is open, and it says so.
   */
  onFacadeChange?: (facade: FacadeDescriptor) => void;
  /**
   * Set where the window's address is a link to this board: the facade opens
   * on the panel and state it names, and keeps it up to date (`link.ts`).
   */
  link?: FacadeLinkOptions;
};

export default function FacadeRenderer({
  facade,
  boardContext,
  boardName,
  runtimeContent,
  onFacadeChange,
  link,
}: FacadeRendererProps) {
  // ── facade state store ───────────────────────────────────────────────────
  const [facadeState, setFacadeStateRaw] = useState<Record<string, unknown>>(
    () => initialFacadeState(facade, link),
  );

  // What was written to each key, newest first, and by whom — so the state
  // can be read as something that happened rather than only as where it is.
  const [stateHistory, setStateHistory] = useState<
    Record<string, StateWrite[]>
  >({});

  // What the facade sent to the board, per widget — held outside React state,
  // since a knob sends on every move (see sentCalls).
  const [sendLog] = useState(() => createSendLog(MAX_HISTORY));

  useEffect(() => {
    setFacadeStateRaw(initialFacadeState(facade, link));
    setStateHistory({});
    sendLog.clear();
  }, [boardName]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFacadeStateEntry = useCallback(
    (key: string, value: unknown, writer?: BindingSite) => {
      setFacadeStateRaw((prev) => ({ ...prev, [key]: value }));
      setStateHistory((prev) =>
        recordWrite(prev, key, { at: Date.now(), value, writer }, MAX_HISTORY),
      );
    },
    [],
  );

  // Init writes as the facade, by the action's place in `init`.
  const setStateFromInit = useCallback(
    (key: string, value: unknown, step?: number) =>
      setFacadeStateEntry(
        key,
        value,
        step === undefined ? undefined : { kind: "init", index: step },
      ),
    [setFacadeStateEntry],
  );

  // Keep a ref so the init effect always sees the latest state at fire time.
  const facadeStateRef = useRef(facadeState);
  facadeStateRef.current = facadeState;
  const identity = useFacadeIdentity(boardContext);

  useFacadeInit({
    facade,
    boardContext,
    boardName,
    setState: setStateFromInit,
    stateRef: facadeStateRef,
    identity,
    // Init sends as the facade, by the action's place in `init`.
    onSent: ({ step, ...call }) => {
      if (step !== undefined) {
        sendLog.record({ kind: "init", index: step }, call);
      }
    },
  });

  // Which halves are on screen is chosen from the toolbar, above this view.
  // Without a provider the facade is all there is, which is what a host that
  // offers no such controls means by mounting none.
  const view = useFacadeView();
  const showEditor = view?.editorOpen ?? false;
  const [draftFacade, setDraftFacade] = useState<FacadeDescriptor>(facade);

  // A facade with no panels in it is not something to look at, so the board
  // takes the space whatever the chosen layout says — the editor is open on a
  // board that has no facade yet, and the facade half arrives with its first
  // panel.
  const anyPanels = draftFacade.panels.length > 0;
  const showFacade = anyPanels && (view ? view.showFacade : true);
  const showRuntime = !anyPanels || (view ? view.showRuntime : false);

  // The draft follows the facade it was given: another board, or this one's
  // facade changed by something other than the editor — the editor's own
  // changes, once kept, come back as the same object.
  useEffect(() => {
    setDraftFacade(facade);
  }, [boardName, facade]);

  const changeFacade = useCallback(
    (updated: FacadeDescriptor) => {
      setDraftFacade(updated);
      onFacadeChange?.(updated);
    },
    [onFacadeChange],
  );

  // ── tabs ─────────────────────────────────────────────────────────────────
  // Which face is chosen lives here rather than in storage: a board says what
  // it opens as, and that answer is the tab everybody uses. Editing the facade
  // can rename or drop a tab, so what is on screen is resolved against the
  // faces that exist rather than trusted.
  const { shared: allShared, faces: allFaces } = resolveFaces(draftFacade);
  const [chosenTab, setChosenTab] = useState<string | null>(() =>
    defaultFaceId(facade),
  );
  useEffect(() => {
    setChosenTab(defaultFaceId(facade));
  }, [boardName]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── pages ────────────────────────────────────────────────────────────────
  // A detail that opens as a page (`opens: "page"`) is not one of the
  // columns: it takes the facade's place while it is open, with the details
  // beside it that are on it, and the rest of the facade waits underneath as
  // it was left.
  const allPanels = draftFacade.panels;
  const onFacade = (panels: typeof allPanels) =>
    panels.filter((panel) => pageOf(allPanels, panel.id) === null);
  const shared = onFacade(allShared);
  const faces = allFaces.map((face) => ({
    ...face,
    panels: onFacade(face.panels),
  }));
  const shownFace = currentFace(faces, chosenTab);
  const pages = allPanels.filter((panel) => pageOf(allPanels, panel.id) === panel.id);
  const panelsOnPage = (page: string) =>
    allPanels.filter((panel) => pageOf(allPanels, panel.id) === page);

  const details = useDetailStack(boardName);
  const shownPageId = details.opened[details.opened.length - 1];
  const shownPage = pages.find((panel) => panel.id === shownPageId) ?? null;
  const masterOfPage = shownPage
    ? allPanels.find((panel) => panel.id === shownPage.detailOf)
    : undefined;

  // A page opened for something new starts at its top, not wherever the last
  // one was left — in every panel on it, since each scrolls by itself here.
  const pageLayer = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    pageLayer.current?.querySelectorAll<HTMLElement>("*").forEach((node) => {
      if (node.scrollTop) {
        node.scrollTop = 0;
      }
    });
  }, [shownPageId, details.openings]);

  // Panels sit side by side here, details beside their masters, so bringing
  // one on screen is choosing the tab it is on — and nothing, for a panel
  // that is on screen whichever tab is chosen. A page is opened, over the
  // pages it is reached through; and a panel on the facade itself closes
  // whatever page is open, since it is underneath.
  const navigation = {
    showPanel: (id: string, { arriving = false } = {}) => {
      const chain = pageChain(allPanels, id);
      if (chain.length) {
        const already =
          chain[chain.length - 1] !== id &&
          chain.length === details.opened.length &&
          chain.every((page, i) => details.opened[i] === page);
        if (!already) {
          details.open(chain, { arriving });
        }
        return;
      }
      if (details.opened.length) {
        details.open([]);
      }
      const face = faces.find((f) => f.panels.some((p) => p.id === id));
      if (face) {
        setChosenTab(face.tab.id);
      }
    },
  };
  useFacadeLink({
    facade,
    boardName,
    link,
    state: facadeState,
    openPanel: shownPageId,
    showPanel: (id) => navigation.showPanel(id, { arriving: true }),
  });

  const theme = draftFacade.theme;
  const root = facadeRootProps(theme);
  const column = facadeColumnStyle(theme);

  // ── vertical (runtime) splitter ──────────────────────────────────────────
  const DEFAULT_RUNTIME_HEIGHT = Math.round(window.innerHeight * 0.4);
  const runtimeHeightKey = `hkp-facade-runtime-height-${boardName}`;
  const [runtimeHeight, setRuntimeHeight] = useState(
    () =>
      parseInt(localStorage.getItem(runtimeHeightKey) ?? "", 10) ||
      DEFAULT_RUNTIME_HEIGHT,
  );
  const runtimeDragState = useRef<{
    startY: number;
    startHeight: number;
  } | null>(null);
  const runtimeHeightRef = useRef(runtimeHeight);
  runtimeHeightRef.current = runtimeHeight;

  const onDividerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    runtimeDragState.current = {
      startY: e.clientY,
      startHeight: runtimeHeight,
    };

    const onMouseMove = (ev: MouseEvent) => {
      if (!runtimeDragState.current) {
        return;
      }
      const delta = runtimeDragState.current.startY - ev.clientY;
      const next = Math.max(
        80,
        Math.min(
          window.innerHeight - 120,
          runtimeDragState.current.startHeight + delta,
        ),
      );
      setRuntimeHeight(next);
    };
    const onMouseUp = () => {
      localStorage.setItem(runtimeHeightKey, String(runtimeHeightRef.current));
      runtimeDragState.current = null;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // ── horizontal (editor) splitter ─────────────────────────────────────────
  const DEFAULT_EDITOR_WIDTH = 380;
  const editorWidthKey = `hkp-facade-editor-width-${boardName}`;
  const [editorWidth, setEditorWidth] = useState(
    () =>
      parseInt(localStorage.getItem(editorWidthKey) ?? "", 10) ||
      DEFAULT_EDITOR_WIDTH,
  );
  const editorDragState = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );
  const editorWidthRef = useRef(editorWidth);
  editorWidthRef.current = editorWidth;

  const onEditorDividerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    editorDragState.current = { startX: e.clientX, startWidth: editorWidth };

    const onMouseMove = (ev: MouseEvent) => {
      if (!editorDragState.current) {
        return;
      }
      // Divider is on the left edge of the editor panel, so dragging left widens it.
      const delta = editorDragState.current.startX - ev.clientX;
      const next = Math.max(
        200,
        Math.min(
          window.innerWidth - 200,
          editorDragState.current.startWidth + delta,
        ),
      );
      setEditorWidth(next);
    };
    const onMouseUp = () => {
      localStorage.setItem(editorWidthKey, String(editorWidthRef.current));
      editorDragState.current = null;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  return (
    <FacadeStateContext.Provider
      value={{
        state: facadeState,
        setState: setFacadeStateEntry,
        history: stateHistory,
        sends: sendLog,
      }}
    >
      <SwimlaneDragProvider>
        <FacadePanelNavigationContext.Provider value={navigation}>
        <FacadeBindingsProvider
          facade={draftFacade}
          boardContext={boardContext}
          // Only with the board beside it: a binding points at the board, and
          // a host with no view controls is showing the facade as an app. And
          // only where the editor a badge opens can be opened.
          badges={!!view?.editable && showFacade && showRuntime}
        >
        <FacadeBoardActionsProvider boardContext={boardContext}>
        {/* Draws nothing: what these have to say arrives as a toast. */}
        <FacadeNotices
          notices={draftFacade.notices}
          boardContext={boardContext}
        />
        <div
          data-facade-accent={root["data-facade-accent"]}
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            background: "hsl(var(--background))",
            overflow: "hidden",
            ...root.style,
          }}
        >
          {/* The board, with the editor alongside it */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflow: "hidden",
              display: "flex",
              flexDirection: "row",
            }}
          >
            {/* Facade above board, in whichever proportion is on screen */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
              }}
            >
              {/* Live facade — kept mounted while hidden so its widgets hold state */}
              <div
                style={{
                  flex: showFacade ? 1 : "0 0 0px",
                  minHeight: 0,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                  position: "relative",
                }}
              >
                {/* Hidden rather than unmounted under an open page, and by
                    visibility rather than display, so the list is still
                    scrolled to the article a reader came from. */}
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                    visibility: shownPage ? "hidden" : undefined,
                    ...column,
                  }}
                >
                  {/* Panels no tab claims, on screen whichever tab is chosen.
                      Every panel, for a facade with no tabs at all. */}
                  {shared.length > 0 && (
                    <PanelRow
                      panels={shared}
                      boardContext={boardContext}
                      widthsKey={boardName}
                    />
                  )}
                  {faces.length > 0 && (
                    <FacadeTabBar
                      tabs={faces.map((face) => face.tab)}
                      active={shownFace?.tab.id ?? null}
                      onSelect={setChosenTab}
                    />
                  )}
                  {faces.map((face) => (
                    <PanelRow
                      key={face.tab.id}
                      panels={face.panels}
                      boardContext={boardContext}
                      widthsKey={`${boardName}#${face.tab.id}`}
                      hidden={face.tab.id !== shownFace?.tab.id}
                    />
                  ))}
                </div>
                {/* Every page stays mounted, like a hidden tab: what it reads
                    is still being read while nobody is looking at it. */}
                {pages.length > 0 && (
                  <div
                    ref={pageLayer}
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: shownPage ? "flex" : "none",
                      flexDirection: "column",
                      background: "hsl(var(--background))",
                    }}
                  >
                    <div
                      style={{
                        flex: 1,
                        minHeight: 0,
                        display: "flex",
                        flexDirection: "column",
                        ...column,
                      }}
                    >
                      <DetailBar
                        title={shownPage?.title}
                        back={masterOfPage?.title || "Back"}
                        onBack={details.back}
                      />
                      {pages.map((page) => (
                        <PanelRow
                          key={page.id}
                          panels={panelsOnPage(page.id)}
                          boardContext={boardContext}
                          widthsKey={`${boardName}@${page.id}`}
                          hidden={page.id !== shownPage?.id}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Draggable divider + runtime drawer — always mounted so service UIs stay alive */}
              <div
                onMouseDown={
                  showRuntime && showFacade ? onDividerMouseDown : undefined
                }
                style={{
                  height: showRuntime ? 6 : 0,
                  cursor: showRuntime && showFacade ? "ns-resize" : undefined,
                  background: "hsl(var(--border))",
                  flexShrink: 0,
                  userSelect: "none",
                }}
              />
              <div
                style={{
                  height: !showRuntime
                    ? 0
                    : showFacade
                      ? runtimeHeight
                      : "auto",
                  // Longhand: a changing `flex` would reset the flexShrink
                  // beside it, which React does not write again.
                  flexGrow: showRuntime && !showFacade ? 1 : 0,
                  flexBasis: showRuntime && !showFacade ? "0%" : "auto",
                  minHeight: 0,
                  background: "hsl(var(--muted))",
                  flexShrink: 0,
                  overflow: showRuntime ? "auto" : "hidden",
                }}
              >
                {runtimeContent}
              </div>
            </div>

            {/* Horizontal splitter + editor panel */}
            {showEditor && (
              <>
                <div
                  onMouseDown={onEditorDividerMouseDown}
                  style={{
                    width: 6,
                    flexShrink: 0,
                    cursor: "ew-resize",
                    background: "hsl(var(--border))",
                    userSelect: "none",
                  }}
                />
                <div
                  style={{
                    width: editorWidth,
                    flexShrink: 0,
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <FacadeEditor
                    facade={draftFacade}
                    onChange={changeFacade}
                    kept={!!onFacadeChange}
                  />
                </div>
              </>
            )}
          </div>
        </div>
        </FacadeBoardActionsProvider>
        </FacadeBindingsProvider>
        </FacadePanelNavigationContext.Provider>
      </SwimlaneDragProvider>
    </FacadeStateContext.Provider>
  );
}
