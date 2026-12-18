import { useEffect, useMemo, useState } from "react";
import { RemotePluginUIWidget } from "../../types";
import { findService } from "../../boardServices";
import { WidgetRendererProps } from "../widgetRegistry";
import RemotePluginUIViewport, {
  RemotePluginUIViewState,
} from "hkp-frontend/src/runtime/browser/services/RemotePluginUIViewport";
import { mergeRemotePluginUIState } from "hkp-frontend/src/runtime/browser/services/RemotePluginUIView";

const INITIAL_STATE: RemotePluginUIViewState = {
  url: "",
  mount: "",
  fps: 5,
  format: "jpeg",
  active: true,
  frameUrl: null,
  width: 0,
  height: 0,
  pluginName: "",
  parameters: [],
  error: "",
};

export function RemotePluginUIRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<RemotePluginUIWidget>) {
  const [state, setState] = useState<RemotePluginUIViewState>(INITIAL_STATE);

  const service = useMemo(
    () => findService(boardContext, widget.serviceUuid),
    [boardContext.scopes, boardContext.services, widget.serviceUuid],
  );

  useEffect(() => {
    if (!service?.app) {
      return;
    }

    const handler = (notification: any) => {
      if (notification?.__internal) {
        return;
      }
      setState((prev) => mergeRemotePluginUIState(prev, notification));
    };

    service.app.registerNotificationTarget?.(service, handler);

    service.getConfiguration?.().then?.((initial: any) => {
      setState((prev) => mergeRemotePluginUIState(prev, initial));
      service.configure?.({ command: { action: "sync" } });
    });

    return () => {
      service.app.unregisterNotificationTarget?.(service, handler);
    };
  }, [service]);

  return (
    <RemotePluginUIViewport
      state={state}
      configure={(payload) => service?.configure?.(payload)}
    />
  );
}
