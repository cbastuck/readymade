# News Site

A small news site for a school project, a club or a team: the newest three in a
carousel, every article in a list below, one article to read, and a page to
write them. Deployed and shared,
everybody on the board's member list reads and writes it, each under their own
name.

## What it does

**Read** opens on the newest three articles, one at a time, each as its
picture with the title over it. Below them is every article, newest first, ten
at a time, with **More** while there are more. Pick one, from either, and it
opens as a page of its own; **‹ News** above it, or the browser's back button,
takes you back to the list where you left it. **Edit** and **Delete** are under
the article.

The address follows what you read: with an article open, it is a link to that
article. Copy it and send it, and whoever opens it lands on the article, once
they've signed in. Back from there goes to the list.

The site is set in a serif, in blue, in a column no wider than a page of a
newspaper, whatever the size of the window. Change it under the facade's
`theme`.

**Write** is one form: a title, a date (today, unless you change it), a picture
from your phone or computer, and the text. **Preview** shows the text the way
readers will see it. **Publish** sends it all at once, and the form keeps what
you wrote until the site says the article is in. If something is wrong, like a
missing title or a date that doesn't exist, the reason shows under the button
and your text stays where it is. Once it's in, the form empties and you are
back on **Read**.

**Edit** under an article opens it in the form. **New article** starts an empty
one, and **Start over** puts back what the article said before you changed it.
Nothing is saved before you press **Publish**, so whatever you have typed is
gone if you close the page first.

Article text is written in Markdown and shown formatted: headings, lists,
**bold**, *italic*, quotes and links. HTML in it is shown as text, and a link
opens only if it is a web address.

## How it works

One [REST runtime](../concepts/runtime.md#the-servers) on hkp-node, kept under
the name `node`. Its [SQL](../services/sql.md) services share one database,
`news-site`, and everything a person does enters the pipeline at its head:

1. **Where the pictures are**: a [Map](../services/map.md) that puts the
   address of the picture endpoint beside the request. It also makes up the
   name a new picture is stored under and the id of a new article, so neither
   ever comes from the request.
2. **The picture**: a [Tracks](../services/tracks.md) branch that writes a new
   picture to [Storage](../services/storage.md) when one came with Publish, and
   carries the request on. A picture that could not be written stops Publish
   there, with a reason, so nothing is published without it.
3. **The changes**: publish an article, delete one. Publish reads the form's
   fields out of the one value it sent. Each statement acts only on the request
   meant for it.
4. **The reads**: whether Publish got through (what the form waits for), the
   article being written, the open article, whether there is more, the newest
   three and the list. They run after every change, so what you see is what the
   database now says.
5. **The pictures**: an [endpoint](../concepts/mounts.md) over a read-only
   Storage.

When the database refuses something, the pipeline stops there. Your draft and
the text in the editor stay as they were, and a message says why.

## Who may do what

Everybody on the member list may read, write, edit and delete every article.
An article keeps its author, and says who changed it last.

The author is the signed-in caller the server verified
(`$caller_email`, `$caller_name`), never a field of the request. Others see the
name the member list gives a person, never their address. Somebody the list
does not name appears as *the newsroom*. That includes the owner, so add
yourself to the list if you want your name on your articles.

Deleting only marks an article as deleted. To bring one back, the owner opens
the `news-site` database in the
[SQL Explorer (hkp-node)](./sql-explorer-node-board.md) and sets its `deletedAt`
to `NULL`.

If two people edit the same article at once, the one who publishes last wins.

## Pictures

Pick a JPEG, PNG or WebP picture in the form. Before it is sent, your browser
draws it again as a JPEG no bigger than 1600 pixels on its long side. That keeps
it small, and drops what a phone writes into a photo besides the picture, such
as where it was taken. It is stored in the `news-site` volume on your hkp-node
([where the files are](../services/filesystem.md#on-hkp-node)) under a name the
board makes up. The article shows it above its text, and the newest three show
theirs in the carousel.

A picture that was replaced, or whose article was deleted, stays in the volume.
So does the picture from a Publish the site turned down.

**A picture is less private than the site.** Its address works for anybody who
has it, without signing in, and keeps working after the article is deleted. So
think twice before using pictures that show children. The endpoint answers for
one named picture at a time and never lists what is there.

## Sharing it

1. Deploy the board to a coordinator.
2. Open it in Cloud Boards and choose **Members**: an address and a name for
   each person, yourself included.
3. Send everybody the link from *Copy link*. It opens only for people on the
   list. Open it yourself and the address names the article you're reading,
   so a link to one article is the address bar.

Somebody else's new article shows when you reload the page, do something else
on the site, or open it again. See [Cloud boards](../concepts/cloud-boards.md)
for what a member can reach.

## Try it

Needs an hkp-node kept under the name `node` in *Manage runtime servers*. Open
the board and open the **Write** tab. The tables are created on first run.
Deployed to the same hkp-node under the same account, the board keeps the articles you wrote in
the playground.
