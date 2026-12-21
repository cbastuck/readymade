# Facade websites: a small news site built and deployed as a board

A board whose facade *is* the website: the newest articles in a carousel, every
article in a list below, one article as a full page, and a form to write them.
Built in the playground, deployed to a coordinator, opened at a
readymadeit.com link. The first case is a news site for a small school project,
and the parts it needs are ones many small full-stack apps need.

Raised and decided 2026-12-20; steps 1–3 built the same day, 4–6 on
2026-12-21, 7 on 2026-12-21.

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
- [x] **2. `markdown` and `image` widgets.** Built 2026-12-20.
- [x] **3. `repeat` as a carousel.** Built 2026-12-20, see "What steps 2 and 3
      found".
- [x] **4. `form`, with the picture upload.** The largest step. Built
      2026-12-21, see "What step 4 found".
- [x] **5. `opens: "page"` on wide screens.** The board takes its final shape.
      Built 2026-12-21, see "What steps 5 and 6 found".
- [x] **6. Facade `theme`.** Built 2026-12-21.
- [x] **7. Links to one article.** Built 2026-12-21, see "What step 7 found".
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

### What steps 2 and 3 found

The board now opens on a carousel of the newest three (`headlines`, a query of
its own before `front`), each its picture with the title and byline over it,
and shows an article as its picture and its text formatted. The list below the
carousel is unchanged and still has every article.

- **`react-markdown` 10**, loaded with `import()` by the first `markdown`
  widget drawn, so a facade without one never fetches it. HTML in a document
  becomes text by a small remark plugin rather than being dropped, so a writer
  sees what they typed. Links and pictures inside a document keep their
  address only if it is http(s); a link with no address keeps its words.
- **`image` draws http(s) and inline raster pictures only**
  (`data:image/png|jpeg|webp|gif`), the second for step 4's preview. No
  `hkp://` yet: nothing needed it. An address that fails to load is no
  picture. A title with no picture under it stays on a tinted ground, so a
  carousel where some articles have pictures keeps one shape; with neither a
  picture nor a title the widget is left out.
- **The carousel is the repeat's**, `"display": "carousel"` and `"loop"`,
  drawn by `panels/RepeatCarousel.tsx` over the Embla primitive. The arrows sit
  over the slide rather than outside it, where a panel has no room. Keys work
  once the carousel has focus; it is focusable only with more than one item.
- **Excerpts in the list are still raw Markdown.** `front` cuts the body at
  160 characters, which can cut a `**` in half. Rendering it as Markdown would
  not fix that; a plain-text excerpt would mean stripping Markdown in SQL, or
  a column written when the article is saved (step 4).
- **The licence index is not regenerated.** `react-markdown` has about 80
  small packages under it (unified, remark, micromark, hast utilities), some
  already in the build; all MIT but one ISC. `scripts/collect-licenses.py` has
  to run where the build trees are complete.
- **Facade tests need `NODE_OPTIONS=--no-webstorage` on Node 26.** Its own
  `localStorage` hides jsdom's, and `facadeDebugLog` throws. Not fixed here;
  it fails the existing facade tests the same way.

### What step 4 found

The Write page is now one `form`: title, date, picture and Markdown text with a
preview, sent once with Publish. The draft table and the six services around it
are gone from the board (existing databases keep the table, unused).

- **What tells the form it may let go is a read after everything that can
  refuse** (`published`), not the statement that writes: that one answers
  before the picture and the rest have run. The form waits for `saved`, keeps
  the text on anything in `refused`, and gives the button back after 30 s with
  neither. Its listeners are always subscribed and decide by the form's phase,
  since a browser runtime can answer before a listener mounted on sending
  would exist.
- **`$$input` needs no flattening.** `sql` binds an object as JSON text, so the
  statements read `json_extract($article, '$.title')`. Flattening in a Map
  would have read `params.article.…` on every other request and filled the
  Map's `warnings` with misses.
- **The picture is written first, the article after.** A `tracks` branch runs
  a query that turns a JPEG in the request into a `storage` write (through an
  `iterator`, so no picture means no write), and its reducer adds
  `pictureStatus`. A failed write stops Publish with a sentence
  (`picture_not_stored` and its trigger), so it stores both or neither. The
  other way round, a failed write would have left an article naming a missing
  file, and setting `image` in a second UPDATE trips
  `a_change_names_who_made_it` on a new article.
- **No name comes from the request.** The head Map makes the picture's file
  name and a new article's id (`uuid.v4()`), overwriting whatever a request
  says. Only a JPEG (`/9j/`) is written, which is all the form sends; an image
  field holding text is the record's own picture, kept, or `""`, removed.
- **hkp-node read `process` bodies at Express's 100 KB.** A photo scaled to
  1600 px is several times that, so the playground refused every picture.
  `process` now has its own limit, 16 MB, read only once the caller is
  authenticated (`HKP_MAX_PROCESS_REQUEST_BODY_BYTES`). Members go through the
  bridge, which already took 64 MB.
- **A member hears `saved` and `refused`**: `facadeAccess.ts` reads them as
  sources beside `source` and `summary`, or a member's form would only ever
  time out.
- **Every request carries `editingId`.** The form's record is read on every
  run, so a request without it (More, Refresh, opening an article) would read
  "no record" and empty a form somebody is changing.
- **Still lost: typing replaced by Edit.** Pressing Edit on another article
  while a new one is half written replaces it without asking. The draft table
  asked first. Asking would need the form to say it has unsaved changes, which
  no widget can read yet. Closing the page loses the text too, as before.
- **Unused pictures grow by one case**: Publish turned down after the picture
  was written (a bad date, a deleted article) leaves the file. The form checks
  the required fields first, so this is rare.
- **Seen in a browser: only the picture preparation** (`e2e/tests/form-picture.spec.ts`,
  a 4000×3000 picture comes out a 1600×1200 JPEG). The whole Publish runs for
  real in hkp-node's `news-site-board.test.ts`, without a browser; the form in
  jsdom. Nobody has published from the page yet.

### What steps 5 and 6 found

Built before step 4, since neither needs the form. The board's article is now
a page and the site is set in a serif, in blue, in a column of 880 px.

- **A page replaces the whole facade**, tab bar included, not only its master
  column: that is what a phone does, and an article beside an empty half of
  the window is no page. The facade waits underneath, hidden by visibility, so
  the list is still scrolled where it was left. A detail *of* a page opens with
  it, beside it, unless it is a page too (`pageOf` in `facade/details.ts`).
- **The history handling moved** to `facade/detailStack.tsx`; the mobile view
  and the desktop renderer both use it, and `appMode.tsx` reads its key there.
- **`show-panel` naming a panel on the facade itself closes an open page.** The
  board's Delete ends with `show-panel: news` for that, where before the page
  went on to show the newest article.
- **An accent is a name, seven of them**, each a light value, a dark value and
  the colour written on it. The root carries them as custom properties and
  `[data-facade-accent]` in `index.css` picks one and sets `--hkp-accent` and
  `--primary`, so every widget follows without knowing there is a theme. The
  app sets no `.dark` class anywhere today, so the dark values have not been
  seen.
- **The font reaches the text field and the button** through
  `--hkp-facade-font`; knob, data table, code and the `text` widget's `mono`
  stay monospace. Without a theme nothing changes.
- **The column is the facade's, not the window's.** Each panel still scrolls by
  itself, so on a wide screen the wheel does nothing over the margins, and the
  scrollbar sits at the column's edge. A site would scroll as one page. Open.
- **Not yet looked at in a browser**: unit tests only, in both hosts.

### What step 7 found

An open article is now in the address of a shared board,
`/cloud-boards?shared=…&owner=…&board=…&panel=article&articleId=<id>`, and
opening that address opens the article. The board says `"linkable":
["articleId"]`.

- **`facade/link.ts` holds it, for both hosts.** The keys are read into the
  state a facade starts with, so `init` sends them the first time; the panel is
  opened after the detail stack's own opening, which would otherwise close it.
  After that the address is rewritten in place (`replaceState`) whenever the
  open panel or a listed key changes. A key at its value in `state` is left
  out, so a link says only what differs.
- **Arriving is not a step.** A page opened from a link pushes no history
  entry (`open(chain, { arriving: true })` in `detailStack.tsx`): the back bar
  closes it in place, and the browser's back button leaves the way the reader
  came. A reload of an open article reopens it from the address, filled, where
  before the stack dropped it.
- **A shared board's address is always its link.** Opening one from *Shared
  with me*, or from the start page, used to set it without touching the
  address, so there was nothing to copy. Both now navigate to the link and let
  the code that follows links open it.
- **Only the shared board's page writes its address** (`SharedBoard`'s
  `linked`, set by the desktop cloud view). The playground's address names a
  board in one browser, and the app's own Cloud tab has no address anybody
  sees; neither is written to. An owner gets an article link by opening their
  own board's member link, which admits them as owner.
- **A facade cannot take the link's own names**: `panel`, `shared`, `owner`,
  `board` are never read or written as state, whatever `linkable` says.
- **The website opens every shared link in the desktop renderer**, phones
  included, since `/cloud-boards` is the desktop view. The mobile view reads
  and writes links the same way (tested) but no host turns it on. Step 8 is
  where that shows.
- **Not seen in a browser**: unit tests in both hosts, under StrictMode too, and
  a test in hkp-node that a member is sent `linkable`.
- **Headlines in the list were buttons**, which reads as a toolbar, not a
  site. `text` now takes `actions`: drawn as a link (accent, underlined under
  the pointer, Tab and Enter) that runs them, and `bold` for a headline. The
  list's titles use it; the button's `selected` marking of the current article
  went with it, since the article is a page of its own now.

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
