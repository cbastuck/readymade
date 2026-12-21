import { CSSProperties, ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";

/**
 * A Markdown document as React elements.
 *
 * Its own module so that the parser is loaded only by a facade that shows
 * Markdown: MarkdownRenderer imports it lazily.
 *
 * What a document says is somebody's writing, arriving through a service, so
 * three rules keep it from saying anything the page would act on:
 *
 *   * it is rendered to elements, never to an HTML string;
 *   * HTML written into it is shown as the text it is (`htmlAsText`), rather
 *     than dropped, so a writer sees what they wrote instead of a gap;
 *   * a link or a picture is kept only if its address is a web address
 *     (`webAddress`); anything else — `javascript:`, a relative path, a data
 *     address — loses its address and keeps its words.
 */

/** An http(s) address, or nothing. */
export function webAddress(url: string | undefined | null): string | undefined {
  const trimmed = (url ?? "").trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
};

/** Where a node is a block of its own rather than a run inside a paragraph. */
const FLOW = new Set(["root", "blockquote", "listItem"]);

/**
 * A remark plugin: every `html` node becomes text. A block of HTML becomes a
 * paragraph of it, so it is laid out as the writer put it rather than run into
 * whatever follows.
 */
export function htmlAsText() {
  const visit = (node: MdNode) => {
    if (!node.children) {
      return;
    }
    node.children = node.children.map((child) => {
      if (child.type !== "html") {
        visit(child);
        return child;
      }
      const text: MdNode = { type: "text", value: child.value ?? "" };
      return FLOW.has(node.type)
        ? { type: "paragraph", children: [text] }
        : text;
    });
  };
  return (tree: MdNode) => visit(tree);
}

function urlTransform(url: string): string {
  return webAddress(url) ?? "";
}

const MONO = "var(--font-mono, ui-monospace, monospace)";

function heading(scale: number, fontSize: number): CSSProperties {
  return {
    fontSize: Math.round(fontSize * scale),
    fontWeight: 650,
    lineHeight: 1.25,
    margin: "1.2em 0 0.5em",
  };
}

function components(fontSize: number): Components {
  const block: CSSProperties = { margin: "0 0 0.8em" };
  return {
    h1: ({ children }) => <h1 style={heading(1.7, fontSize)}>{children}</h1>,
    h2: ({ children }) => <h2 style={heading(1.4, fontSize)}>{children}</h2>,
    h3: ({ children }) => <h3 style={heading(1.2, fontSize)}>{children}</h3>,
    h4: ({ children }) => <h4 style={heading(1.05, fontSize)}>{children}</h4>,
    h5: ({ children }) => <h5 style={heading(1, fontSize)}>{children}</h5>,
    h6: ({ children }) => <h6 style={heading(1, fontSize)}>{children}</h6>,
    p: ({ children }) => <p style={block}>{children}</p>,
    ul: ({ children }) => (
      <ul style={{ ...block, paddingLeft: "1.4em", listStyle: "disc" }}>
        {children}
      </ul>
    ),
    ol: ({ children, start }) => (
      <ol
        start={start}
        style={{ ...block, paddingLeft: "1.6em", listStyle: "decimal" }}
      >
        {children}
      </ol>
    ),
    li: ({ children }) => <li style={{ margin: "0.2em 0" }}>{children}</li>,
    blockquote: ({ children }) => (
      <blockquote
        style={{
          ...block,
          paddingLeft: "1em",
          borderLeft: "3px solid hsl(var(--border))",
          color: "hsl(var(--muted-foreground))",
        }}
      >
        {children}
      </blockquote>
    ),
    hr: () => (
      <hr
        style={{
          border: 0,
          borderTop: "1px solid hsl(var(--border))",
          margin: "1.4em 0",
        }}
      />
    ),
    pre: ({ children }) => (
      <pre
        style={{
          ...block,
          padding: "10px 12px",
          borderRadius: 6,
          background: "hsl(var(--muted))",
          overflowX: "auto",
          fontSize: "0.9em",
        }}
      >
        {children}
      </pre>
    ),
    code: ({ children }) => (
      <code
        style={{
          fontFamily: MONO,
          fontSize: "0.92em",
          background: "hsl(var(--muted))",
          borderRadius: 4,
          padding: "0.1em 0.3em",
        }}
      >
        {children}
      </code>
    ),
    a: ({ href, children }) => {
      const target = webAddress(href);
      if (!target) {
        return <span>{children}</span>;
      }
      return (
        <a
          href={target}
          target="_blank"
          rel="noreferrer noopener"
          style={{ color: "var(--hkp-accent)", textDecoration: "underline" }}
        >
          {children}
        </a>
      );
    },
    img: ({ src, alt }) => {
      const target = typeof src === "string" ? webAddress(src) : undefined;
      if (!target) {
        return alt ? <span>{alt}</span> : null;
      }
      return (
        <img
          src={target}
          alt={alt ?? ""}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          style={{
            display: "block",
            maxWidth: "100%",
            height: "auto",
            borderRadius: 6,
            margin: "0.4em 0",
          }}
        />
      );
    },
  };
}

export default function MarkdownBody({
  text,
  fontSize,
}: {
  text: string;
  fontSize: number;
}): ReactNode {
  return (
    <Markdown
      remarkPlugins={[htmlAsText]}
      urlTransform={urlTransform}
      components={components(fontSize)}
    >
      {text}
    </Markdown>
  );
}
