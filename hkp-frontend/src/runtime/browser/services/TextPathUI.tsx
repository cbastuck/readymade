import { useState } from "react";
import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import InputField from "hkp-frontend/src/components/shared/InputField";
import SelectorField from "hkp-frontend/src/components/shared/SelectorField";
import RadioGroup from "hkp-frontend/src/ui-components/RadioGroup";
import Switch from "hkp-frontend/src/ui-components/Switch";
import type { OutlineFont, PictureInk, TextPathMode } from "./text-path-modes";

type PanelState = {
  mode: TextPathMode;
  font: OutlineFont;
  words: boolean;
  wrap: number;
  flourish: boolean;
  text: string;
  threshold: number;
  ink: PictureInk;
  detail: number;
  picture: string;
};

export default function TextPathUI(props: ServiceUIProps) {
  const { service } = props;
  const [state, setState] = useState<PanelState>({
    mode: "handwriting",
    font: "serif",
    words: true,
    wrap: 16,
    flourish: true,
    text: "",
    threshold: 0,
    ink: "auto",
    detail: 24,
    picture: "",
  });

  const update = (patch: Partial<PanelState>) => {
    setState((prev) => ({ ...prev, ...patch }));
    service.configure(patch);
  };

  // Writes from the panel the way an input from the pipeline would, and hands
  // the result on.
  const write = (text: string) => {
    const result = (service as any).process(text);
    if (result) {
      service.app.next(service, result);
    }
  };

  return (
    <ServiceUI
      {...props}
      onInit={(s: Partial<PanelState>) => setState((prev) => ({ ...prev, ...s }))}
      onNotification={(n: Partial<PanelState>) => setState((prev) => ({ ...prev, ...n }))}
    >
      <div className="flex flex-col gap-2" style={{ minWidth: 280 }}>
        <InputField label="Text" value={state.text} onChange={write} />
        <RadioGroup
          title="Style"
          options={{ handwriting: "Handwriting", outline: "Outline" }}
          value={state.mode}
          onChange={(mode) => update({ mode: mode as TextPathMode })}
        />
        {state.mode === "outline" ? (
          <SelectorField
            label="Font"
            options={{ serif: "Serif", sans: "Sans", script: "Script" }}
            value={state.font}
            onChange={({ value }) => update({ font: value as OutlineFont })}
          />
        ) : (
          <Switch
            title="Underline flourish"
            checked={state.flourish}
            onCheckedChange={(flourish) => update({ flourish })}
          />
        )}
        <Switch
          title="One path per word"
          checked={state.words}
          onCheckedChange={(words) => update({ words })}
        />
        <InputField
          label="Line width"
          value={String(state.wrap)}
          onChange={(v) => update({ wrap: Number(v) })}
        />
        <div className="mt-2 border-t pt-2 text-sm font-semibold">Picture</div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="file"
            accept="image/*"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void (service as any).send(file);
              }
              e.target.value = "";
            }}
          />
        </label>
        {state.picture ? (
          <div className="text-xs text-muted-foreground">Traced: {state.picture}</div>
        ) : null}
        <InputField
          label="Threshold % (0 = auto)"
          value={String(state.threshold)}
          onChange={(v) => update({ threshold: Number(v) })}
        />
        <RadioGroup
          title="Ink"
          options={{ auto: "Auto", dark: "Dark", light: "Light" }}
          value={state.ink}
          onChange={(ink) => update({ ink: ink as PictureInk })}
        />
        <InputField
          label="Outlines kept"
          value={String(state.detail)}
          onChange={(v) => update({ detail: Number(v) })}
        />
      </div>
    </ServiceUI>
  );
}
