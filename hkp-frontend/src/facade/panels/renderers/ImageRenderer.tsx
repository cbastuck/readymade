import { CSSProperties, KeyboardEvent, useEffect, useState } from "react";

import { ImageWidget } from "../../types";
import { extractText } from "../../readValue";
import { WidgetRendererProps } from "../widgetRegistry";
import { useNotificationValue } from "./StatusIndicatorRenderer";
import { useWidgetActions } from "../../useWidgetActions";

/**
 * A picture, from an address — optionally with a title over it, and
 * optionally something to open.
 *
 * The address is usually not the board's to vouch for: it comes from a
 * service, or from a row a repeat was handed. So only two kinds are drawn
 * (`pictureAddress`): a web address, and a raster picture written inline.
 * Anything else is no picture at all, as is an address that fails to load.
 */

const INLINE_RASTER = /^data:image\/(png|jpe?g|webp|gif);base64,/i;

/** An address this widget will draw, or nothing. */
export function pictureAddress(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) || INLINE_RASTER.test(trimmed)
    ? trimmed
    : undefined;
}

/**
 * `aspect` as CSS: a number is width over height, a string is "w/h" or "w:h".
 * Anything else is no proportion, and the picture keeps its own.
 */
export function aspectRatio(
  aspect: number | string | undefined,
): string | undefined {
  if (typeof aspect === "number") {
    return Number.isFinite(aspect) && aspect > 0 ? String(aspect) : undefined;
  }
  if (typeof aspect !== "string") {
    return undefined;
  }
  const match = aspect
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(?:[/:]\s*(\d+(?:\.\d+)?))?$/);
  if (!match) {
    return undefined;
  }
  const [, w, h] = match;
  if (Number(w) <= 0 || (h !== undefined && Number(h) <= 0)) {
    return undefined;
  }
  return h === undefined ? w : `${w} / ${h}`;
}

export function ImageRenderer({
  widget,
  boardContext,
}: WidgetRendererProps<ImageWidget>) {
  const said = useNotificationValue(boardContext, widget.source);
  const { run, prompt } = useWidgetActions(boardContext);

  // `src` where it says something; a repeat item without a picture hands over
  // an empty one, and then the source is asked instead.
  const written = typeof widget.src === "string" ? widget.src.trim() : "";
  const address = pictureAddress(written || extractText(said));

  // A picture that would not load is no picture; a new address is tried anew.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  useEffect(() => setFailed(undefined), [address]);
  const picture = address && failed !== address ? address : undefined;

  const title = widget.title?.trim() || undefined;
  const subtitle = widget.subtitle?.trim() || undefined;
  const caption = !!(title || subtitle);
  if (!picture && !caption) {
    return null;
  }

  const acts = !!(widget.action || widget.actions?.length);
  const open = () => {
    void run({ action: widget.action, actions: widget.actions });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  };

  const ratio = aspectRatio(widget.aspect);
  const sized = ratio !== undefined || widget.height !== undefined;
  const frame: CSSProperties = {
    position: "relative",
    width: "100%",
    aspectRatio: ratio,
    height: widget.height,
    // A caption with no picture under it still needs room to sit in.
    minHeight: !picture && !sized ? 120 : undefined,
    borderRadius: widget.radius ?? 8,
    overflow: "hidden",
    background: picture
      ? "hsl(var(--muted))"
      : "linear-gradient(135deg, color-mix(in srgb, var(--hkp-accent, #3b5bff) 35%, hsl(var(--muted))), hsl(var(--muted)))",
    cursor: acts ? "pointer" : undefined,
  };

  return (
    <>
      <div
        style={frame}
        {...(acts
          ? {
              role: "button",
              tabIndex: 0,
              "aria-label": title ?? widget.alt,
              onClick: open,
              onKeyDown,
            }
          : {})}
      >
        {picture && (
          <img
            src={picture}
            alt={widget.alt ?? ""}
            loading="lazy"
            decoding="async"
            // The address is often somebody else's server; it need not learn
            // which board the picture was shown on.
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setFailed(picture)}
            style={{
              display: "block",
              width: "100%",
              height: sized ? "100%" : "auto",
              objectFit: widget.fit ?? "cover",
            }}
          />
        )}
        {caption && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              padding: "28px 14px 12px",
              background: picture
                ? "linear-gradient(to top, rgba(0,0,0,0.72), rgba(0,0,0,0.35) 60%, transparent)"
                : undefined,
              color: picture ? "#fff" : "hsl(var(--foreground))",
              display: "flex",
              flexDirection: "column",
              gap: 4,
              minWidth: 0,
            }}
          >
            {title && (
              <div
                style={{
                  fontSize: 18,
                  fontWeight: 650,
                  lineHeight: 1.25,
                  overflowWrap: "anywhere",
                }}
              >
                {title}
              </div>
            )}
            {subtitle && (
              <div style={{ fontSize: 12, opacity: 0.85 }}>{subtitle}</div>
            )}
          </div>
        )}
      </div>
      {prompt}
    </>
  );
}
