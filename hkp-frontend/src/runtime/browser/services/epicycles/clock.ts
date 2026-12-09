/**
 * Where a sequence of epicycle drawings stands, given one ever-growing angle.
 *
 * Each piece (a word) gets one lap — the circles' angle going once around
 * 0 … 2π — and the pieces play in order. The angle is all the state there is,
 * so any number of views that read it from the service draw the same moment.
 */

const TWO_PI = Math.PI * 2;

export type Position = {
  // Laps completed since the start.
  lap: number;
  // The piece being drawn now.
  piece: number;
  // Angle within the current lap, 0 … 2π.
  t: number;
  // True while the current piece is still being written for the first time;
  // false once it is finished and the circles keep tracing it.
  firstLap: boolean;
};

export function positionAt(phase: number, count: number, loop: boolean): Position {
  const safe = Math.max(0, phase);
  const lap = Math.floor(safe / TWO_PI);
  const t = safe - lap * TWO_PI;
  if (count <= 0) {
    return { lap, piece: 0, t, firstLap: true };
  }
  if (loop) {
    return { lap, piece: lap % count, t, firstLap: true };
  }
  const piece = Math.min(lap, count - 1);
  return { lap, piece, t, firstLap: lap < count };
}

/**
 * What finishing lap number `boundary` (1-based) means: which piece was just
 * completed, and whether that completed the whole sequence. Null once a
 * sequence that does not loop has nothing left to report.
 */
export function lapOutcome(
  boundary: number,
  count: number,
  loop: boolean,
): { piece: number; complete: boolean } | null {
  if (count <= 0 || boundary < 1) {
    return null;
  }
  if (loop) {
    return { piece: (boundary - 1) % count, complete: boundary % count === 0 };
  }
  if (boundary > count) {
    return null;
  }
  return { piece: boundary - 1, complete: boundary === count };
}
