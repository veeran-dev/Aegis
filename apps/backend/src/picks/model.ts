/** Least squares with a ridge penalty, by solving the normal equations. */
export class Ridge {
  private readonly xx: Float64Array;
  private readonly xy: Float64Array;
  rows = 0;

  constructor(private readonly size: number) {
    this.xx = new Float64Array(size * size);
    this.xy = new Float64Array(size);
  }

  add(x: Float64Array, y: number): void {
    for (let i = 0; i < this.size; i += 1) {
      this.xy[i] += x[i] * y;
      for (let j = 0; j <= i; j += 1) {
        this.xx[i * this.size + j] += x[i] * x[j];
      }
    }
    this.rows += 1;
  }

  /** `strength` is per row, so it does not depend on the amount of data. */
  solve(strength: number): number[] {
    const n = this.size;
    // Cholesky: the penalty keeps the matrix positive definite.
    const l = new Float64Array(n * n);
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j <= i; j += 1) {
        let sum = this.xx[i * n + j] + (i === j ? strength * this.rows : 0);
        for (let k = 0; k < j; k += 1) sum -= l[i * n + k] * l[j * n + k];
        l[i * n + j] = i === j ? Math.sqrt(sum) : sum / l[j * n + j];
      }
    }
    const w = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i += 1) {
      let sum = this.xy[i];
      for (let k = 0; k < i; k += 1) sum -= l[i * n + k] * w[k];
      w[i] = sum / l[i * n + i];
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      let sum = w[i];
      for (let k = i + 1; k < n; k += 1) sum -= l[k * n + i] * w[k];
      w[i] = sum / l[i * n + i];
    }
    return w;
  }
}

export function dot(w: readonly number[], x: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < w.length; i += 1) sum += w[i] * x[i];
  return sum;
}
