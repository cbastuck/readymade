import { useState } from "react";
import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import Button from "hkp-frontend/src/ui-components/Button";
import Switch from "hkp-frontend/src/ui-components/Switch";
import InputField from "hkp-frontend/src/components/shared/InputField";
import EpicyclesView from "./epicycles/EpicyclesView";

type PanelState = {
  playing: boolean;
  speed: number;
  circles: number;
  showOriginal: boolean;
  showEpicycles: boolean;
  penLift: boolean;
  loop: boolean;
};

export default function EpicyclesUI(props: ServiceUIProps) {
  const { service } = props;
  const [state, setState] = useState<PanelState>({
    playing: true,
    speed: 1,
    circles: 0,
    showOriginal: true,
    showEpicycles: true,
    penLift: true,
    loop: false,
  });

  const update = (patch: Partial<PanelState> & { restart?: boolean }) => {
    const { restart: _restart, ...rest } = patch;
    setState((prev) => ({ ...prev, ...rest }));
    service.configure(patch);
  };

  const merge = (s: Partial<PanelState>) => setState((prev) => ({ ...prev, ...s }));

  return (
    <ServiceUI {...props} onInit={merge} onNotification={merge}>
      <div className="flex flex-col gap-2" style={{ width: 440 }}>
        <EpicyclesView service={service} height={260} />
        <div className="flex flex-row gap-2">
          <Button className="text-xs" onClick={() => update({ playing: !state.playing })}>
            {state.playing ? "Pause" : "Play"}
          </Button>
          <Button className="text-xs" onClick={() => update({ restart: true })}>
            Restart
          </Button>
        </div>
        <InputField
          label="Circles"
          value={String(state.circles)}
          unit={state.circles > 0 ? "" : "auto"}
          onChange={(v) => update({ circles: Math.max(0, Number(v) || 0) })}
        />
        <InputField
          label="Speed"
          value={String(state.speed)}
          unit="×"
          onChange={(v) => update({ speed: Number(v) || 1 })}
        />
        <div className="grid grid-cols-2 gap-1">
          <Switch
            title="Original"
            checked={state.showOriginal}
            onCheckedChange={(showOriginal) => update({ showOriginal })}
          />
          <Switch
            title="Circles"
            checked={state.showEpicycles}
            onCheckedChange={(showEpicycles) => update({ showEpicycles })}
          />
          <Switch
            title="Pen lift"
            checked={state.penLift}
            onCheckedChange={(penLift) => update({ penLift })}
          />
          <Switch
            title="Loop"
            checked={state.loop}
            onCheckedChange={(loop) => update({ loop })}
          />
        </div>
      </div>
    </ServiceUI>
  );
}
