import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ColorPicker } from "hkp-frontend/src/ui-components/ColorPicker";
import { serviceForUserInterface } from "hkp-frontend/src/types";
import { ColorPickerWidget } from "../../types";
import { findService } from "../../boardServices";
import { useFacadeState } from "../../FacadeStateContext";
import { WidgetRendererProps } from "../widgetRegistry";
import { useNotificationValue } from "./StatusIndicatorRenderer";

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value.trim());
}

/** Fills "{{value}}" with the colour, wherever it occurs in the payload. */
export function applyColor(template: unknown, color: string): unknown {
  if (typeof template === "string") {
    return template.replace(/\{\{value\}\}/g, color);
  }
  if (Array.isArray(template)) {
    return template.map((item) => applyColor(item, color));
  }
  if (template && typeof template === "object") {
    return Object.fromEntries(
      Object.entries(template).map(([k, v]) => [k, applyColor(v, color)]),
    );
  }
  return template;
}

export function ColorPickerRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<ColorPickerWidget>) {
  const service = useMemo(
    () => serviceForUserInterface(findService(boardContext, widget.action.serviceUuid)),
    [boardContext, widget.action.serviceUuid],
  );
  const { markBoardChanged } = boardContext;
  // Configures directly rather than through executeActions, so it says what it
  // sent itself.
  const { recordSend } = useFacadeState();

  const reported = useNotificationValue(boardContext, widget.source);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const lastSent = useRef<string | undefined>(undefined);

  // A colour the service reports that this widget did not send — another
  // widget, the panel, a restored board — replaces what was picked here.
  useEffect(() => {
    if (isHexColor(reported) && reported !== lastSent.current) {
      setPicked(undefined);
    }
  }, [reported]);

  const shown =
    picked ?? (isHexColor(reported) ? reported : undefined) ?? widget.defaultValue ?? "#ffffff";

  // Dragging the picker changes the colour on every pointer move; only the
  // latest of each animation frame is sent.
  const pending = useRef<string | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (frame.current !== undefined) {
      cancelAnimationFrame(frame.current);
    }
  }, []);

  const send = useCallback(
    (color: string) => {
      lastSent.current = color;
      if (!service) {
        return;
      }
      const configure = applyColor(widget.action.configure, color) as Record<string, unknown>;
      recordSend?.({
        service: widget.action.serviceUuid,
        verb: "configure",
        payload: configure,
      });
      service.configure(configure);
      markBoardChanged?.();
    },
    [service, widget.action.configure, widget.action.serviceUuid, recordSend, markBoardChanged],
  );

  const onChange = useCallback(
    (value: string) => {
      setPicked(value);
      // The hex field passes on what is being typed; only a whole colour is sent.
      if (!isHexColor(value)) {
        return;
      }
      pending.current = value.trim().toLowerCase();
      if (frame.current === undefined) {
        frame.current = requestAnimationFrame(() => {
          frame.current = undefined;
          if (pending.current) {
            send(pending.current);
          }
        });
      }
    },
    [send],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
      {widget.label && (
        <div
          style={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "hsl(var(--muted-foreground))",
          }}
        >
          {widget.label}
        </div>
      )}
      <ColorPicker
        value={shown}
        onChange={onChange}
        palette={widget.palette}
        aria-label={widget.label ? `${widget.label} colour` : "Colour"}
        className="h-9 w-9 shrink-0 rounded-full"
      />
      <div
        style={{
          fontSize: 11,
          fontFamily: "monospace",
          color: "hsl(var(--muted-foreground))",
        }}
      >
        {shown}
      </div>
    </div>
  );
}
