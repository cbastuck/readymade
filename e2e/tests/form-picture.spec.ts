import { test, expect } from "../support/test";

/**
 * A picture picked in a facade form, prepared the way it is sent.
 *
 * jsdom has no canvas, so the unit tests can only check the arithmetic. What
 * only a browser can say is that a picture really is decoded, drawn again no
 * larger than 1600 px, and comes out as a JPEG — and that a file which is not
 * a picture is refused rather than sent.
 */

test.skip(({ profile }) => profile !== "web", "the same code runs in every host");

type Prepared = {
  width: number;
  height: number;
  mediaType: string;
  jpeg: boolean;
  bytes: number;
};

test("a large photo is sent as a JPEG no longer than 1600 px", async ({ page }) => {
  await page.goto("/");
  const prepared = await page.evaluate(async (): Promise<Prepared> => {
    const canvas = document.createElement("canvas");
    canvas.width = 4000;
    canvas.height = 3000;
    const context = canvas.getContext("2d")!;
    const gradient = context.createLinearGradient(0, 0, 4000, 3000);
    gradient.addColorStop(0, "#3b5bff");
    gradient.addColorStop(1, "#e0355f");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 4000, 3000);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/png"),
    );
    const file = new File([blob], "photo.png", { type: "image/png" });
    const path = "/src/facade/panels/renderers/form/scalePicture.ts";
    const { scalePicture } = await import(/* @vite-ignore */ path);
    const picture = await scalePicture(file);
    return {
      width: picture.width,
      height: picture.height,
      mediaType: picture.mediaType,
      jpeg: picture.base64.startsWith("/9j/"),
      bytes: Math.round((picture.base64.length * 3) / 4),
    };
  });

  expect(prepared).toMatchObject({
    width: 1600,
    height: 1200,
    mediaType: "image/jpeg",
    jpeg: true,
  });
  // Small enough to travel in one request to a runtime (16 MB), by far.
  expect(prepared.bytes).toBeLessThan(1024 * 1024);
});

test("a file that is not a picture is refused with a reason", async ({ page }) => {
  await page.goto("/");
  const refused = await page.evaluate(async () => {
    const path = "/src/facade/panels/renderers/form/scalePicture.ts";
    const { scalePicture } = await import(/* @vite-ignore */ path);
    const reasons: string[] = [];
    for (const file of [
      new File(["<svg onload='x()'/>"], "drawing.svg", { type: "image/svg+xml" }),
      new File(["not a picture"], "fake.jpg", { type: "image/jpeg" }),
    ]) {
      try {
        await scalePicture(file);
        reasons.push("sent");
      } catch (err) {
        reasons.push((err as Error).message);
      }
    }
    return reasons;
  });
  expect(refused).toEqual([
    "Pick a JPEG, PNG or WebP picture.",
    "This file is not a picture this page can read.",
  ]);
});
