import { useContext, useState } from "react";
import { toast } from "sonner";

import {
  isRuntimeRestClassType,
  isRuntimeBrowserClassType,
  isRuntimeConfiguration,
  RuntimeConfiguration,
  withoutSession,
  RuntimeClass,
  RuntimeDescriptor,
  toCanonicalRuntimeClassType,
} from "hkp-frontend/src/types";
import Editable from "hkp-frontend/src/ui-components/Editable";
import { BoardCtx } from "hkp-frontend/src/BoardContext";
import { useThemeControl } from "hkp-frontend/src/ui-components/ThemeContext";
import { withoutLiveState } from "hkp-frontend/src/runtime/board/live";
import { bakeAddressing } from "hkp-frontend/src/runtime/board/remote";
import { resolveTemplateVarsInObject } from "hkp-frontend/src/templateVars";
import { runRuntime } from "hkp-frontend/src/core/play";

import RunParamsDialog from "./RunParamsDialog";
import RuntimeSettings from "./RuntimeSettings";
import RuntimeConfigurationDialog from "./RuntimeConfigurationDialog";
import ShareAsQRDialog from "./ShareAsQRDialog";
import MoveRuntimeDialog from "./MoveRuntimeDialog";
import { SelectionBar } from "./WrapSelection";
import { useSelection } from "hkp-frontend/src/selection/SelectionContext";

type Props = {
  runtime: RuntimeDescriptor;
  isExpanded?: boolean;
  wrapServices?: boolean;
  backgroundColor?: string;
  onExpand: (isExpanded: boolean) => void;
  onWrapServices: (isWrapped: boolean) => void;
  onSave: () => void;
};

export default function RuntimeHeader({
  runtime,
  isExpanded,
  wrapServices,
  backgroundColor,
  onExpand,
  onWrapServices,
  onSave,
}: Props) {
  const [showRunWithParams, setShowRunWithParams] = useState(false);
  const [isRuntimeConfigOpen, setIsRuntimeConfigOpen] = useState(false);
  const [enrichedConfig, setEnrichedConfig] =
    useState<RuntimeConfiguration | null>(null);
  const [shareAsQRSource, setShareAsQRSource] = useState<object | null>(null);
  const [isMoveOpen, setIsMoveOpen] = useState(false);

  const { name, id: runtimeId } = runtime;
  const boardContext = useContext(BoardCtx);
  const { themeName, densityId } = useThemeControl();
  const isPlayground = themeName === "playground";
  const compact = densityId === "compact";

  const runtimeTypeBadge = isRuntimeBrowserClassType(runtime.type)
    ? "browser"
    : isRuntimeRestClassType(runtime.type)
      ? "rest"
      : toCanonicalRuntimeClassType(runtime.type);
  // Which server a remote runtime lives on — the `rest` badge alone does not
  // tell a node runtime from a python one.
  const serverBadge = (
    boardContext?.scopes[runtimeId] as { server?: string } | undefined
  )?.server;
  // The services picked in this runtime, still on it and in its order.
  const selection = useSelection();
  const picked =
    selection?.selectedServices?.runtimeId === runtimeId
      ? (boardContext?.services[runtimeId] ?? [])
          .map((svc) => svc.uuid)
          .filter((uuid) => selection.selectedServices!.uuids.includes(uuid))
      : [];
  const onChangeName = (newName: string) =>
    boardContext?.setRuntimeName(runtimeId, newName);

  /**
   * Runs the runtime from the top, with whatever the caller passes as the
   * input to its first service.
   *
   * Nothing passed means nothing on the input, and that is not the same as an
   * empty object. A service that answers an empty input with its own
   * configuration — `http-client` sends its configured body — is handed `{}`
   * as the payload instead, and sends that: a request whose body is `{}`,
   * which is exactly the configuration the panel says it is not using.
   */
  const runWithParams = (params?: unknown) => {
    if (boardContext) {
      runRuntime(boardContext, runtimeId, params);
    }
    if (showRunWithParams) {
      setShowRunWithParams(false);
    }
  };

  const onProcess = (withParams?: boolean) => {
    if (withParams) {
      setShowRunWithParams(true);
    } else {
      runWithParams();
    }
  };

  const onClear = () => {
    boardContext?.removeAllServices(runtime);
  };

  const onWrapInSubService =
    isRuntimeRestClassType(runtime.type) ||
    isRuntimeBrowserClassType(runtime.type)
      ? () => {
          const uuids = (boardContext?.services[runtimeId] ?? []).map(
            (svc) => svc.uuid,
          );
          if (!boardContext || uuids.length === 0) {
            return;
          }
          boardContext
            .wrapServices(runtimeId, uuids, { name: "SubService" })
            .catch((err) =>
              toast.error("Could not wrap the services", {
                description: err.message,
              }),
            );
        }
      : undefined;

  const onDelete = () => {
    boardContext?.removeRuntime(runtime);
  };

  // The runtime servers this client keeps, once each. A runtime is moved only
  // between them, and a unit's runtime not at all: it is placed through the
  // unit.
  const address = (url?: string) => (url ?? "").replace(/\/+$/, "");
  const engines = boardContext?.availableRuntimeEngines ?? [];
  const servers = engines.filter(
    (engine, index) =>
      isRuntimeRestClassType(engine.type) &&
      !!engine.url &&
      engines.findIndex((e) => address(e.url) === address(engine.url)) === index,
  );
  const canMove =
    isRuntimeRestClassType(runtime.type) &&
    !runtime.unit &&
    servers.some((server) => address(server.url) !== address(runtime.url));

  // Throws to the dialog, which says why beside the server it was meant for.
  const moveTo = async (target: RuntimeClass) => {
    if (!boardContext) {
      return;
    }
    const from =
      servers.find((server) => address(server.url) === address(runtime.url))
        ?.name ?? runtime.url;
    const { leftBehind } = await boardContext.moveRuntime(runtimeId, target);
    toast.success(`“${name}” moved to ${target.name}`);
    if (leftBehind) {
      toast.warning(`“${name}” could not be removed from ${from}`, {
        description: `It may still be running there: ${leftBehind}`,
      });
    }
  };

  const onShareAsQR = async () => {
    if (!boardContext) {
      return;
    }
    const scope = boardContext.scopes[runtimeId];
    const api =
      boardContext.runtimeApis[runtime.type] ||
      boardContext.runtimeApis[toCanonicalRuntimeClassType(runtime.type)];
    if (!scope || !api) {
      return;
    }

    const currentServices = boardContext.services[runtimeId] || [];
    const servicesWithState = await Promise.all(
      currentServices.map(async (svc) => {
        const state = withoutLiveState(
          await api.getServiceConfig(scope, svc),
        );
        return {
          uuid: svc.uuid,
          serviceId: svc.serviceId,
          serviceName: svc.serviceName,
          state,
        };
      }),
    );

    // Build a self-contained single-runtime board JSON for the import link,
    // then resolve all template variables (e.g. HKP_RUNTIME_HOST) so the
    // exported board contains concrete values the partner device can use.
    const boardSource = {
      boardName: runtime.name,
      runtimes: [{ id: runtime.id, name: runtime.name, type: runtime.type }],
      services: { [runtime.id]: servicesWithState },
    };
    // Only this one runtime travels, so any mount reference pointing at another
    // one has to be baked into a concrete address here or it never resolves on
    // the receiving device. The coordinator still sees the whole board.
    setShareAsQRSource(
      resolveTemplateVarsInObject(
        boardContext.coordinator.resolveMountsInBoard(boardSource),
      ),
    );
  };

  const builtCustomActions = (runtime.customActions ?? []).map((action) => ({
    name: action.name,
    onClick: async () => {
      if (!boardContext) {
        return;
      }
      const scope = boardContext.scopes[runtimeId];
      const api =
        boardContext.runtimeApis[runtime.type] ||
        boardContext.runtimeApis[toCanonicalRuntimeClassType(runtime.type)];
      if (!scope || !api) {
        return;
      }

      const currentServices = boardContext.services[runtimeId] || [];

      let runtimeSource: any;
      if (action.sourceServiceId) {
        const sourceSvc = currentServices.find(
          (s) => s.uuid === action.sourceServiceId,
        );
        runtimeSource = sourceSvc
          ? withoutLiveState(await api.getServiceConfig(scope, sourceSvc))
          : {};
      } else {
        const servicesWithState = await Promise.all(
          currentServices.map(async (svc) => {
            const state = withoutLiveState(
          await api.getServiceConfig(scope, svc),
        );
            return {
              uuid: svc.uuid,
              serviceId: svc.serviceId,
              serviceName: svc.serviceName,
              state,
            };
          }),
        );
        // Handed to another runtime as a concrete thing, so the address a
        // remote's name resolved to here travels in place of the name.
        runtimeSource = {
          runtime: bakeAddressing(withoutSession(runtime)),
          services: servicesWithState,
        };
      }

      const targetRuntime = boardContext.runtimes?.find(
        (r) => r.id === action.targetRuntimeId,
      );
      if (!targetRuntime) {
        return;
      }
      const targetScope = boardContext.scopes[action.targetRuntimeId];
      const targetApi =
        boardContext.runtimeApis[targetRuntime.type] ||
        boardContext.runtimeApis[
          toCanonicalRuntimeClassType(targetRuntime.type)
        ];
      if (targetScope && targetApi) {
        targetApi.processRuntime(targetScope, runtimeSource, null);
      }
    },
  }));

  const onConfiguration = async () => {
    const scope = boardContext?.scopes[runtimeId];
    const api =
      boardContext?.runtimeApis[runtime.type] ||
      boardContext?.runtimeApis[toCanonicalRuntimeClassType(runtime.type)];
    const rawServices = boardContext?.services[runtime.id] || [];
    const enrichedServices = await Promise.all(
      rawServices.map(async (svc) => {
        const state =
          scope && api
            ? withoutLiveState(await api.getServiceConfig(scope, svc))
            : undefined;
        return {
          uuid: svc.uuid,
          serviceId: svc.serviceId,
          serviceName: svc.serviceName,
          state,
        };
      }),
    );
    setEnrichedConfig({ runtime: withoutSession(runtime), services: enrichedServices });
    setIsRuntimeConfigOpen(true);
  };

  const onApplyRuntimeConfig = (
    newConfig: string | object,
    closeDialog = true,
  ) => {
    const config =
      typeof newConfig === "string" ? JSON.parse(newConfig) : newConfig;
    if (isRuntimeConfiguration(config)) {
      boardContext?.updateRuntime(runtime.id, config);
      if (closeDialog) {
        setIsRuntimeConfigOpen(false);
      }
    } else {
      throw new Error("Invalid runtime configuration");
    }
  };

  const runtimeConfig: RuntimeConfiguration = {
    runtime: withoutSession(runtime),
    services: boardContext?.services[runtime.id] || [],
  };

  return (
    <div
      className={`flex items-center gap-3 pl-2 cursor-move w-full overflow-clip ${
        compact ? "py-1" : "py-2"
      }`}
      style={{ backgroundColor }}
    >
      <div className="flex items-end gap-3 px-2 mr-auto">
        <RuntimeSettings
          runtime={runtime}
          isExpanded={isExpanded}
          wrapServices={wrapServices}
          onExpand={onExpand}
          onWrapServices={onWrapServices}
          onProcess={onProcess}
          onClear={onClear}
          onDelete={onDelete}
          onConfiguration={onConfiguration}
          onSave={onSave}
          onWrapInSubService={onWrapInSubService}
          onShareAsQR={onShareAsQR}
          customActions={builtCustomActions}
          onMove={canMove ? () => setIsMoveOpen(true) : undefined}
        />
        <div className="flex gap-2">
          <Editable
            className={isPlayground ? "hkp-rt-name" : "text-base-plus"}
            id={`runtime-name-${runtimeId}`}
            value={name}
            title={runtimeId}
            onChange={onChangeName}
          />

          {isPlayground && (
            <span className="hkp-rt-badge">{runtimeTypeBadge}</span>
          )}
          {isPlayground && serverBadge && (
            <span className="hkp-rt-badge" title={runtime.url}>
              {serverBadge}
            </span>
          )}
        </div>
      </div>

      {picked.length > 1 && (
        <SelectionBar runtimeId={runtimeId} uuids={picked} />
      )}

      <RunParamsDialog
        open={showRunWithParams}
        onClose={() => setShowRunWithParams(false)}
        onRun={runWithParams}
      />

      <RuntimeConfigurationDialog
        isOpen={isRuntimeConfigOpen}
        onClose={() => setIsRuntimeConfigOpen(false)}
        // The live runtime rather than the one captured on open: a change the
        // dialog applies without closing (the color) must show in the JSON the
        // dialog applies next.
        config={enrichedConfig ? { ...enrichedConfig, runtime } : runtimeConfig}
        onApply={onApplyRuntimeConfig}
      />

      <MoveRuntimeDialog
        isOpen={isMoveOpen}
        runtime={runtime}
        servers={servers}
        onMove={moveTo}
        onClose={() => setIsMoveOpen(false)}
      />

      <ShareAsQRDialog
        isOpen={shareAsQRSource !== null}
        runtimeSource={shareAsQRSource}
        onClose={() => setShareAsQRSource(null)}
      />
    </div>
  );
}
