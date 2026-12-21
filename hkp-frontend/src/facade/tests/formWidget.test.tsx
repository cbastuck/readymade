import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";

import { LayoutNode } from "../panels/LayoutNode";
import type { BoardContextState } from "hkp-frontend/src/BoardContext";
import type { FormWidget, LayoutItem } from "../types";
import {
  formInput,
  initialValues,
  localDay,
  missingFields,
  recordIdentity,
} from "../form";
import { ANSWER_TIMEOUT_MS } from "../panels/renderers/FormRenderer";
import { fittedSize } from "../panels/renderers/form/scalePicture";

/**
 * A form: fields filled in together and sent once.
 *
 * What is pinned here is what a person keeps. What they typed is not replaced
 * by the record they are editing being read again, and it is not dropped until
 * the board says it stored what was sent — a refusal, or no answer at all,
 * leaves it where it was.
 */

// ── a board that only listens and answers ────────────────────────────────────
const listeners = new Map<string, Set<(n: unknown) => void>>();
const sent: Array<{ service: string; payload: any }> = [];

vi.mock("../serviceNotifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../serviceNotifications")>()),
  useMissingServices: () => [],
  useResolvedService: (_ctx: unknown, uuid: string | undefined) =>
    uuid ? { uuid } : null,
  useServiceNotifications: (
    service: { uuid: string } | null,
    handler: (n: unknown) => void,
  ) => {
    useEffect(() => {
      if (!service) {
        return;
      }
      const set = listeners.get(service.uuid) ?? new Set();
      set.add(handler);
      listeners.set(service.uuid, set);
      return () => {
        set.delete(handler);
      };
    });
  },
}));

vi.mock("../boardServices", () => ({
  findService: () => null,
  processService: (_ctx: unknown, service: string, payload: unknown) => {
    sent.push({ service, payload });
    return true;
  },
}));

/** A service saying something, as its notification. */
function say(service: string, notification: unknown) {
  act(() => {
    for (const handler of listeners.get(service) ?? []) {
      handler(notification);
    }
  });
}

const boardContext = {
  scopes: {},
  services: {},
  runtimes: [],
} as unknown as BoardContextState;

const article: FormWidget = {
  type: "form",
  source: { serviceUuid: "editing", path: "rows.0" },
  submitLabel: "Publish",
  fields: [
    { name: "title", label: "Title", required: true },
    { name: "date", label: "Date", input: "date", default: "today" },
    { name: "image", label: "Picture", input: "image", preview: "imageUrl" },
    { name: "body", label: "Text", input: "markdown", required: true },
  ],
  actions: [
    {
      type: "process",
      serviceUuid: "newsroom",
      payload: { intent: "publish", article: "$$input" },
    },
  ],
  saved: { serviceUuid: "save-article", path: "changes" },
  refused: [{ serviceUuid: "save-article", path: "error" }],
  afterSave: [{ type: "set-state", key: "after", value: "saved" }],
};

function renderForm(widget: FormWidget = article) {
  return render(
    <LayoutNode
      item={widget as unknown as LayoutItem}
      boardContext={boardContext}
      panelContext={{ knobValues: {}, onKnobChange: () => {} }}
    />,
  );
}

const field = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: RegExp, value: string) =>
  fireEvent.change(field(name), { target: { value } });
const publish = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Publish|Saving/ }));
  });
};

beforeEach(() => {
  listeners.clear();
  sent.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("what a form holds", () => {
  it("starts from the record, or from the defaults without one", () => {
    const now = new Date(2026, 11, 21, 23, 30);
    expect(initialValues(article.fields, null, now)).toEqual({
      title: "",
      date: "2026-12-21",
      image: "",
      body: "",
    });
    expect(
      initialValues(
        article.fields,
        { id: "a1", title: "Sports day", date: "2026-06-01", image: "x.jpg", body: "Ran" },
        now,
      ),
    ).toEqual({ title: "Sports day", date: "2026-06-01", image: "x.jpg", body: "Ran" });
  });

  it("takes today as the day on the device, not in Greenwich", () => {
    expect(localDay(new Date(2026, 0, 1, 0, 15))).toBe("2026-01-01");
  });

  it("knows a record by its key", () => {
    expect(recordIdentity(null)).toBeNull();
    expect(recordIdentity({ id: 7 })).toBe("7");
    expect(recordIdentity({ slug: "a" }, "slug")).toBe("a");
  });

  it("names what is required and empty, and sends every field", () => {
    const values = { title: "  ", date: "2026-12-21", image: "", body: "x" };
    expect(missingFields(article.fields, values)).toEqual(["title"]);
    expect(formInput(article.fields, { title: "T" })).toEqual({
      title: "T",
      date: "",
      image: "",
      body: "",
    });
  });

  it("draws a picture no longer than 1600 on its long side", () => {
    expect(fittedSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fittedSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe("the form widget", () => {
  it("sends every field as one object, once", async () => {
    renderForm();
    type(/^Title/, "Sports day");
    type(/^Text/, "The relay was **close**.");
    await publish();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      service: "newsroom",
      payload: {
        intent: "publish",
        article: {
          title: "Sports day",
          date: localDay(),
          image: "",
          body: "The relay was **close**.",
        },
      },
    });
  });

  it("refuses to send while a required field is empty, and says which", async () => {
    renderForm();
    type(/^Text/, "Some text");
    await publish();
    expect(sent).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toContain("Title");
  });

  it("keeps what was typed until the board says it was stored", async () => {
    renderForm();
    type(/^Title/, "Sports day");
    type(/^Text/, "Ran");
    await publish();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(field(/^Title/).value).toBe("Sports day");

    // A run that changed nothing is no answer.
    say("save-article", { changes: 0 });
    expect(field(/^Title/).value).toBe("Sports day");

    say("save-article", { changes: 1 });
    expect(field(/^Title/).value).toBe("");
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
  });

  it("keeps what was typed when the board refuses it, and says why", async () => {
    renderForm();
    type(/^Title/, "Sports day");
    type(/^Text/, "Ran");
    await publish();
    say("save-article", { error: "write the date as year-month-day" });
    expect(field(/^Title/).value).toBe("Sports day");
    expect(screen.getByRole("alert").textContent).toBe(
      "write the date as year-month-day",
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
  });

  it("gives the button back when no answer comes", async () => {
    vi.useFakeTimers();
    renderForm();
    type(/^Title/, "Sports day");
    type(/^Text/, "Ran");
    await publish();
    act(() => {
      vi.advanceTimersByTime(ANSWER_TIMEOUT_MS);
    });
    expect(field(/^Title/).value).toBe("Sports day");
    expect(screen.getByRole("alert").textContent).toContain("No answer");
  });

  it("hears nothing as an answer that arrives before anything was sent", () => {
    renderForm();
    type(/^Title/, "Sports day");
    say("save-article", { changes: 1 });
    say("save-article", { error: "somebody else's" });
    expect(field(/^Title/).value).toBe("Sports day");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is filled from a record, and not again from the same one", () => {
    renderForm();
    say("editing", {
      rows: [{ id: "a1", title: "Sports day", date: "2026-06-01", body: "Ran" }],
    });
    expect(field(/^Title/).value).toBe("Sports day");
    type(/^Title/, "Sports day, again");

    // The same record, read again by another change on the board.
    say("editing", {
      rows: [{ id: "a1", title: "Sports day", date: "2026-06-01", body: "Ran" }],
    });
    expect(field(/^Title/).value).toBe("Sports day, again");

    // Another record replaces it; none empties it.
    say("editing", { rows: [{ id: "a2", title: "Fair", date: "2026-07-01", body: "x" }] });
    expect(field(/^Title/).value).toBe("Fair");
    say("editing", { rows: [] });
    expect(field(/^Title/).value).toBe("");
  });

  it("leaves a new article being typed alone while the board reads nothing again", () => {
    renderForm();
    type(/^Title/, "Draft");
    say("editing", { rows: [] });
    say("editing", { unrelated: true });
    expect(field(/^Title/).value).toBe("Draft");
  });

  it("sends a picture it has as the record's value, and a removed one as nothing", async () => {
    renderForm();
    say("editing", {
      rows: [
        {
          id: "a1",
          title: "Sports day",
          date: "2026-06-01",
          image: "x.jpg",
          imageUrl: "https://node.example/hosted/abc/x.jpg",
          body: "Ran",
        },
      ],
    });
    expect(
      (screen.getByRole("img") as HTMLImageElement).getAttribute("src"),
    ).toBe("https://node.example/hosted/abc/x.jpg");
    await publish();
    expect(sent[0].payload.article.image).toBe("x.jpg");
    say("save-article", { error: "no" });

    fireEvent.click(screen.getByRole("button", { name: "No picture" }));
    expect(screen.queryByRole("img")).toBeNull();
    await publish();
    expect(sent[1].payload.article.image).toBe("");
  });

  it("runs what comes after a save once it was stored", async () => {
    const after: unknown[] = [];
    renderForm({
      ...article,
      afterSave: [
        {
          type: "process",
          serviceUuid: "after",
          payload: { done: "$$input" },
        },
      ],
    });
    type(/^Title/, "T");
    type(/^Text/, "B");
    await publish();
    expect(sent.map((call) => call.service)).toEqual(["newsroom"]);
    await act(async () => {
      say("save-article", { changes: 1 });
    });
    after.push(...sent.slice(1));
    expect(after).toEqual([
      {
        service: "after",
        payload: { done: { title: "T", date: localDay(), image: "", body: "B" } },
      },
    ]);
  });

  it("lets go at once where nothing can refuse it", async () => {
    renderForm({ ...article, saved: undefined, refused: undefined });
    type(/^Title/, "T");
    type(/^Text/, "B");
    await publish();
    expect(field(/^Title/).value).toBe("");
  });
});

describe("starting over", () => {
  it("puts back what the record says, or the defaults", () => {
    renderForm({ ...article, resetLabel: "Start over" });
    type(/^Title/, "Typed into a new one");
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(field(/^Title/).value).toBe("");

    say("editing", { rows: [{ id: "a1", title: "Sports day", body: "Ran" }] });
    type(/^Title/, "Changed");
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(field(/^Title/).value).toBe("Sports day");
  });
});
