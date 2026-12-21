import type { PickedPicture } from "../../../form";

/**
 * A picture from the device, made fit to send with a form.
 *
 * A phone's photo is several megabytes and far larger than any page shows it,
 * so it is drawn again before it leaves: no longer than `MAX_EDGE` on its long
 * side, as a JPEG. Drawing it again is also what drops what the camera wrote
 * into the file beside the picture — where it was taken, on what — which a
 * school's site has no business publishing. The browser applies the photo's
 * own rotation while decoding it, so what is sent is upright.
 */

export const MAX_EDGE = 1600;
const QUALITY = 0.85;

/** The pictures a person may pick. No SVG: a drawing that can carry script. */
export const ACCEPTED_PICTURES = "image/jpeg,image/png,image/webp";

export class PictureError extends Error {}

/** The size a picture is drawn at: its own, or shrunk to fit `maxEdge`. */
export function fittedSize(
  width: number,
  height: number,
  maxEdge = MAX_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function decode(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new PictureError("This file is not a picture this page can read."));
    };
    image.src = url;
  });
}

export async function scalePicture(file: File): Promise<PickedPicture> {
  if (!ACCEPTED_PICTURES.split(",").includes(file.type)) {
    throw new PictureError("Pick a JPEG, PNG or WebP picture.");
  }
  const image = await decode(file);
  const { width, height } = fittedSize(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new PictureError("This browser cannot prepare the picture.");
  }
  // JPEG has no transparency: what was see-through becomes white, not black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const dataUrl = canvas.toDataURL("image/jpeg", QUALITY);
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:image/jpeg") || comma < 0) {
    throw new PictureError("This browser cannot prepare the picture.");
  }
  return {
    base64: dataUrl.slice(comma + 1),
    mediaType: "image/jpeg",
    width,
    height,
  };
}

/** A picked picture as an address an image can be drawn from. */
export function inlineAddress(picture: PickedPicture): string {
  return `data:${picture.mediaType};base64,${picture.base64}`;
}
