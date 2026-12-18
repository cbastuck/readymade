import { useCallback, useState } from "react";
import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import RemotePluginUIViewport, {
  RemotePluginUIViewState,
} from "./RemotePluginUIViewport";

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

export function mergeRemotePluginUIState(
  prev: RemotePluginUIViewState,
  update: any,
): RemotePluginUIViewState {
  if (!update || typeof update !== "object") {
    return prev;
  }
  const next: RemotePluginUIViewState = {
    url: typeof update.url === "string" ? update.url : prev.url,
    mount:
      typeof update.__hkpMount === "string" ? update.__hkpMount : prev.mount,
    fps: typeof update.fps === "number" ? update.fps : prev.fps,
    format:
      update.format === "jpeg" || update.format === "png"
        ? update.format
        : prev.format,
    active: typeof update.active === "boolean" ? update.active : prev.active,
    frameUrl:
      typeof update.frameUrl === "string" || update.frameUrl === null
        ? update.frameUrl
        : prev.frameUrl,
    width: typeof update.width === "number" ? update.width : prev.width,
    height: typeof update.height === "number" ? update.height : prev.height,
    pluginName:
      typeof update.pluginName === "string"
        ? update.pluginName
        : prev.pluginName,
    parameters: Array.isArray(update.parameters)
      ? update.parameters
      : prev.parameters,
    error: typeof update.error === "string" ? update.error : prev.error,
  };
  if (
    prev.url === next.url &&
    prev.mount === next.mount &&
    prev.fps === next.fps &&
    prev.format === next.format &&
    prev.active === next.active &&
    prev.frameUrl === next.frameUrl &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.pluginName === next.pluginName &&
    prev.parameters === next.parameters &&
    prev.error === next.error
  ) {
    return prev;
  }
  return next;
}

export default function RemotePluginUIView(props: ServiceUIProps) {
  const { service } = props;
  const [state, setState] = useState<RemotePluginUIViewState>(INITIAL_STATE);

  const onUpdate = useCallback((incoming: any) => {
    setState((prev) => mergeRemotePluginUIState(prev, incoming));
  }, []);

  const onInit = useCallback(
    (initial: any) => {
      onUpdate(initial);
      service.configure({ command: { action: "sync" } });
    },
    [onUpdate, service],
  );

  return (
    <ServiceUI
      {...props}
      onInit={onInit}
      onNotification={onUpdate}
      initialSize={{ width: 580, height: 480 }}
    >
      <RemotePluginUIViewport
        state={state}
        configure={(payload) => service.configure(payload)}
      />
    </ServiceUI>
  );
}
