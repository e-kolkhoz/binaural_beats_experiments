export interface SosSection {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

interface Complex {
  re: number;
  im: number;
}

const cx = (re: number, im = 0): Complex => ({ re, im });
const add = (x: Complex, y: Complex): Complex => cx(x.re + y.re, x.im + y.im);
const sub = (x: Complex, y: Complex): Complex => cx(x.re - y.re, x.im - y.im);
const mul = (x: Complex, y: Complex): Complex => cx(x.re * y.re - x.im * y.im, x.re * y.im + x.im * y.re);

function div(x: Complex, y: Complex): Complex {
  const d = y.re * y.re + y.im * y.im;
  return cx((x.re * y.re + x.im * y.im) / d, (x.im * y.re - x.re * y.im) / d);
}

function csqrt(x: Complex): Complex {
  const r = Math.hypot(x.re, x.im);
  const re = Math.sqrt(Math.max(0, (r + x.re) / 2));
  const im = Math.sqrt(Math.max(0, (r - x.re) / 2)) * (x.im < 0 ? -1 : 1);
  return cx(re, im);
}

function product(values: Complex[]): Complex {
  let out = cx(1);
  for (const value of values) out = mul(out, value);
  return out;
}

function butterPrototype(order: number): Complex[] {
  const poles: Complex[] = [];
  for (let m = -order + 1; m < order; m += 2) {
    const angle = Math.PI * m / (2 * order);
    poles.push(cx(-Math.cos(angle), -Math.sin(angle)));
  }
  return poles;
}

function pairPoles(poles: Complex[]): Array<[Complex, Complex]> {
  const used = new Array<boolean>(poles.length).fill(false);
  const pairs: Array<[Complex, Complex]> = [];
  const realIndexes: number[] = [];

  for (let i = 0; i < poles.length; i++) {
    if (used[i]) continue;
    if (Math.abs(poles[i].im) <= 1e-12) {
      realIndexes.push(i);
      used[i] = true;
      continue;
    }
    let best = -1;
    let bestDistance = Infinity;
    for (let j = i + 1; j < poles.length; j++) {
      if (used[j]) continue;
      const distance = Math.hypot(poles[j].re - poles[i].re, poles[j].im + poles[i].im);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = j;
      }
    }
    if (best < 0 || bestDistance > 1e-8) {
      realIndexes.push(i);
      used[i] = true;
    } else {
      pairs.push([poles[i], poles[best]]);
      used[i] = true;
      used[best] = true;
    }
  }

  realIndexes.sort((a, b) => Math.abs(poles[a].re) - Math.abs(poles[b].re));
  for (let i = 0; i + 1 < realIndexes.length; i += 2) {
    pairs.push([poles[realIndexes[i]], poles[realIndexes[i + 1]]]);
  }
  if (realIndexes.length % 2 !== 0) throw new Error('Не удалось сгруппировать вещественные полюса фильтра');

  pairs.sort((x, y) => Math.max(Math.hypot(x[0].re, x[0].im), Math.hypot(x[1].re, x[1].im)) -
    Math.max(Math.hypot(y[0].re, y[0].im), Math.hypot(y[1].re, y[1].im)));
  return pairs;
}

/** Digital Butterworth bandpass as a numerically stable SOS cascade, matching scipy.signal.butter(..., output='sos'). */
export function butterBandpassSos(order: number, lowcut: number, highcut: number, sampleRate: number): SosSection[] {
  if (!Number.isInteger(order) || order < 1) throw new Error('Порядок фильтра должен быть положительным целым');
  const nyquist = sampleRate / 2;
  if (!(lowcut > 0) || !(highcut > lowcut) || !(highcut < nyquist)) {
    throw new Error(`Нужно 0 < lowcut < highcut < Nyquist (${nyquist.toFixed(1)} Гц)`);
  }

  const warpedLow = 4 * Math.tan(Math.PI * lowcut / sampleRate);
  const warpedHigh = 4 * Math.tan(Math.PI * highcut / sampleRate);
  const bandwidth = warpedHigh - warpedLow;
  const omega0 = Math.sqrt(warpedLow * warpedHigh);

  const bandpassPoles: Complex[] = [];
  for (const prototype of butterPrototype(order)) {
    const scaled = cx(prototype.re * bandwidth / 2, prototype.im * bandwidth / 2);
    const root = csqrt(sub(mul(scaled, scaled), cx(omega0 * omega0)));
    bandpassPoles.push(add(scaled, root), sub(scaled, root));
  }

  const fs2 = 4;
  const digitalPoles = bandpassPoles.map((pole) => div(add(cx(fs2), pole), sub(cx(fs2), pole)));
  const denominatorProduct = product(bandpassPoles.map((pole) => sub(cx(fs2), pole)));
  const digitalGain = Math.pow(bandwidth, order) * Math.pow(fs2, order) / denominatorProduct.re;
  const sectionGain = Math.pow(digitalGain, 1 / order);

  return pairPoles(digitalPoles).map(([pa, pb]) => {
    const sum = add(pa, pb);
    const prod = mul(pa, pb);
    return {
      b0: sectionGain,
      b1: 0,
      b2: -sectionGain,
      a1: -sum.re,
      a2: prod.re,
    };
  });
}

/** Stateful cascade for stream processing, direct form II transposed in Float64. */
export class SosFilter {
  private readonly z0: Float64Array;
  private readonly z1: Float64Array;

  constructor(private readonly sections: SosSection[]) {
    this.z0 = new Float64Array(sections.length);
    this.z1 = new Float64Array(sections.length);
  }

  processInPlace(data: Float32Array | Float64Array, length = data.length): void {
    for (let n = 0; n < length; n++) {
      let x = data[n];
      for (let sectionIndex = 0; sectionIndex < this.sections.length; sectionIndex++) {
        const section = this.sections[sectionIndex];
        const y = section.b0 * x + this.z0[sectionIndex];
        this.z0[sectionIndex] = section.b1 * x + this.z1[sectionIndex] - section.a1 * y;
        this.z1[sectionIndex] = section.b2 * x - section.a2 * y;
        x = y;
      }
      data[n] = x;
    }
  }

  reset(): void {
    this.z0.fill(0);
    this.z1.fill(0);
  }
}

/** scipy.signal.sosfilt with zero initial conditions. */
export function sosfiltInPlace(data: Float32Array | Float64Array, sections: SosSection[]): void {
  new SosFilter(sections).processInPlace(data);
}
