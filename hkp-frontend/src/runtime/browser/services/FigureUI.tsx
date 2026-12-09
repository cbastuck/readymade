import { useState } from "react";
import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import Button from "hkp-frontend/src/ui-components/Button";
import InputField from "hkp-frontend/src/components/shared/InputField";
import SelectorField from "hkp-frontend/src/components/shared/SelectorField";
import { FIGURE_TITLES, FigureName } from "./figure-names";

type PanelState = {
  figure: FigureName;
  frames: number;
};

export default function FigureUI(props: ServiceUIProps) {
  const { service } = props;
  const [state, setState] = useState<PanelState>({ figure: "stickman", frames: 16 });

  const merge = (s: Partial<PanelState>) => setState((prev) => ({ ...prev, ...s }));

  const update = (patch: Partial<PanelState>) => {
    merge(patch);
    service.configure(patch);
  };

  // Draws from the panel the way an input from the pipeline would.
  const draw = () => {
    const result = (service as any).process(undefined);
    if (result) {
      service.app.next(service, result);
    }
  };

  return (
    <ServiceUI {...props} onInit={merge} onNotification={merge}>
      <div className="flex flex-col gap-2" style={{ minWidth: 240 }}>
        <SelectorField
          label="Figure"
          options={FIGURE_TITLES}
          value={state.figure}
          onChange={({ value }) => update({ figure: value as FigureName })}
        />
        <InputField
          label="Frames"
          value={String(state.frames)}
          onChange={(v) => update({ frames: Number(v) || state.frames })}
        />
        <Button className="text-xs" onClick={draw}>
          Draw
        </Button>
      </div>
    </ServiceUI>
  );
}
