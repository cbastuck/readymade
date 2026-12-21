import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { BoardContextState } from "hkp-frontend/src/BoardContext";
import { FacadeWidgetSource, FormField, FormWidget } from "../../types";
import { resolvePath } from "../../readValue";
import {
  useResolvedService,
  useServiceNotifications,
} from "../../serviceNotifications";
import { useWidgetActions } from "../../useWidgetActions";
import { usePressFeedback } from "../../pressFeedback";
import {
  asRecord,
  FormValues,
  formFields,
  formInput,
  initialValues,
  isPickedPicture,
  missingFields,
  recordIdentity,
} from "../../form";
import { WidgetRendererProps } from "../widgetRegistry";
import { pictureAddress } from "./ImageRenderer";
import {
  ACCEPTED_PICTURES,
  inlineAddress,
  PictureError,
  scalePicture,
} from "./form/scalePicture";

const MarkdownBody = lazy(() => import("./markdown/MarkdownBody"));

/**
 * Fields filled in together and sent once (`FormWidget`).
 *
 * What it holds and when it lets go is decided in `facade/form.ts`; this draws
 * the fields and listens. It listens to three things: the record it edits,
 * what the board says when it stored what was sent, and what it says when it
 * refused — the last two only while it is waiting for an answer, since either
 * arriving at any other time is about somebody else's work.
 */

/** How long a sent form waits for the board before giving the button back. */
export const ANSWER_TIMEOUT_MS = 30_000;

type Phase = "editing" | "sending" | "waiting";

/**
 * What a service says at `source`, as it says it — including that it now has
 * nothing there. A notification speaks about the source when it carries the
 * path's first step (`rows` for "rows.0"), so a query that found no rows is
 * heard as "no record" rather than ignored.
 */
function useSourceArrivals(
  boardContext: BoardContextState,
  source: FacadeWidgetSource | undefined,
  onArrival: (value: unknown) => void,
): void {
  const service = useResolvedService(boardContext, source?.serviceUuid);
  const arrive = useRef(onArrival);
  arrive.current = onArrival;

  const read = (said: unknown): { speaks: boolean; value: unknown } => {
    if (!source?.path) {
      return { speaks: said !== undefined, value: said };
    }
    const first = source.path.split(".")[0];
    return {
      speaks: resolvePath(said, first) !== undefined,
      value: resolvePath(said, source.path),
    };
  };

  // What the service already holds, so a form opened after the record was read
  // is filled with it.
  useEffect(() => {
    if (!service?.state || !source) {
      return;
    }
    const seed = read(service.state);
    if (seed.speaks && seed.value !== undefined) {
      arrive.current(seed.value);
    }
  }, [service]); // eslint-disable-line react-hooks/exhaustive-deps

  useServiceNotifications(service, (notification) => {
    if (!source) {
      return;
    }
    const heard = read(notification);
    if (heard.speaks) {
      arrive.current(heard.value);
    }
  });
}

/** Listens to one source and says when it arrives with something in it. */
function Listener({
  boardContext,
  source,
  onValue,
}: {
  boardContext: BoardContextState;
  source: FacadeWidgetSource;
  onValue: (value: unknown) => void;
}) {
  const service = useResolvedService(boardContext, source.serviceUuid);
  useServiceNotifications(service, (notification) => {
    const value = source.path
      ? resolvePath(notification, source.path)
      : notification;
    if (hasSomething(value)) {
      onValue(value);
    }
  });
  return null;
}

function hasSomething(value: unknown): boolean {
  if (value === undefined || value === null || value === false) {
    return false;
  }
  if (typeof value === "string") {
    return value.trim() !== "";
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return true;
}

function asText(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const LABEL: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "hsl(var(--muted-foreground))",
};

const FIELD: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 10px",
  borderRadius: 8,
  border: "1px solid hsl(var(--border))",
  background: "hsl(var(--background))",
  color: "hsl(var(--foreground))",
  // 16px and up: iOS zooms into a smaller field on focus, and stays there.
  fontSize: 16,
  lineHeight: 1.5,
  fontFamily: "inherit",
  outline: "none",
};

const SMALL_BUTTON: CSSProperties = {
  padding: "6px 12px",
  borderRadius: 8,
  border: "1px solid hsl(var(--border))",
  background: "hsl(var(--card))",
  color: "hsl(var(--foreground))",
  cursor: "pointer",
  fontSize: 13,
  fontFamily: "inherit",
};

export function FormRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<FormWidget>) {
  const fields = formFields(widget);
  const key = widget.key ?? "id";
  const { run, prompt } = useWidgetActions(boardContext);

  const [values, setValues] = useState<FormValues>(() =>
    initialValues(fields, null),
  );
  // The record the fields were filled from: null for none, which is what an
  // empty form already is, and undefined for "whatever comes next" — the state
  // a form is left in once what it sent was stored.
  const filledFrom = useRef<string | null | undefined>(null);
  const [record, setRecord] = useState<Record<string, unknown> | null>(null);
  // The record as it was last read, refilled from or not: what starting over
  // goes back to.
  const latest = useRef<Record<string, unknown> | null>(null);

  useSourceArrivals(boardContext, widget.source, (value) => {
    const next = asRecord(value);
    const id = recordIdentity(next, key);
    latest.current = next;
    if (filledFrom.current === id) {
      return;
    }
    filledFrom.current = id;
    setRecord(next);
    setValues(initialValues(fields, next));
    setShowMissing(false);
    setProblem(null);
  });

  const setValue = (name: string, value: unknown) =>
    setValues((prev) => ({ ...prev, [name]: value }));

  // ── sending ──────────────────────────────────────────────────────────────
  const [phase, setPhaseRaw] = useState<Phase>("editing");
  const phaseRef = useRef<Phase>("editing");
  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseRaw(next);
  };
  const [problem, setProblem] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const sentRef = useRef<FormValues | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const stored = () => {
    if (phaseRef.current === "editing") {
      return;
    }
    clearTimeout(timer.current);
    setPhase("editing");
    setProblem(null);
    setShowMissing(false);
    filledFrom.current = undefined;
    setRecord(null);
    setValues(initialValues(fields, null));
    const sent = sentRef.current;
    sentRef.current = null;
    if (widget.afterSave?.length) {
      void run({ actions: widget.afterSave, value: sent });
    }
  };

  const refused = (reason: unknown) => {
    if (phaseRef.current === "editing") {
      return;
    }
    clearTimeout(timer.current);
    setPhase("editing");
    setProblem(asText(reason));
  };

  const startOver = () => {
    const next = latest.current;
    filledFrom.current = recordIdentity(next, key);
    setRecord(next);
    setValues(initialValues(fields, next));
    setShowMissing(false);
    setProblem(null);
  };

  const missing = missingFields(fields, values);
  const busy = phase !== "editing";
  const submitPress = usePressFeedback("primary", busy);

  const submit = async () => {
    if (busy) {
      return;
    }
    if (missing.length) {
      setShowMissing(true);
      return;
    }
    setProblem(null);
    setPhase("sending");
    const input = formInput(fields, values);
    sentRef.current = input;
    const went = await run({
      confirm: widget.confirm,
      actions: widget.actions,
      value: input,
    });
    if (phaseRef.current !== "sending") {
      // Answered already, while the request was on its way.
      return;
    }
    if (!went) {
      setPhase("editing");
      return;
    }
    if (!widget.saved) {
      stored();
      return;
    }
    setPhase("waiting");
    timer.current = setTimeout(() => {
      if (phaseRef.current === "waiting") {
        setPhase("editing");
        setProblem(
          "No answer from the board yet. What you wrote is still here; try again.",
        );
      }
    }, ANSWER_TIMEOUT_MS);
  };

  const formId = useId();

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 14,
        width: "100%",
        minWidth: 0,
      }}
    >
      {/* Always listening, and deciding by the phase: a browser runtime can
          answer before a listener mounted on sending would have subscribed. */}
      {widget.saved && (
        <Listener
          boardContext={boardContext}
          source={widget.saved}
          onValue={stored}
        />
      )}
      {(widget.refused ?? []).map((source, i) => (
        <Listener
          key={`${source.serviceUuid}:${source.path ?? ""}:${i}`}
          boardContext={boardContext}
          source={source}
          onValue={refused}
        />
      ))}
      {fields.map((field) => (
        <Field
          key={field.name}
          id={`${formId}-${field.name}`}
          field={field}
          value={values[field.name]}
          record={record}
          missing={showMissing && missing.includes(field.name)}
          onChange={(value) => setValue(field.name, value)}
        />
      ))}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <button
          type="submit"
          disabled={busy}
          {...submitPress.handlers}
          style={{
            padding: "8px 18px",
            borderRadius: 8,
            border: "1px solid transparent",
            backgroundColor: "hsl(var(--primary))",
            color: "hsl(var(--primary-foreground))",
            cursor: busy ? "default" : "pointer",
            opacity: busy ? 0.7 : 1,
            fontSize: 14,
            fontWeight: 500,
            fontFamily: "inherit",
            ...submitPress.style,
          }}
        >
          {busy ? "Saving…" : (widget.submitLabel ?? "Save")}
        </button>
        {widget.resetLabel && (
          <button
            type="button"
            disabled={busy}
            onClick={startOver}
            style={{ ...SMALL_BUTTON, opacity: busy ? 0.6 : 1 }}
          >
            {widget.resetLabel}
          </button>
        )}
        {problem && (
          <span
            role="alert"
            style={{ fontSize: 13, color: "hsl(var(--destructive))" }}
          >
            {problem}
          </span>
        )}
        {!problem && showMissing && missing.length > 0 && (
          <span
            role="alert"
            style={{ fontSize: 13, color: "hsl(var(--destructive))" }}
          >
            Fill in{" "}
            {missing
              .map((name) => fields.find((f) => f.name === name)?.label ?? name)
              .join(", ")}{" "}
            first.
          </span>
        )}
      </div>
      {prompt}
    </form>
  );
}

function Field({
  id,
  field,
  value,
  record,
  missing,
  onChange,
}: {
  id: string;
  field: FormField;
  value: unknown;
  record: Record<string, unknown> | null;
  missing: boolean;
  onChange: (value: unknown) => void;
}) {
  const style: CSSProperties = {
    ...FIELD,
    borderColor: missing ? "hsl(var(--destructive))" : FIELD.borderColor,
  };
  const label = field.label ?? field.name;
  const input = field.input ?? "text";

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}
    >
      {input !== "markdown" && (
        <label htmlFor={id} style={LABEL}>
          {label}
          {field.required ? " *" : ""}
        </label>
      )}
      {input === "text" && (
        <input
          id={id}
          type="text"
          value={asText(value)}
          placeholder={field.placeholder}
          aria-invalid={missing || undefined}
          onChange={(e) => onChange(e.target.value)}
          style={style}
        />
      )}
      {input === "date" && (
        <input
          id={id}
          type="date"
          value={asText(value)}
          aria-invalid={missing || undefined}
          onChange={(e) => onChange(e.target.value)}
          style={{ ...style, maxWidth: 220 }}
        />
      )}
      {input === "multiline" && (
        <textarea
          id={id}
          value={asText(value)}
          placeholder={field.placeholder}
          rows={field.rows ?? 10}
          aria-invalid={missing || undefined}
          onChange={(e) => onChange(e.target.value)}
          style={{ ...style, resize: "vertical" }}
        />
      )}
      {input === "markdown" && (
        <MarkdownField
          id={id}
          label={`${label}${field.required ? " *" : ""}`}
          field={field}
          value={asText(value)}
          style={style}
          missing={missing}
          onChange={onChange}
        />
      )}
      {input === "image" && (
        <PictureField
          id={id}
          label={label}
          value={value}
          current={field.preview ? record?.[field.preview] : undefined}
          missing={missing}
          onChange={onChange}
        />
      )}
    </div>
  );
}

/** Markdown written as text, with the way it will look a press away. */
function MarkdownField({
  id,
  label,
  field,
  value,
  style,
  missing,
  onChange,
}: {
  id: string;
  label: string;
  field: FormField;
  value: string;
  style: CSSProperties;
  missing: boolean;
  onChange: (value: unknown) => void;
}) {
  const [preview, setPreview] = useState(false);
  const tab = (active: boolean): CSSProperties => ({
    appearance: "none",
    border: "none",
    background: "transparent",
    padding: "2px 0",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: 12,
    color: active ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground))",
    borderBottom: `2px solid ${active ? "var(--hkp-accent)" : "transparent"}`,
  });
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <label htmlFor={id} style={{ ...LABEL, flex: 1 }}>
          {label}
        </label>
        <button
          type="button"
          aria-pressed={!preview}
          onClick={() => setPreview(false)}
          style={tab(!preview)}
        >
          Write
        </button>
        <button
          type="button"
          aria-pressed={preview}
          onClick={() => setPreview(true)}
          style={tab(preview)}
        >
          Preview
        </button>
      </div>
      {/* Hidden rather than removed while previewing, so the text keeps its
          place and its undo history. */}
      <textarea
        id={id}
        value={value}
        placeholder={field.placeholder}
        rows={field.rows ?? 10}
        aria-invalid={missing || undefined}
        onChange={(e) => onChange(e.target.value)}
        style={{
          ...style,
          resize: "vertical",
          display: preview ? "none" : undefined,
        }}
      />
      {preview && (
        <div
          className="hkp-markdown"
          style={{
            ...style,
            minHeight: 120,
            overflowWrap: "anywhere",
          }}
        >
          {value.trim() ? (
            <Suspense
              fallback={<div style={{ whiteSpace: "pre-wrap" }}>{value}</div>}
            >
              <MarkdownBody text={value} fontSize={15} />
            </Suspense>
          ) : (
            <span style={{ color: "hsl(var(--muted-foreground))" }}>
              Nothing written yet.
            </span>
          )}
        </div>
      )}
    </>
  );
}

/**
 * A picture from the device: the one the record has until another is picked,
 * which is prepared (`scalePicture`) and shown before it is sent.
 */
function PictureField({
  id,
  label,
  value,
  current,
  missing,
  onChange,
}: {
  id: string;
  label: string;
  value: unknown;
  current: unknown;
  missing: boolean;
  onChange: (value: unknown) => void;
}) {
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const picked = isPickedPicture(value) ? value : null;
  // What the record already had, while the field still holds it.
  const kept = !picked && typeof value === "string" && value.trim() !== "";
  const shown = picked
    ? inlineAddress(picked)
    : kept
      ? pictureAddress(current)
      : undefined;
  const has = !!picked || kept;

  const choose = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    setProblem(null);
    setPreparing(true);
    try {
      onChange(await scalePicture(file));
    } catch (err) {
      setProblem(
        err instanceof PictureError
          ? err.message
          : "This picture could not be prepared.",
      );
    } finally {
      setPreparing(false);
      if (fileInput.current) {
        fileInput.current.value = "";
      }
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {shown && (
        <img
          src={shown}
          alt={`${label}: the picture that will be published`}
          style={{
            maxWidth: "100%",
            maxHeight: 240,
            alignSelf: "flex-start",
            borderRadius: 8,
            objectFit: "contain",
            background: "hsl(var(--muted))",
          }}
        />
      )}
      {has && !shown && (
        <span style={{ fontSize: 13, color: "hsl(var(--muted-foreground))" }}>
          The picture it has now.
        </span>
      )}
      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <input
          ref={fileInput}
          id={id}
          type="file"
          accept={ACCEPTED_PICTURES}
          aria-invalid={missing || undefined}
          onChange={(e) => void choose(e.target.files?.[0])}
          style={{ display: "none" }}
        />
        <button
          type="button"
          disabled={preparing}
          onClick={() => fileInput.current?.click()}
          style={{
            ...SMALL_BUTTON,
            borderColor: missing
              ? "hsl(var(--destructive))"
              : SMALL_BUTTON.borderColor,
          }}
        >
          {preparing
            ? "Preparing…"
            : has
              ? "Another picture"
              : "Choose a picture"}
        </button>
        {has && !preparing && (
          <button
            type="button"
            onClick={() => onChange("")}
            style={SMALL_BUTTON}
          >
            No picture
          </button>
        )}
        {problem && (
          <span
            role="alert"
            style={{ fontSize: 13, color: "hsl(var(--destructive))" }}
          >
            {problem}
          </span>
        )}
      </div>
    </div>
  );
}
