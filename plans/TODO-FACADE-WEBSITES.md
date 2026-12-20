# Facade websites: a small news site built and deployed as a board

A board whose facade *is* the website: the newest articles in a carousel, every
article in a list below, one article as a full page, and a form to write them.
Built in the playground, deployed to a coordinator, opened at a
readymadeit.com link. The first case is a news site for a small school project,
and the parts it needs are ones many small full-stack apps need.

Raised and decided 2026-12-20; step 1 built the same day.

---

## Where we stand

The reference is a small Vite/React app with those views. Two findings from
taking it apart:

**The backend half works today.** A scratch board on a local hkp-node served
the unchanged React app: `sql` held the articles, and one
`http-server-subservices` mount answered with the page, its scripts, the images
and the article JSON. Not tried: a deployed coordinator, and writing articles
from a facade.

**The facade half is where the gaps are.**

| The site needs | Today | Gap | Step |
| --- | --- | --- | --- |
| Articles kept, listed, paged | `sql`, `repeat`, `button` | none | 1 |
| Login, several writers, bylines | members list, `$caller_email`, `$caller_name` | none | 1 |
| Article text | `editor` edits Markdown | nothing renders it | 2 |
| Pictures | none | no image widget | 2 |
| A carousel | none | `repeat` cannot show one item at a time | 3 |
| One form, one submit | every `text-input` submits by itself | no form | 4 |
| Uploading a picture | `storage` writes files | `file-pick` only reaches a browser service with `send` | 4 |
| An article as a full page | `detailOf`, on phones only | wide screens show it beside the list | 5 |
| Looking like a website | the app's theme, monospace | no look of its own | 6 |
| A link to one article | a share link names the board only | no panel or article in the link | 7 |

---

## Decided

- **The facade is the website.** Serving a hand-written frontend from a mount
  stays possible and needs nothing new, but it is not what this plan builds.
- **Login only, to begin with.** Nobody reads the site without signing in.
  Guest access comes later (below).
- **One role.** Everyone on the board's member list may read, write, edit and
  delete. `visibleTo: "owner"` is not needed for v1.
- **An article's text is one Markdown document**, not a list of headed
  paragraphs.
- **A readymadeit.com address is enough.** No custom domains.
- **General parts, no blog service.** Every step adds something any facade can
  use. What makes it a news site stays in the board: its tables, statements and
  layout.

**"Login" means the member list.** A coordinator admits a board's owner and the
addresses on its list, and nobody else. So every reader has to be added by the
owner, up to 200 (`HKP_COORDINATOR_MAX_MEMBERS`). Admitting *anybody who can
sign in* would be a new rule in `coordinator/bridge.ts`, and with one role it
would let any of them write. See Open questions.

---

## Design

### The board

`boards/news-site-demo-board.json`: one hkp-node runtime (`"remote": "node"`),
so the same document runs from the playground and deployed. The services, each
entry point with the read it ends in:

| Entry | Does | Ends in |
| --- | --- | --- |
| `front` | nothing to change | the newest three, and the list up to `$limit` |
| `open-article` | nothing to change | the one article |
| `save-article` | stores the picture if there is one, inserts or updates | the article, and the list again |
| `delete-article` | marks the article deleted | the list again |
| `images` | `http-server-subservices` over a **read-only** `storage` | the picture's bytes |

Rules the board has to keep:

- **A member can send any payload to an entry point**
  (`concepts/cloud-boards.md`, "The entry point is the capability"). So
  `storage` is never an entry point. A Map before it fixes `op: "write"`, makes
  the file name with `uuid.v4()`, and picks the extension from a fixed set:
  JPEG, PNG, WebP. No SVG, which can carry script.
- **The author is the caller**, `$caller_email` and `$caller_name`, never a
  field of the form. A run without a caller is refused on a deployed board and
  accepted as `local` in the playground (`$actor_kind`).
- **Rules live in the schema** as constraints, so a refusal has a reason and a
  `notice` can show it: a title, a date as `YYYY-MM-DD`, some text.
- **The table is right the first time**, because `sql` has no migration. It
  includes what v1 does not use: `status` (`published` by default, for an
  approval step later) and `deletedAt` (so a deletion by one writer can be
  undone by the owner).

```sql
CREATE TABLE IF NOT EXISTS article (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL CHECK (trim(title) <> ''),
  date        TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  image       TEXT NOT NULL DEFAULT '',   -- a file name in storage, never an address
  body        TEXT NOT NULL CHECK (trim(body) <> ''),
  status      TEXT NOT NULL DEFAULT 'published',
  authorEmail TEXT,
  authorName  TEXT,
  updatedBy   TEXT,
  createdAt   TEXT NOT NULL DEFAULT (datetime('now')),
  updatedAt   TEXT NOT NULL DEFAULT (datetime('now')),
  deletedAt   TEXT
);
```

The picture's address is put together when it is read: a Map with
`"imageBase": "hkp-mount://node/images"` before the query. The stored name
stays valid if the address ever changes.

**Pictures are less private than the site.** A mount is open to anybody holding
its address, so a copied picture link works without login. The demo board's docs
page has to say so, because a school's pictures may show children.

### Markdown widget

`{ "type": "markdown", "source": … }`, read like `text`. It renders to React
elements, not to an HTML string, the rule `ui-components/Markup.tsx` already
follows. Raw HTML is shown as text, links are `http(s)` only and open in a new
tab. Picks a library (`react-markdown` is the candidate), loaded only when a
facade uses it, and adds it to the licenses list.

### Image widget

`{ "type": "image", "source" | "src", "alt", "aspect", "fit", "title", "subtitle", "actions" }`.
`title` and `subtitle` are drawn over the picture on a gradient; `actions` make
it clickable and reachable by keyboard. Takes `{{item.…}}` inside a repeat.
`http(s)` addresses only, and the host's own schemes where an app needs them.

### Carousel

A way of showing a `repeat`, not a widget: `"display": "carousel"`. A slide is
then any template, not only a picture. Arrows, dots, swipe and arrow keys; no
autoplay. Reuses `ui-components/primitives/carousel.tsx` (Embla, already a
dependency).

### Form

A container that collects its fields and sends them once:

```json
{
  "type": "form",
  "source": { "serviceUuid": "open-article", "path": "rows.0" },
  "submitLabel": "Publish",
  "fields": [
    { "name": "title", "label": "Title", "input": "text", "required": true },
    { "name": "date",  "label": "Date",  "input": "date", "default": "today" },
    { "name": "image", "label": "Picture", "input": "image" },
    { "name": "body",  "label": "Text",  "input": "markdown", "required": true }
  ],
  "actions": [
    { "type": "process", "serviceUuid": "save-article",
      "payload": { "id": { "$state": "articleId" }, "article": "$$input" } }
  ]
}
```

- `$$input` is the object of all fields. `source` fills them for editing. The
  service behind it flattens that object, since `sql` binds top-level names.
- `"default": "today"` is new: `{ "$now": true }` gives a full timestamp, not a
  local day.
- A notification that arrives while somebody is typing must not overwrite what
  they typed; only a different record does.
- **It clears only when the save is confirmed.** The bridge answers that the
  work was *taken*, not that it worked, so the form waits for the service's
  next `error` or result and keeps the text on an error.
- `image` scales the picture down in the browser (1600 px, JPEG) and sends it as
  base64 in the same payload. One submit stores both or neither, with no upload
  left behind by somebody who closes the page. Redrawing it also drops the
  location a phone writes into a photo. The bridge carries up to 64 MB, so size
  is not a constraint after scaling.

### An article as a page

`"opens": "page"` on a panel that has `detailOf`. On a wide screen the detail
then replaces its master, as it already does on a phone, with a back control and
the browser's back button. Without it nothing changes for existing boards.
The history handling moves out of `MobileFacadeView.tsx` into something both
hosts use; `facade/details.ts` already holds the shared rules.

### The look

A small `theme` on the facade: `accent`, `font` (`sans` | `serif` | `mono`) and
`maxWidth` for a readable centred column. Names, not CSS. The facade root and
`text-input` hard-code a monospace font today and have to read it instead. Light
and dark both keep working.

### A link to one article

The shared link gains a panel and the facade state it needs:
`…&panel=article&articleId=<id>`. A facade declares which state keys a link may
set (`"linkable": ["articleId"]`); anything else in the address is ignored. They
are set before `init` runs, so `init` loads the article through
`{ "$state": "articleId" }`, as the notes board already does with `noteId`.
Opening an article updates the address, so it can be copied. Signing in by
redirect already returns to the full address.

---

## Steps

Each is usable by itself. Steps 1–5 are the first version worth showing.

- [x] **1. The board with what exists.** Tables, statements, pictures over the
      mount (by address, no upload), reading and writing through existing
      widgets, plain. Deploy it and use it as two people. *This proves the
      backend and the sharing before any widget is built.*
      Built 2026-12-20, see "What step 1 found".
- [ ] **2. `markdown` and `image` widgets.**
- [ ] **3. `repeat` as a carousel.**
- [ ] **4. `form`, with the picture upload.** The largest step.
- [ ] **5. `opens: "page"` on wide screens.** The board takes its final shape.
- [ ] **6. Facade `theme`.**
- [ ] **7. Links to one article.**
- [ ] **8. From template to link.** Walk the whole way as a new person: open the
      demo board, deploy, add a member, open the link on a phone. Count the
      clicks, write down where it stops, and fix that. "One click" is the aim
      to measure against, not a claim yet.

For every widget or facade field: `facade/types.ts`, the generated
`facade.schema.json` (`npm run facade-schema`), `widgetRegistry.tsx`,
`bindings.ts`, both hosts (desktop and mobile), the facade editor, unit tests,
the widget table in `CLAUDE.md` and `.claude/commands/new-board.md`. Where a
member is involved, a test in hkp-node that `facadeAccess.ts` finds the new
widget's process targets and sources.

For the board: a test of its statements (as the meeting poll has), a docs page
in `docs/content/boards/`, the demo catalogue, and a journey in `e2e/tests/cloud`:
one member publishes, another reads it.

### What step 1 found

Deployed to a local coordinator and used by the owner on a desktop and one
member on a phone-sized page, both signed in with verified tokens: each wrote,
the member edited the owner's article, the owner deleted the member's. The
member was sent no address and no statement.

- **One entry point, not four.** Everything enters at `newsroom`, the Map that
  knows the pictures' address, and an `intent` says what is meant, as in the
  meeting poll. Entering lower down would skip that Map.
- **A bare read-only `storage` lists its files.** `GET /` on its mount answers
  with every file name, so one picture link would have opened all of them. A Map
  in front of it only ever asks to read one path. Step 4 has to keep it.
- **A draft row per person** stands in for the form: title, date and picture are
  saved as they are set, the text goes with Publish. Dropping the row is what
  closes the form, so it closes only on success. Step 4 replaces all of it, and
  the `draft` table can then go unused.
- **The table is as planned, with stricter checks**: a date has to exist, and
  `image` has to be a plain file name ending in jpg, jpeg, png or webp.
- **The editor can lose characters** typed faster than the page redraws. It is
  the shared editor and shows on the Notes board too, with no delay between
  keys on a slowed CPU. Not fixed here.
- **Open: the journey in `e2e/tests/cloud`.** That suite's server runs without
  sign-in, so it has no member. It needs the identities the film config uses
  (milestone 3 in `TODO-E2E.md`).

---

## Later

**Roles.** Three to aim for: *admin* (the owner), *editor*, *reader*. Today
there are two, `owner` and `member`, known to the member list, `$caller_role`
and `visibleTo`. The likely shape: an entry on the list carries a role, the run
states it, `visibleTo` accepts it, and the coordinator projects by it. Until
then, a board can keep its own table of editors by `$caller_email`.

**Guests.** Reading without an account, the biggest open piece: G10 in
`TODO-WORKFLOW-PLATFORM.md` and R2 in `TODO-SOVEREIGNTY-AND-ADOPTION.md`. What
this site adds to those:

- **A guest needs an identity per visit.** A notification goes to the person who
  began the run, and a run without one goes to *everybody*. Without it, one
  visitor opening an article would change the page for all of them.
- Guests call only what is marked for guests, with limits per address.

**Court Booking and Meeting Poll need both**, so roles and guests get a plan of
their own, designed against all three boards and not against this one.

**Also later:** an approval step before publishing (`status` is there for it), a
short address, a custom domain, link previews and search engines (a facade is
drawn in the browser, so neither sees an article), a feed of the articles (the
RSS board shows how).

---

## Open questions

- [ ] **Who counts as "logged in"?** The plan assumes the member list. If
      readers are a whole school, adding each address by hand may be too much.
      Options: paste many addresses at once, or let the list name a domain.
- [ ] **Seeing somebody else's new article.** A save is told only to the person
      who saved; others see it when they open or refresh the site. Probably fine
      for news. The general answer is the "everyone, look again" question in
      `TODO-BOARD-MEMBERS.md`.
- [ ] **Who may change whose article?** With one role, everybody may change
      every article, and `updatedBy` says who did. Restricting it to the author
      is one `WHERE` clause, if wanted.
- [ ] **Unused pictures.** Replacing a picture or deleting an article leaves the
      file in storage.
- [ ] **What a public site must say** in Germany (imprint, privacy notice, use
      of pupils' pictures). To be checked before guests are let in.
