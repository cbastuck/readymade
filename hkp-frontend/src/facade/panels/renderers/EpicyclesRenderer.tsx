import { useMemo } from "react";
import { EpicyclesWidget } from "../../types";
import { findService } from "../../boardServices";
import { WidgetRendererProps } from "../widgetRegistry";
import { serviceForUserInterface } from "hkp-frontend/src/types";
import EpicyclesView from "hkp-frontend/src/runtime/browser/services/epicycles/EpicyclesView";

export function EpicyclesRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<EpicyclesWidget>) {
  const service = useMemo(
    () => serviceForUserInterface(findService(boardContext, widget.serviceUuid)),
    [boardContext, widget.serviceUuid],
  );

  return (
    <EpicyclesView
      service={service}
      width={widget.width ?? "100%"}
      height={widget.height ?? 420}
      style={{ border: "1px solid hsl(var(--border))" }}
    />
  );
}
