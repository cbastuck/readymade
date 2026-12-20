import React, { useRef, useState } from "react";
import {
  mapPointerToPlugin,
  RemotePluginParameter,
  RemoteUiInputEvent,
  resolveBaseUrl,
} from "./RemotePluginUI";

export type RemotePluginUIViewState = {
  url: string;
  mount: string;
  fps: number;
  format: "jpeg" | "png";
  active: boolean;
  frameUrl: string | null;
  width: number;
  height: number;
  pluginName: string;
  parameters: RemotePluginParameter[];
  error: string;
};

type Props = {
  state: RemotePluginUIViewState;
  configure: (payload: Record<string, unknown>) => void;
};

function readModifiers(e: {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}) {
  return {
    shift: e.shiftKey,
    alt: e.altKey,
    ctrl: e.ctrlKey,
    meta: e.metaKey,
  };
}

const controlButtonStyle: React.CSSProperties = {
  padding: "5px 10px",
  borderRadius: 6,
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: "hsl(var(--border))",
  backgroundColor: "hsl(var(--card))",
  color: "hsl(var(--foreground))",
  fontSize: 12,
  fontFamily: "monospace",
  cursor: "pointer",
};

const selectStyle: React.CSSProperties = {
  padding: "4px 6px",
  borderRadius: 6,
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: "hsl(var(--border))",
  backgroundColor: "hsl(var(--card))",
  color: "hsl(var(--foreground))",
  fontSize: 12,
  fontFamily: "monospace",
};

export default function RemotePluginUIViewport({ state, configure }: Props) {
  const [showParams, setShowParams] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const isDraggingRef = useRef(false);
  const lastMoveSentRef = useRef(0);

  const sendInput = (event: RemoteUiInputEvent) => {
    configure({ command: { action: "sendInput", event } });
  };

  const mapEventCoords = (clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img) {
      return { x: 0, y: 0 };
    }
    const rect = img.getBoundingClientRect();
    const targetW = state.width || img.naturalWidth || rect.width;
    const targetH = state.height || img.naturalHeight || rect.height;
    return mapPointerToPlugin(clientX, clientY, rect, targetW, targetH);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    e.preventDefault();
    e.currentTarget.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events in tests may not have an active pointerId.
    }
    isDraggingRef.current = true;
    const { x, y } = mapEventCoords(e.clientX, e.clientY);
    sendInput({
      type: "mouseDown",
      x,
      y,
      button: e.button,
      clickCount: Math.max(1, e.detail || 1),
      modifiers: readModifiers(e),
    });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!isDraggingRef.current) {
      return;
    }
    const now = performance.now();
    if (now - lastMoveSentRef.current < 35) {
      return;
    }
    lastMoveSentRef.current = now;
    const { x, y } = mapEventCoords(e.clientX, e.clientY);
    sendInput({
      type: "mouseMove",
      x,
      y,
      modifiers: readModifiers(e),
    });
  };

  const finishPointer = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!isDraggingRef.current) {
      return;
    }
    isDraggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer wasn't captured.
    }
    const { x, y } = mapEventCoords(e.clientX, e.clientY);
    sendInput({
      type: "mouseUp",
      x,
      y,
      button: e.button,
      clickCount: Math.max(1, e.detail || 1),
      modifiers: readModifiers(e),
    });
  };

  const onWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    e.preventDefault();
    const { x, y } = mapEventCoords(e.clientX, e.clientY);
    sendInput({
      type: "scroll",
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      modifiers: readModifiers(e),
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLImageElement>) => {
    e.preventDefault();
    sendInput({
      type: "keyDown",
      key: e.key.length === 1 ? e.key : "",
      keyCode: e.keyCode,
      modifiers: readModifiers(e),
    });
  };

  const onKeyUp = (e: React.KeyboardEvent<HTMLImageElement>) => {
    e.preventDefault();
    sendInput({
      type: "keyUp",
      key: e.key.length === 1 ? e.key : "",
      keyCode: e.keyCode,
      modifiers: readModifiers(e),
    });
  };

  const resolvedUrl = resolveBaseUrl(state.url, state.mount);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
        }}
      >
        <button
          type="button"
          style={controlButtonStyle}
          onClick={() => configure({ active: !state.active })}
        >
          {state.active ? "Pause UI" : "Live UI"}
        </button>
        <button
          type="button"
          style={controlButtonStyle}
          onClick={() => configure({ command: { action: "refresh" } })}
        >
          Refresh
        </button>
        <select
          style={selectStyle}
          value={state.fps}
          onChange={(e) => configure({ fps: Number(e.target.value) })}
          aria-label="FPS"
        >
          <option value={2}>2 FPS</option>
          <option value={5}>5 FPS</option>
          <option value={10}>10 FPS</option>
        </select>
        <select
          style={selectStyle}
          value={state.format}
          onChange={(e) =>
            configure({ format: e.target.value as "jpeg" | "png" })
          }
          aria-label="Image format"
        >
          <option value="jpeg">JPEG</option>
          <option value="png">PNG</option>
        </select>
        {state.parameters.length > 0 && (
          <button
            type="button"
            style={{ ...controlButtonStyle, marginLeft: "auto" }}
            onClick={() => setShowParams((v) => !v)}
          >
            {showParams
              ? "Hide Params"
              : `Params (${state.parameters.length})`}
          </button>
        )}
      </div>

      <div
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "rgba(0, 0, 0, 0.85)",
          borderRadius: 6,
          border: "1px solid hsl(var(--border))",
          overflow: "hidden",
          minHeight: 240,
        }}
      >
        {state.frameUrl ? (
          <img
            ref={imgRef}
            src={state.frameUrl}
            alt={
              state.pluginName
                ? `${state.pluginName} UI`
                : "Remote Plugin UI"
            }
            draggable={false}
            tabIndex={0}
            style={{
              maxWidth: "100%",
              height: "auto",
              display: "block",
              userSelect: "none",
              cursor: "crosshair",
              outline: "none",
              touchAction: "none",
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={onWheel}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
          />
        ) : (
          <div
            style={{
              fontSize: 12,
              opacity: 0.7,
              padding: 24,
              textAlign: "center",
              color: "#e5e7eb",
            }}
          >
            {!resolvedUrl
              ? "Waiting for remote instrument endpoint…"
              : state.active
                ? "Waiting for plugin UI frame…"
                : "Paused. Click Live UI to see the plugin."}
          </div>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 12,
          opacity: 0.7,
          gap: 8,
        }}
      >
        <span>
          {state.pluginName || "Plugin UI"}
          {state.width > 0 && state.height > 0
            ? ` · ${state.width}×${state.height}`
            : ""}
        </span>
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            maxWidth: "60%",
            fontFamily: "monospace",
          }}
        >
          {resolvedUrl || state.url}
        </span>
      </div>

      {showParams && state.parameters.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            maxHeight: 220,
            overflowY: "auto",
            borderTop: "1px solid hsl(var(--border))",
            paddingTop: 8,
          }}
        >
          {state.parameters.map((param) => (
            <div
              key={param.address}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
              }}
            >
              <span
                style={{
                  width: 140,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={param.name}
              >
                {param.name || param.identifier}
              </span>
              {param.strings && param.strings.length > 0 ? (
                <select
                  style={{ ...selectStyle, flex: 1 }}
                  value={Math.round(param.value)}
                  onChange={(e) =>
                    configure({
                      command: {
                        action: "setParameter",
                        address: param.address,
                        value: Number(e.target.value),
                      },
                    })
                  }
                >
                  {param.strings.map((label, idx) => (
                    <option key={idx} value={param.min + idx}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="range"
                  style={{ flex: 1 }}
                  min={param.min}
                  max={param.max}
                  step={Math.abs(param.max - param.min) <= 1 ? 0.01 : 0.1}
                  value={param.value}
                  onChange={(e) =>
                    configure({
                      command: {
                        action: "setParameter",
                        address: param.address,
                        value: Number(e.target.value),
                      },
                    })
                  }
                />
              )}
              <span
                style={{
                  width: 68,
                  textAlign: "right",
                  fontFamily: "monospace",
                  opacity: 0.8,
                }}
              >
                {Number.isInteger(param.value)
                  ? param.value
                  : param.value.toFixed(2)}
                {param.unit ? ` ${param.unit}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      {state.error && (
        <div
          style={{
            fontSize: 12,
            color: "#ef4444",
            wordBreak: "break-word",
          }}
        >
          {state.error}
        </div>
      )}
    </div>
  );
}
