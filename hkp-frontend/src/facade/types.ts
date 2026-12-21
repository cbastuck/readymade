export type FacadeWidgetSource = {
  serviceUuid: string;
  // Optional dot-notation path into the notification object, e.g. "data.text".
  // When omitted the notification value itself is used.
  path?: string;
};

export type FacadeWidgetAction = {
  serviceUuid: string;
  // configure payload sent to the service.
  // The special sentinel string "$$input" is replaced with the current widget value.
  configure: Record<string, unknown>;
};

// Typed action entries for the new `actions` array on input widgets.
export type ConfigureAction = {
  type: "configure";
  serviceUuid: string;
  configure: Record<string, unknown>;
};

export type SetStateAction = {
  type: "set-state";
  // Facade state key to write. The widget's current value ($$input equivalent) is stored.
  key: string;
  // What to write instead, for a widget whose own value is not the thing being
  // published — a button standing for one item of a repeat, which is how a
  // board offers a choice between things it did not know at design time. It
  // takes an item reference like any other value, so the item decides it.
  //
  // Written rather than read from the widget because a button has no value: a
  // list of things to pick from could otherwise only be rendered, never picked
  // from.
  value?: unknown;
};

// Asks a service to do its job with a payload, running the pipeline from that
// service onward. Distinct from configuring it: configure says what a service
// *is*, this says do this now. Without it a board could only reach a service by
// writing into its configuration, which meant anything a button had to cause
// was smuggled in as a config field the service read as a command.
// `$$input`, { "$state": ... }, { "$user": ... }, { "$now": true } and
// { "$uuid": true } are resolved when the action runs. The last two let the exact identity and time
// of an event be stored and forwarded together.
//
// "Onward" is the whole rest of the flow: every service after it in its
// runtime, then every runtime after that. Aiming at a service chooses where the
// flow begins, not which service alone runs — two actions aimed at neighbours
// run the second one's service on the first one's payload too. Actions that
// must stay apart need a branch each (a Switch case per action, a sub-service
// with stopPropagation), or services that each check what was asked.
export type ProcessAction = {
  type: "process";
  serviceUuid: string;
  // Whatever the service takes, which is not always an object: a service whose
  // input is one value — a cipher to decrypt, a line to speak — is handed that
  // value, so the payload may be the bare "$$input" sentinel.
  payload?: unknown;
};

// Asks the board for something, rather than a service on it — so it names no
// service. What each action does, and whether the host showing the facade can
// do it at all, is decided outside the board; see facade/FacadeBoardActions.
export type BoardAction = {
  type: "board";
  // "partner-board-qr": shows a QR for the board that connects back to this
  // one, for a board whose peers are two halves of the same design.
  action: "partner-board-qr";
};

// Asks the person before the rest of the actions run. Declining ends the
// sequence there, the way a service returning null ends a pipeline: whatever
// comes after it never runs, and whatever came before it has already happened.
// So it goes first when nothing should happen without consent.
//
// The question names what will happen ("Cancel your booking on court 2 at
// 12:00?") rather than asking whether they are sure. It is substituted like a
// payload — `$$input`, and "{{item.…}}" inside a repeat — and an empty question
// asks nothing, which is how an item that needs no consent goes straight
// through. Where nobody can be asked, such as a facade's init actions, the
// answer is no.
export type ConfirmAction = {
  type: "confirm";
  question: string;
  // What the two answers say, for a question whose answers read better as
  // what they do ("Unsubscribe" / "Keep reading") than as yes and no.
  agree?: string;
  decline?: string;
};

// One step of what a widget does when used. Steps run in the order written,
// each waiting for the one before, so a step that has to wait for something —
// an answer, a choice — holds back the steps after it, and can end the
// sequence instead of handing on.
//
// What a new step has to settle, none of which the type system asks for:
//
//   * **When it can run.** A step knows the ones before it have been *started*,
//     not that their effect has landed. A configure is awaited, but `process`
//     is handed to the runtime and not waited on: nothing reports that the work
//     finished, or whether it worked. So a step that means "when that is done"
//     or "if that failed" cannot be written honestly until process answers
//     back — a step saying it afterwards would only be saying it was sent.
//   * **Substituting its own values.** Every value a step carries is written by
//     a board author, and authors write `$$input`, `{ "$state": … }`, action-time
//     references (`{ "$now": true }`, `{ "$uuid": true }`) and, inside a
//     repeat, "{{item.…}}". Only the last is already resolved when the step is
//     reached; the others are each branch's own job in executeActions, and a
//     branch that skips them hands a service the reference object rather than
//     the value.
//   * **What it does when it cannot do it.** A facade is shown by hosts that
//     offer different things, so every step needs an answer for the host that
//     offers nothing. Where nothing is at stake, do nothing and let the rest
//     run, as a board action does. Where the step is what stands between the
//     person and an effect, end the sequence, as an unaskable confirm does:
//     silence is not consent.
//   * **Where it is shown, if it shows anything.** A step that puts something
//     on screen is rendered by the widget rather than by the host — see
//     useWidgetActions — because a widget appears in panels, previews and
//     tests alike, and a step that quietly does nothing where no host provides
//     it is the one failure nobody sees.
//   * **Naming.** The `type` is the whole discriminator, and its fields are
//     flat. BoardAction's nested `action` predates this and is not the pattern
//     to copy: it forces every reader to learn where a step's real verb lives.
// Asks the person for a value before the rest of the actions run — the
// value-shaped sibling of `confirm`. What they enter becomes `$$input` for the
// actions after it, the way a text-input's text is for its own; cancelling ends
// the sequence there, as declining a confirm does. So a cell of a table, which
// has no value of its own to send, can still send one: the person's.
//
// `question` and `defaultValue` are substituted like a payload, and inside a
// repeat or a table's `cellActions` they may name the item — "{{item.value}}"
// starts the field at the value being changed. Where nobody can be asked, such
// as a facade's init actions, the answer is cancel.
export type PromptAction = {
  type: "prompt";
  question: string;
  defaultValue?: unknown;
  // A field several lines high, for a value that is text to write rather than a
  // word to change.
  multiline?: boolean;
  // What the two buttons say. Default: "Save" / "Cancel".
  agree?: string;
  decline?: string;
};

// Brings a panel on screen: chooses the tab that holds it, and opens it over
// its master where it is a detail (`FacadePanel.detailOf`) the screen has no
// room to show beside it. Where the panel is already on screen it does
// nothing, which is what a "Comments" button means on a screen wide enough to
// show the comments already.
//
// It moves nothing but what is looked at, so it goes after the steps that fill
// the panel: by the time it opens, it is showing what it was opened for.
export type ShowPanelAction = {
  type: "show-panel";
  // The panel's id, as declared in `panels`.
  panel: string;
};

export type WidgetAction =
  | ConfigureAction
  | SetStateAction
  | ProcessAction
  | BoardAction
  | ConfirmAction
  | PromptAction
  | ShowPanelAction;

export type MessageListWidget = {
  type: "message-list";
  source: FacadeWidgetSource;
  // When present, renders an inline composer below the message thread.
  composer?: {
    placeholder?: string;
    submitLabel?: string;
    action: FacadeWidgetAction;
  };
};

export type TextInputWidget = {
  type: "text-input";
  label?: string;
  placeholder?: string;
  // A larger free-text composer. Enter adds a line; Ctrl/Cmd+Enter submits.
  multiline?: boolean;
  rows?: number;
  // What the field starts out holding, for a board that has a sensible answer
  // and would rather work on first load than wait to be told. Unlike a
  // placeholder this is a real value: it is what submitting sends. Pair it with
  // the same value in the facade's initial state where other widgets read it.
  defaultValue?: string;
  submitLabel?: string;
  // What is asked for, where it is not free text: a date or a date and a time
  // picked from a month, or a time, so nobody has to know the format. What is
  // sent is what the browser's own inputs send — "2026-09-24", "14:00", or
  // "2026-09-24T14:00" for a date and a time, in local time. Ignored by
  // `multiline` and `secret`.
  inputType?: "text" | "date" | "time" | "datetime";
  secret?: boolean;
  vaultKey?: string;
  // Overrides the default 360px cap so the field fills its layout slot. Set by
  // the layout `width` when the input sits in a sized row/column.
  width?: number | string;
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
};

export type JsonInputWidget = {
  type: "json-input";
  label?: string;
  // Constrains and initializes the root value type.
  mode: "array" | "object";
  // Optional seed value shown on first render. Accepts a { "$state": "key" } reference.
  defaultValue?: unknown;
  submitLabel?: string;
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
  width?: number | string;
};

// A document or piece of code on the facade, in the Monaco editor.
//
// Unlike `text-input`, which starts empty or from a fixed `defaultValue` and
// only writes outward, an editor both reads what a service holds (`source`) and
// sends what the person wrote back (`actions`, with `$$input` standing for the
// document's text) — so picking a different note or file in another widget
// replaces what is in the editor, and saving writes the edited text back.
export type EditorWidget = {
  type: "editor";
  label?: string;
  // What the editor holds, from a service notification (e.g. "rows.0.body").
  source?: FacadeWidgetSource;
  // What the editor holds when it comes from facade state or a literal string
  // rather than a service notification.
  value?: FacadeStateRef | string;
  // Initial text before `source` has answered.
  defaultValue?: string;
  placeholder?: string;
  // Syntax highlighting language (e.g. "markdown", "plaintext", "json", "sql").
  // Default: "markdown".
  language?: string;
  height?: number | string;
  lineNumbers?: boolean;
  wordWrap?: boolean;
  readOnly?: boolean;
  // Label for the save button. Also triggered by Ctrl/Cmd+S inside the editor.
  // Default: "Save".
  submitLabel?: string;
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
};

// One field of a form: what it is called in what the form sends, and how a
// person fills it in.
export type FormField = {
  // The key it has in the object the form sends (`$$input`), and the field of
  // the record it is filled from.
  name: string;
  label?: string;
  // How it is filled in. Default: "text".
  //   text      one line
  //   multiline several lines of plain text
  //   markdown  several lines of Markdown, with a preview of how it will look
  //   date      a day, sent as YYYY-MM-DD
  //   image     a picture from the device, scaled down and sent with the rest
  input?: "text" | "multiline" | "markdown" | "date" | "image";
  // Sending is refused, and the field says so, while this one is empty.
  required?: boolean;
  placeholder?: string;
  // What a field holds while there is no record to fill it from. "today" is
  // the day it is on the device, as YYYY-MM-DD.
  default?: string;
  // An image field only: the record's field holding the address of the
  // picture it already has, to show until another is picked. The field itself
  // holds whatever the record says (a file name, say) and is sent back as it
  // is; a new picture is sent as { base64, mediaType, width, height }, and a
  // removed one as "".
  preview?: string;
  // A multiline or markdown field's height, in lines. Default: 10.
  rows?: number;
};

// Fields that are filled in together and sent once.
//
// Every other input sends as soon as it is used, which is right for a search
// box and wrong for an article: the title would be stored before there is any
// text, and the text with no title. A form holds what is typed until its
// button is pressed, sends it all as one object — `$$input` in its actions —
// and keeps it until the board says it was stored.
//
// It can be filled from a record (`source`) to change one. A record arriving
// again while somebody types — the same one, read once more — leaves what they
// typed alone; only a different record (by `key`) or none replaces it.
export type FormWidget = {
  type: "form";
  fields: FormField[];
  // The record to edit: an object with a field per form field. None, or a
  // value that is not an object, is a new record: the fields' defaults.
  source?: FacadeWidgetSource;
  // Which field of the record says which record it is. Default: "id".
  key?: string;
  // The button. Default: "Save".
  submitLabel?: string;
  // A second button that drops what was typed: the fields go back to what the
  // record says, or to their defaults without one. Absent, there is none.
  resetLabel?: string;
  // Asked before sending, as a button's `confirm` is.
  confirm?: string;
  // What the button does, with `$$input` standing for the fields as an object.
  actions: WidgetAction[];
  // What the board says when it stored what was sent: the form waits for this
  // to arrive with something in it before it lets go of what was typed, and
  // then empties. Without it the form empties as soon as it has sent — which is
  // only right where nothing can refuse it.
  saved?: FacadeWidgetSource;
  // What the board says when it did not store it, read like a notice: arriving
  // with something in it, the form keeps what was typed and shows the reason.
  refused?: FacadeWidgetSource[];
  // Run once the board says it was stored: leaving the page, say.
  afterSave?: WidgetAction[];
};

export type StatusIndicatorWidget = {
  type: "status-indicator";
  source: FacadeWidgetSource;
  statusColors?: Record<string, string>;
};

// Renders whatever a service is saying, as text. The one widget whose subject
// is the value itself rather than a shape derived from it — a reason, a
// summary, a count. Reads its source like status-indicator, so it shows what
// the service already holds rather than waiting for the next notification.
export type TextWidget = {
  type: "text";
  // Absent for a line that says the same thing whatever the board is doing —
  // a note on what a control is for. The `placeholder` is then the whole text,
  // since there is never a value to replace it.
  source?: FacadeWidgetSource;
  // A value that is not a service's to say: something another widget
  // published to facade state ({ "$state": "key" }), or who the facade is
  // being shown to ({ "$user": "name" | "email" }) — "Booking as …". Shown in
  // place of the source's value whenever it has something in it, with the
  // placeholder standing in when it does not.
  //
  // { "$user": … } is for *showing* somebody who they are. A service that has
  // to know who is calling reads the run's caller, which the server states;
  // nothing a facade can put in a payload proves it.
  value?: FacadeStateRef | FacadeUserRef | string;
  // Offers the value for the clipboard, for a value whose point is being taken
  // somewhere else rather than read.
  copyable?: boolean;
  // false keeps the value's own columns: lines are not broken to fit, and the
  // block scrolls sideways instead. For a value laid out in characters, where a
  // wrapped line is a wrong line.
  wrap?: boolean;
  // Line spacing, for a value whose lines belong together as a block rather
  // than reading as prose.
  lineHeight?: number;
  // Static caption rendered, muted, before the value — what the value is, where
  // the value alone would not say (e.g. "You:" in front of a peer name).
  label?: string;
  // Shown, muted, while the source has nothing to say.
  placeholder?: string;
  tone?: "normal" | "muted" | "error";
  // A CSS colour for the text, overriding `tone` when none of the three tones
  // fits the background it sits on. Inside a `repeat` it may come from the item
  // ("{{item.color}}"). A placeholder standing in for an absent source value
  // stays muted until a value arrives.
  color?: string;
  fontSize?: number;
  mono?: boolean;
  // Indents an object value as JSON over several lines, for a value that is a
  // structure to read rather than a phrase to mention — a response body, a map
  // of headers. Strings are unaffected.
  pretty?: boolean;
  // Makes the text a link to somewhere else, for a value that names something
  // to open rather than something to read — a headline, a document, a result.
  // Opens in a new tab, since the facade is the app and the target is not.
  //
  // An option on this widget rather than a widget of its own: what is rendered
  // is still whatever a service is saying, and a board that turns out not to
  // have an address to open drops one field instead of changing widgets. It
  // takes an item reference like any other value, which is what lets a repeat
  // over a list of things give each one its own destination.
  //
  // "{{value}}" stands for the value shown, for a service whose answer *is*
  // the address — a link to an endpoint it publishes. Written as the whole of
  // `href` it is the whole address; inside a longer one it is encoded as a part
  // of it. Either way an address taken from a value is a link only if it is a
  // web address (http or https).
  href?: string;
  // Makes the text something to open inside the facade — a headline in a list
  // that opens its article — drawn as a link rather than a button, which is
  // what a reader of a site expects of one: the accent colour, underlined
  // under the pointer, reached by Tab and followed with Enter. Runs like a
  // button's. With actions, `href` is not followed.
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
  // Bold, for a value that heads what follows it — a headline over its byline.
  bold?: boolean;
};

// A document written in Markdown, shown as one: headings, paragraphs, lists,
// emphasis, quotes, code and links. Read like `text` — from a service, from
// facade state or as a literal — so the same article a query returns as a
// string is shown formatted rather than as the characters it was written in.
//
// What the document says is somebody's writing, not the board's, so it can
// make nothing the page would execute: it is rendered to elements rather than
// to an HTML string, HTML inside it is shown as the text it is, and a link or
// a picture in it is kept only if it is a web address (http or https). A link
// opens in a new tab, as a `text` link does.
export type MarkdownWidget = {
  type: "markdown";
  source?: FacadeWidgetSource;
  value?: FacadeStateRef | string;
  // Shown, muted, while there is no document.
  placeholder?: string;
  // The size of the body text, in pixels; headings are sized from it.
  // Default 14.
  fontSize?: number;
};

// A picture, from an address.
//
// The address is `src` — written, or a repeat item's ("{{item.imageUrl}}") —
// or, where `src` is absent or empty, whatever `source` names. Only a web
// address (http or https) or a raster picture written inline
// (data:image/png|jpeg|webp|gif) is shown: an address is often a service's to
// say, and a picture is not a way to reach anything else.
//
// `title` and `subtitle` are drawn over the bottom of the picture on a
// darkening gradient, which is what makes it a slide or a teaser rather than
// an illustration. With no picture to draw over they still show, on a plain
// tinted ground, so a list of articles of which some have pictures keeps one
// shape; a picture with nothing to say and nothing to show is left out.
//
// With `actions` it is something to open: clickable, focusable and pressed
// with Enter or Space, the way a button is.
export type ImageWidget = {
  type: "image";
  src?: string;
  source?: FacadeWidgetSource;
  // What the picture shows, for somebody who cannot see it. Absent, it is
  // treated as decoration, which is right where the title already says it.
  alt?: string;
  // Width over height: 1.5, or "16/9". Keeps the space the picture takes
  // before it has loaded, and gives every slide of a carousel one shape.
  // Absent, the picture's own proportions.
  aspect?: number | string;
  // How a picture of other proportions fills that space: "cover" crops it
  // (default), "contain" shows all of it.
  fit?: "cover" | "contain";
  // A fixed height instead of a proportion, in pixels or CSS.
  height?: number | string;
  // Rounding of the corners, in pixels. Default 8.
  radius?: number;
  title?: string;
  subtitle?: string;
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
};

export type ButtonWidget = {
  type: "button";
  label: string;
  // Asks before doing it: shorthand for a `confirm` step at the head of
  // `actions`, so nothing runs unless the person agrees. Use the step itself to
  // name the answers or to ask somewhere other than first.
  confirm?: string;
  // A button that is present but not offering anything — a slot already taken,
  // a step not yet reachable. It still says what it is, which is why it stays
  // on the page instead of being left out: the gap would say less than the
  // disabled control does.
  disabled?: boolean;
  // The one chosen among buttons that pick — the meeting being shown, the
  // filter in force. Left out, a button is an action and says nothing either
  // way; given, it is a choice and says whether it is the one made. Inside a
  // `repeat` it comes from the item, so what is chosen is the data's to say.
  selected?: boolean;
  // Optional live dot rendered left of the label, driven by a service
  // notification (e.g. a microphone's isRecording flag).
  indicator?: {
    source: FacadeWidgetSource;
    statusColors?: Record<string, string>;
  };
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
};

export type QrCodeWidget = {
  type: "qr-code";
  source: FacadeWidgetSource;
  caption?: string;
};

export type FilePickWidget = {
  type: "file-pick";
  label?: string;
  accept?: string;
  progressServiceUuid?: string;
  action: {
    serviceUuid: string;
  };
};

export type KnobMarker = {
  value: number;
  // Display text. Use "\n" to split across two lines on the knob face.
  text: string;
};

export type LevelMeterWidget = {
  type: "level-meter";
  source: FacadeWidgetSource;
  min?: number;
  max?: number;
  unit?: string;
  // serviceUuid of the knob whose current value is drawn as a threshold line.
  thresholdKnobServiceUuid?: string;
};

export type BipolarMeterWidget = {
  type: "bipolar-meter";
  source: FacadeWidgetSource;
  label?: string;
  width?: number;
  height?: number;
};

export type KnobWidget = {
  type: "knob";
  // Distinguishes this knob from another one driving the same service — a
  // panel holds each knob's position under this key. Defaults to the service
  // uuid, which is also what `level-meter` names in
  // `thresholdKnobServiceUuid`, so two knobs on one service need ids.
  id?: string;
  label?: string;
  min: number;
  max: number;
  defaultValue: number;
  // Unit suffix shown next to the numeric readout, e.g. "dB".
  unit?: string;
  // Overall bounding box of the knob widget. The arc radius is derived from
  // Math.min(width, height) so the arc stays circular; extra space is used
  // by marker labels. Defaults to 100 × 100.
  width?: number;
  height?: number;
  // Whether to render the numeric readout below the arc. Defaults to true.
  showValue?: boolean;
  // Labelled tick marks around the knob arc.
  markers?: KnobMarker[];
  action: {
    serviceUuid: string;
    // configure payload sent when the knob moves.
    // String values may contain "{{value}}" which is replaced with the current
    // numeric value. Arrays are processed element-by-element the same way.
    configure: Record<string, unknown>;
  };
};

// A layout container that can appear as a named widget anywhere in the tree.
// Identical to LayoutContainer but carries `type: "layout"` so it can be
// written as a widget leaf in board JSON alongside other typed widgets.
export type LayoutWidget = LayoutContainer & { type: "layout" };

export type CanvasWidget = {
  type: "canvas";
  serviceUuid: string;
};

// The camera, as a thing on the board's surface rather than in its workings.
//
// Like `canvas` and `xy-pad` this is a service's own surface embedded in a
// panel, and for the same reason: the Camera service captures through whatever
// mounted a video element and handed it a screenshooter, so without this a
// facade view — which draws no service panels — is a board whose camera never
// starts.
export type CameraWidget = {
  type: "camera";
  serviceUuid: string;
  // Capture size in pixels. What the pipeline receives, which is not what is
  // shown here. Defaults to 320 × 200, matching the service panel.
  width?: number;
  height?: number;
  // The live preview. false still captures — the picture is simply not drawn
  // here, for a panel whose real display is further down the pipeline.
  preview?: boolean;
  // Width the preview is drawn at; its height follows the frame's proportions.
  previewWidth?: number;
  // Flips the preview left-to-right, the way a mirror does. The captured frame
  // is untouched. Defaults to true.
  mirror?: boolean;
};

// What a Detect service sees: the last frame it looked at, with what it found
// outlined — the same view as its panel's. A service's own surface embedded in
// a panel, like `camera`; pair it with a camera widget whose `preview` is false
// to show the frame once, as the board understands it.
export type DetectWidget = {
  type: "detect";
  serviceUuid: string;
  // Width the frame is drawn at; its height follows the frame's proportions.
  // Defaults to 320.
  width?: number;
};

export type XYPadWidget = {
  type: "xy-pad";
  serviceUuid: string;
  width?: number;
  height?: number;
};

export type LineChartWidget = {
  type: "line-chart";
  source: FacadeWidgetSource;
  // Max data points retained per symbol. Default: 200.
  maxPoints?: number;
  height?: number;
  width?: number;
  // Show % change from each symbol's first price so all lines share one Y scale.
  normalize?: boolean;
  // When set, only this symbol's data is plotted (for one-chart-per-symbol layouts).
  symbol?: string;
  // Several named series on one chart, where all other rows should be ignored.
  // `symbol` remains the single-series shorthand and wins when both are set.
  symbols?: string[];
  // Field mappings for query rows that do not speak the market-tick vocabulary.
  // Defaults preserve the original contract: symbol, price and time.
  seriesField?: string;
  valueField?: string;
  timeField?: string;
  // Optional per-point text shown once in the hover card. This keeps domain
  // context such as a daily journal in the query rather than in the chart.
  contextField?: string;
  contextLabel?: string;
  // Printed beside the latest value. The chart never interprets the unit.
  unit?: string;
  emptyLabel?: string;
};

// Rows arrive from a service notification. A notification carrying an object is
// one more row, appended to what is already there — a log. A notification
// carrying an *array* is the whole table as it now stands, replacing it — which
// is what a service reporting a queue or a query result sends.
export type DataTableWidget = {
  type: "data-table";
  source: FacadeWidgetSource;
  // Items per page. Default: 50.
  pageSize?: number;
  // Max number of pages to keep in the buffer. Default: 100.
  maxPages?: number;
  // What to do when the buffer is full. Default: "drop-oldest".
  overflow?: "drop-new" | "drop-oldest";
  // Explicit ordered column list. When omitted, columns are derived from
  // incoming data. A name may be dotted ("value.subject") to read a field of a
  // nested object; the header shows its last segment.
  columns?: string[];
  // Adds a checkbox per row. What gets picked is written to facade state, so a
  // button elsewhere in the panel can act on it: { "$state": "<selectionState>" }.
  selectable?: boolean;
  // Column holding the value written to facade state for a picked row. May be
  // dotted. Default: "key".
  rowKey?: string;
  // Facade state key the picked rows are written to, as an array. Default:
  // "selection".
  selectionState?: string;
  // Makes every cell a control: clicking one runs these actions, substituted
  // with the cell as the item — "{{item.value}}" is what it shows,
  // "{{item.column}}" the column it is in, "{{item.row.<column>}}" any value of
  // its row. With a `prompt` first, that is an editor: ask for the new value,
  // then hand it to whatever writes it.
  cellActions?: WidgetAction[];
};

// A state reference used in widget props to read from facade state.
export type FacadeStateRef = { $state: string };

// Who the facade is being shown to: the signed-in address, or what the board
// calls them. Usable wherever a `$state` reference is; see FacadeIdentity.
export type FacadeUserRef = { $user: "email" | "name" };

// Renders one child widget per item in an array — a set of controls a board
// cannot write out by hand because it does not know, at design time, how many
// there will be.
//
// Where the items come from is the widget's one real choice. A static array is
// a fixed set spelled out in the board; a facade state reference is a set some
// other widget published; a `source` is a set a *service* is reporting, read
// exactly as every display widget reads one. The last is what lets a query
// result become a grid of controls rather than a table to look at — the rows a
// service returns are laid out as widgets, in the order it returned them.
//
// "{{item}}" in template string values is replaced with the current item, and
// "{{item.field}}" with a field of it (dotted paths allowed). A value that is
// exactly one of those sentinels is substituted whole, so a number stays a
// number and an object stays an object — which is what lets an item decide a
// payload's values and not merely a label's text.
export type RepeatWidget = {
  type: "repeat";
  // Absent when `source` says where the items come from.
  items?: unknown[] | FacadeStateRef;
  // Items from what a service is saying. Read like any other widget's source,
  // so a path may name the array inside a larger notification
  // ("rows" for a query's { rows, count }). Ignored when `items` is present.
  source?: FacadeWidgetSource;
  template: LayoutItem;
  // When set, items are laid out in a CSS grid with this many columns.
  // When absent, items stack in a flex column (or row if direction is set).
  columns?: number;
  direction?: "row" | "column";
  gap?: number;
  wrap?: boolean;
  // Alternating backgrounds behind the items, so a list reads as a set of
  // separate things rather than one run of text.
  //
  // `padding` is room inside a band — without it the colour hugs the text —
  // and `radius` rounds its corners. Bands are meant to touch, so a striped
  // repeat usually sets `gap` to 0 and spaces its items with this padding.
  stripe?: RepeatStripe;
  // A border around the items, so they read as one group rather than as rows
  // that each span the panel: a date and the button that withdraws it stay
  // side by side instead of at the panel's two edges.
  //
  // On the repeat rather than on a container around it, because it is drawn
  // only while there are items: a container would leave an empty box behind
  // for whoever the source sends no rows — a member, or a meeting with no dates
  // yet.
  frame?: RepeatFrame;
  // How the items are shown. "list" (default) lays them all out, as
  // `columns` and `direction` say. "carousel" shows one at a time, full
  // width, with arrows, a dot per item, swiping and the arrow keys to move
  // between them — the newest few articles on a front page, the pictures of
  // one thing. A slide is the template, so it is any widget, not only a
  // picture. It never moves by itself: a person reading one item is not
  // interrupted by the next.
  //
  // A way of showing a repeat rather than a widget of its own, because what is
  // shown and where it comes from are the same either way; only how many are
  // on screen at once differs. `columns`, `direction`, `wrap` and `stripe` are
  // about laying items out side by side and do not apply to a carousel.
  display?: "list" | "carousel";
  // A carousel goes from its last item back to its first, and the other way.
  // Default false: a front page of three has an end.
  loop?: boolean;
};

// `padding` is room between the border and the items, `radius` rounds the
// border, and `maxWidth` stops the group widening with the panel — a cap
// rather than a share, so on a narrow screen it still uses all there is.
export type RepeatFrame = {
  padding?: number;
  radius?: number;
  maxWidth?: number | string;
};

// The two colours of a zebra: `even` is the first row and every second one
// after it, `odd` the ones between. Either may be left out, which tints only
// the other.
//
// Translucent colours (rgba) are what a facade wants here: they tint whatever
// they are drawn on, and so hold up in a light and a dark theme alike, where a
// fixed colour can only suit one of them.
export type StripeColors = {
  even?: string;
  odd?: string;
};

export type RepeatStripe = StripeColors & {
  padding?: number;
  radius?: number;
};

// A day as a calendar: the hours down the side, one column per thing being
// booked — a court, a room, a machine.
//
// The widget owns the calendar's *geometry and appearance*: the time gutter, the
// column headings, the hour lines, and what each state looks like. The board owns
// every cell's *meaning* — what it says, whose it is, and whether it is on offer.
// That split is what keeps the rules in the one place that can enforce them: a
// query that already knows who holds what can decide each cell, and the calendar
// never has to work anything out.
//
// It is the counterpart to `repeat`, not a special case of it. A repeat is the
// answer where the items are a list and the shape of one is the board's to
// describe; a calendar is the answer where the arrangement itself carries the
// meaning — an hour is a position, and a person reads the day by looking down a
// column.
export type CalendarWidget = {
  type: "calendar";
  // The cells, from a service. One row per cell, each naming its position:
  //   column  1-based index of the column it sits in
  //   hour    the hour it starts at
  //   state   "free" | "mine" | "taken" | "blocked" — how it is drawn, and
  //           whether it can be tapped ("free" and "mine" can be)
  //   label   what it says; omitted, a sensible default for the state is used
  // Any other field travels too, and can be read by the action's payload.
  source: FacadeWidgetSource;
  // Column headings, left to right. Defaults to numbering whatever columns the
  // rows mention, which is rarely what a person wants to read.
  columns?: string[];
  // The day's extent. Defaults to the hours the rows actually mention, so a
  // query that returns the day already bounded needs neither.
  fromHour?: number;
  toHour?: number;
  // Height of one hour's row, in pixels. Default 34.
  rowHeight?: number;
  // Alternating backgrounds behind the hours, the way a wide table is ruled:
  // what a person does with three columns of cells is read *across* one hour,
  // and a band is what keeps that line from drifting into the next.
  //
  // It runs the width of the row, and a free hour goes transparent so the band
  // reaches across it rather than stopping at every cell. The states that are
  // filled — taken, and yours — keep the colours that say so.
  stripe?: StripeColors;
  // The field every row carries naming the day being drawn, shown above the
  // grid. Default "day"; set to "" for a calendar that should not caption itself.
  dayField?: string;
  // What a tap sends, interpolated with the cell as "{{item.…}}" — the same
  // vocabulary a repeat's template uses.
  action?: FacadeWidgetAction;
  actions?: WidgetAction[];
  // Asks before acting, interpolated with the cell: shorthand for a `confirm`
  // step at the head of `actions`. An empty result asks nothing, which is how a
  // cell that is merely being looked at stays silent.
  confirm?: string;
};

// One column in a kanban-style board. Several swimlanes become one board by
// sharing a source and dragGroup in an ordinary facade row; the facade remains
// responsible for composition instead of a larger widget owning its children.
//
// Source rows use the conventional fields below by default. A board whose
// domain already names them differently can map those fields without reshaping
// its query merely for the UI.
export type SwimlaneWidget = {
  type: "swimlane";
  laneId: string | number;
  title: string;
  source: FacadeWidgetSource;
  dragGroup?: string;
  // Source and destination permissions are separate for workflows where a
  // drop is a command (for example, approving an email), not a free move.
  // Both keep the original moveActions-driven behaviour when omitted. They
  // govern a card's Move menu as they govern dragging: the menu is the same
  // move, offered to a keyboard or a host without drag-and-drop.
  allowDrag?: boolean;
  acceptDrops?: boolean;
  allowCreate?: boolean;
  // Lets a card be selected, by a click or from the keyboard; selecting it
  // again lets go. The selected card's id is written to facade state, so a
  // button elsewhere in the panel can act on it: { "$state": "<selectionState>" }.
  selectable?: boolean;
  // Facade state key the selected card's id is written to. Lanes naming the
  // same key hold one selection between them. Default: "selection".
  selectionState?: string;
  emptyLabel?: string;
  width?: number | string;
  minWidth?: number;
  maxHeight?: number;
  cardIdField?: string;
  laneIdField?: string;
  // Every row of the source is this lane's, whatever it says about lanes — for
  // a lane reading a source of its own, such as a list of subscribed feeds,
  // whose rows know nothing of lanes.
  allRows?: boolean;
  // Cards another source already holds are left out of this one: the articles
  // of a feed that have not been kept yet are the feed's articles except those
  // the reading list has. Compared by card id, read from `idField` of each of
  // that source's rows (`cardId` by default).
  except?: { source: FacadeWidgetSource; idField?: string };
  titleField?: string;
  descriptionField?: string;
  positionField?: string;
  // Optional domain wording for the otherwise generic card editor.
  editorTitle?: string;
  titleLabel?: string;
  descriptionLabel?: string;
  saveLabel?: string;
  // Each list is interpolated against an operation object. For example a move
  // exposes {{item.cardId}}, {{item.fromLaneId}}, {{item.toLaneId}},
  // {{item.fromPosition}} and {{item.toPosition}}; `item.card` is the complete
  // source row. Create/edit/delete carry the same operation discriminator and
  // the values relevant to them.
  createActions?: WidgetAction[];
  editActions?: WidgetAction[];
  deleteActions?: WidgetAction[];
  moveActions?: WidgetAction[];
  deleteConfirm?: string;
  // What is happening to a card in its lane, for a lane that is a stage rather
  // than a pile: "working", "failed". Read from the row, shown as a chip on the
  // card in the colour `statusColors` gives it (muted where it gives none).
  statusField?: string;
  statusColors?: Record<string, string>;
  // A line under the description saying more about that status — the reason it
  // failed, since when it has been working. Empty values show nothing.
  detailField?: string;
  // Buttons on the card itself, for what a person does to one card where it
  // is: retry it, publish it as it is. Each may be shown only when the row
  // says so, so a Retry is on the failed cards and nowhere else.
  cardActions?: SwimlaneCardAction[];
  // An address to play, read from the row: the card gets a player. One card
  // plays at a time — starting one stops whichever was playing.
  audioField?: string;
};

export type SwimlaneCardAction = {
  label: string;
  // Interpolated against the same operation object as the lane's other action
  // lists: {{item.cardId}}, {{item.laneId}}, and the whole row as {{item.card}}.
  actions: WidgetAction[];
  confirm?: string;
  // Shown only when this field of the row is truthy, or — with `equals` — when
  // it is that value. Absent, the button is on every card.
  visibleWhen?: { field: string; equals?: string | number | boolean };
};

// A set of audio files played as one sitting — the widget for a board whose
// output is something a person listens to rather than looks at.
//
// A list of addresses is not yet listening. A browser opening one file plays
// that file and stops, and the person is back at a listing choosing the next
// one; what makes a run of separate recordings into a programme is that the
// next one starts by itself. That is this widget's whole subject: it holds one
// audio element, points it at a track, and moves to the next when that track
// ends.
//
// The tracks come from a service, read like every other display widget's
// `source`, so what a board already publishes as a list — a query's rows, a
// storage listing — is what it plays. `url` is an item template in the same
// vocabulary a `repeat` uses ("{{item.base}}/{{item.path}}"), because the
// address of a track is usually assembled from an item rather than stored in
// it.
//
// Tracks are identified by their address, not their position, so a list that
// arrives again — a poll, a refresh, one new episode at the front — does not
// interrupt what is playing. A track that is still in the list keeps playing
// from where it is; only a track that has gone away stops.
//
// Playback starts on a tap, always. Browsers refuse to start audio that no one
// asked for, and `autoplay` here only says to begin as soon as the first list
// arrives *after* a person has pressed play once — a board reloaded in the
// background stays silent, which is the behaviour a listener wants anyway.
export type AudioPlayerWidget = {
  type: "audio-player";
  // The tracks, as an array. A path may name the array inside a larger
  // notification ("episodes" for { episodes, count }).
  source: FacadeWidgetSource;
  // Each track's address, interpolated with the item. A bare "{{item.url}}"
  // where the item already carries one; a joined template where it does not.
  url: string;
  // What a track is called in the list and in the now-playing line.
  // Default: the address's last segment without its extension.
  title?: string;
  // A second, quieter line under the title — a date, a source, a duration.
  subtitle?: string;
  // Start by itself when a track the widget has not seen before arrives, once
  // the person has played something here at least once in this session — the
  // difference between a library and a station. Reaching the end of the list
  // is still an end. Default false.
  autoplay?: boolean;
  // Move to the next track when one ends — and past one that will not play at
  // all, since a volume holds whatever it holds. Default true; without it this
  // is a player with a list, not a programme.
  continuous?: boolean;
  // Return to the first track after the last. Default false.
  loop?: boolean;
  // The tracks, as a list under the player, with the playing one marked and
  // any of them tappable. Default true.
  showList?: boolean;
  // How tall that list may grow before it scrolls, in pixels. Default 220.
  listMaxHeight?: number;
  // Buttons beside each track in that list — removing an episode, rendering
  // it again. Each runs its actions with the track's item, substituted as a
  // repeat's template is ("{{item.slug}}"), so the list that is played is also
  // the list that is managed rather than a second one drawn beside it.
  trackActions?: AudioPlayerTrackAction[];
  // What to say when the source has given nothing yet.
  placeholder?: string;
};

export type AudioPlayerTrackAction = {
  label: string;
  // Asks before doing it, interpolated with the item: shorthand for a
  // `confirm` step at the head of `actions`.
  confirm?: string;
  actions: WidgetAction[];
};

export type FacadeWidget =
  | MessageListWidget
  | TextInputWidget
  | JsonInputWidget
  | EditorWidget
  | FormWidget
  | StatusIndicatorWidget
  | TextWidget
  | MarkdownWidget
  | ImageWidget
  | ButtonWidget
  | QrCodeWidget
  | FilePickWidget
  | KnobWidget
  | LevelMeterWidget
  | BipolarMeterWidget
  | LineChartWidget
  | LayoutWidget
  | CanvasWidget
  | CameraWidget
  | DetectWidget
  | XYPadWidget
  | DataTableWidget
  | RepeatWidget
  | AudioPlayerWidget
  | CalendarWidget
  | SwimlaneWidget;

// ---------------------------------------------------------------------------
// Layout tree — panels declare their structure declaratively.
// A LayoutItem is either a container node (has `items`) or a widget leaf.
// ---------------------------------------------------------------------------

export type LayoutContainer = {
  direction: "row" | "column";
  // Folds the container behind a header row, for a group that is occasionally
  // needed and the rest of the time in the way — the headers and query
  // parameters of a request most people send without either. What it costs a
  // panel when closed is one row, which is what lets the controls below it
  // stay on screen.
  collapsible?: boolean;
  // The header's text. A fold needs one: a row that does not say what it hides
  // is worse than the space it saved.
  title?: string;
  // Open on first render. Closed by default, which is the point of folding.
  open?: boolean;
  // A live count beside the title, so a closed group still says how much is in
  // it — the difference between "no headers" and "two headers you forgot".
  // Reads a service notification the way a widget's `source` does, or a facade
  // state key; an object or array reports its size, anything else its text.
  summary?: FacadeWidgetSource | FacadeStateRef;
  gap?: number;
  // Room inside the container, on both axes.
  padding?: number;
  // Room on one axis only, overriding `padding` there — so a column can have
  // room at its sides without pushing its first widget down from the panel's
  // title, and a row can be inset from the edge without gaining height.
  //
  // Two fields rather than four sides: the pair is what a layout actually asks
  // for, and a board that needs one side alone is describing a gap between two
  // things, which is what `gap` is for.
  paddingX?: number;
  paddingY?: number;
  align?: string; // alignItems
  justify?: string; // justifyContent
  wrap?: boolean;
  grow?: boolean;
  // Expands the container to fill available space (flex: 1) without clipping
  // overflow. Use this to give justify/align room to work, e.g. vertically
  // centering content inside a panel.
  fill?: boolean;
  // CSS width of this node (e.g. "80%" or 200). Siblings shrink to fit, so
  // ratios like 75% / 25% hold even with a gap between them. Combine with a
  // parent's align:"center" to centre a width-constrained row/column.
  width?: number | string;
  items: LayoutItem[];
} & FacadeAudience;

// Who a part of a facade is for. Absent, everybody the board is shown to.
//
// "owner" keeps it for the board's owner: on a deployed board shared with
// members, the coordinator leaves it out of the facade it sends a member, so a
// member is never shown it, cannot act through it, and is not sent what it
// reads. A tab left with no panels goes with them. On a board that is not
// shared — the playground, the app — whoever has it open is its owner and
// sees everything.
//
// Carried by a container, a widget, a panel, a tab or a notice. It is a matter
// of what a member is *shown*: what they may do is still decided behind every
// entry point they do have, by the caller the server states.
export type FacadeAudience = { visibleTo?: "owner" };

// Widgets may carry an optional grow flag to fill remaining space in their
// parent. To size a widget to a proportion of its parent, wrap it in a
// container that carries `width` (widget-internal `width`, e.g. on knob or
// text-input, controls the widget's own drawing, not its layout slot).
export type LayoutLeaf = FacadeWidget & { grow?: boolean } & FacadeAudience;

export type LayoutItem = LayoutContainer | LayoutLeaf;

export type FacadePanel = {
  id: string;
  title?: string;
  layout: LayoutItem;
  // The share of the row this panel asks for, beside the panels it shares one
  // with: "70%", or the bare number that means the same thing. Which column
  // matters is usually known when the board is written — a reading list beside
  // the articles is the smaller half of that pair on anybody's screen — and an
  // even split is otherwise what every facade opens as.
  //
  // A share rather than a size, because the row is divided between the panels
  // in it and the window is whatever size it is. It is a starting point: the
  // divider still moves, and what a person leaves it at is what that board
  // opens as next time. Ignored where the panels do not share a row at all —
  // the mobile view stacks them.
  width?: number | string;
  // The panel this one is the detail of, by id: a story's discussion is the
  // detail of the list of stories, a message of the inbox it was picked from.
  //
  // A relation rather than a layout, so each host can show it the way its
  // screen allows. Where the panels fit side by side they are, exactly as
  // without it. Where they do not — the mobile view — the detail is not
  // stacked under its master, where a reader would have to scroll past the
  // whole list to reach it, but opened over it by a `show-panel` action, with
  // a way back to the master as it was left.
  //
  // A master that is not one of the facade's panels makes this an ordinary
  // panel again, for the same reason a tab's unknown panel id shows too much:
  // a board edited since, or a member sent only part of the facade, should
  // lose an arrangement rather than a panel.
  detailOf?: string;
  // How a detail is shown where the screen could put it beside its master.
  // "beside", the default, is that. "page" opens it in place of the facade, as
  // a phone always does: with a bar back to its master, and the browser's own
  // back button taking the same step. An article is a page to read, not a
  // column beside the list it was picked from.
  //
  // Only for a detail: without `detailOf` there is nothing to go back to, and
  // the panel is shown like any other. A detail of a page opens with it, beside
  // it, unless it is a page itself.
  opens?: "beside" | "page";
} & FacadeAudience;

// The accents a facade may choose, by name. Names rather than colours: each is
// a pair, one for a light screen and one for a dark one, and the colour drawn
// on it, so a board that picks one keeps working in both and its buttons stay
// legible.
export type FacadeAccent =
  | "blue"
  | "teal"
  | "green"
  | "amber"
  | "red"
  | "rose"
  | "violet";

// How the facade looks, where the app's own look is not the one wanted: a site
// has a colour of its own, reads in a font meant for reading, and keeps its
// lines short. Names rather than CSS, so a board says what it wants and the
// host decides how — light and dark, desktop and phone.
export type FacadeTheme = {
  // The colour of what a person acts on: buttons, links, the chosen tab, the
  // carousel's dots. Absent, the app's own accent.
  accent?: FacadeAccent;
  // The facade's type. "mono" is what a facade without a theme is drawn in.
  font?: "sans" | "serif" | "mono";
  // The widest the facade gets, in pixels, centred in a wider window: a column
  // of text a reader can follow. Absent, it fills the window.
  maxWidth?: number;
};

// One face of a facade: the panels a person sees while it is chosen.
//
// A board's controls are rarely all for the same person, or for the same
// moment. Subscribing to a feed is done once and reading it is done every day;
// a poll's dates are put up by whoever called the meeting and answered by
// everybody else. A panel that belongs to the other job is not neutral — it is
// in the way, and it invites a change nobody meant to make.
//
// A tab is a *view over the panels a facade already has*, not a second place to
// hold them: a panel is declared once, in `panels`, and a tab says when it is
// looked at. So a facade gains tabs by adding a list of names, and everything
// that addresses a panel — the editor, the column widths, a widget's service —
// goes on working.
export type FacadeTab = {
  id: string;
  title: string;
  // The panels this tab shows, by panel id, left to right. A panel no tab names
  // is not hidden: it sits above the tab bar, on screen whichever tab is
  // chosen, which is what a board means by a status strip it always wants read.
  panels: string[];
} & FacadeAudience;

// Something worth interrupting somebody about, raised as a toast rather than
// drawn into the panel.
//
// A panel that reserves a row for a problem it usually does not have spends
// layout on nothing, and on the one occasion there is something to say, says it
// wherever that row happens to sit — which may be past the bottom of the
// screen. A notice costs no layout at all, appears where the app's other
// notifications appear, and leaves on its own.
//
// It reads a service the way a widget's `source` does, and fires whenever the
// value it names arrives with something in it. That is the whole condition, and
// it is what makes the declaration honest: a service reporting `error: ""` on a
// good run says nothing, and the same service reporting a reason says it.
//
// Unlike a widget it never seeds from the service's current state. A widget
// showing what a service already holds is showing the truth; a toast for a
// failure that happened before this board was open is news about nothing.
export type FacadeNotice = {
  source: FacadeWidgetSource;
  // How it is shown. "error" by default — what a board has to say unprompted is
  // usually that something did not work.
  tone?: "info" | "success" | "error";
  // What it says, with "{{value}}" standing for the value that raised it.
  // Absent, the value itself is the message.
  message?: string;
} & FacadeAudience;

export type FacadeDescriptor = {
  // "single" renders one panel full-size; "columns" renders panels side-by-side.
  layout: "single" | "columns";
  panels: FacadePanel[];
  // Initial values for the shared facade state store.
  state?: Record<string, unknown>;
  // Actions fired once when the facade mounts (and when the board changes).
  // { "$state": "key" } references in configure payloads resolve against the
  // current facade state, so services can be seeded from state on load.
  init?: WidgetAction[];
  // Groups the panels into faces, one of which is on screen at a time. Absent,
  // every panel is on screen at once, which is what a facade with one audience
  // means.
  tabs?: FacadeTab[];
  // The tab a board opens on, by id. Defaults to the first one.
  //
  // Not remembered between visits: which face a board opens as is the board's
  // to say, and the answer is the tab everybody uses rather than the one
  // somebody was last in when they set the thing up.
  defaultTab?: string;
  // Toasts raised from what services say, instead of rows kept free for them.
  notices?: FacadeNotice[];
  // The facade's own look: accent, font and the width of its column.
  theme?: FacadeTheme;
  // The state keys a link to the board may set, beside the panel it opens:
  // `…&panel=article&articleId=<id>` opens the article page with `articleId`
  // already set, so `init` loads that article through `{ "$state": … }`. A key
  // not listed here is never read from an address, and the address follows
  // the facade — opening a panel or changing one of these rewrites it, so what
  // a reader is looking at is what they copy. Only where the address is a
  // link to the board: a shared board's page, not the playground.
  linkable?: string[];
};
