# News Site

A small news site for a school project, a club or a team: the newest articles in
a list, one article to read, and a page to write them. Deployed and shared,
everybody on the board's member list reads and writes it, each under their own
name.

## What it does

**Read** shows the newest articles first, ten at a time, with **More** while
there are more. Pick one to read it beside the list, or in place of it on a
phone. **Edit** and **Delete** are under the article.

**Write** holds the article you are working on. Set its title, date and picture
with **Change**, write the text, and press **Publish**. Your draft is yours
alone: nobody else sees it, and it waits for you until you publish or drop it.
The text is the exception. It is sent when you publish, so text you typed is
lost if you close the page first.

Article text is shown as it was typed. Markdown is kept, but not drawn as
formatting yet.

## How it works

One [REST runtime](../concepts/runtime.md#the-servers) on hkp-node, kept under
the name `node`. Its [SQL](../services/sql.md) services share one database,
`news-site`, and everything a person does enters the pipeline at its head:

1. **Where the pictures are**: a [Map](../services/map.md) that puts the
   address of the picture endpoint beside the request.
2. **The changes**: start, edit and set up a draft, publish it, delete an
   article, clear the desk. Each statement acts only on the request meant for it.
3. **The reads**: your draft, the open article, whether there is more, and the
   list. They run after every change, so what you see is what the database now
   says.
4. **The pictures**: an [endpoint](../concepts/mounts.md) over a read-only
   [Storage](../services/storage.md).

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

There is no upload yet. A picture is a file in the `news-site` volume on your
hkp-node ([where the files are](../services/filesystem.md#on-hkp-node)),
and an article names it: `sports-day.jpg`. JPEG, PNG and WebP files are
accepted. The article shows a link to the picture.

**A picture is less private than the site.** Its address works for anybody who
has it, without signing in, and keeps working after the article is deleted. So
think twice before using pictures that show children. The endpoint answers for
one named picture at a time and never lists what is there.

## Sharing it

1. Deploy the board to a coordinator.
2. Open it in Cloud Boards and choose **Members**: an address and a name for
   each person, yourself included.
3. Send everybody the link from *Copy link*. It opens only for people on the
   list.

Somebody else's new article shows when you press **Refresh**, do something else
on the site, or open it again. See [Cloud boards](../concepts/cloud-boards.md)
for what a member can reach.

## Try it

Needs an hkp-node kept under the name `node` in *Manage runtime servers*. Open
the board and press **Write an article**. The tables are created on first run.
Deployed to the same hkp-node under the same account, the board keeps the articles you wrote in
the playground.
