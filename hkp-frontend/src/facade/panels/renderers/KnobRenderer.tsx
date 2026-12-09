import { useMemo, useCallback, useRef } from "react";
import Knob from "hkp-frontend/src/ui-components/Knob";
import { KnobWidget } from "../../types";
import { findService } from "../../boardServices";
import { useFacadeState } from "../../FacadeStateContext";
import { WidgetRendererProps } from "../widgetRegistry";
import { serviceForUserInterface } from "hkp-frontend/src/types";

/** Decimals a step is written with: 0.05 → 2, 1 → 0. */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || Number.isInteger(step)) {
    return 0;
  }
  const text = String(step);
  const exp = text.match(/e-(\d+)$/);
  if (exp) {
    return Number(exp[1]);
  }
  return text.split(".")[1]?.length ?? 0;
}

/** The nearest multiple of `step`, kept within min … max, without float noise. */
export function snapToStep(value: number, step: number, min: number, max: number): number {
  const s = step > 0 ? step : 1;
  const snapped = Math.round(value / s) * s;
  const clamped = Math.min(max, Math.max(min, snapped));
  return Number(clamped.toFixed(stepDecimals(s)));
}

export function applyValue(template: unknown, value: number): unknown {
  if (typeof template === "string") {
    return template.replace(/\{\{value\}\}/g, String(value));
  }
  if (Array.isArray(template)) {
    return template.map((item) => applyValue(item, value));
  }
  return template;
}

export function KnobRenderer({
  widget,
  boardContext,
  panelContext,
}: WidgetRendererProps<KnobWidget>) {
  const service = useMemo(
    () =>
      serviceForUserInterface(
        findService(boardContext, widget.action.serviceUuid),
      ),
    [boardContext, widget.action.serviceUuid],
  );

  // A panel holds knob positions under this key. Two knobs driving the same
  // service — cols and rows of one image, say — are one service uuid and two
  // positions, so the key is the knob's own id where it has one.
  const knobKey = widget.id ?? widget.action.serviceUuid;
  const { markBoardChanged } = boardContext;
  // Configures directly rather than through executeActions, so it says what it
  // sent itself.
  const { recordSend } = useFacadeState();

  const value = panelContext.knobValues[knobKey] ?? widget.defaultValue;
  const step = widget.step && widget.step > 0 ? widget.step : 1;
  const shown = snapToStep(value, step, widget.min, widget.max);
  // The knob turns smoothly; what it says only changes a step at a time, so
  // a turn within one step sends nothing.
  const lastSent = useRef<number | undefined>(undefined);

  const handleChange = useCallback(
    (v: number) => {
      panelContext.onKnobChange(knobKey, v);
      const snapped = snapToStep(v, step, widget.min, widget.max);
      if (!service || snapped === lastSent.current) {
        return;
      }
      lastSent.current = snapped;
      const configure: Record<string, unknown> = {};
      for (const [k, tmpl] of Object.entries(widget.action.configure)) {
        configure[k] = applyValue(tmpl, snapped);
      }
      recordSend?.({
        service: widget.action.serviceUuid,
        verb: "configure",
        payload: configure,
      });
      service.configure(configure);
      markBoardChanged?.();
    },
    [
      service,
      widget.action.serviceUuid,
      widget.action.configure,
      knobKey,
      panelContext,
      step,
      widget.min,
      widget.max,
      markBoardChanged,
      recordSend,
    ],
  );

  const unit = widget.unit ?? "";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
      }}
    >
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
      <Knob
        value={value}
        min={widget.min}
        max={widget.max}
        width={widget.width}
        height={widget.height}
        markers={widget.markers}
        onChange={handleChange}
      />
      {(widget.showValue ?? true) && (
        <div
          style={{
            fontSize: 22,
            fontWeight: 700,
            fontFamily: "monospace",
            color: "hsl(var(--foreground))",
            letterSpacing: "-0.02em",
          }}
        >
          {shown.toFixed(stepDecimals(step))}
          {unit && (
            <span
              style={{
                fontSize: 13,
                fontWeight: 500,
                marginLeft: 3,
                color: "hsl(var(--muted-foreground))",
              }}
            >
              {unit}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
