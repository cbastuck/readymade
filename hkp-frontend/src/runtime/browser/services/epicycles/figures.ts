/**
 * Little animated figures, each frame one closed line — what the Figure
 * service emits for Fourier Series and Epicycles to play as a flipbook.
 * Ported from the Fourier epicycles prototype's tone sequences.
 *
 * A figure is a function of where in its loop a frame falls, `u` in 0 … 1, so
 * it can be cut into any number of frames and the last runs back into the
 * first. Points are in a shared frame about [-1, 1], y pointing down, the same
 * for every frame, so the figure moves and the ground stays put.
 */

import type { Point } from "./fourier";
import type { FigureName } from "../figure-names";

const TWO_PI = Math.PI * 2;

/** One frame of `figure`, `u` of the way through its loop. */
export function figureFrame(figure: FigureName, u: number): Point[] {
  const wrapped = ((u % 1) + 1) % 1;
  switch (figure) {
    case "car":
      return carFrame(wrapped);
    case "oldman":
      return oldManFrame(wrapped);
    default:
      return stickmanFrame(wrapped);
  }
}

// --- Pen moves. Each adds the points after the current one, ending at the
// target; the caller says where the pen is.

type XY = { x: number; y: number };

class Pen {
  readonly pts: Point[];

  constructor(x: number, y: number) {
    this.pts = [[x, y]];
  }

  get last(): XY {
    const [x, y] = this.pts[this.pts.length - 1];
    return { x, y };
  }

  line(x0: number, y0: number, x1: number, y1: number, steps = 8) {
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      this.pts.push([x0 + (x1 - x0) * u, y0 + (y1 - y0) * u]);
    }
  }

  quad(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, steps = 10) {
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const inv = 1 - u;
      this.pts.push([
        inv * inv * x0 + 2 * inv * u * cx + u * u * x1,
        inv * inv * y0 + 2 * inv * u * cy + u * u * y1,
      ]);
    }
  }

  arc(cx: number, cy: number, r: number, a0: number, a1: number, steps = 20) {
    for (let i = 1; i <= steps; i++) {
      const a = a0 + (a1 - a0) * (i / steps);
      this.pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
}

// --- Stickman walking in the park: a two-legged walk with bent knees and
// swinging arms, a cap, a tree swaying on the right and a grass tuft scrolling
// along the ground.

function stickmanFrame(u: number): Point[] {
  const p = u * TWO_PI;
  const groundY = 0.6;

  const bob = -Math.abs(Math.sin(p)) * 0.085;
  const lean = 0.045 + 0.03 * Math.sin(2 * p);

  const hip = { x: -0.14, y: 0.07 + bob };
  const shoulder = { x: hip.x + lean, y: -0.27 + bob };
  const neckTop = { x: shoulder.x + 0.01, y: -0.33 + bob };
  const headR = 0.135;
  const headC = { x: neckTop.x + 0.01, y: neckTop.y - headR };

  function leg(phase: number) {
    const thighAngle = Math.sin(phase) * 0.62;
    const kneeBend = Math.max(0, -Math.cos(phase)) * 0.72 + 0.08;
    const knee = {
      x: hip.x + Math.sin(thighAngle) * 0.27,
      y: hip.y + Math.cos(thighAngle) * 0.27,
    };
    const shinAngle = thighAngle - kneeBend;
    const foot = {
      x: knee.x + Math.sin(shinAngle) * 0.27,
      y: Math.min(groundY, knee.y + Math.cos(shinAngle) * 0.27),
    };
    const toe = { x: foot.x + 0.085, y: foot.y };
    return { knee, foot, toe };
  }

  const leg1 = leg(p);
  const leg2 = leg(p + Math.PI);
  // Whichever foot is lower is the one standing on the ground.
  const planted = leg1.foot.y >= leg2.foot.y ? leg1 : leg2;
  const swinging = planted === leg1 ? leg2 : leg1;

  function arm(phase: number) {
    const upperAngle = Math.sin(phase) * 0.75;
    const elbow = {
      x: shoulder.x + Math.sin(upperAngle) * 0.19,
      y: shoulder.y + Math.cos(upperAngle) * 0.19,
    };
    const forearmAngle = upperAngle + 0.72;
    const hand = {
      x: elbow.x + Math.sin(forearmAngle) * 0.18,
      y: elbow.y + Math.cos(forearmAngle) * 0.18,
    };
    return { elbow, hand };
  }

  const arm1 = arm(p + Math.PI);
  const arm2 = arm(p);

  const treeBaseX = 0.56;
  const treeTopX = treeBaseX + Math.sin(p) * 0.045;
  const trunkTopY = groundY - 0.52;
  const canopyR = 0.2;
  const canopyCY = trunkTopY - canopyR * 0.85;

  const tuftX = 0.82 - ((u * 2) % 1) * 1.64;

  const pen = new Pen(-0.88, groundY);

  // Along the ground to the planted foot, its shoe, and up to the hip.
  pen.line(pen.last.x, groundY, planted.foot.x, groundY, 8);
  pen.line(planted.foot.x, groundY, planted.foot.x, planted.foot.y, 2);
  pen.line(planted.foot.x, planted.foot.y, planted.toe.x, planted.toe.y, 3);
  pen.line(planted.toe.x, planted.toe.y, planted.foot.x, planted.foot.y, 3);
  pen.line(planted.foot.x, planted.foot.y, planted.knee.x, planted.knee.y, 6);
  pen.line(planted.knee.x, planted.knee.y, hip.x, hip.y, 6);

  // Out along the swinging leg and back.
  pen.line(hip.x, hip.y, swinging.knee.x, swinging.knee.y, 6);
  pen.line(swinging.knee.x, swinging.knee.y, swinging.foot.x, swinging.foot.y, 6);
  pen.line(swinging.foot.x, swinging.foot.y, swinging.toe.x, swinging.toe.y, 3);
  pen.line(swinging.toe.x, swinging.toe.y, swinging.foot.x, swinging.foot.y, 3);
  pen.line(swinging.foot.x, swinging.foot.y, swinging.knee.x, swinging.knee.y, 5);
  pen.line(swinging.knee.x, swinging.knee.y, hip.x, hip.y, 5);

  // Torso, then each arm out and back.
  pen.line(hip.x, hip.y, shoulder.x, shoulder.y, 7);
  for (const a of [arm1, arm2]) {
    pen.line(shoulder.x, shoulder.y, a.elbow.x, a.elbow.y, 5);
    pen.line(a.elbow.x, a.elbow.y, a.hand.x, a.hand.y, 5);
    pen.line(a.hand.x, a.hand.y, a.elbow.x, a.elbow.y, 4);
    pen.line(a.elbow.x, a.elbow.y, shoulder.x, shoulder.y, 4);
  }

  // Neck, round head, and the brim of a cap sticking forward.
  pen.line(shoulder.x, shoulder.y, neckTop.x, neckTop.y, 3);
  pen.arc(headC.x, headC.y, headR, Math.PI * 0.5, -Math.PI * 0.15, 14);
  const brimStart = pen.last;
  const brimTip = { x: headC.x + headR + 0.13, y: headC.y - 0.045 };
  pen.line(brimStart.x, brimStart.y, brimTip.x, brimTip.y, 4);
  pen.line(brimTip.x, brimTip.y, brimStart.x, brimStart.y, 4);
  pen.arc(headC.x, headC.y, headR, -Math.PI * 0.15, -Math.PI * 1.5, 14);

  // Back down to the ground along the planted leg.
  pen.line(neckTop.x, neckTop.y, shoulder.x, shoulder.y, 3);
  pen.line(shoulder.x, shoulder.y, hip.x, hip.y, 6);
  pen.line(hip.x, hip.y, planted.knee.x, planted.knee.y, 5);
  pen.line(planted.knee.x, planted.knee.y, planted.foot.x, planted.foot.y, 5);
  pen.line(planted.foot.x, planted.foot.y, planted.foot.x, groundY, 2);

  // The tree: up the trunk, round the canopy, down again.
  pen.line(pen.last.x, groundY, treeBaseX, groundY, 8);
  pen.line(treeBaseX, groundY, treeTopX, trunkTopY, 8);
  pen.arc(treeTopX, canopyCY, canopyR, Math.PI * 0.5, Math.PI * 2.5, 22);
  pen.line(treeTopX, trunkTopY, treeBaseX, groundY, 8);

  // To the end of the path and back along the ground, over the grass tuft.
  pen.line(pen.last.x, groundY, 0.88, groundY, 6);
  if (tuftX > -0.78 && tuftX < 0.78) {
    pen.line(0.88, groundY, tuftX + 0.05, groundY, 8);
    pen.line(tuftX + 0.05, groundY, tuftX + 0.015, groundY - 0.075, 3);
    pen.line(tuftX + 0.015, groundY - 0.075, tuftX, groundY - 0.02, 2);
    pen.line(tuftX, groundY - 0.02, tuftX - 0.03, groundY - 0.08, 3);
    pen.line(tuftX - 0.03, groundY - 0.08, tuftX - 0.06, groundY, 3);
    pen.line(tuftX - 0.06, groundY, -0.88, groundY, 8);
  } else {
    pen.line(0.88, groundY, -0.88, groundY, 16);
  }
  return pen.pts;
}

// --- A bouncy car: spoked wheels turning, the body bouncing and pitching on
// its springs, a pennant waving from the antenna, exhaust puffing and a bump
// in the road going by.

function carFrame(u: number): Point[] {
  const p = u * TWO_PI;
  const roadY = 0.48;

  const bounce = Math.sin(2 * p) * 0.045 + Math.sin(4 * p) * 0.012;
  const tilt = Math.cos(2 * p) * 0.04;
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  const body = (x: number, y: number): XY => ({
    x: x * cosT - y * sinT,
    y: x * sinT + y * cosT + bounce,
  });

  const wheelR = 0.15;
  const wheelY = roadY - wheelR;
  const rearWX = -0.33;
  const frontWX = 0.35;
  // Two turns of the wheels per loop.
  const spin = p * 2;

  // Two puffs per loop.
  const puffU = (u * 2) % 1;
  const puffR = 0.032 + puffU * 0.085;
  const puffX = -0.68 - puffU * 0.19;
  const puffY = 0.25 + bounce - puffU * 0.2;

  const bumpX = 0.82 - ((u * 2) % 1) * 1.64;

  const pen = new Pen(-0.88, roadY);

  function wheel(wx: number) {
    pen.line(pen.last.x, roadY, wx, roadY, 6);
    // The tyre, from and back to where it touches the road.
    pen.arc(wx, wheelY, wheelR, Math.PI * 0.5, Math.PI * 2.5, 22);
    // A spoke across it, so the turning shows.
    const r = wheelR * 0.88;
    const s1x = wx + Math.cos(spin) * r;
    const s1y = wheelY + Math.sin(spin) * r;
    const s2x = wx - Math.cos(spin) * r;
    const s2y = wheelY - Math.sin(spin) * r;
    pen.line(wx, roadY, wx, wheelY, 3);
    pen.line(wx, wheelY, s1x, s1y, 4);
    pen.line(s1x, s1y, s2x, s2y, 6);
    pen.line(s2x, s2y, wx, wheelY, 4);
    pen.line(wx, wheelY, wx, roadY, 3);
  }

  wheel(rearWX);

  const rearLow = body(-0.52, 0.27);
  const rearTip = body(-0.66, 0.24);
  const tailpipe = body(-0.65, 0.25);
  const rearMid = body(-0.63, 0.06);
  const roofRear = body(-0.44, -0.22);
  const roofMid = body(-0.14, -0.27);
  const roofFront = body(0.14, -0.24);
  const hoodStart = body(0.34, -0.02);
  const hoodFront = body(0.66, 0.04);
  const headlight = body(0.71, 0.14);
  const frontTip = body(0.69, 0.26);
  const frontLow = body(0.52, 0.27);

  pen.line(rearWX, roadY, rearLow.x, rearLow.y, 4);
  pen.line(rearLow.x, rearLow.y, rearTip.x, rearTip.y, 4);

  // An exhaust puff behind the tailpipe.
  pen.line(tailpipe.x, tailpipe.y, puffX + puffR, puffY, 4);
  pen.arc(puffX, puffY, puffR, 0, TWO_PI, 14);
  pen.line(puffX + puffR, puffY, tailpipe.x, tailpipe.y, 4);

  // The back and the roof.
  pen.line(rearTip.x, rearTip.y, rearMid.x, rearMid.y, 5);
  pen.line(rearMid.x, rearMid.y, roofRear.x, roofRear.y, 7);
  pen.line(roofRear.x, roofRear.y, roofMid.x, roofMid.y, 6);

  // An antenna with a pennant waving in the wind.
  const antTip = body(-0.22 - Math.sin(2 * p) * 0.06, -0.49);
  const flagTail = body(-0.39 - Math.cos(2 * p) * 0.05, -0.43 + Math.sin(2 * p) * 0.04);
  const antMid = body(-0.19, -0.39);
  pen.line(roofMid.x, roofMid.y, antTip.x, antTip.y, 5);
  pen.line(antTip.x, antTip.y, flagTail.x, flagTail.y, 5);
  pen.line(flagTail.x, flagTail.y, antMid.x, antMid.y, 5);
  pen.line(antMid.x, antMid.y, roofMid.x, roofMid.y, 4);

  // Windscreen, bonnet, headlight, front bumper.
  pen.line(roofMid.x, roofMid.y, roofFront.x, roofFront.y, 6);
  pen.line(roofFront.x, roofFront.y, hoodStart.x, hoodStart.y, 7);
  pen.line(hoodStart.x, hoodStart.y, hoodFront.x, hoodFront.y, 7);
  pen.line(hoodFront.x, hoodFront.y, headlight.x, headlight.y, 3);
  pen.line(headlight.x, headlight.y, frontTip.x, frontTip.y, 4);
  pen.line(frontTip.x, frontTip.y, frontLow.x, frontLow.y, 4);

  pen.line(frontLow.x, frontLow.y, frontWX, roadY, 4);
  wheel(frontWX);

  // To the end of the road and back along it, over the bump.
  pen.line(frontWX, roadY, 0.88, roadY, 8);
  if (bumpX > -0.78 && bumpX < 0.78) {
    pen.line(0.88, roadY, bumpX + 0.05, roadY, 8);
    pen.line(bumpX + 0.05, roadY, bumpX, roadY - 0.045, 3);
    pen.line(bumpX, roadY - 0.045, bumpX - 0.05, roadY, 3);
    pen.line(bumpX - 0.05, roadY, -0.88, roadY, 8);
  } else {
    pen.line(0.88, roadY, -0.88, roadY, 14);
  }
  return pen.pts;
}

// --- A talking old man in profile: balding dome with two wisps of hair,
// a bushy eyebrow, round spectacles with an eye that blinks, a big nose, a
// walrus moustache, and a mouth and beard that move with what he says.

// How far the mouth opens on each of sixteen beats of his sentence.
const SYLLABLES = [
  0.12, 0.72, 0.95, 0.42, 0.86, 0.18, 0.64, 0.92, 0.08, 0.68, 0.96, 1.0, 0.55, 0.84, 0.3,
  0.08,
];

function oldManFrame(u: number): Point[] {
  const p = u * TWO_PI;
  const beat = Math.floor(u * SYLLABLES.length) % SYLLABLES.length;
  const mouthOpen = SYLLABLES[beat];
  const blink = beat === 12 || beat === 13;

  const nod = Math.sin(p * 2) * 0.038 - mouthOpen * 0.025;
  const browLift = mouthOpen * 0.055;
  const stacheLift = mouthOpen * 0.032;
  const jawDrop = mouthOpen * 0.25;
  const tuftBounce = Math.sin(p * 2 + 0.5) * 0.025;

  const pen = new Pen(-0.34, 0.72);

  // Back of the neck, and curly hair along the back of the head.
  pen.quad(-0.34, 0.72, -0.31, 0.56, -0.32, 0.42, 7);
  pen.quad(-0.32, 0.42, -0.49, 0.36, -0.5, 0.22, 7);
  pen.quad(-0.5, 0.22, -0.6, 0.15, -0.5, 0.06, 6);
  pen.quad(-0.5, 0.06, -0.62, -0.04, -0.51, -0.14, 6);
  pen.quad(-0.51, -0.14, -0.59, -0.26, -0.47, -0.36, 6);

  // The dome, with two wisps of hair bouncing on top.
  pen.quad(-0.47, -0.36, -0.38, -0.57, -0.18, -0.64, 9);
  pen.quad(-0.18, -0.64, -0.16, -0.78 - tuftBounce, -0.09, -0.76 - tuftBounce, 5);
  pen.quad(-0.09, -0.76 - tuftBounce, -0.12, -0.69, -0.07, -0.65, 4);
  pen.quad(-0.07, -0.65, -0.02, -0.77 + tuftBounce, 0.05, -0.74 + tuftBounce, 5);
  pen.quad(0.05, -0.74 + tuftBounce, 0.02, -0.67, 0.06, -0.63, 4);
  pen.quad(0.06, -0.63, 0.28, -0.6, 0.34, -0.38, 10);

  // The eyebrow, going up as he talks.
  pen.quad(0.34, -0.38, 0.48, -0.44 - browLift, 0.48, -0.34 - browLift, 7);
  pen.quad(0.48, -0.34 - browLift, 0.42, -0.29 - browLift * 0.5, 0.34, -0.29, 6);

  // Spectacles, and the eye behind them.
  pen.line(0.34, -0.29, 0.34, -0.22, 3);
  const glassCX = 0.19;
  const glassCY = -0.19;
  const glassR = 0.11;
  const glassRightX = glassCX + glassR;
  pen.line(0.34, -0.22, glassRightX, glassCY, 3);
  pen.arc(glassCX, glassCY, glassR, 0, TWO_PI, 20);
  if (blink) {
    pen.line(glassRightX, glassCY, glassCX + 0.05, glassCY, 3);
    pen.line(glassCX + 0.05, glassCY, glassCX - 0.05, glassCY, 4);
    pen.line(glassCX - 0.05, glassCY, glassRightX, glassCY, 4);
  } else {
    const pupilCX = glassCX + 0.025;
    const pupilCY = glassCY - 0.005;
    const pupilR = 0.032;
    pen.line(glassRightX, glassCY, pupilCX + pupilR, pupilCY, 3);
    pen.arc(pupilCX, pupilCY, pupilR, 0, TWO_PI, 10);
    pen.line(pupilCX + pupilR, pupilCY, glassRightX, glassCY, 3);
  }
  pen.line(glassRightX, glassCY, 0.34, -0.22, 3);

  // The nose.
  pen.quad(0.34, -0.22, 0.47, -0.16, 0.59, -0.05, 8);
  pen.quad(0.59, -0.05, 0.63, 0.06, 0.47, 0.09, 8);
  pen.line(0.47, 0.09, 0.37, 0.09, 4);

  // The moustache, puffing with each syllable.
  pen.quad(0.37, 0.09, 0.54, 0.08 - stacheLift, 0.59, 0.19 - stacheLift, 8);
  pen.quad(0.59, 0.19 - stacheLift, 0.51, 0.25 - stacheLift, 0.42, 0.19 - stacheLift * 0.7, 6);
  pen.quad(
    0.42,
    0.19 - stacheLift * 0.7,
    0.38,
    0.21 - stacheLift * 0.5,
    0.34,
    0.18 - stacheLift * 0.5,
    4,
  );

  // The mouth, and the jaw and beard dropping with it.
  const cornerX = 0.15;
  const cornerY = 0.24 + mouthOpen * 0.035;
  const lipX = 0.39 - mouthOpen * 0.045;
  const lipY = 0.23 + jawDrop;
  pen.quad(0.34, 0.18 - stacheLift * 0.5, 0.24, 0.2, cornerX, cornerY, 7);
  pen.quad(cornerX, cornerY, 0.24, 0.24 + jawDrop * 0.72, lipX, lipY, 8);

  const chinX = lipX + 0.03;
  const chinY = lipY + 0.08;
  pen.quad(lipX, lipY, lipX + 0.06, lipY + 0.04, chinX, chinY, 6);
  pen.quad(chinX, chinY, chinX + 0.07, chinY + 0.1, 0.35 - mouthOpen * 0.03, 0.56 + jawDrop * 0.62, 8);
  pen.quad(
    0.35 - mouthOpen * 0.03,
    0.56 + jawDrop * 0.62,
    0.25,
    0.67 + jawDrop * 0.56,
    0.15,
    0.57 + jawDrop * 0.46,
    7,
  );
  pen.quad(0.15, 0.57 + jawDrop * 0.46, 0.05, 0.61 + jawDrop * 0.38, -0.02, 0.52 + jawDrop * 0.24, 7);
  pen.line(-0.02, 0.52 + jawDrop * 0.24, -0.02, 0.72, 6);

  // The collar, back to the neck.
  pen.quad(-0.02, 0.72, -0.18, 0.76, -0.34, 0.72, 9);

  // A nod about the neck.
  const cosN = Math.cos(nod);
  const sinN = Math.sin(nod);
  const pivX = -0.15;
  const pivY = 0.45;
  return pen.pts.map(([x, y]) => {
    const dx = x - pivX;
    const dy = y - pivY;
    return [pivX + dx * cosN - dy * sinN, pivY + dx * sinN + dy * cosN];
  });
}
