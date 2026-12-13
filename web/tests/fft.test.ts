import { describe, expect, it } from 'vitest';
import { Radix2FFT } from '../src/dsp/fft';

function naiveDft(re: Float64Array, im: Float64Array): { re: Float64Array; im: Float64Array } {
  const n = re.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const angle = -2 * Math.PI * k * t / n;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      sr += re[t] * c - im[t] * s;
      si += re[t] * s + im[t] * c;
    }
    outRe[k] = sr;
    outIm[k] = si;
  }
  return { re: outRe, im: outIm };
}

describe('Radix2FFT', () => {
  it('совпадает с прямым DFT на комплексном сигнале', () => {
    const n = 64;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647 - 0.5;
    };
    for (let i = 0; i < n; i++) {
      re[i] = random();
      im[i] = random();
    }
    const fft = new Radix2FFT(n);
    fft.transform(re, im);
    const reference = naiveDft(re, im);
    let maxError = 0;
    for (let i = 0; i < n; i++) {
      maxError = Math.max(maxError, Math.abs(fft.re[i] - reference.re[i]), Math.abs(fft.im[i] - reference.im[i]));
    }
    expect(maxError).toBeLessThan(1e-10);
  });

  it('отклоняет размеры не степени два', () => {
    expect(() => new Radix2FFT(1000)).toThrow();
  });
});
