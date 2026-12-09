import { BoardContextState } from "hkp-frontend/src/BoardContext";
import { FacadeWidget } from "../types";
import { KnobRenderer } from "./renderers/KnobRenderer";
import { ColorPickerRenderer } from "./renderers/ColorPickerRenderer";
import { LevelMeterRenderer } from "./renderers/LevelMeterRenderer";
import { ButtonRenderer } from "./renderers/ButtonRenderer";
import { TextInputRenderer } from "./renderers/TextInputRenderer";
import { JsonInputRenderer } from "./renderers/JsonInputRenderer";
import { EditorRenderer } from "./renderers/EditorRenderer";
import { QrCodeRenderer } from "./renderers/QrCodeRenderer";
import { FilePickRenderer } from "./renderers/FilePickRenderer";
import { MessageListRenderer } from "./renderers/MessageListRenderer";
import { CanvasRenderer } from "./renderers/CanvasRenderer";
import { CameraRenderer } from "./renderers/CameraRenderer";
import { DetectRenderer } from "./renderers/DetectRenderer";
import { XYPadRenderer } from "./renderers/XYPadRenderer";
import { EpicyclesRenderer } from "./renderers/EpicyclesRenderer";
import { DataTableRenderer } from "./renderers/DataTableRenderer";
import { BipolarMeterRenderer } from "./renderers/BipolarMeterRenderer";
import { LineChartRenderer } from "./renderers/LineChartRenderer";
import { StatusIndicatorRenderer } from "./renderers/StatusIndicatorRenderer";
import { TextRenderer } from "./renderers/TextRenderer";
import { CalendarRenderer } from "./renderers/CalendarRenderer";
import { AudioPlayerRenderer } from "./renderers/AudioPlayerRenderer";
import { SwimlaneRenderer } from "./renderers/SwimlaneRenderer";

export type PanelContext = {
  knobValues: Record<string, number>;
  onKnobChange: (serviceUuid: string, value: number) => void;
};

export type WidgetRendererProps<W extends FacadeWidget = FacadeWidget> = {
  widget: W;
  boardContext: BoardContextState;
  panelContext: PanelContext;
};

export const widgetRegistry: Record<
  string,
  React.FC<WidgetRendererProps<any>>
> = {
  knob: KnobRenderer,
  "color-picker": ColorPickerRenderer,
  "level-meter": LevelMeterRenderer,
  button: ButtonRenderer,
  "text-input": TextInputRenderer,
  "json-input": JsonInputRenderer,
  editor: EditorRenderer,
  "qr-code": QrCodeRenderer,
  "file-pick": FilePickRenderer,
  "message-list": MessageListRenderer,
  canvas: CanvasRenderer,
  camera: CameraRenderer,
  detect: DetectRenderer,
  "xy-pad": XYPadRenderer,
  epicycles: EpicyclesRenderer,
  "data-table": DataTableRenderer,
  "bipolar-meter": BipolarMeterRenderer,
  "line-chart": LineChartRenderer,
  "status-indicator": StatusIndicatorRenderer,
  text: TextRenderer,
  calendar: CalendarRenderer,
  "audio-player": AudioPlayerRenderer,
  swimlane: SwimlaneRenderer,
};
