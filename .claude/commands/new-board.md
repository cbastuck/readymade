---
description: Design and generate a complete Readymade board JSON from a description — runtimes, services, wiring, and optional facade
allowed-tools: Read, Write, Edit, Bash
---

# New Board

You are designing a complete Readymade board from a description. A board is the top-level artifact
in Readymade — it declares runtimes, wires services through them, and optionally defines a facade
that gives users a polished app-like interface on top.

Work through these steps in order. Ask focused questions only where the goal is genuinely
ambiguous.

---

## Step 1 — Understand the goal

Before designing anything, establish:

- What should the board _do_ from the user's perspective?
- What data flows through it and in which direction?
- Does it need real-time/streaming data, or is it event-driven?
- Who is the audience — the builder themselves, or other (non-technical) users?

The last question determines whether a facade is needed.

---

## Step 2 — Choose runtimes

Pick the minimum set of runtimes that covers the domains involved:

| If you need…                                                   | Use runtime         |
| -------------------------------------------------------------- | ------------------- |
| UI, browser APIs, WebRTC, camera, audio Web API                | Browser             |
| Messaging (Telegram, SMTP, IMAP), HTTP server, file I/O        | Node.js (hkp-node)  |
| Audio DSP (FFT, IFFT, WAV, ring buffers), high-performance C++ | hkp-rt              |
| AI/ML, Python-native open-source models                        | Python (hkp-python) |

Start with the fewest runtimes that work. A single browser runtime is almost always the
right starting point — only add remote runtimes for capabilities that don't exist in the
browser.

Runtimes chain left-to-right in the board JSON array. Data flows from runtime[0] → runtime[1]
→ … The browser runtime is almost always first (it drives the board) or last (it displays
results). Remote runtimes sit in the middle.

---

## Step 3 — Select services

Check `docs/content/services/` for the full service catalog — each `.md` file is a service,
and its first line after the `#` heading is a one-line description. Read the relevant docs
before picking services; don't guess at service IDs or state fields.

**Service ID conventions:**

- Browser services: `hookup.to/service/<slug>` (e.g. `hookup.to/service/timer`)
- Node.js services: plain slug (e.g. `monitor`, `peer-server`, `smtp`)
- hkp-rt services: plain slug (e.g. `wav-reader`, `websocket-writer`)

**Ordering within a runtime** = wiring. The first service receives input from the previous
runtime (or triggers itself, like Timer). Each service's output is the next service's input.
Return `null` from a service to stop propagation; return early to skip downstream services.

**Useful services for common patterns:**

- Source: `injector` (manual trigger), `timer` (periodic), `microphone-monitor`, `input`
- Transform: `map`, `filter`, `select`, `smooth`, `delay`, `cache`, `debounce`
- Control flow: `switch`, `if`, `filter`, `stopper`, `looper`
- Output: `monitor` (debug), `canvas`, `output`, `fetcher`, `smtp`, peer services
- Composition: `sub-service` (nested pipeline), `board-service` (embed another board)

---

## Step 4 — Generate the board JSON

Produce a valid board JSON file at `boards/<slug>-board.json`.

### Full schema

```json
{
  "boardName": "Human-readable name",
  "runtimes": [
    {
      "id": "unique-runtime-id",
      "name": "Display Name",
      "type": "browser",
      "state": {
        "wrapServices": false,
        "minimized": false
      }
    }
  ],
  "services": {
    "unique-runtime-id": [
      {
        "uuid": "descriptive-service-uuid-svc",
        "serviceId": "hookup.to/service/<slug>",
        "serviceName": "Display Name",
        "state": {}
      }
    ]
  }
}
```

### Remote runtime entry (Node, hkp-rt, Python)

A remote runtime **names** the runtime server it runs on — `remote`, never an address:

```json
{
  "id": "node-runtime",
  "name": "Node",
  "type": "rest",
  "remote": "node",
  "state": { "wrapServices": false, "minimized": false }
}
```

| `remote` | The server |
|---|---|
| `"node"` | an hkp-node — whichever the person opening the board keeps under that name |
| `"python"` | an hkp-python, likewise |
| `"embedded"` | the hkp-rt the Readymade app that opened the board embeds |

Do not write `"url": "http://127.0.0.1:8080"` into a board: both hkp-node and hkp-python
default to that port, and where one person's server listens is not a fact about the
board. A `url` is for a board tied to one particular address, and a runtime carries
`url` or `remote`, never both. Say in the board's `description` which remotes it needs
("Needs hkp-node, kept as the remote `node`").

Use `"HKP_RUNTIME_HOST"` as a template variable in URLs when the remote host address is
not known at design time (e.g. `"url": "http://HKP_RUNTIME_HOST:8080"`). The playground
resolves this at runtime.

A runtime on the **hkp-rt the Readymade app embeds**:

```json
{
  "id": "rt",
  "name": "hkp-rt",
  "type": "rest",
  "remote": "embedded",
  "state": { "wrapServices": false, "minimized": false }
}
```

`embedded` is the same name in the desktop, iOS and Android apps. Do not write the app's
port (`http://127.0.0.1:8887`) or one app's own name (`hkp://remotes/meander-cpp`) into
a board.

### UUID naming convention

Use descriptive kebab-case with a `-svc` suffix. Make the name hint at the role, not the
service type: `threshold-filter-svc` not `filter-1-svc`.

### Common board patterns

**Single browser runtime** — everything in one process:

```json
{
  "boardName": "My App",
  "runtimes": [
    {
      "id": "ui",
      "name": "Browser",
      "type": "browser",
      "state": { "wrapServices": false }
    }
  ],
  "services": {
    "ui": [
      {
        "uuid": "source-svc",
        "serviceId": "hookup.to/service/injector",
        "serviceName": "Source",
        "state": {}
      },
      {
        "uuid": "transform-svc",
        "serviceId": "hookup.to/service/map",
        "serviceName": "Transform",
        "state": {}
      },
      {
        "uuid": "output-svc",
        "serviceId": "hookup.to/service/monitor",
        "serviceName": "Output"
      }
    ]
  }
}
```

**Browser → Node → Browser** — node processes in the middle:

```json
{
  "runtimes": [
    {
      "id": "ui-in",
      "name": "Browser",
      "type": "browser",
      "state": { "wrapServices": false }
    },
    {
      "id": "node",
      "name": "Node",
      "type": "rest",
      "remote": "node",
      "state": { "wrapServices": false }
    },
    {
      "id": "ui-out",
      "name": "Result",
      "type": "browser",
      "state": { "wrapServices": false }
    }
  ],
  "services": {
    "ui-in": [
      /* trigger or input services */
    ],
    "node": [
      /* node services */
    ],
    "ui-out": [
      /* display services */
    ]
  }
}
```

**Two things about the same value** — several statements, several services, several questions,
all given the same input. Do not put them in a row and teach each to pass its input through: that
works and records nothing. `tracks` says it:

```json
{ "uuid": "record-svc", "serviceId": "tracks", "state": {
    "run": "serial",
    "tracks": [
      { "name": "keep", "pipeline": [ { "instanceId": "insert", "serviceId": "sql", "state": { … } } ] },
      { "name": "drop", "pipeline": [ { "instanceId": "delete", "serviceId": "sql", "state": { … } } ] }
    ],
    "reduce": [ { "instanceId": "carry", "serviceId": "map",
                  "state": { "mode": "replace", "template": { "=": "params.input" } } } ] } }
```

Every track is given the same input; the answers come back as an array, one element per track, in
declaration order, with `null` where a track stopped. `reduce` is a pipeline given
`{ input, results }` — `{"=": "params.input"}` carries the request on where the tracks were side
effects, which is the common case. `run: "parallel"` overlaps tracks that wait on something (an
HTTP call, another runtime); the default is one at a time, because two tracks writing to the same
place are a race. A condition about the data still belongs *in* the track — `WHERE $intent =
'keep'` in the statement, not a filter in front of it. See `docs/content/services/tracks.md`.

**A document a client understands** — a feed, a playlist, a report. A board that produces many
things (rows in a table, files in a volume) often has to hand them to something that is not a
board: a podcast client, VLC, a spreadsheet. The shape is always the same three services, and
the joining is `sql`'s because the `map` dialect has no reduce:

```json
{ "uuid": "doc",   "serviceId": "sql",  "state": {
    "mode": "query",
    "statement": "SELECT '#EXTM3U' || char(10) || IFNULL(group_concat(entry, char(10) ORDER BY sortKey DESC), '') AS playlist FROM ( SELECT '#EXTINF:-1,' || title || char(10) || url AS entry, rendered AS sortKey FROM episode WHERE rendered IS NOT NULL )" } },
{ "uuid": "wrap",  "serviceId": "map",  "state": { "mode": "replace", "template": {
    "meta.status": 200,
    "meta.contentType": "audio/x-mpegurl; charset=utf-8",
    "meta.headers.content-disposition": "inline; filename=\"radio.m3u\"",
    "body=": "params.rows[0].playlist" } } },
{ "uuid": "serve", "serviceId": "http-server-subservices", "state": {
    "mountName": "playlist",
    "onProcess": [ { "instanceId": "keep", "serviceId": "hold",
                     "state": { "slot": "document", "op": "write" } } ],
    "onRequest": [ { "instanceId": "serve", "serviceId": "hold",
                     "state": { "slot": "document", "op": "read" } } ] } }
```

The endpoint has two ways in and they are different jobs: `onProcess` is a pass of the board's
chain arriving, `onRequest` is a caller. They are separate pipelines, so a value one produces is
gone by the time the other runs — which is what the slot is for. The document is therefore
rebuilt by the **act of changing the rows**, not per request, and a hundred subscribers cost one
SQL pass between them. Declaring `onRequest` is also what makes the endpoint the handler:
without it the rest of the board answers, which is the right arrangement when a request is what
should *cause* the work.

The services after an endpoint still run on every request, so give each published document its
own runtime rather than chaining two: a request should not drag a tail of SQL behind it.

The rows need not come from a table: `FROM json_each($rows)` builds the same document out of an
array the pipeline is already carrying, which is how a board with no database of its own (a
listing from `storage`, say) still publishes one. The content type is what decides who can open
the result, and the filename in `content-disposition` is what lets a machine hand it to the
right application — a mount address ends in an opaque id and says nothing about what it holds.

Do not put a `hkp-mount://` reference inside an endpoint's *nested* pipeline: the coordinator
writes the address it resolves into the holding service's `__hkpMount`, which for an endpoint is
where its own published address lives. Resolve the reference in a top-level `map` and let the
value travel down the chain instead.

---

## Step 5 — Add a facade (when the board is for non-technical users)

A facade sits on top of the board and presents a polished, user-friendly interface with
named controls and displays. Add it as a `"facade"` key in the board JSON.

### Facade schema

```json
{
  "layout": "single",
  "panels": [
    {
      "id": "panel-id",
      "title": "Optional panel title",
      "layout": { ...LayoutItem }
    }
  ]
}
```

`layout` is `"single"` (one panel fills the view) or `"columns"` (panels side-by-side).

### Tabs — one board, more than one job

Most boards are used by two people who are not the same person, or by the same person at
two moments: the feeds are subscribed to once and read every day; a poll's dates are put
up by whoever called the meeting and answered by everyone else. Controls for the other job
are not neutral — they are in the way, and they invite a change nobody meant to make.

```json
{
  "layout": "columns",
  "panels": [ /* declared once, as always */ ],
  "tabs": [
    { "id": "read",  "title": "Read",  "panels": ["articles", "saved"] },
    { "id": "feeds", "title": "Feeds", "panels": ["library"] }
  ],
  "defaultTab": "read"
}
```

A tab is a view over the panels the facade already has: it names panel ids, and a panel is
still declared once in `panels`. Two panels in one tab sit side by side exactly as a
`columns` facade's panels do — and a panel can say how much of that row it wants:

```json
{ "id": "articles", "title": "Latest", "width": "70%", "layout": { ...LayoutItem } }
```

`width` is a **share of the row, not a size** ("70%", or the bare number that means the
same). Declare one on each panel that shares a row when you know which of them matters —
an even split is otherwise what every facade opens as. It is only a starting point: the
divider still moves, what a reader leaves it at is what that board opens as next time, and
double-clicking the divider puts the board's own split back. Ignored on mobile, where
panels stack.

- **`defaultTab` is the tab for the many, not the few.** Boards open on using, not on
  setting up. It is not remembered between visits, so this is what every reader gets.
- **A panel no tab names stays on screen**, above the tab bar, whichever tab is chosen —
  for the one status strip a board always wants read.
- Switching tabs hides a panel rather than discarding it: a half-typed field and a table's
  rows are still there when it comes back.

### Master and detail — `detailOf`

A list and the one item picked from it — stories and a story's discussion, an inbox and a
message — belong side by side on a desktop and cannot be on a phone, where a detail
stacked under its master is a whole list's scroll away. Say which panel is the detail, and
open it from the button that picks the item:

```json
{ "id": "discussion", "title": "Discussion", "detailOf": "stories", "layout": { ...LayoutItem } }
```

```json
"actions": [
  { "type": "process", "serviceUuid": "thread", "payload": { "id": "{{item.id}}" } },
  { "type": "show-panel", "panel": "discussion" }
]
```

Where the panels fit side by side nothing changes: the detail is a column beside its master
and `show-panel` does nothing. On a phone the detail is not stacked: `show-panel` opens it
in place of its master, under a bar naming the way back (the master's `title`), and the
system's back gesture closes it too. The master stays mounted underneath, scrolled where it
was left.

- **`show-panel` goes last**, after the steps that fill the detail, so it opens on what it
  was opened for.
- A detail may have a detail of its own; back steps through them one at a time.
- `show-panel` also works on a panel that is no detail: it chooses the tab that holds it.
- A `detailOf` naming a panel the facade does not have is ignored, and the panel is an
  ordinary one again.

**A detail that is a page — `opens`.** Some details are read rather than glanced at: an
article picked from a list wants the whole width, not a column beside the list. Add
`"opens": "page"` and a wide screen does what a phone does — `show-panel` opens it in place
of the whole facade (tabs included), under the same back bar, and the browser's back
button closes it:

```json
{ "id": "article", "title": "Article", "detailOf": "news", "opens": "page", "layout": { ...LayoutItem } }
```

- A detail of a page (without `opens` of its own) opens with it, beside it.
- `show-panel` naming a panel on the facade itself closes the open page — end a Delete on
  the page with `{ "type": "show-panel", "panel": "news" }` to land back on the list.
- `width` means nothing on a page's master any more once its only neighbour is a page:
  drop it.

### The facade's look — `theme`

A facade is drawn in the app's own look — its accent, a monospace font, the whole window.
A board meant to be a site, not a tool, says otherwise:

```json
"theme": { "accent": "blue", "font": "serif", "maxWidth": 880 }
```

| Field      | Values                                                     | Absent              |
| ---------- | ---------------------------------------------------------- | ------------------- |
| `accent`   | `blue` `teal` `green` `amber` `red` `rose` `violet`        | the app's accent    |
| `font`     | `sans` `serif` `mono`                                      | `mono`              |
| `maxWidth` | pixels, at least 320; the facade becomes a centred column  | the whole window    |

Names, not CSS: an accent is a pair (light and dark screens) with a legible colour for
button labels, so a value that is not one of these names is ignored. The accent reaches
buttons, links, the chosen tab and the carousel's dots; the font reaches every widget but
the ones that show code or numbers.

### A link to one thing — `linkable`

A shared board's address can open on one panel with the state it needs — a link to one
article rather than to the site. Name the state keys a link may set:

```json
"state": { "articleId": "" },
"linkable": ["articleId"]
```

and `…&panel=article&articleId=<id>` opens the `article` panel (a page or detail opens as
where the reader arrived: back closes it in place) with `articleId` already set.

- **The keys are set before `init` runs**, so `init` loads the thing through
  `{ "$state": "articleId" }` — make sure it sends that key, and that the read behind it
  answers for the id it is given.
- **The address follows the facade.** Opening a panel or changing a listed key rewrites it,
  so what a reader is looking at is what they copy. A key at its value in `state` is left
  out.
- A key not listed is never read from an address. Values arrive as text, or as a number or
  boolean where `state` starts the key as one. `panel` and the link's own parameters
  (`shared`, `owner`, `board`) cannot be listed.
- Only where the address is the board's link: a shared board's page. The playground's
  address is not written.

### Kept for the owner — `visibleTo`

A board meant to be deployed and shared has controls only its owner should have — going on
air, calling a meeting. Mark them, and a member is never sent them:

```json
{ "id": "station", "title": "Station", "visibleTo": "owner", "layout": { ...LayoutItem } }
```

`"visibleTo": "owner"` goes on a widget, a container, a panel, a tab or a notice. The
coordinator leaves it out of the facade a member is sent — not drawn, not callable, and what
only it reads is not projected — and drops a tab left with none of its panels. On a board that
is not shared, whoever has it open is its owner and sees everything. Marking a tab takes the
panels only it names along with it — they do not fall back to the shared strip above the tabs. It decides what a member
is *shown*: a `process` target a member can still reach must check the caller itself.

### Notices — say it, do not reserve room for it

A row kept free for a problem the board usually does not have spends layout on nothing, and
on the rare occasion it fills it speaks from wherever it happens to sit — which on a long
panel is past the bottom of the screen. Declare a notice instead and it arrives as a toast,
where the rest of the app's notifications arrive:

```json
"notices": [
  { "source": { "serviceUuid": "take-hour", "path": "error" } },
  {
    "source": { "serviceUuid": "feeds", "path": "error" },
    "tone": "info",
    "message": "Could not read that feed — {{value}}"
  }
]
```

A notice reads a service the way a widget's `source` does and fires whenever that value
arrives with something in it — so a service reporting `error: ""` on every good run can be
watched all day without saying a word. `tone` is `"error"` by default; `message` wraps the
value, with `{{value}}` standing for it.

It never seeds from what a service already holds: a failure from before the board was open
is not news. Point one at every service that can refuse what a person asked for — the
writes especially, since a refused write is otherwise silent.

### LayoutItem — container or widget

A **container** groups children:

```json
{
  "direction": "row | column",
  "gap": 12,
  "padding": 16,
  "paddingX": 16,
  "paddingY": 12,
  "align": "center",
  "justify": "center",
  "fill": true,
  "wrap": false,
  "items": [ ...LayoutItem[] ]
}
```

`padding` is both axes; `paddingX` and `paddingY` override one of them. A panel's own root
container is where this usually matters — a facade draws no margin of its own, so a column
whose layout says nothing sits flush against the panel edge and, in a `columns` facade, against
the divider between it and its neighbour. `paddingX` alone gives it room at the sides without
pushing its first widget down from the panel's title.

A container can **fold**, which is how a panel keeps controls that are occasionally needed from
pushing the ones that always are off the bottom of the screen:

```json
{
  "direction": "column",
  "collapsible": true,
  "title": "Headers",
  "summary": { "serviceUuid": "request-svc", "path": "headers" },
  "open": false,
  "items": [ ...LayoutItem[] ]
}
```

`title` is required — a row that does not say what it hides is worse than the space it saved.
`summary` reads a service notification the way a widget's `source` does, or a facade state key
(`{ "$state": "body" }`), and shows a count beside the title: an object or array reports its
size, anything else its text. Give every fold one, so a setting made and then hidden still
announces itself.

A **widget leaf** has a `type` field. All widgets may also carry `"grow": true` to fill
remaining space in their parent container.

### Widget types

**button** — sends a configure payload to a service. An optional `indicator` renders a live
dot left of the label, driven by a service notification (values are matched via `String(value)`,
so booleans work):

```json
{
  "type": "button",
  "label": "Start",
  "action": { "serviceUuid": "timer-svc", "configure": { "start": true } },
  "indicator": {
    "source": { "serviceUuid": "mic-svc", "path": "isRecording" },
    "statusColors": { "true": "#ef4444", "false": "#6b7280" }
  }
}
```

`confirm` makes the button ask before it acts, in the facade's own dialog. Use it where the
action is not one to take on a single tap — it spends money, sends something, or gives
something away. Word it as what will happen, not as *are you sure*:

```json
{
  "type": "button",
  "label": "free",
  "confirm": "Book court 2 at 12:00 on 2026-09-17?",
  "disabled": false,
  "actions": [{ "type": "process", "serviceUuid": "book-svc", "payload": { "court": 2 } }]
}
```

The field is shorthand for a **confirm step** at the head of `actions` (see below). Write
the step itself when the answers should say what they do, or when something should happen
whether or not the person agrees.

`disabled` renders the button present but not offering anything — a slot already taken, a
step not yet reachable. Prefer it to leaving the button out when the gap would say less
than the dimmed control does. Both fields are ordinary values, so inside a `repeat` they
can come from the item.

A button may instead carry an `actions` array, which is where the things a button
does that are not "configure one service" live. A **set-state action** with a written
`value` is how a button *picks* something rather than acting on it — the choice goes into
facade state, where the panel's other widgets read it:

```json
{
  "type": "button",
  "label": "{{item.label}}",
  "actions": [
    { "type": "set-state", "key": "poll", "value": "{{item.name}}" },
    { "type": "process", "serviceUuid": "open-poll", "payload": { "poll": "{{item.name}}" } }
  ]
}
```

Written rather than read off the widget, because a button has no value of its own: a
`repeat` over a list of things could otherwise be rendered and never picked from. Pass the
choice to the actions beside it as the item reference, not as `{ "$state": … }` — the state
lands after the pass they run in, so a reference there would still send the *previous*
choice.

A row of buttons that pick should show which one is picked. Give each a `selected` value —
from the item, so the query that lists the choices also says which is current
(`CASE WHEN p.name = shown.name THEN 1 ELSE 0 END AS current`):

```json
{ "type": "button", "label": "{{item.label}}", "selected": "{{item.current}}", "actions": [ … ] }
```

The chosen one is drawn in the accent colour and announced as pressed. Leave `selected` off
buttons that act rather than pick: a button that has the field is a choice, and one set to
false is announced as a choice not made. Don't mark the current one in its label instead
(a `•`, a `✓`) — that is easy to miss, and a screen reader reads it as text.

A **board action** names no service
at all — its subject is the board, and what it does is decided by the host showing
the facade, not by the board:

```json
{
  "type": "button",
  "label": "Invite partner…",
  "actions": [{ "type": "board", "action": "partner-board-qr" }]
}
```

`partner-board-qr` shows a QR for the board that connects back to this one: the same
board with its `peer-socket` roles swapped and its machine-local runtimes dropped.
Put it on a board whose two sides are halves of one design, as
`peer-chat-board.json` does. A host that cannot open such a window leaves the button
inert rather than failing, so the board still renders everywhere.

The steps in `actions` run in the order written, each waiting for the one before. A step
may **wait on the person and end the sequence** instead of handing on — the facade's
version of a service returning `null`. A **confirm step** is the first of these: it asks,
and declining stops every step after it while leaving the ones before it done. Put it
first when nothing should happen without consent:

```json
{
  "type": "button",
  "label": "Unsubscribe",
  "actions": [
    { "type": "confirm", "question": "Stop reading {{item.url}}?", "agree": "Unsubscribe", "decline": "Keep reading" },
    { "type": "configure", "serviceUuid": "read.feeds", "configure": { "removeFeed": "{{item.url}}" } },
    { "type": "process", "serviceUuid": "read.feeds", "payload": {} }
  ]
}
```

`question` is substituted like a payload — `$$input`, `{ "$state": … }`, and `{{item.…}}`
inside a `repeat` — and an empty question asks nothing, so an item that needs no consent goes
straight through. `agree` and `decline` default to "Yes, do it" and "Keep as it is". Steps
work on every widget that takes `actions` (text-input, json-input, calendar, button), not
only buttons. In a facade's `init` there is nobody to ask, so a confirm step there declines.

A **prompt step** is the other: it asks for a *value*. The person's answer becomes `$$input`
for every step after it — the way a text-input's text is for its own actions — and
cancelling ends the sequence like declining a confirm. It is what lets a widget that has no
value of its own (a button, a table cell) send one:

```json
{ "type": "prompt", "question": "Change {{item.column}}", "defaultValue": "{{item.value}}" },
{ "type": "process", "serviceUuid": "rows.change-row", "payload": { "rowid": "{{item.row.rowid}}", "value": "$$input" } }
```

`question` and `defaultValue` are substituted like a payload; `defaultValue` starts the field
(typically the value being changed). `multiline: true` makes it a text area. The buttons
default to "Save" and "Cancel" (`agree` / `decline`). In `init` a prompt cancels.

**data-table** — rows from a service notification. An object is one more row (a log), an
array replaces the table, columns and all (a query result):

```json
{
  "type": "data-table",
  "source": { "serviceUuid": "rows.show", "path": "rows" },
  "pageSize": 25,
  "selectable": true,
  "rowKey": "rowid",
  "selectionState": "picked",
  "cellActions": [
    { "type": "prompt", "question": "Change {{item.column}}", "defaultValue": "{{item.value}}" },
    { "type": "process", "serviceUuid": "rows.change-row",
      "payload": { "rowid": "{{item.row.rowid}}", "column": "{{item.column}}", "value": "$$input" } }
  ]
}
```

- `columns` fixes the column list (dotted names read nested fields); omitted, it follows the data.
- `selectable` adds a checkbox per row; the picked rows' `rowKey` values are written to facade
  state under `selectionState`, where a button reads them: `{ "$state": "picked" }`.
- `cellActions` makes every cell a control. Clicking one runs the actions with the cell as the
  item: `{{item.value}}`, `{{item.column}}`, and `{{item.row.<column>}}` for its row. With a
  prompt first it is an editor. See `boards/sql-explorer-board.json`.

**text-input** — text field that configures a service on submit. `$$input` is replaced with the typed value:

```json
{
  "type": "text-input",
  "label": "Topic",
  "placeholder": "my-topic",
  "submitLabel": "Set",
  "action": {
    "serviceUuid": "notifier-svc",
    "configure": { "url": "https://ntfy.sh/$$input" }
  }
}
```

`defaultValue` gives the field a real starting value (not a placeholder — it is what submitting
sends). Reach for it whenever a board would otherwise come up inert waiting to be told something
it could have assumed: seed the same value in the facade's `state` so widgets reading
`{ "$state": … }` agree with what the field shows.

`inputType` — `"date"`, `"time"` or `"datetime"` — swaps the field for a picker, so nobody has to
know the format: a month to pick a day from (and an hour and minute, for `"datetime"`), drawn the
same in every webview, or the browser's own field for a time. What is sent is what the browser's
own inputs send: `2026-09-24`, `14:00`, or `2026-09-24T14:00` for a date with a time, in local
time. A statement storing it with a space
says so itself (`replace($starts, 'T', ' ')`); SQLite's date functions read both.

**form** — fields filled in together and sent once: an article, a booking with a name and a
phone number, anything that is stored as one record. Reach for it instead of several
`text-input`s whenever the values only make sense together — each `text-input` sends by itself,
so a title would be stored before its text exists.

```json
{
  "type": "form",
  "source": { "serviceUuid": "editing", "path": "rows.0" },
  "submitLabel": "Publish",
  "resetLabel": "Start over",
  "confirm": "Publish this for everybody on the site?",
  "fields": [
    { "name": "title", "label": "Title", "required": true },
    { "name": "date",  "label": "Date",  "input": "date", "default": "today" },
    { "name": "image", "label": "Picture", "input": "image", "preview": "imageUrl" },
    { "name": "body",  "label": "Text",  "input": "markdown", "required": true, "rows": 14 }
  ],
  "actions": [
    { "type": "process", "serviceUuid": "head",
      "payload": { "intent": "publish", "id": { "$state": "editingId" }, "article": "$$input" } }
  ],
  "saved":   { "serviceUuid": "published", "path": "rows.0.id" },
  "refused": [{ "serviceUuid": "save", "path": "error" }],
  "afterSave": [{ "type": "show-panel", "panel": "news" }]
}
```

- **`$$input` is the object of all fields**, by `name`. `sql` binds an object as JSON text, so
  a statement reads it with `json_extract($article, '$.title')` — no Map needed to flatten it.
- **`input`**: `text` (default), `multiline`, `markdown` (a text area with a Preview),
  `date` (sent as `YYYY-MM-DD`; `"default": "today"` is the day on the device), `image`.
- **`source` fills the fields to change a record.** Once: the same record read again (by
  `key`, default `id`) leaves what is being typed alone. Only a different record, or none,
  replaces it — so every request the facade sends must carry whatever decides which record
  the source reads (`editingId` above), or reading the board again for something else
  empties the form. A query for it that always answers one row, with `NULL` where a new
  record has nothing, gives the fields their defaults.
- **`saved` is what lets go of the text.** The form waits for it to arrive with something
  in it, then empties and runs `afterSave`. Point it at a read *after* everything that can
  refuse, never at the statement that writes — that one answers before the rest has run.
  While waiting, anything in `refused` arriving with something in it keeps the text and
  shows the reason under the button; after 30 seconds without either it gives the button
  back and says so. Without `saved` it empties as soon as it has sent.
- **`image`** sends `{ base64, mediaType, width, height }` for a new picture — redrawn on the
  device as a JPEG no longer than 1600 px, which also drops where a photo was taken — `""`
  when the picture was removed, and the record's own value otherwise. `preview` names the
  record field holding the address of the picture it has now. Store it on hkp-node by
  writing `{ "op": "write", "path": <a name the board makes>, "base64": … }` to `storage`;
  never take the file name from the request (`boards/news-site-demo-board.json`).
- `confirm` is asked before anything is sent; `resetLabel` adds a button that puts back the
  record, or the defaults.

**knob** — rotary control with optional markers and live readout:

```json
{
  "type": "knob",
  "label": "Threshold",
  "min": -60,
  "max": 0,
  "defaultValue": -12,
  "unit": "dB",
  "width": 130,
  "height": 110,
  "showValue": true,
  "markers": [{ "value": -20, "text": "loud" }],
  "action": {
    "serviceUuid": "filter-svc",
    "configure": { "threshold": "{{value}}" }
  }
}
```

`{{value}}` in the configure payload is replaced with the current numeric value. Works inside arrays too.

A panel holds each knob's position under its `id`, falling back to the service uuid. Two knobs
driving the same service — the columns and rows of one image, say — therefore need an `id` each,
or they share one position and jump on the first drag.

**level-meter** — vertical bar driven by a service notification:

```json
{
  "type": "level-meter",
  "source": { "serviceUuid": "mic-svc", "path": "levelDb" },
  "min": -60,
  "max": 0,
  "unit": "dB",
  "thresholdKnobServiceUuid": "knob-svc"
}
```

**canvas** — embeds the Canvas service's drawing surface:

```json
{ "type": "canvas", "serviceUuid": "canvas-svc" }
```

**camera** — live camera, feeding frames to a Camera service:

```json
{
  "type": "camera",
  "serviceUuid": "camera-svc",
  "width": 320,
  "height": 200,
  "previewWidth": 132
}
```

`width`/`height` are the captured frame — what the pipeline receives — and `previewWidth` only
how large it is drawn here; `preview: false` captures without drawing it at all. A board whose
camera runs in a facade **needs** this widget: the Camera service captures through a video element
something on screen handed it, and a facade view draws no service panels.

**detect** — what a Detect service sees: the last frame it looked at, with each face it found
outlined. Pair it with a camera widget whose `preview` is `false`, so the frame is shown once, as
the board understands it:

```json
{ "type": "camera", "serviceUuid": "camera-svc", "width": 320, "height": 240, "preview": false },
{ "type": "detect", "serviceUuid": "detect-svc", "width": 320 }
```

`width` is what the frame is drawn at (default 320); its height follows the frame.

**xy-pad** — embeds the XY Pad service:

```json
{ "type": "xy-pad", "serviceUuid": "xy-pad-svc", "width": 400 }
```

**qr-code** — shows a QR code from a service notification:

```json
{
  "type": "qr-code",
  "caption": "Scan to connect",
  "source": { "serviceUuid": "qr-svc", "path": "url" }
}
```

**message-list** — scrolling message thread with optional inline composer:

```json
{
  "type": "message-list",
  "grow": true,
  "source": { "serviceUuid": "monitor-svc" },
  "composer": {
    "placeholder": "Type a message…",
    "submitLabel": "Send",
    "action": {
      "serviceUuid": "input-svc",
      "configure": { "inject": "$$input" }
    }
  }
}
```

**status-indicator** — shows a coloured dot based on service state:

```json
{
  "type": "status-indicator",
  "source": { "serviceUuid": "svc", "path": "status" },
  "statusColors": { "ok": "green", "error": "red" }
}
```

**text** — whatever a service is saying, as text:

```json
{
  "type": "text",
  "label": "Cipher",
  "source": { "serviceUuid": "monitor-svc", "path": "ascii" },
  "mono": true,
  "copyable": true,
  "pretty": true,
  "wrap": false,
  "lineHeight": 0.62,
  "fontSize": 11,
  "placeholder": "Nothing yet."
}
```

`copyable` puts a copy button beside the value, for a value whose point is being taken somewhere
else. `wrap: false` keeps the value's own columns — ASCII art, a table a service drew itself —
and scrolls sideways instead of breaking lines; pair it with `lineHeight` near 0.62 so a
character cell comes out square and the picture is not stretched down the panel. `pretty`
indents an object value as JSON. Omit `source` entirely for a fixed line of prose: the
`placeholder` is then the whole text.

`href` makes the text a link, for a value that names something to open rather than something to
read — a headline, a document, a result. It opens in a new tab, and takes an item reference like
any other value, which is what gives each row of a `repeat` its own destination:

```json
{ "type": "text", "placeholder": "{{item.title}}", "href": "{{item.link}}", "grow": true }
```

`"{{value}}"` in `href` stands for the value shown, for a service whose answer *is* the
address — a mount it publishes. As the whole of `href` it is the whole address; inside a longer
one it is encoded as a part of it. An address taken from a value is a link only when it is
http(s):

```json
{ "type": "text", "source": { "serviceUuid": "radio", "path": "__hkpMount" }, "href": "{{value}}", "copyable": true }
```

`actions` make the text a link **into the facade** — a headline in a list that opens its
article. It is drawn the way a reader of a website expects a link: the accent colour,
underlined under the pointer, reached by Tab and followed with Enter. Prefer it to a `button`
whenever the thing clicked is the name of something to read rather than a command; a list of
titles drawn as buttons reads as a toolbar. `bold` gives a headline its weight. With `actions`,
`href` is not followed; a placeholder standing in for a value not yet arrived is no link.

```json
{
  "type": "text", "placeholder": "{{item.title}}", "bold": true, "fontSize": 18,
  "actions": [
    { "type": "set-state", "key": "articleId", "value": "{{item.id}}" },
    { "type": "process", "serviceUuid": "newsroom", "payload": { "articleId": "{{item.id}}" } },
    { "type": "show-panel", "panel": "article" }
  ]
}
```

`value` shows something that is not a service's to say, in place of the source's value: facade
state another widget published (`{ "$state": "key" }`), or who the facade is being shown to
(`{ "$user": "name" }`, `{ "$user": "email" }`). On a deployed, shared board `name` is what the
board's member list calls the person:

```json
{ "type": "text", "label": "Booking as", "value": { "$user": "name" }, "placeholder": "nobody — not signed in" }
```

`$user` is for *showing* somebody who they are, and also resolves in a payload. It is never
what a service should act on — anybody can put a name in a payload. A board several people use
decides who is acting from the run's caller, which the server states: in `sql`, the reserved
parameters `$caller_email`, `$caller_name` and `$caller_sub`, and `$caller_role` — `owner` or
`member` — for what only the board's owner may do. A facade's `process` action is
callable by a member with any payload, so every rule that matters is checked in the service
behind it, not in the widget.

A facade has no per-viewer visibility, so a control only the owner may use is drawn from rows
only the owner is sent: a `repeat` over a query ending `WHERE $caller_role = 'owner'` holds it,
and a member's copy of that query is empty (see the Meeting Poll board's `organising`).

Nothing is linked where there is nothing to click, so a widget whose source has not answered yet
shows its placeholder as plain text rather than as a link that goes nowhere.

**markdown** — a document written in Markdown, shown formatted: an article's text, a help
page, what a model wrote. Read like `text`: a `source`, or a `value` that is facade state or
a literal — inside a `repeat`, the item's field:

```json
{ "type": "markdown", "value": "{{item.body}}", "fontSize": 15, "placeholder": "Nothing yet." }
```

The document is somebody's writing, so it can make nothing the page would run: HTML in it is
shown as text, and a link or a picture in it is kept only with an http(s) address. Links open
in a new tab. The parser is loaded only by a facade that has one of these.

**image** — a picture from an address, optionally with a title over it and something to open:

```json
{
  "type": "image",
  "src": "{{item.imageUrl}}",
  "alt": "{{item.title}}",
  "aspect": "16/9",
  "fit": "cover",
  "title": "{{item.title}}",
  "subtitle": "{{item.byline}}",
  "actions": [{ "type": "show-panel", "panel": "article" }]
}
```

`src` is the address, or `source` where `src` is absent or empty — so a row without a picture
can fall back to a service's. Only http(s) addresses and inline raster pictures
(`data:image/png|jpeg|webp|gif`) are drawn; anything else, and an address that fails to load,
is no picture. `aspect` (a number, `"16/9"` or `"4:3"`) keeps the space before the picture
loads; `height` fixes it instead. `title` and `subtitle` are drawn over the bottom on a
darkening gradient; with no picture they stay, on a tinted ground, so a list where some items
have pictures keeps one shape. With neither a picture nor a title it is left out. With
`actions` it is clickable and focusable, and Enter or Space presses it.

Have the service hand over a finished address: a query that joins an endpoint's address to a
stored file name, and answers `''` while the `hkp-mount://` reference has not resolved yet, as
the News Site's `headlines` does. A reference itself is not an address and draws nothing.

**audio-player** — a service's list of audio files, played through as one sitting. Reach for
this rather than a `repeat` of links whenever what the board produces is something a person
*listens to*: a list of links makes them choose the next thing every few minutes, and choosing is
the opposite of listening. Scrubbing, volume and the play button are the browser's own controls;
what the widget adds is which track is current, what follows it, and going there by itself:

```json
{
  "type": "audio-player",
  "source": { "serviceUuid": "programme", "path": "rows" },
  "url": "{{item.base}}/{{item.path}}",
  "title": "{{item.title}}",
  "subtitle": "{{item.published}}",
  "autoplay": true,
  "placeholder": "Nothing rendered yet."
}
```

`url` is an item template like a `repeat`'s, because a track's address is usually assembled from
a row rather than stored in one — a mount reference a `map` resolved, plus a file name. `title`
defaults to the address's last segment without its extension, which is a poor name and the best
one available where the board does not supply a real one.

Tracks are held by address, not by position, so a list arriving again — a poll, a refresh, one
new episode at the front — never interrupts what is playing. `continuous: false` stops after each
track, `loop: true` returns to the first after the last, and `showList: false` hides the list
under the player. `autoplay` starts a track the widget has *not seen before*, and only once
somebody has played something here: a browser refuses audio nobody asked for, and a board
restored in a background tab should not start talking. Reaching the end of the list is still an
end.

`trackActions` puts buttons beside each track in that list, each running its actions with the
track's item — the list that is played is also the one that is managed, rather than a `repeat`
drawn beside it repeating every title:

```json
"trackActions": [
  {
    "label": "Remove",
    "confirm": "Remove “{{item.title}}”?",
    "actions": [{ "type": "process", "serviceUuid": "forget", "payload": { "slug": "{{item.slug}}" } }]
  }
]
```

**swimlane** — one ordered lane of cards; several lanes sharing a `dragGroup` make a board.
Every lane usually reads the same query and shows the rows carrying its `laneId`, so an empty lane
still exists. What a person does — create, edit, delete, move — is an action list the lane runs
with the operation (`{{item.cardId}}`, `{{item.toLaneId}}`, the whole row as `{{item.card}}`);
the query at the end of that pipeline redraws every lane:

```json
{
  "type": "swimlane",
  "laneId": "ready",
  "title": "Ready",
  "dragGroup": "work",
  "source": { "serviceUuid": "read-board", "path": "rows" },
  "allowCreate": true,
  "createActions": [{ "type": "process", "serviceUuid": "create-card", "payload": "{{item}}" }],
  "moveActions": [{ "type": "process", "serviceUuid": "move-card", "payload": "{{item}}" }]
}
```

Rows carry `cardId`, `laneId`, `title`, `description` and `position` unless `cardIdField` and
friends name others. `allowDrag` / `acceptDrops` separate giving a card from taking one, for a
lane whose drop is a command rather than a free move. `allRows` takes every row of a source whose rows
name no lane (a list of feeds); `except: { source, idField? }` leaves out cards another source
already holds (a feed's items, less those already kept). For a lane that is a **stage of work** —
the lane says how far a card has got, the card says what is happening to it — `statusField` and
`statusColors` put a coloured status on the card, `detailField` a line saying why or since when,
`cardActions` buttons for that one card (`visibleWhen: { field, equals? }` keeps a Retry on the
failed cards only), and `audioField` a player, one card playing at a time:

```json
"statusField": "state",
"statusColors": { "working": "#f59e0b", "failed": "#ef4444" },
"detailField": "detail",
"cardActions": [{
  "label": "Retry",
  "visibleWhen": { "field": "state", "equals": "failed" },
  "actions": [{ "type": "process", "serviceUuid": "each.name", "payload": { "id": "{{item.cardId}}", "retry": 1 } }]
}]
```

**file-pick** — file chooser that sends the file to a service:

```json
{
  "type": "file-pick",
  "label": "Choose file",
  "accept": ".wav,.mp3",
  "action": { "serviceUuid": "file-svc" }
}
```

**calendar** — a day as a calendar: the hours down the side, one column per thing being booked
(a court, a room, a machine). Reach for this instead of building a grid out of `repeat` and
buttons whenever the *arrangement* is what carries the meaning — a person reads a timetable by
looking down a column, which only works if the hours line up and every row is the same height:

```json
{
  "type": "calendar",
  "source": { "serviceUuid": "day-grid", "path": "rows" },
  "columns": ["Court 1", "Court 2", "Court 3"],
  "fromHour": 7,
  "toHour": 21,
  "rowHeight": 32,
  "confirm": "{{item.prompt}}",
  "actions": [{
    "type": "process",
    "serviceUuid": "book-svc",
    "payload": {
      "state": "{{item.state}}",
      "court": "{{item.column}}",
      "hour": "{{item.hour}}"
    }
  }]
}
```

Each row is one cell and names its own position and meaning:

| Field | What it is |
|---|---|
| `column` | 1-based index of the column it sits in |
| `hour` | the hour it starts at |
| `state` | `free` \| `mine` \| `taken` \| `blocked` — how it is drawn, and whether it can be tapped (`free` and `mine` can be) |
| `label` | what it says; omitted, a default for the state is used (`free` → "+", `mine` → "You") |
| anything else | travels with the cell, readable by the payload as `{{item.…}}` |

`columns` names the headings; `fromHour`/`toHour` default to the hours the rows mention, and any
hour in between with no row is still drawn, so the axis never has gaps. `dayField` (default
`"day"`) names the field the calendar captions itself with.

`stripe` rules the hours the way a wide table is ruled — `{ "even": "rgba(127,127,127,0.10)",
"odd": "rgba(127,127,127,0.03)" }` — because a day three columns wide is read *across* one hour,
and a band is what keeps that line from drifting into the next. It runs the full width of the
row, gutter included, and a free hour draws no background of its own so the band reaches across
it; `taken` and `mine` keep the colours that say what they are.

**A free hour is drawn as a control**, with a solid border and a `+`; `blocked` is the only state
drawn as a faded outline. That contrast is the one a person actually needs — an empty outline for
both makes a bookable day look identical to a day with nothing on offer, and nothing on the
calendar then looks clickable at all.

**The widget draws; the query decides.** It works out nothing about availability — each cell
arrives already knowing whether it is on offer, because the query that answered knows who holds
what and a layout cannot. A `blocked` cell is the shape this takes in practice: an hour that is
free but not yours to take, which keeps its place in the column and simply stops offering
itself.

**repeat** — renders one copy of a template per item, for a set of controls the board cannot
write out by hand because it does not know how many there will be. Items come from one of
three places: a static array, a facade state key, or — with `source` — **whatever a service
is saying**, which is what turns a query result into a grid of controls rather than a table
to look at:

```json
{
  "type": "repeat",
  "source": { "serviceUuid": "day-grid", "path": "rows" },
  "columns": 4,
  "gap": 6,
  "template": {
    "type": "button",
    "label": "{{item.label}}",
    "confirm": "{{item.prompt}}",
    "disabled": "{{item.locked}}",
    "actions": [{
      "type": "process",
      "serviceUuid": "book-svc",
      "payload": { "court": "{{item.court}}", "hour": "{{item.hour}}" }
    }]
  }
}
```

`{{item}}` is the item itself and `{{item.field}}` a field of it (dotted paths allowed). A
value that is **exactly** one of those becomes that value whole, so a number stays a number
and an object stays an object — which is what lets the item decide a payload's values and
not merely a label's text. A reference inside a longer string is printed into it
(`"Court {{item.court}} at {{item.hour}}:00"`).

`columns` lays the items out in a CSS grid; without it they stack in a flex column, or a row
if `direction` is set. `items` wins where a board wrote one, so a `source` is a fallback
rather than something that can override what was written.

`stripe` puts alternating backgrounds behind the items, for a list whose template is more
than one line and would otherwise run together — where one article ends and the next begins
is not something a gap can say when the item has gaps of its own:

```json
"gap": 0,
"stripe": { "even": "rgba(127,127,127,0.10)", "odd": "rgba(127,127,127,0.03)", "padding": 10, "radius": 6 }
```

`even` is the first item and every second one after it. Use translucent colours: they tint
whatever the panel is drawn on and so hold up in a light and a dark theme alike, where a
fixed colour can only suit one of them. The bands are meant to touch, so set `gap` to 0 and
let `padding` do the spacing. A `calendar` takes the same `even`/`odd` pair for its hours.

`frame` draws a border round the items and caps their width, for rows that would otherwise
each span a wide panel — a label at one edge, its button at the other:

```json
"frame": { "padding": 6, "radius": 8, "maxWidth": 440 }
```

It is drawn only while there are items, which is why it belongs on the repeat and not on a
container around it: a source that sends somebody no rows — what only the owner may do — leaves
them nothing, not an empty box. `maxWidth` is a cap rather than a share, so on a phone the group
still uses the whole width.

**Have the service return the items already decided.** One query that emits them carrying their
own labels, their own payloads and whether they are on offer beats a facade trying to work any of
that out — there are no conditionals in a layout, and the service is where the rules already live.

`"display": "carousel"` shows the items one at a time, full width, with arrows, a dot per
item, swiping and the arrow keys — the newest few articles at the top of a front page. A slide
is the template, so it is any widget; an `image` with a `title` over it is the usual one. It
never moves by itself. `"loop": true` goes round from the last item to the first. `columns`,
`direction`, `wrap` and `stripe` do not apply to it; `frame` does:

```json
{
  "type": "repeat",
  "display": "carousel",
  "source": { "serviceUuid": "headlines", "path": "rows" },
  "template": {
    "type": "image",
    "src": "{{item.imageUrl}}",
    "title": "{{item.title}}",
    "subtitle": "{{item.byline}}",
    "aspect": "16/9",
    "actions": [{ "type": "set-state", "key": "articleId", "value": "{{item.id}}" }]
  }
}
```

For a timetable specifically, reach for **calendar** rather than a `repeat` with a column count:
a repeat of buttons can carry the same information and still not read as a calendar.

### Source object (for read widgets)

```json
{ "serviceUuid": "some-svc", "path": "nested.key" }
```

`path` is optional dot-notation into the notification object. Omit it to use the full
notification value.

---

## Step 6 — Write its documentation page (app-like boards)

A board that is an app rather than one service's demo gets a page in the docs.
Create `docs/content/boards/<the board's file name>.md` — the name must match
the board file in `boards/` exactly, minus `.json`, because that pairing is what
the site uses to find the board. Creating the file is the only thing that puts
the board in the docs; there is no list to add it to.

Write only the prose: what the board is for, what each runtime contributes and
why that work belongs there, and anything worth knowing before running it. Do
**not** hand-write the runtime and service breakdown — the site generates that
from the board document at build time, under an "Anatomy" heading, with every
service linked to its reference page. Duplicating it by hand only creates
something that can go stale.

Link to services as `../services/<slug>.md` and to concepts as
`../concepts/<slug>.md`; both resolve to the built site's URLs.

---

## Step 7 — Register as a demo board (optional)

If this board should appear in the Readymade app demo list, add it to
`meander/frontend/src/demoBoards.ts`:

```typescript
import myBoard from "../../../boards/my-board.json";

// Add to DEMO_BOARDS array:
{
  label: "My App",
  description: "One sentence describing what it does",
  icon: "🔧",
  board: myBoard as unknown as BoardDescriptor,
}
```

---

## Quality checklist before finishing

- [ ] Every `serviceUuid` referenced in the facade exists as a `uuid` in the services list
- [ ] Runtime IDs in `services` map match the IDs declared in `runtimes` array
- [ ] Service IDs are looked up from docs, not guessed
- [ ] Remote runtimes name their server with `remote` (`embedded`, `node`, `python`, …), not a `url`, and the board's `description` says which remotes it needs
- [ ] UUIDs are descriptive and end in `-svc`
- [ ] The board does something useful with a fresh load (no manual steps required to see it work, or clear first-run instructions in the facade)
- [ ] Controls for setting the board up are behind their own tab, and `defaultTab` names the one people use
- [ ] Panels sharing a row declare a `width` share where one of them plainly matters more
- [ ] A panel showing the item picked from another panel is that panel's `detailOf`, and the button that picks it ends with `show-panel`
- [ ] A detail that is read rather than glanced at (an article, a document) has `"opens": "page"`
- [ ] Values stored together as one record are one `form`, its `saved` pointing at a read after everything that can refuse
- [ ] Every service that can refuse a request has a notice on it, and no panel keeps a row free for an error
