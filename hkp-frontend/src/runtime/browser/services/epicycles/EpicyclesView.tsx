import { CSSProperties, useEffect, useRef } from "react";
import type { EpicyclesFrame } from "../Epicycles";
import { EpicycleRenderer } from "./epicycleDraw";

type FrameSource = { frame?: () => EpicyclesFrame };

type Props = {
  // The Epicycles service. Anything without a `frame()` draws the empty field.
  service: unknown;
  width?: number | string;
  height?: number | string;
  style?: CSSProperties;
};

/**
 * An Epicycles service on a canvas. The animation loop lives here, not in the
 * service: it runs only while something is on screen, and asks the service
 * for the current frame each time, so every view of one service agrees.
 */
export default function EpicyclesView({ service, width = "100%", height = 360, style }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const serviceRef = useRef<FrameSource | null>(null);
  serviceRef.current = service as FrameSource | null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const renderer = new EpicycleRenderer();
    let size = { w: 0, h: 0, dpr: 1 };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      size = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    let raf = 0;
    const tick = () => {
      if (size.w > 0 && size.h > 0) {
        const source = serviceRef.current;
        const frame = typeof source?.frame === "function" ? source.frame() : null;
        ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
        renderer.draw(ctx, size.w, size.h, frame);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  return (
    <div
      style={{
        width,
        height,
        borderRadius: 10,
        overflow: "hidden",
        background: "#07090f",
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        aria-label="Epicycles drawing"
        style={{ width: "100%", height: "100%", display: "block" }}
      />
    </div>
  );
}
