import { lazy, Suspense } from "react";

import { MarkdownWidget } from "../../types";
import { extractText } from "../../readValue";
import { WidgetRendererProps } from "../widgetRegistry";
import { useNotificationValue } from "./StatusIndicatorRenderer";
import { useFacadeState } from "../../FacadeStateContext";

/**
 * A document written in Markdown, shown formatted.
 *
 * Reads its value as `text` does — what a service says, or a facade state key
 * or a literal in its place — and draws it with MarkdownBody, which is loaded
 * the first time a facade has one of these to show. Until it has loaded the
 * document is shown as the text it is, which is what it would have been
 * without this widget.
 */

const MarkdownBody = lazy(() => import("./markdown/MarkdownBody"));

// A document's first heading or paragraph starts at the top of the widget and
// its last ends at the bottom, so the widget is spaced by the layout around it
// and not by the margins of whatever the writer began and ended with.
const EDGES =
  ".hkp-markdown>:first-child{margin-top:0}.hkp-markdown>:last-child{margin-bottom:0}";

export function MarkdownRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<MarkdownWidget>) {
  const said = useNotificationValue(boardContext, widget.source);
  const { state } = useFacadeState();
  const own =
    widget.value && typeof widget.value === "object"
      ? state[widget.value.$state]
      : widget.value;
  const text = extractText(own ?? said) ?? "";
  const fontSize = widget.fontSize ?? 14;

  const style = {
    fontSize,
    lineHeight: 1.6,
    color: "hsl(var(--foreground))",
    minWidth: 0,
    overflowWrap: "anywhere" as const,
  };

  if (!text.trim()) {
    return widget.placeholder ? (
      <div style={{ ...style, color: "hsl(var(--muted-foreground))" }}>
        {widget.placeholder}
      </div>
    ) : null;
  }

  return (
    <div style={style}>
      <style>{EDGES}</style>
      <div className="hkp-markdown">
        <Suspense
          fallback={<div style={{ whiteSpace: "pre-wrap" }}>{text}</div>}
        >
          <MarkdownBody text={text} fontSize={fontSize} />
        </Suspense>
      </div>
    </div>
  );
}
