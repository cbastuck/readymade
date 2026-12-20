import { useCallback, useMemo, useState } from "react";
import { ServiceUIProps } from "hkp-frontend/src/types";
import RuntimeRestServiceUI from "../RuntimeRestServiceUI";
import SelectorField, {
  OnChangeValue,
} from "hkp-frontend/src/components/shared/SelectorField";
import InputField from "hkp-frontend/src/components/shared/InputField";
import Switch from "hkp-frontend/src/ui-components/Switch";
import Button from "hkp-frontend/src/ui-components/Button";

type PluginInfo = {
  format: string;
  id: string;
  name: string;
  vendor: string;
  version: string;
  instrument: boolean;
};

type TransportState = {
  bpm: number;
  beat: number;
  playing: boolean;
  numerator: number;
  denominator: number;
};

/** What the last caller plays it with, which may differ from what is set. */
type LiveFormat = {
  sampleRate: number;
  channels: number;
  offline: boolean;
  transport: TransportState;
};

function describeLive({ sampleRate, channels, offline, transport }: LiveFormat) {
  return [
    `${sampleRate} Hz`,
    channels === 1 ? "mono" : "stereo",
    `${Number(transport.bpm.toFixed(2))} BPM`,
    `${transport.numerator}/${transport.denominator}`,
    ...(offline ? ["offline"] : []),
  ].join(" · ");
}

const SAMPLE_RATE_OPTIONS: Record<string, string> = {
  "44100": "44100 Hz",
  "48000": "48000 Hz",
  "88200": "88200 Hz",
  "96000": "96000 Hz",
};

const BLOCK_SIZE_OPTIONS: Record<string, string> = {
  "64": "64",
  "128": "128",
  "256": "256",
  "512": "512",
  "1024": "1024",
  "2048": "2048",
  "4096": "4096",
  "8192": "8192",
};

const CHANNEL_OPTIONS: Record<string, string> = {
  "1": "1 (Mono)",
  "2": "2 (Stereo)",
};

export default function InstrumentUI(props: ServiceUIProps) {
  const [availablePlugins, setAvailablePlugins] = useState<PluginInfo[]>([]);
  const [pluginId, setPluginId] = useState<string>("");
  const [pluginName, setPluginName] = useState<string>("");
  const [loaded, setLoaded] = useState<boolean>(false);
  const [sampleRate, setSampleRate] = useState<number>(44100);
  const [blockSize, setBlockSize] = useState<number>(512);
  const [channels, setChannels] = useState<number>(1);
  const [latency, setLatency] = useState<number>(0);
  const [transport, setTransport] = useState<TransportState>({
    bpm: 120,
    beat: 0,
    playing: false,
    numerator: 4,
    denominator: 4,
  });
  const [live, setLive] = useState<LiveFormat | null>(null);
  const [error, setError] = useState<string>("");

  const onUpdate = useCallback((message: any) => {
    if (!message || typeof message !== "object") {
      return;
    }
    if (Array.isArray(message.availablePlugins)) {
      setAvailablePlugins((prev) =>
        prev === message.availablePlugins ? prev : message.availablePlugins,
      );
    }
    if (typeof message.pluginId === "string") {
      setPluginId(message.pluginId);
    }
    if (typeof message.pluginName === "string") {
      setPluginName(message.pluginName);
    }
    if (typeof message.loaded === "boolean") {
      setLoaded(message.loaded);
    }
    if (typeof message.sampleRate === "number") {
      setSampleRate(message.sampleRate);
    }
    if (typeof message.blockSize === "number") {
      setBlockSize(message.blockSize);
    }
    if (typeof message.channels === "number") {
      setChannels(message.channels);
    }
    if (typeof message.latency === "number") {
      setLatency(message.latency);
    }
    if (message.transport && typeof message.transport === "object") {
      setTransport((prev) => {
        const t = message.transport;
        const next: TransportState = {
          bpm: typeof t.bpm === "number" ? t.bpm : prev.bpm,
          beat: typeof t.beat === "number" ? t.beat : prev.beat,
          playing: typeof t.playing === "boolean" ? t.playing : prev.playing,
          numerator: typeof t.numerator === "number" ? t.numerator : prev.numerator,
          denominator:
            typeof t.denominator === "number" ? t.denominator : prev.denominator,
        };
        if (
          prev.bpm === next.bpm &&
          prev.beat === next.beat &&
          prev.playing === next.playing &&
          prev.numerator === next.numerator &&
          prev.denominator === next.denominator
        ) {
          return prev;
        }
        return next;
      });
    }
    if (message.live && typeof message.live === "object") {
      setLive(message.live);
    }
    if (typeof message.error === "string") {
      setError(message.error);
    }
  }, []);

  const pluginOptions = useMemo(() => {
    return availablePlugins.reduce(
      (acc: Record<string, string>, plugin: PluginInfo) => {
        const label = plugin.vendor
          ? `${plugin.vendor} — ${plugin.name}`
          : plugin.name;
        acc[plugin.id] = label;
        return acc;
      },
      {},
    );
  }, [availablePlugins]);

  const onSelectPlugin = (value: OnChangeValue) => {
    const selected = availablePlugins.find((p) => p.id === value.value);
    setPluginId(value.value);
    props.service.configure({
      pluginFormat: selected?.format ?? "au",
      pluginId: value.value,
    });
  };

  const onChangeSampleRate = (value: OnChangeValue) => {
    const rate = Number(value.value);
    setSampleRate(rate);
    props.service.configure({ sampleRate: rate });
  };

  const onChangeBlockSize = (value: OnChangeValue) => {
    const size = Number(value.value);
    setBlockSize(size);
    props.service.configure({ blockSize: size });
  };

  const onChangeChannels = (value: OnChangeValue) => {
    const ch = Number(value.value);
    setChannels(ch);
    props.service.configure({ channels: ch });
  };

  const onTogglePlaying = (playing: boolean) => {
    setTransport((prev) => ({ ...prev, playing }));
    props.service.configure({ transport: { playing } });
  };

  const onChangeBpm = (raw: string) => {
    const bpm = Number(raw);
    if (Number.isFinite(bpm) && bpm > 0) {
      setTransport((prev) => ({ ...prev, bpm }));
      props.service.configure({ transport: { bpm } });
    }
  };

  return (
    <RuntimeRestServiceUI
      {...props}
      onNotification={onUpdate}
      onInit={onUpdate}
      genericUI={false}
    >
      <div className="flex flex-col gap-2">
        <SelectorField
          value={pluginId}
          label="Plugin"
          options={pluginOptions}
          onChange={onSelectPlugin}
          labelStyle={{ textTransform: "capitalize", textAlign: "left" }}
          uppercaseKeys={false}
          uppercaseValues={false}
        />

        <div className="flex gap-2">
          <SelectorField
            value={String(sampleRate)}
            label="Sample Rate"
            options={SAMPLE_RATE_OPTIONS}
            onChange={onChangeSampleRate}
            labelStyle={{ textTransform: "capitalize", textAlign: "left" }}
            uppercaseKeys={false}
            uppercaseValues={false}
          />
          <SelectorField
            value={String(blockSize)}
            label="Block Size"
            options={BLOCK_SIZE_OPTIONS}
            onChange={onChangeBlockSize}
            labelStyle={{ textTransform: "capitalize", textAlign: "left" }}
            uppercaseKeys={false}
            uppercaseValues={false}
          />
        </div>

        <div className="flex gap-2">
          <SelectorField
            value={String(channels)}
            label="Channels"
            options={CHANNEL_OPTIONS}
            onChange={onChangeChannels}
            labelStyle={{ textTransform: "capitalize", textAlign: "left" }}
            uppercaseKeys={false}
            uppercaseValues={false}
          />
          <InputField
            label="BPM"
            value={String(transport.bpm)}
            onChange={onChangeBpm}
          />
        </div>

        <Switch
          className="py-1"
          labelClassName="tracking-[1px] text-base2"
          title="Transport Playing"
          checked={transport.playing}
          onCheckedChange={onTogglePlaying}
        />

        <div className="flex gap-2">
          <Button
            className="flex-1 text-xs"
            onClick={() => props.service.configure({ rescan: true })}
          >
            Rescan
          </Button>
          <Button
            className="flex-1 text-xs"
            disabled={!loaded}
            onClick={() => props.service.configure({ reset: true })}
          >
            Reset
          </Button>
        </div>

        {loaded && (
          <div className="text-xs opacity-70">
            Loaded: {pluginName || pluginId}
            {latency > 0 ? ` · latency ${latency} frames` : ""}
          </div>
        )}

        {live && (
          <div className="text-xs opacity-70">
            Played at {describeLive(live)}
          </div>
        )}

        {error && (
          <div className="text-xs text-red-500 break-words">{error}</div>
        )}
      </div>
    </RuntimeRestServiceUI>
  );
}
