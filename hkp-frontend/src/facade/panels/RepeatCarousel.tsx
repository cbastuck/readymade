import { ReactNode, useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import {
  Carousel,
  CarouselApi,
  CarouselContent,
  CarouselItem,
} from "hkp-frontend/src/ui-components/primitives/carousel";

/**
 * A repeat's items one at a time: `"display": "carousel"`.
 *
 * Each slide is the repeat's template filled with one item, so a slide is
 * whatever the board makes it — a picture with a title over it, a quote, a
 * card with buttons. Moving between them is done by the person, never by a
 * timer: arrows at the sides, a dot per item below, a swipe, and the arrow
 * keys once the carousel has focus. With one item there is nothing to move
 * between, and none of that is drawn.
 */
export function RepeatCarousel({
  slides,
  loop,
}: {
  slides: ReactNode[];
  loop?: boolean;
}) {
  const [api, setApi] = useState<CarouselApi>();
  const [current, setCurrent] = useState(0);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const sync = useCallback((embla: CarouselApi) => {
    if (!embla) {
      return;
    }
    setCurrent(embla.selectedScrollSnap());
    setCanPrev(embla.canScrollPrev());
    setCanNext(embla.canScrollNext());
  }, []);

  useEffect(() => {
    if (!api) {
      return;
    }
    sync(api);
    api.on("select", sync);
    api.on("reInit", sync);
    return () => {
      api.off("select", sync);
      api.off("reInit", sync);
    };
  }, [api, sync]);

  const count = slides.length;
  const moves = count > 1;
  // Until the carousel has measured itself, what can be reached is what the
  // items say: the first is shown, and the next is there if there is one.
  const prevEnabled = api ? canPrev : !!loop && moves;
  const nextEnabled = api ? canNext : moves;

  return (
    <Carousel
      setApi={setApi}
      opts={{ loop: !!loop, align: "start" }}
      tabIndex={moves ? 0 : undefined}
      aria-label="Carousel"
      style={{ outlineOffset: 2 }}
    >
      <CarouselContent>
        {slides.map((slide, i) => (
          <CarouselItem key={i} aria-label={`${i + 1} of ${count}`}>
            {slide}
          </CarouselItem>
        ))}
      </CarouselContent>
      {moves && (
        <>
          <Arrow
            side="left"
            label="Previous"
            disabled={!prevEnabled}
            onClick={() => api?.scrollPrev()}
          />
          <Arrow
            side="right"
            label="Next"
            disabled={!nextEnabled}
            onClick={() => api?.scrollNext()}
          />
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              gap: 6,
              marginTop: 10,
            }}
          >
            {slides.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Show ${i + 1} of ${count}`}
                aria-current={i === current ? "true" : undefined}
                onClick={() => api?.scrollTo(i)}
                style={{
                  width: i === current ? 18 : 8,
                  height: 8,
                  padding: 0,
                  border: 0,
                  borderRadius: 4,
                  cursor: "pointer",
                  background:
                    i === current
                      ? "var(--hkp-accent, #3b5bff)"
                      : "hsl(var(--muted-foreground) / 0.35)",
                  transition: "width 150ms ease, background 150ms ease",
                }}
              />
            ))}
          </div>
        </>
      )}
    </Carousel>
  );
}

function Arrow({
  side,
  label,
  disabled,
  onClick,
}: {
  side: "left" | "right";
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      style={{
        position: "absolute",
        // Over the slide rather than outside it, where a panel has no room;
        // centred on the slide, not on the slide and its dots together.
        top: "calc(50% - 9px)",
        transform: "translateY(-50%)",
        [side]: 8,
        width: 34,
        height: 34,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "50%",
        border: "1px solid hsl(var(--border))",
        background: "hsl(var(--background) / 0.85)",
        color: "hsl(var(--foreground))",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0 : 1,
        pointerEvents: disabled ? "none" : undefined,
        transition: "opacity 150ms ease",
      }}
    >
      <Icon size={18} />
    </button>
  );
}
