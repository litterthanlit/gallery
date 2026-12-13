/**
 * A CSS 3D transform as data, so the DOM and WebGL place things identically.
 * Coordinates are CSS pixels: +X right, +Y down, +Z toward the viewer.
 */
export type TransformStep =
  | { op: "translate"; x: number; y: number; z: number }
  | { op: "rotateX"; angle: number }
  | { op: "rotateY"; angle: number }
  | { op: "scale"; s: number };

export function toCss(steps: TransformStep[]): string {
  return steps
    .map((step) => {
      switch (step.op) {
        case "translate":
          return `translate3d(${step.x.toFixed(2)}px, ${step.y.toFixed(2)}px, ${step.z.toFixed(2)}px)`;
        case "rotateX":
          return `rotateX(${step.angle.toFixed(5)}rad)`;
        case "rotateY":
          return `rotateY(${step.angle.toFixed(5)}rad)`;
        case "scale":
          return `scale3d(${step.s.toFixed(4)}, ${step.s.toFixed(4)}, ${step.s.toFixed(4)})`;
      }
    })
    .join(" ");
}

/** Compose CSS transforms into a reusable column-major WebGL matrix.
 * Post-multiplying by each step affects at most three columns. */
export function writeMatrix(out: Float32Array, steps: TransformStep[]) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  for (const step of steps) {
    switch (step.op) {
      case "translate":
        for (let i = 0; i < 3; i++) {
          out[12 + i] += out[i] * step.x + out[4 + i] * step.y + out[8 + i] * step.z;
        }
        break;
      case "scale":
        for (let i = 0; i < 12; i++) out[i] *= step.s;
        break;
      case "rotateX":
      case "rotateY": {
        const col = step.op === "rotateX" ? 4 : 0;
        const cos = Math.cos(step.angle);
        const sin = Math.sin(step.op === "rotateX" ? step.angle : -step.angle);
        for (let i = 0; i < 3; i++) {
          const a = out[col + i];
          const b = out[8 + i];
          out[col + i] = a * cos + b * sin;
          out[8 + i] = b * cos - a * sin;
        }
      }
    }
  }
}

/** World to view space. The output must be distinct from both inputs. */
export function compose(out: Float32Array, camera: Float32Array, local: Float32Array) {
  for (let col = 0; col < 16; col += 4) {
    for (let row = 0; row < 4; row++) {
      out[col + row] =
        camera[row] * local[col] +
        camera[4 + row] * local[col + 1] +
        camera[8 + row] * local[col + 2] +
        camera[12 + row] * local[col + 3];
    }
  }
}
