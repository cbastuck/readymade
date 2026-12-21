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

/**
 * The board's pipeline on a database of its own, as its runtime calls it.
 *
 * Its SQL runs here as it is written. What runs around it is stood in for:
 * the head Map, which names a new article and a new picture, and the branch
 * that stores the picture, which says it did with `pictureStatus` (hkp-node's
 * `news-site-board.test.ts` runs both for real).
 */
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
    { picture = "" } = {},
  ): Promise<Said> => {
    actor = runActor;
    said = {};
    const id = `article-${++counter}`;
    // What the head makes of a request, over whatever the request says, and
    // what the branch storing a picture adds.
    let value: unknown = {
      intent: "none",
      editingId: "",
      ...payload,
      imageBase: IMAGES,
      newId: id,
      pictureName: picture || `${id}.jpg`,
      pictureStatus: picture ? 200 : 0,
    };
    for (const svc of pipeline) {
      value = await svc.process(value);
      if (value === null) {
        break;
      }
    }
    return said;
  };

  const act = (
    who: Person,
    payload: Record<string, unknown> = {},
    options: { picture?: string } = {},
  ) => run({ kind: "person", ...who, expiresAt: Date.now() + 60_000 }, payload, options);

  /** What the form sends when Publish is pressed. */
  const send = (
    who: Person,
    article: Record<string, unknown>,
    { id = "", picture = "" } = {},
  ) =>
    act(
      who,
      { intent: "publish", id, editingId: "", article },
      { picture },
    );

  /** An article, published by `who`. Answers with its id. */
  const publish = async (
    who: Person,
    title: string,
    { date = "2026-12-01", body = "Some text.", image = "", id = "" } = {},
  ): Promise<string> => {
    const done = await send(
      who,
      { title, date, body, image: image ? { base64: "/9j/AAAA" } : "" },
      { id, picture: image },
    );
    expect(done["save-article"].error).toBeUndefined();
    return done.published.rows[0].id;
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

  return { act, run, send, publish, byHand, titles };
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

/** Every object in a document whose `type` is this one, however deep. */
function nodesOfType(node: unknown, type: string, found: any[] = []): any[] {
  if (node && typeof node === "object") {
    if ((node as Record<string, unknown>).type === type) {
      found.push(node);
    }
    Object.values(node).forEach((child) => nodesOfType(child, type, found));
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
    // Nor which file a picture is written to, or what a new article is called.
    expect(find("newsroom").state).toEqual({
      mode: "overwrite",
      template: {
        imageBase: "hkp-mount://node/images",
        "pictureName=": "concat(uuid.v4(), '.jpg')",
        "newId=": "uuid.v4()",
      },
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

  it("shows the newest as a carousel that opens an article, and an article as its picture and formatted text", () => {
    const news = board.facade.panels.find((panel) => panel.id === "news")!;
    const carousel = (news.layout.items as any[]).find(
      (item) => item.display === "carousel",
    );
    expect(carousel).toMatchObject({
      type: "repeat",
      source: { serviceUuid: "headlines", path: "rows" },
      template: { type: "image", src: "{{item.imageUrl}}", title: "{{item.title}}" },
    });
    expect(carousel.template.actions.at(-1)).toEqual({
      type: "show-panel",
      panel: "article",
    });

    const article = board.facade.panels.find((panel) => panel.id === "article")!;
    const shown = (article.layout.items[0] as any).template.items as any[];
    expect(shown.map((widget) => widget.type)).toEqual(
      expect.arrayContaining(["image", "markdown"]),
    );
    expect(shown.find((widget) => widget.type === "markdown").value).toBe(
      "{{item.body}}",
    );
  });

  it("opens an article as a page of its own, and leaves it once it is deleted", () => {
    const article = board.facade.panels.find((panel) => panel.id === "article")!;
    expect(article).toMatchObject({ detailOf: "news", opens: "page" });
    const buttons: any[] = [];
    const walk = (node: any) => {
      if (node?.type === "button") {
        buttons.push(node);
      }
      for (const child of [...(node?.items ?? []), node?.template].filter(Boolean)) {
        walk(child);
      }
    };
    walk(article.layout);
    const remove = buttons.find((button) => button.label === "Delete");
    expect(remove.actions.at(-1)).toEqual({ type: "show-panel", panel: "news" });
  });

  it("looks like a site: its own accent and font, in a column", () => {
    expect(board.facade.theme).toEqual({
      accent: "blue",
      font: "serif",
      maxWidth: 880,
    });
  });

  it("says why anything a person asked for was refused", () => {
    // Publish says it in the form, everything else as a notice.
    const form = valuesOf(board.facade, "refused")[0] as Array<{ serviceUuid: string }>;
    const told = [
      ...board.facade.notices.map((notice) => notice.source.serviceUuid),
      ...form.map((source) => source.serviceUuid),
    ];
    const statements = services.filter((svc) => svc.serviceId === "sql");
    expect(statements.filter((svc) => !told.includes(svc.uuid))).toEqual([]);
  });

  it("writes an article in one form, sent once, and lets go of it once it is in", () => {
    const [form] = nodesOfType(board.facade, "form");
    expect(form).toMatchObject({
      source: { serviceUuid: "editing", path: "rows.0" },
      saved: { serviceUuid: "published", path: "rows.0.id" },
    });
    expect(form.fields.map((field: any) => [field.name, field.input ?? "text"])).toEqual([
      ["title", "text"],
      ["date", "date"],
      ["image", "image"],
      ["body", "markdown"],
    ]);
    // The whole article travels as one value, and the form is emptied after.
    expect(form.actions).toEqual([
      expect.objectContaining({
        type: "process",
        serviceUuid: "newsroom",
        payload: expect.objectContaining({ intent: "publish", article: "$$input", editingId: "" }),
      }),
    ]);
    // Every request says which article is being written, so that reading the
    // board again for something else never swaps the form's record.
    const requests = nodesOfType(board.facade, "process");
    expect(requests.filter((request) => !("editingId" in request.payload))).toEqual([]);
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
    const done = await act(BEN, {
      intent: "publish",
      id: "",
      article: {
        title: "Mine",
        date: "2026-12-01",
        body: "Text",
        authorName: "Anna",
        authorEmail: ANNA.email,
      },
      authorEmail: ANNA.email,
      caller_name: "Anna",
      caller_email: ANNA.email,
    });
    expect(done.front.rows[0].byline).toMatch(/ · Ben$/);
  });

  it("opens an article to change it, and a new one with nothing in it", async () => {
    const { act, publish } = newsroom();
    const fresh = await act(ANNA);
    // No title, date or text: the form starts from its own defaults.
    expect(fresh.editing.rows).toEqual([
      expect.objectContaining({
        id: "",
        heading: "A new article",
        title: null,
        date: null,
        body: null,
      }),
    ]);

    const id = await publish(ANNA, "Sports day", { image: "relay.jpg" });
    const editing = await act(BEN, { editingId: id });
    expect(editing.editing.rows[0]).toMatchObject({
      id,
      heading: "Changing “Sports day”",
      title: "Sports day",
      date: "2026-12-01",
      image: "relay.jpg",
      imageUrl: `${IMAGES}/relay.jpg`,
      body: "Some text.",
    });
  });

  it("refuses an article with no title or no text, and stops before reading anything again", async () => {
    const { send, act } = newsroom();
    const untitled = await send(ANNA, { title: " ", date: "2026-12-01", body: "Text" });
    expect(untitled["save-article"].error).toMatch(/an article needs a title/);
    // The pipeline stops there, so nothing redraws the form being typed into.
    expect(untitled.editing).toBeUndefined();
    expect(untitled.published).toBeUndefined();

    for (const body of [undefined, "", " \n\t\r\n "]) {
      const empty = await send(ANNA, { title: "Title", date: "2026-12-01", body });
      expect(empty["save-article"].error).toMatch(/an article needs some text/);
    }
    expect((await act(ANNA)).front.rows).toEqual([]);
  });

  it("takes a real day only, written year first", async () => {
    const { send, publish, act } = newsroom();
    for (const date of ["20.12.2026", "2026-13-01", "2026-02-31", "", "soon"]) {
      const refused = await send(ANNA, { title: "T", date, body: "B" });
      expect(refused["save-article"].error, date).toMatch(/write the date as/);
    }
    const id = await publish(ANNA, "Leap", { date: "2028-02-29" });
    expect((await act(ANNA, { editingId: id })).editing.rows[0].date).toBe("2028-02-29");
  });

  it("takes no picture's name from the request", async () => {
    const { send, act } = newsroom();
    for (const image of ["https://elsewhere.example/a.jpg", "../secret.jpg", "sports-day.jpg"]) {
      const done = await send(ANNA, { title: image, date: "2026-12-01", body: "B", image });
      const id = done.published.rows[0].id;
      expect((await act(ANNA, { editingId: id })).editing.rows[0].image, image).toBe("");
    }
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

  it("puts the newest three at the top, each with its picture where it has one", async () => {
    const { act, publish } = newsroom();
    expect((await act(BEN)).headlines.rows).toEqual([]);
    await publish(ANNA, "Oldest", { date: "2026-11-01", image: "old.jpg" });
    await publish(ANNA, "Second", { date: "2026-11-02" });
    await publish(BEN, "Third", { date: "2026-11-03", image: "relay.jpg" });
    await publish(ANNA, "Newest", { date: "2026-11-04" });

    const front = await act(BEN, { imageBase: "https://evil.example" });
    expect(front.headlines.rows).toEqual([
      expect.objectContaining({ title: "Newest", imageUrl: "", byline: "2026-11-04 · Anna" }),
      expect.objectContaining({ title: "Third", imageUrl: `${IMAGES}/relay.jpg` }),
      expect.objectContaining({ title: "Second", imageUrl: "" }),
    ]);
    // The list below still has every article.
    expect(front.front.rows).toHaveLength(4);
  });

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

  it("lets any member change an article, keeps its author and picture, and says who changed it", async () => {
    const { act, send, publish } = newsroom();
    const id = await publish(ANNA, "Sports day", { image: "relay.jpg" });

    const done = await send(
      BEN,
      { title: "Sports week", date: "2026-12-01", body: "Better text.", image: "relay.jpg" },
      { id },
    );
    expect(done.published.rows).toEqual([{ id, title: "Sports week" }]);
    expect(done.front.rows).toHaveLength(1);
    expect(done["open-article"].rows[0]).toMatchObject({
      title: "Sports week",
      body: "Better text.",
      imageUrl: `${IMAGES}/relay.jpg`,
    });
    expect(done["open-article"].rows[0].byline).toMatch(/^2026-12-01 · Anna · changed by Ben on /);
    // What the form is filled from next: a new article, as Publish asked.
    expect(done.editing.rows[0].id).toBe("");

    // Taking the picture away is a change too.
    await send(BEN, { title: "Sports week", date: "2026-12-01", body: "B", image: "" }, { id });
    expect((await act(BEN, { editingId: id })).editing.rows[0].image).toBe("");
  });

  it("lets any member delete an article, and refuses a change to it afterwards", async () => {
    const { act, send, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");

    const deleted = await act(BEN, { intent: "delete", id });
    expect(deleted.front.rows).toEqual([]);
    expect((await act(BEN, { articleId: id }))["open-article"].rows[0]).toMatchObject({
      title: "This article is no longer here",
      missing: 1,
    });
    // Somebody still changing it is shown a new one.
    expect((await act(ANNA, { editingId: id })).editing.rows[0].id).toBe("");

    const late = await send(ANNA, { title: "T", date: "2026-12-01", body: "Still writing" }, { id });
    expect(late["save-article"].error).toMatch(/was deleted while you were writing/);
    expect(late.published).toBeUndefined();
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
    await publish(ANNA, "From the owner", { id, body: "Changed" });

    const bens = await act(BEN, { editingId: id });
    expect(bens["open-article"].rows[0].byline).toMatch(/the newsroom · changed by Anna/);
    expect(JSON.stringify(bens)).not.toContain("@");
  });

  it("takes nothing from a person without a verified address, or from no person", async () => {
    const { act, run, publish } = newsroom();
    const id = await publish(ANNA, "Sports day");
    const nobody = { sub: "auth0|x", role: "member" };
    const article = { title: "Mine", date: "2026-12-01", body: "Text" };
    for (const who of [
      (payload: Said) => act(nobody as Person, payload),
      (payload: Said) => run({ kind: "mount" }, payload),
      (payload: Said) => run({ kind: "board" }, payload),
    ]) {
      const claim = { caller_email: ANNA.email, authorEmail: ANNA.email };
      expect((await who({ intent: "publish", id: "", article, ...claim }))["save-article"].error)
        .toMatch(/verified address/);
      expect((await who({ intent: "publish", id, article, ...claim }))["save-article"].error)
        .toMatch(/verified address/);
      expect((await who({ intent: "delete", id, ...claim }))["delete-article"].error)
        .toMatch(/verified address/);
    }
    expect((await act(BEN)).front.rows).toHaveLength(1);
  });

  it("works for the one person in a playground without sign-in", async () => {
    const { run } = newsroom();
    const done = await run(
      { kind: "local" },
      {
        intent: "publish",
        id: "",
        article: { title: "Trying it out", date: "2026-12-01", body: "Hello" },
      },
    );
    expect(done.front.rows[0]).toMatchObject({ title: "Trying it out" });
    expect(done.front.rows[0].byline).toMatch(/the newsroom$/);
  });
});
