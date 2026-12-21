import type { FormField, FormWidget } from "./types";

/**
 * What a form holds and when it lets go of it, apart from how it is drawn.
 *
 * The rules are the form's whole reason to exist, so they are kept where a
 * test can reach them without a screen:
 *
 * - **A record fills the fields once.** The same record read again — every
 *   change on the board re-runs the reads — leaves what somebody is typing
 *   alone. Only a different record, by its `key`, or no record at all after
 *   one, replaces it.
 * - **What is typed is kept until the board says it was stored.** A refusal,
 *   or no answer, leaves it where it is.
 */

export type FormValues = Record<string, unknown>;

/** A picture picked on the device, as a form sends it. */
export type PickedPicture = {
  base64: string;
  mediaType: string;
  width: number;
  height: number;
};

export function isPickedPicture(value: unknown): value is PickedPicture {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as PickedPicture).base64 === "string"
  );
}

/** The day on this device, as YYYY-MM-DD — not the UTC day an ISO time has. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function defaultOf(field: FormField, now: Date): unknown {
  if (field.default === undefined) {
    return "";
  }
  if (field.default === "today" && field.input === "date") {
    return localDay(now);
  }
  return field.default;
}

/** The record a source value stands for, or null for none. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Which record a value is: its `key` field, as text. Null for no record, and
 * for a record with no key — which can only be told apart from the next one by
 * being a different record, so each arrival counts as the same.
 */
export function recordIdentity(
  record: Record<string, unknown> | null,
  key = "id",
): string | null {
  if (!record) {
    return null;
  }
  const id = record[key];
  return id === undefined || id === null ? "" : String(id);
}

/** The fields as they start: from the record where it has a value, else the default. */
export function initialValues(
  fields: FormField[],
  record: Record<string, unknown> | null,
  now: Date = new Date(),
): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    const fromRecord = record?.[field.name];
    values[field.name] =
      fromRecord === undefined || fromRecord === null
        ? defaultOf(field, now)
        : field.input === "image"
          ? fromRecord
          : typeof fromRecord === "object"
            ? JSON.stringify(fromRecord)
            : String(fromRecord);
  }
  return values;
}

/** Whether a field has nothing in it, as `required` means it. */
export function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === "string") {
    return value.trim() === "";
  }
  return false;
}

/** The fields that are required and empty, by name. */
export function missingFields(fields: FormField[], values: FormValues): string[] {
  return fields
    .filter((field) => field.required && isEmpty(values[field.name]))
    .map((field) => field.name);
}

/** What the form sends: every field, by name. */
export function formInput(fields: FormField[], values: FormValues): FormValues {
  const input: FormValues = {};
  for (const field of fields) {
    input[field.name] = values[field.name] ?? "";
  }
  return input;
}

/**
 * The fields of a form, made safe to draw: no two with one name, since only
 * one of them could be sent.
 */
export function formFields(widget: Pick<FormWidget, "fields">): FormField[] {
  const seen = new Set<string>();
  return (Array.isArray(widget.fields) ? widget.fields : []).filter((field) => {
    if (!field || typeof field.name !== "string" || !field.name) {
      return false;
    }
    if (seen.has(field.name)) {
      return false;
    }
    seen.add(field.name);
    return true;
  });
}
