import { describe, expect, it, vi } from "vitest";

import board from "../../../../boards/news-site-demo-board.json";
import SqlDescriptor from "../../runtime/browser/services/Sql";
import { facadeProblems } from "../validateFacade";

/**
 * The news site's own statements, run by the people it is shared with.
 *
 * Deployed, every member may call the board's entry point with any payload at
 * all, so what is pinned here is what the statements decide for themselves: who
 * wrote an article comes from the run's caller, a draft is its writer's alone,
 * and what is refused is refused with a reason.
 *
 * The statements are read out of the board rather than repeated here — a copy
 * would pass while the board was broken — and run on the engine the browser's
 * `sql` uses, which is SQLite like hkp-node's.
 */

type Entry = {
  uuid: string;
  serviceId: string;
  state: Record<string, any>;
};
type Person = { sub: string; email?: string; name?: string; role: string };
type Said = Record<string, any>;

const services = board.services.node as Entry[];
const order = services.map((svc) => svc.uuid);
const find = (uuid: string) => services.find((svc) => svc.uuid === uuid)!;

const OWNER: Person = { sub: "auth0|owner", email: "owner@school.example", role: "owner" };
const ANNA: Person = { sub: "auth0|anna", email: "anna@example.com", name: "Anna", role: "member" };
const BEN: Person = { sub: "auth0|ben", email: "ben@example.com", name: "Ben", role: "member" };

const IMAGES = "https://node.example/hosted/abc";
let counter = 0;

/** The board's pipeline on a database of its own, as its runtime calls it. */
function newsroom() {
  const database = `news-site-test-${Date.now()}-${++counter}`;
  let actor: Record<string, unknown> = { kind: "local" };
  let said: Said = {};
  const pipeline = services
    .filter((svc) => svc.serviceId === "sql")
    .map(({ uuid, state }) => {
      const app = {
        notify: (_svc: unknown, payload: unknown) => {
          said[uuid] = payload;
        },
        log: vi.fn(),
        next: vi.fn(),
        sendAction: vi.fn(),
        getAuthenticatedUser: () => null,
        currentContext: () => ({ requestId: "r", runId: "run", actor }),
      };
      const svc: any = SqlDescriptor.create(
        app as any,
        "test-board",
        SqlDescriptor as any,
        uuid,
      );
      svc.configure({ ...state, database });
      return svc;
    });

  /** What a tap does, as `who`: answers with what each service said. */
  const run = async (
    runActor: Record<string, unknown>,
    payload: Record<string, unknown>,
  ): Promise<Said> => {
    actor = runActor;
    said = {};
    // What the Map at the head makes of a request: its own address for the
    // pictures over whatever the request says.
    let value: unknown = { intent: "none", ...payload, imageBase: IMAGES };
    for (const svc of pipeline) {
      value = await svc.process(value);
      if (value === null) {
        break;
      }
    }
    return said;
  };

  const act = (who: Person, payload: Record<string, unknown> = {}) =>
    run({ kind: "person", ...who, expiresAt: Date.now() + 60_000 }, payload);

  /** An article, written and published by `who`. Answers with its id. */
  const publish = async (
    who: Person,
    title: string,
    { date = "2026-12-01", body = "Some text.", image = "" } = {},
  ): Promise<string> => {
    const started = await act(who, { intent: "start" });
    await act(who, { intent: "set-title", value: title });
    await act(who, { intent: "set-date", value: date });
    if (image) {
      await act(who, { intent: "set-image", value: image });
    }
    const done = await act(who, { intent: "publish", body });
    expect(done["save-article"].error).toBeUndefined();
    return started["the-draft"].rows[0].article;
  };

  /** What the owner does in SQL by hand, past the board. */
  const byHand = async (statement: string) => {
    const app = { notify: vi.fn(), log: vi.fn(), next: vi.fn(), sendAction: vi.fn() };
    const svc: any = SqlDescriptor.create(app as any, "by-hand", SqlDescriptor as any, "by-hand");
    svc.configure({ mode: "run", database, statement });
    return svc.process({});
  };

  const titles = (answer: Said) =>
    answer.front.rows.map((row: Said) => row.title);

  return { act, run, publish, byHand, titles };
}

/** Every value of `key` in a document, however deep. */
function valuesOf(node: unknown, key: string, found: unknown[] = []): unknown[] {
  if (node && typeof node === "object") {
    for (const [name, value] of Object.entries(node)) {
      if (name === key) {
        found.push(value);
      }
      valuesOf(value, key, found);
    }
  }
  return found;
}

function processTargets(node: unknown, found = new Set<string>()): Set<string> {
  if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record.type === "process") {
      found.add(record.serviceUuid as string);
    }
    Object.values(record).forEach((value) => processTargets(value, found));
  }
  return found;
}

describe("the news site board", () => {
  it("has a valid facade that names only services the board has", () => {
    expect(facadeProblems(board.facade)).toEqual([]);
    const named = new Set(valuesOf(board.facade, "serviceUuid") as string[]);
    expect([...named].filter((uuid) => !order.includes(uuid))).toEqual([]);
  });

  it("is entered at its head and nowhere else, and configures nothing", () => {
    expect([...processTargets(board.facade)]).toEqual([order[0]]);
    // A member may process but never configure.
    expect(valuesOf(board.facade, "configure")).toEqual([]);
    // A request cannot say where the pictures are.
    expect(find("newsroom").state).toMatchObject({
      mode: "overwrite",
      template: { imageBase: "hkp-mount://node/images" },
    });
  });

  it("offers the pictures one at a time, to read and nothing else", () => {
    const [request, storage] = find("images").state.onRequest;
    // A bare storage answers GET / with a list of every file it holds.
    expect(request.state).toEqual({
      mode: "replace",
      template: { op: "read", "path=": "params.meta.path" },
    });
    expect(storage).toMatchObject({ serviceId: "storage", state: { readOnly: true } });
    expect(order.at(-1)).toBe("images");
  });

  it("says why anything a person asked for was refused", () => {
    const noticed = board.facade.notices.map((notice) => notice.source.serviceUuid);
    const statements = services.filter((svc) => svc.serviceId === "sql");
    expect(statements.filter((svc) => !noticed.includes(svc.uuid))).toEqual([]);
  });
});

describe("the news site, shared", () => {
  it("publishes what one member writes for another to read", async () => {
    const { act, publish, titles } = newsroom();
    const id = await publish(ANNA, "Sports day", { body: "We **won**.\nAll of us." });

    const bens = await act(BEN);

    expect(titles(bens)).toEqual(["Sports day"]);
    expect(bens.front.rows[0].byline).toBe("2026-12-01 · Anna");
    expect(bens["open-article"].rows[0]).toMatchObject({
      id,
      title: "Sports day",
      body: "We **won**.\nAll of us.",
      byline: "2026-12-01 · Anna",
      missing: 0,
    });
  });

  it("names the caller as the author, whatever the payload claims", async () => {
    const { act } = newsroom();
    await act(BEN, { intent: "start", caller_email: ANNA.email });
    await act(BEN, { intent: "set-title", value: "Mine", writer: ANNA.email });
    const done = await act(BEN, {
      intent: "publish",
      body: "Text",
      authorName: "Anna",
      authorEmail: ANNA.email,
      caller_name: "Anna",
      caller_email: ANNA.email,
    });
    expect(done.front.rows[0].byline).toMatch(/ · Ben$/);
  });

  it("keeps a draft to its writer", async () => {
    const { act } = newsroom();
    await act(ANNA, { intent: "start" });
    await act(ANNA, { intent: "set-title", value: "Secret" });

    const bens = await act(BEN, { intent: "set-title", value: "Spoiled" });
    expect(bens["the-draft"].rows).toEqual([]);
    await act(BEN, { intent: "discard" });
    await act(BEN, { intent: "publish", body: "Text" });

    const annas = await act(ANNA);
    expect(annas["the-draft"].rows[0].title).toBe("Secret");
    expect(annas.front.rows).toEqual([]);
  });

  it("refuses an article with no title or no text, and keeps the draft", async () => {
    const { act } = newsroom();
    await act(ANNA, { intent: "start" });
    const untitled = await act(ANNA, { intent: "publish", body: "Text" });
    expect(untitled["save-article"].error).toMatch(/an article needs a title/);
    // The pipeline stops there, so nothing redraws what is being typed.
    expect(untitled["the-draft"]).toBeUndefined();

    await act(ANNA, { intent: "set-title", value: "Title" });
    for (const body of [undefined, "", " \n\t\r\n "]) {
      const empty = await act(ANNA, { intent: "publish", body });
      expect(empty["save-article"].error).toMatch(/an article needs some text/);
    }

    const after = await act(ANNA);
    expect(after["the-draft"].rows[0].title).toBe("Title");
    expect(after.front.rows).toEqual([]);
  });

  it("takes a real day only, written year first", async () => {
    const { act } = newsroom();
    const started = await act(ANNA, { intent: "start" });
    expect(started["the-draft"].rows[0].date).toMatch(/^\d{4}-\d\d-\d\d$/);
    for (const value of ["20.12.2026", "2026-13-01", "2026-02-31", "", "soon"]) {
      const refused = await act(ANNA, { intent: "set-date", value });
      expect(refused["change-draft"].error, value).toMatch(/write the date as/);
    }
    const taken = await act(ANNA, { intent: "set-date", value: "2028-02-29" });
    expect(taken["the-draft"].rows[0].date).toBe("2028-02-29");
  });

  it("takes the name of a picture file, never an address or a script", async () => {
    const { act, publish } = newsroom();
    await act(ANNA, { intent: "start" });
    for (const value of [
      "https://elsewhere.example/a.jpg",
      "../secret.jpg",
      ".hidden.png",
      "folder/a.png",
      "drawing.svg",
      "page.html",
      "jpg",
    ]) {
      const refused = await act(ANNA, { intent: "set-image", value });
      expect(refused["change-draft"].error, value).toMatch(/a picture is a file name/);
    }
    await act(ANNA, { intent: "discard" });

    await publish(ANNA, "With a picture", { image: "sports-day.jpg" });
    const shown = await act(BEN, { imageBase: "https://evil.example" });
    expect(shown["open-article"].rows[0].imageUrl).toBe(`${IMAGES}/sports-day.jpg`);
  });

  it("lists the newest first, ten at a time, and offers more while there is more", async () => {
    const { act, publish, titles } = newsroom();
    for (let day = 10; day < 22; day++) {
      await publish(ANNA, `Day ${day}`, { date: `2026-11-${day}` });
    }
    const first = await act(BEN, { limit: 10 });
    expect(titles(first)).toHaveLength(10);
    expect(titles(first)[0]).toBe("Day 21");
    expect(first.more.rows).toEqual([{ next: 20 }]);

    const rest = await act(BEN, { limit: first.more.rows[0].next });
    expect(titles(rest)).toHaveLength(12);
    expect(rest.more.rows).toEqual([]);

    // A limit is a member's to send, so it has bounds of its own.
    expect(titles(await act(BEN, { limit: -1 }))).toHaveLength(1);
    expect(titles(await act(BEN, { limit: "all" }))).toHaveLength(1);
    expect(titles(await act(BEN))).toHaveLength(10);
  }, 30_000);

  it("opens the article asked for, the newest otherwise, and marks it", async () => {
    const { act, publish } = newsroom();
    expect((await act(BEN))["open-article"].rows[0]).toMatchObject({
      title: "Nothing published yet",
      missing: 1,
    });
    const older = await publish(ANNA, "Older", { date: "2026-11-01" });
    await publish(ANNA, "Newer", { date: "2026-11-02" });

    expect((await act(BEN))["open-article"].rows[0].title).toBe("Newer");
    const asked = await act(BEN, { articleId: older });
    expect(asked["open-article"].rows[0].title).toBe("Older");
    expect(asked.front.rows.map((row: Said) => row.current)).toEqual([0, 1]);
  });

  it("lets any member change an article, keeps its author, and says who changed it", async () => {
    const { act, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");

    const editing = await act(BEN, { intent: "edit", id });
    expect(editing["the-draft"].rows[0]).toMatchObject({ article: id, title: "Sports day", body: "Some text." });
    await act(BEN, { intent: "set-title", value: "Sports week" });
    const done = await act(BEN, { intent: "publish", articleId: id, body: "Better text." });

    expect(done.front.rows).toHaveLength(1);
    expect(done["open-article"].rows[0]).toMatchObject({ title: "Sports week", body: "Better text." });
    expect(done["open-article"].rows[0].byline).toMatch(/^2026-12-01 · Anna · changed by Ben on /);
    expect(done["the-draft"].rows).toEqual([]);
  });

  it("asks before an unfinished article gives way to another", async () => {
    const { act, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");
    expect((await act(BEN))["open-article"].rows[0].editPrompt).toBe("");

    await act(BEN, { intent: "start" });
    await act(BEN, { intent: "set-title", value: "Unfinished" });
    // Starting again opens the one there is.
    expect((await act(BEN, { intent: "start" }))["the-draft"].rows[0].title).toBe("Unfinished");
    expect((await act(BEN))["open-article"].rows[0].editPrompt).toMatch(/unfinished article/);
    expect((await act(BEN, { intent: "edit", id }))["the-draft"].rows[0].title).toBe("Sports day");
  });

  it("lets any member delete an article, and refuses a change to it afterwards", async () => {
    const { act, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");
    await act(ANNA, { intent: "edit", id });

    const deleted = await act(BEN, { intent: "delete", id });
    expect(deleted.front.rows).toEqual([]);
    expect((await act(BEN, { articleId: id }))["open-article"].rows[0]).toMatchObject({
      title: "This article is no longer here",
      missing: 1,
    });

    const late = await act(ANNA, { intent: "publish", body: "Still writing" });
    expect(late["save-article"].error).toMatch(/was deleted while you were writing/);
    // Her draft is not lost with it.
    expect((await act(ANNA))["the-draft"].rows).toHaveLength(1);
  });

  it("keeps a deleted article, so that its owner can bring it back", async () => {
    const { act, publish, byHand, titles } = newsroom();
    const id = await publish(ANNA, "Sports day");
    await act(BEN, { intent: "delete", id });
    expect(await byHand("UPDATE article SET deletedAt = NULL")).toMatchObject({ changes: 1 });
    expect(titles(await act(ANNA))).toEqual(["Sports day"]);
  });

  it("never shows one person another's address", async () => {
    const { act, publish } = newsroom();
    const id = await publish(OWNER, "From the owner");
    await act(ANNA, { intent: "edit", id });
    await act(ANNA, { intent: "publish", body: "Changed" });
    await act(OWNER, { intent: "start" });

    const bens = await act(BEN);
    expect(bens["open-article"].rows[0].byline).toMatch(/the newsroom · changed by Anna/);
    expect(JSON.stringify(bens)).not.toContain("@");
  });

  it("takes nothing from a person without a verified address, or from no person", async () => {
    const { act, run, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");
    const nobody = { sub: "auth0|x", role: "member" };
    for (const who of [
      (payload: Said) => act(nobody, payload),
      (payload: Said) => run({ kind: "mount" }, payload),
      (payload: Said) => run({ kind: "board" }, payload),
    ]) {
      const claim = { caller_email: ANNA.email, writer: ANNA.email };
      expect((await who({ intent: "start", ...claim }))["start-article"].error).toMatch(/verified address/);
      expect((await who({ intent: "edit", id, ...claim }))["edit-article"].error).toMatch(/verified address/);
      expect((await who({ intent: "delete", id, ...claim }))["delete-article"].error).toMatch(/verified address/);
    }
    expect((await act(BEN)).front.rows).toHaveLength(1);
  });

  it("works for the one person in a playground without sign-in", async () => {
    const { run } = newsroom();
    const local = (payload: Said) => run({ kind: "local" }, payload);
    await local({ intent: "start" });
    await local({ intent: "set-title", value: "Trying it out" });
    const done = await local({ intent: "publish", body: "Hello" });
    expect(done.front.rows[0]).toMatchObject({ title: "Trying it out" });
    expect(done.front.rows[0].byline).toMatch(/the newsroom$/);
  });
});
