import { useState } from "react";

import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import { needsUpdate } from "hkp-frontend/src/ui-components/service/ServiceUI";
import BinarySwitch from "hkp-frontend/src/ui-components/BinarySwitch";
import NumberInput from "hkp-frontend/src/ui-components/NumberInput";

export default function AudioOutputUI(props: ServiceUIProps) {
  const { service } = props;
  const [fadeInTime, setFadeInTime] = useState(0);
  const [sampleRate, setSampleRate] = useState(24000);
  const [channels, setChannels] = useState(1);
  const [stream, setStream] = useState(false);
  const [bufferMs, setBufferMs] = useState(80);

  const update = (state: any) => {
    if (needsUpdate(state.fadeInTime, fadeInTime)) {
      setFadeInTime(state.fadeInTime);
    }
    if (needsUpdate(state.sampleRate, sampleRate)) {
      setSampleRate(state.sampleRate);
    }
    if (needsUpdate(state.channels, channels)) {
      setChannels(state.channels);
    }
    if (needsUpdate(state.stream, stream)) {
      setStream(state.stream);
    }
    if (needsUpdate(state.bufferMs, bufferMs)) {
      setBufferMs(state.bufferMs);
    }
  };

  const onInit = (initialState: any) => update(initialState);

  const onNotification = update;

  return (
    <ServiceUI
      {...props}
      onInit={onInit}
      onNotification={onNotification}
      initialSize={{ width: 400, height: 380 }}
    >
      <div className="flex flex-col gap-2">
        <canvas
          ref={(canvas) => {
            if (canvas) {
              service.configure({
                command: { action: "visualize", params: { canvas } },
              });
            }
          }}
        />

        <BinarySwitch
          label="Gapless Stream"
          value={stream}
          onChange={(enabled) => service.configure({ stream: enabled })}
        />

        <div className="flex items-end gap-2">
          <NumberInput
            title="Sample Rate"
            value={sampleRate}
            onChange={(value) =>
              value > 0 && service.configure({ sampleRate: value })
            }
          >
            Hz
          </NumberInput>
          <NumberInput
            title="Channels"
            value={channels}
            onChange={(value) =>
              (value === 1 || value === 2) &&
              service.configure({ channels: value })
            }
          >
            ch
          </NumberInput>
        </div>

        {stream && (
          <div className="flex items-end gap-2">
            <NumberInput
              title="Stream Buffer"
              value={bufferMs}
              onChange={(value) =>
                value > 0 && service.configure({ bufferMs: value })
              }
            >
              ms
            </NumberInput>
          </div>
        )}

        <BinarySwitch
          label="Enable Fade-In/Out"
          value={fadeInTime > 0}
          onChange={(fadeInEnabled) =>
            service.configure({
              fadeInTime: fadeInEnabled ? fadeInTime || 1 : 0,
            })
          }
        />
        <div className="flex items-end gap-2">
          <NumberInput
            title="Fade Time"
            value={fadeInTime}
            onChange={(fadeInTime) => service.configure({ fadeInTime })}
            disabled={fadeInTime === 0}
          >
            milliseconds
          </NumberInput>
        </div>
      </div>
    </ServiceUI>
  );
}
