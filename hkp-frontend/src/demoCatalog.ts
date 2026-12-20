import { BoardDescriptor } from "./types";
import { findDemoBoard } from "./demoRegistry";

/**
 * Shared catalog of the published demo boards (the "HookHub" set). The slugs
 * key into demoRegistry.ts; the tags drive the Demos folder of the start page
 * and the tag filter on the website's board hub.
 */
export type DemoCatalogEntry = {
  slug: string;
  label: string;
  description: string;
  icon: string;
  tags: string[];
} & DemoSpotlight;

/** How a pick opens, and the only way its card leads: one click in the
 *  browser, the Readymade app (a board on `remote: embedded`), or a video for
 *  anything that needs a runtime server a visitor does not have. */
export type DemoOpens = "browser" | "app" | "video";

export type DemoMedia =
  | { video: string; poster: string; alt: string }
  | { image: string; alt: string };

/**
 * What the pitch's gallery says about a pick (see demoShelves.ts). All of it
 * optional, so an entry nobody spotlights is unaffected, and the start page
 * and the board hub keep reading the same entries.
 */
export type DemoSpotlight = {
  /** What you get, not what it shows: "Your club's courts, bookable from a
   *  phone, never double-booked." */
  outcome?: string;
  /** What to do once it is open, and what you will see happen. */
  expect?: string;
  /** The concept it shows, linked to the page that explains it. */
  underTheHood?: { text: string; href: string };
  opens?: DemoOpens;
  /** For a video pick: the board itself, for people who run their own
   *  runtime servers, and which ones it needs. */
  runItYourself?: { href: string; needs: string };
  /** For a browser version: what deploying the board changes. Its data
   *  lives in this browser, for one person, until then. */
  deployed?: string;
  media?: DemoMedia;
  /** Further boards shown with this one as a group pick, by slug. */
  members?: string[];
};

export const DEMO_CATALOG: DemoCatalogEntry[] = [
  {
    slug: "alpaca-markets",
    label: "Alpaca Markets",
    description:
      "Live stock trade feed via Alpaca WebSocket — enter your API key to watch real-time trades roll in.",
    icon: "📈",
    tags: ["Live data", "WebSocket"],
  },
  {
    slug: "smooth",
    label: "Smooth",
    description:
      "A noisy signal (red) vs its exponential moving average (blue) — adjust the factor knob live.",
    icon: "〰️",
    tags: ["Canvas", "Signal"],
  },
  {
    slug: "hello-world",
    label: "Hello World",
    description:
      "A timer driving a canvas counter — the simplest possible board. Start here.",
    icon: "👋",
    tags: ["Canvas"],
  },
  {
    slug: "ascii-cam",
    label: "ASCII Cam",
    description:
      "Render your webcam feed as ASCII art entirely in the browser.",
    icon: "📷",
    tags: ["Camera", "Canvas"],
  },
  {
    slug: "animate",
    label: "Animate",
    description:
      "Parallax scrolling scene rendered on canvas using emoji sprites.",
    icon: "🌳",
    tags: ["Canvas", "Animation"],
  },
  {
    slug: "game-of-life",
    label: "Game of Life",
    description:
      "Conway's Game of Life running as a board — start, pause, and watch it evolve.",
    icon: "🧬",
    tags: ["Canvas", "Simulation"],
  },
  {
    slug: "breakout-game",
    label: "Breakout Game",
    description:
      "Ball and paddle game controlled by the XY pad. All services in the browser.",
    icon: "🎮",
    tags: ["Canvas", "Game"],
  },
  {
    slug: "audiolize",
    label: "Audiolize",
    description:
      "Turn Wikipedia edits into live drum beats via a sampler — real-time data becomes sound.",
    icon: "🥁",
    tags: ["Audio", "Live data", "WebSocket"],
  },
  {
    slug: "trigger-pad",
    label: "Trigger Pad",
    description:
      "Audio loopback through a trigger pad — mic input captured and routed to speaker output.",
    icon: "🎙️",
    tags: ["Audio"],
  },
  {
    slug: "noise-alert",
    label: "Noise Alert",
    description:
      "Listens through the microphone and triggers a visual alert when sounds cross a threshold.",
    icon: "🔔",
    tags: ["Audio"],
  },
  {
    slug: "face-alert",
    label: "Face Alert",
    description:
      "Watches the camera and sends a push notification through ntfy when a face appears — once, not every frame. Faces are found on the device; only the message leaves it, to a topic made at random for your copy.",
    icon: "👤",
    tags: ["Camera"],
  },
  {
    slug: "peer-chat",
    label: "Peer Chat",
    description:
      "Two-way text chat between browser tabs over WebRTC — no server, no account.",
    icon: "💬",
    tags: ["P2P"],
  },
  {
    slug: "p2p-sender",
    label: "P2P Sender",
    description:
      "Inject text and push it to a peer over WebRTC — pair it with the P2P Receiver. Edit the board to send other data types.",
    icon: "📤",
    tags: ["P2P"],
  },
  {
    slug: "p2p-receiver",
    label: "P2P Receiver",
    description:
      "Receives whatever the P2P Sender pushes over WebRTC and shows it in a live monitor — no server, no account.",
    icon: "📥",
    tags: ["P2P"],
  },
  {
    slug: "drop-it-app",
    label: "Drop It App",
    description:
      "Drag-and-drop a file to share it — pipeline encodes and transfers between runtimes.",
    icon: "📂",
    tags: ["File sharing", "Needs Node"],
  },
  {
    slug: "live-location",
    label: "Live Location",
    description:
      "Share your phone's live GPS over a link — the device runs a tiny HTTP server and serves its coordinates. On when you run it, off when you don't.",
    icon: "📍",
    tags: ["Location", "iOS only", "Needs app"],
  },
  {
    slug: "spotify-to-github",
    label: "Spotify to GitHub",
    description:
      "Archive your Spotify liked tracks to a GitHub repository as a JSON file.",
    icon: "🎵",
    tags: ["Integration"],
  },
  {
    slug: "voice-notes",
    label: "Voice Notes",
    description:
      "Speak and get the transcript — the browser records PCM audio, a local Whisper model in the Python runtime transcribes it, and the text flows back into a monitor.",
    icon: "🗣️",
    tags: ["Audio", "Needs Python"],
  },
  {
    slug: "encrypt-decrypt",
    label: "Encrypt / Decrypt",
    description:
      "AES-GCM encrypt in one runtime, decrypt in another — verifies the round-trip.",
    icon: "🔐",
    tags: ["Crypto"],
  },
  {
    slug: "http-client",
    label: "HTTP Client",
    description:
      "Compose a request — URL, query parameters, headers, body — send it from the Node runtime and read the response. Nothing the browser could do itself: no CORS policy has a say, and a credential in a header never reaches the page.",
    icon: "🔌",
    tags: ["HTTP", "Needs Node"],
  },
  {
    slug: "http-client-browser",
    label: "HTTP Client (Browser)",
    description:
      "The same request composer with nothing to install: the browser makes the call itself. Works wherever the API allows this origin — and the request, headers and all, is in the page.",
    icon: "🔌",
    tags: ["HTTP"],
  },
  {
    slug: "mounted-endpoint",
    label: "Mounted Endpoint",
    description:
      "One runtime hosts an endpoint, another calls it. Neither board nor service knows the address: the endpoint names its owner, and the board's coordinator resolves it once the runtime assigns one.",
    icon: "🔗",
    tags: ["Mounts", "HTTP", "Needs Node"],
  },
  {
    slug: "uuid-generator",
    label: "UUID Generator",
    description:
      "A fresh identifier, v4 or v1, ready to copy — or one a second for as long as you leave it running. The website you would otherwise have open in a tab, as three services.",
    icon: "🆔",
    tags: ["Utility"],
  },
  {
    slug: "court-booking",
    label: "Court Booking",
    description:
      "Three tennis courts as an hourly timetable for your club. Tap a free hour to take it, tap your own to give it back — no double bookings, and one hour per member per day.",
    icon: "🎾",
    tags: ["Needs Node", "SQL"],
    outcome: "Your club's courts, bookable from a phone, never double-booked.",
    expect:
      "Watch a member take an hour on their phone — then two people go for the same hour, and the one who's too late is told.",
    underTheHood: {
      text: "How the club rules work",
      href: "/documentation/boards/court-booking-demo-board/",
    },
    opens: "video",
    media: {
      video: "/images/pitch/court-booking.mp4",
      poster: "/images/pitch/court-booking.jpg",
      alt: "Court Booking deployed: a member takes an hour on her phone, then two people confirm the same hour and the one who loses is told.",
    },
    runItYourself: {
      href: "/playground?demo=court-booking",
      needs: "an hkp-node server named “node”",
    },
  },
  {
    slug: "swimlanes",
    label: "Swimlanes",
    description:
      "Five SQL-backed lanes composed from independent facade widgets. Create cards where a lane permits it, edit or delete them anywhere, and drag them between or within lanes to reorder them.",
    icon: "🗂️",
    tags: ["Needs Node", "SQL"],
  },
  {
    slug: "health-log",
    label: "Private Health Log",
    description:
      "Keep your own timestamped blood-glucose, blood-pressure and weight history in SQLite, inspect it as tables and time-series charts, and expose each new event to an optional analytics board.",
    icon: "🩺",
    tags: ["Needs Node", "SQL", "Personal Data"],
  },
  {
    slug: "court-booking-browser",
    label: "Court Booking (Browser)",
    description:
      "A preview of the booking app: try the timetable yourself before you share it with your club.",
    icon: "🎾",
    tags: ["SQL"],
  },
  {
    slug: "sql-explorer",
    label: "SQL Explorer",
    description:
      "Every SQL database this browser keeps: pick one to see its tables, a table to see its rows — click a value to change it, tick rows to delete them — and export any of them as an ordinary SQL dump, the file hkp-node imports to carry on with the same tables.",
    icon: "🗄️",
    tags: ["SQL", "Utility"],
  },
  {
    slug: "sql-explorer-node",
    label: "SQL Explorer (hkp-node)",
    description:
      "Every SQL database your hkp-node keeps for you — the ones your boards made there, deployed ones included, and nobody else's: pick one to see its tables, a table to see its rows, change a value, delete rows, and export any of them as an ordinary SQL dump.",
    icon: "🗄️",
    tags: ["SQL", "Utility", "Needs Node"],
  },
  {
    slug: "sql-import",
    label: "SQL Import",
    description:
      "Pick an SQL dump, name a database, send it: hkp-node imports it in one transaction, all of it or none, and every board there naming that database carries on with its tables.",
    icon: "📥",
    tags: ["SQL", "Needs Node"],
  },
  {
    slug: "rss-aggregator",
    label: "RSS Aggregator",
    description:
      "Any number of RSS or Atom feeds read as one list, newest first, with Hacker News among them. Paste a URL to subscribe; save an article and it goes into a SQL reading list that outlives the feed page it came from.",
    icon: "📰",
    tags: ["Needs Node", "SQL"],
  },
  {
    slug: "hacker-news",
    label: "Hacker News Reader",
    description:
      "The day's top stories, the newest ones, and a search over every story ever posted. Comments open right beside the list, each reply under the one it answers. Fold a branch to skip it — it stays folded next time.",
    icon: "🗞️",
    tags: ["Live data", "SQL"],
    outcome:
      "The classic reader demo put together from blocks that already exist.",
    expect:
      "Pick a list or search, then open a story's comments. Fold a branch with [–], or hit Collapse all and open just the ones worth reading.",
    underTheHood: {
      text: "How it's put together from existing blocks",
      href: "/documentation/boards/hacker-news-board/",
    },
    opens: "browser",
    media: {
      image: "/images/pitch/hacker-news.jpg",
      alt: "HN Reader: the front page beside the discussion of its busiest story, every reply under the comment it answers, one branch folded.",
    },
  },
  {
    slug: "health-log-browser",
    label: "Private Health Log (Browser)",
    description:
      "Everything you log stays with you, in a file you can take anywhere. What happens to it next is your call — keep it, look for patterns, or one day train a model of your own on it.",
    icon: "🩺",
    tags: ["SQL", "Personal Data"],
    outcome:
      "Your glucose, blood pressure and weight — logged, charted and yours alone.",
    expect:
      "Log a value, or tap Generate fake data under Your data for six months of history. Then open Trends and hover a point to see that day's journal.",
    underTheHood: {
      text: "How the log and charts work",
      href: "/documentation/boards/health-log-browser-demo-board/",
    },
    opens: "browser",
    media: {
      video: "/images/pitch/health-log.mp4",
      poster: "/images/pitch/health-log.jpg",
      alt: "Health Log in the browser: a glucose value logged, six months of fictional history charted with a day's journal beside its value, and the history exported as a .sqlite file.",
    },
    deployed:
      "Deploy it to a server you choose, and the same log opens on your phone and your laptop.",
  },
  {
    slug: "meeting-poll-browser",
    label: "Meeting Poll (Browser)",
    description:
      "A preview of the poll app: call a meeting and answer it yourself before you share it with your team.",
    icon: "🗳️",
    tags: ["SQL"],
  },
  {
    slug: "rss-radio",
    label: "Reading Radio",
    description:
      "Pick what's worth reading from the news sites and blogs you follow, and your reading list becomes a feed of your own. Each article is summarised and read aloud, ready to play like a podcast. Your list is a picture of what you care about — it stays yours, and one day you can use it to train a model that helps you curate.",
    icon: "🎧",
    tags: ["Needs Node", "Needs Python", "Audio"],
    outcome:
      "The articles you picked to read, like a podcast for your way to work.",
    expect:
      "Drag articles onto the reading list, and the board writes a brief of each, voices it and adds it to your own playlist.",
    underTheHood: {
      text: "How five independent parts make one radio",
      href: "/documentation/boards/rss-radio-board/",
    },
    opens: "video",
    media: {
      video: "/images/pitch/rss-radio.mp4",
      poster: "/images/pitch/rss-radio.jpg",
      alt: "Reading Radio's five lanes: three Hacker News articles dragged onto the reading list, briefed by a model, voiced, and on air with a player on each card.",
    },
    runItYourself: {
      href: "/playground?demo=rss-radio",
      needs:
        "hkp-node and hkp-python servers named “node” and “python”, and an Anthropic key",
    },
  },
  {
    slug: "syn-mail-desk",
    label: "Hotel Booking Mail Desk",
    description:
      "Emails asking a booking agency for a hotel at a certain place and time come in and are sorted. If something's missing for an offer, a model of your choice drafts a follow-up to the customer and puts it in Needs Review. A person has the final say: edit the draft, or send it as it is. Enquiries ready for an offer land in the last lane, for the next board to pick up — so your team's time goes where it counts: the offers.",
    icon: "📬",
    tags: ["Needs Node", "Integration"],
    outcome:
      "The repetitive email work many businesses do by hand, automated — a person reviews and signs off.",
    underTheHood: {
      text: "How the desk was added without changing the app behind it",
      href: "/documentation/boards/syn-mail-desk-board/",
    },
    opens: "video",
    media: {
      image: "/images/pitch/mail-desk.jpg",
      alt: "The mail desk's three lanes with sample enquiries: incoming hotel requests, drafted follow-ups waiting for review, and enquiries ready for an offer.",
    },
    runItYourself: {
      href: "/playground?demo=syn-mail-desk",
      needs:
        "an hkp-node server named “node”, an IMAP and SMTP mailbox, and an Anthropic key",
    },
  },
  {
    slug: "meeting-poll",
    label: "Meeting Poll",
    description:
      "Dates for a meeting, answered by everyone it's put to. You call the meeting and put up a few times; each member says which ones work — none, one or all of them.",
    icon: "🗳️",
    tags: ["Needs Node", "SQL"],
    outcome: "A date everybody can make, without the email thread.",
    expect:
      "Watch two members answer on their phones, the owner see the best date and close the poll — and a late answer get turned down.",
    underTheHood: {
      text: "How the poll rules work",
      href: "/documentation/boards/meeting-poll-demo-board/",
    },
    opens: "video",
    media: {
      video: "/images/pitch/meeting-poll.mp4",
      poster: "/images/pitch/meeting-poll.jpg",
      alt: "Meeting Poll deployed: two members answer on their phones, the owner sees the best date, closes the poll, and a late answer is turned down.",
    },
    runItYourself: {
      href: "/playground?demo=meeting-poll",
      needs: "an hkp-node server named “node”",
    },
  },
  {
    slug: "news-site",
    label: "News Site",
    description:
      "A small news site for a school project, a club or a team. The newest articles in a list, one to read, and a page to write them. Share it, and everybody on the list writes under their own name.",
    icon: "📰",
    tags: ["Needs Node", "SQL"],
  },
  {
    slug: "nested-rhythm",
    label: "Nested Rhythm",
    description:
      "A drum groove timed by nothing but nesting: four patterns — Straight, Shuffle, Four on the floor, Funk — each a bar built from small blocks like a Beat of two hi-hats. Every wait is in beats; tempo and pattern are slots in the outermost scope that every level inherits. Switch patterns and watch the playhead move down through the levels.",
    icon: "🥁",
    tags: ["Audio", "Sequencing"],
    outcome:
      "Four drum grooves, switched at the bar line, timed by nothing but nesting.",
    expect:
      "Press Play, pick a pattern, turn the tempo. Open the board to watch the playhead move down through the levels.",
    underTheHood: {
      text: "Nested sub-services and the scope they share",
      href: "/documentation/boards/nested-rhythm-demo-board/",
    },
    opens: "browser",
    media: {
      video: "/images/pitch/NestingBeatsHi.mp4",
      poster: "/images/pitch/NestingBeatsHi-poster.jpg",
      alt: "The Nested Rhythm board, its playhead moving down through nested services.",
    },
    members: ["timeline", "night-groove"],
  },
  {
    slug: "timeline",
    label: "Timeline",
    description:
      "A night sky that plays for eight seconds and loops: stars pop up, a planet appears, a rocket and a comet fly across. No animation code — every image is keyframed on a timeline of its own, and one outer timeline arranges them all.",
    icon: "🌠",
    tags: ["Canvas", "Animation", "Sequencing"],
    outcome: "An animated scene made of keyframes, without animation code.",
    underTheHood: {
      text: "Timelines inside a timeline, motions written once as blocks",
      href: "/documentation/boards/timeline-demo-board/",
    },
    opens: "browser",
  },
  {
    slug: "night-groove",
    label: "Night Groove",
    description:
      "The Timeline demo's night sky with a drum groove under it, both played by one clock counting in beats. Hi-hats, kick, snare and a fill come in bar by bar while the stars, rocket, planet and comet arrive with them, and a moon beats with every kick. Pause silences the band and holds the picture together; the tempo knob speeds up both.",
    icon: "🌙",
    tags: ["Audio", "Animation", "Sequencing"],
    outcome:
      "Sound and picture on one clock, in time without scheduling anything.",
    expect:
      "Press Play and watch the moon beat with the kick. Turn the tempo and the band and the sky follow together.",
    underTheHood: {
      text: "One timeline arranging drums and images alike",
      href: "/documentation/boards/night-groove-demo-board/",
    },
    opens: "browser",
  },
  {
    slug: "live-radio",
    label: "Live Radio",
    description:
      "Readymade's realtime showcase. Its C++ runtime is built for live work like audio: it records your microphone, turns it into MP3 on the fly and streams it to every listener, less than half a second later. It runs in the Readymade app, which has that runtime built in.",
    icon: "📻",
    tags: ["Audio", "Needs app"],
    outcome: "Your microphone on air, live on any phone that scans the code.",
    expect:
      "Press Start in the app, then scan the QR code with a phone on the same network — it plays what the app's microphone picks up, almost as you say it.",
    underTheHood: {
      text: "How it stays this fast",
      href: "/documentation/boards/live-radio-demo-board/",
    },
    opens: "app",
    media: {
      video: "/images/pitch/live-radio.mp4",
      poster: "/images/pitch/live-radio.jpg",
      alt: "Live Radio on air: the station's code to scan and its one listener, beside the phone playing what the microphone hears.",
    },
  },
  {
    slug: "shared-costs",
    label: "Shared Costs",
    description:
      "Shared costs for a flat: whoever paid adds what it was for and how much, it is split evenly between everyone in the flat at that moment, and each person sees what they owe or are owed. Board Assist composed it from one description — six SQL statements of its own on services other boards already use — and every expense is recorded for the signed-in caller the server verified.",
    icon: "💶",
    tags: ["Needs Node", "SQL"],
    outcome: "Who paid, who owes, and nobody doing the sums.",
    expect:
      "Watch the assistant compose it from one description, then one flatmate add the groceries and the other open the board to see what they owe.",
    underTheHood: {
      text: "Six new SQL statements on services other boards already use",
      href: "/documentation/boards/shared-costs-demo-board/",
    },
    opens: "video",
    runItYourself: {
      href: "/playground?demo=shared-costs",
      needs: "an hkp-node server named “node”",
    },
    media: {
      video: "/images/pitch/shared-costs.mp4",
      poster: "/images/pitch/shared-costs.jpg",
      alt: "Board Assist composing the Shared Costs board from one description, then two flatmates using it on their phones.",
    },
  },
];

export const ALL_DEMO_TAGS = Array.from(
  new Set(DEMO_CATALOG.flatMap((e) => e.tags)),
).sort();

export function demoBoardFor(
  entry: DemoCatalogEntry,
): BoardDescriptor | undefined {
  return findDemoBoard(entry.slug);
}
