import { describe, expect, it } from 'vitest';
import fixture from './fixtures/scipy_reference.json';
import { butterBandpassSos, sosfiltInPlace } from '../src/dsp/butterworth';
import { Radix2FFT } from '../src/dsp/fft';
import { computePairedSpectrogram, tukeyPeriodic } from '../src/dsp/spectrogram';

function maxAbs(values: number[] | Float64Array): number {
  let out = 0;
  for (const value of values) out = Math.max(out, Math.abs(value));
  return out;
}

function expectArrayClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, label: string) {
  expect(actual.length, `${label}: длина`).toBe(expected.length);
  let worst = 0;
  let worstIndex = -1;
  for (let i = 0; i < actual.length; i++) {
    const error = Math.abs(actual[i] - expected[i]);
    if (error > worst) {
      worst = error;
      worstIndex = i;
    }
  }
  expect(worst, `${label}: max abs error at ${worstIndex}`).toBeLessThanOrEqual(tolerance);
}

describe('Butterworth SOS filter', () => {
  for (const key of ['butterSos44k', 'butterSos48k', 'butterSos4k'] as const) {
    it(`${key}: sosfilt совпадает со scipy.signal.sosfilt`, () => {
      const ref = fixture[key];
      const sections = butterBandpassSos(ref.order, ref.lowcut, ref.highcut, ref.sampleRate);
      const input = Float64Array.from(ref.filterInput);
      sosfiltInPlace(input, sections);
      const tolerance = 1e-11 * Math.max(1, maxAbs(ref.filterOutput));
      expectArrayClose(input, ref.filterOutput, tolerance, key);
    });
  }
});

describe('Tukey window', () => {
  it('совпадает со scipy get_window((tukey, 0.25), N)', () => {
    const ref = fixture.tukey;
    const window = tukeyPeriodic(ref.size, ref.alpha);
    expectArrayClose(Array.from(window.slice(0, 16)), ref.first16, 1e-14, 'first16');
    expectArrayClose(Array.from(window.slice(-16)), ref.last16, 1e-14, 'last16');
    let sumSquares = 0;
    for (const value of window) sumSquares += value * value;
    expect(Math.abs(sumSquares - ref.sumSquares)).toBeLessThan(1e-10);
  });
});

describe('paired spectrogram', () => {
  it('совпадает со scipy.signal.spectrogram для BB и AM', () => {
    const ref = fixture.spectrogram;
    const result = computePairedSpectrogram(Float32Array.from(ref.left), Float32Array.from(ref.right), {
      sampleRate: ref.sampleRate,
      nperseg: ref.nperseg,
      minFreq: ref.minFreq,
      maxFreq: ref.maxFreq,
    });

    expectArrayClose(result.frequencies, ref.frequencies, 1e-12, 'frequencies');
    expectArrayClose(result.times, ref.times, 1e-12, 'times');

    const rows = ref.bbPower.length;
    const cols = ref.times.length;
    const flatBb = ref.bbPower.flat();
    const flatAm = ref.amPower.flat();
    expect(result.bbPower.length).toBe(rows * cols);
    expect(result.amPower.length).toBe(rows * cols);

    const bbTolerance = 1e-6 * Math.max(1, maxAbs(flatBb));
    const amTolerance = 1e-6 * Math.max(1, maxAbs(flatAm));
    expectArrayClose(result.bbPower, flatBb, bbTolerance, 'bb spectrogram');
    expectArrayClose(result.amPower, flatAm, amTolerance, 'am spectrogram');
    expectArrayClose(result.bbSum, ref.bbSum, 1e-9 * Math.max(1, maxAbs(ref.bbSum)), 'bb sum');
    expectArrayClose(result.amSum, ref.amSum, 1e-9 * Math.max(1, maxAbs(ref.amSum)), 'am sum');
  });
});

describe('Radix2FFT inverse', () => {
  it('восстанавливает комплексный сигнал с погрешностью < 1e-10', () => {
    const n = 256;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    let seed = 19;
    for (let i = 0; i < n; i++) {
      seed = (seed * 48271) % 2147483647;
      re[i] = seed / 2147483647 - 0.5;
      seed = (seed * 48271) % 2147483647;
      im[i] = seed / 2147483647 - 0.5;
    }
    const originalRe = Float64Array.from(re);
    const originalIm = Float64Array.from(im);
    const fft = new Radix2FFT(n);
    fft.transform(re, im);
    const spectrumRe = Float64Array.from(fft.re);
    const spectrumIm = Float64Array.from(fft.im);
    fft.inverse(spectrumRe, spectrumIm);
    let worst = 0;
    for (let i = 0; i < n; i++) {
      worst = Math.max(worst, Math.abs(fft.re[i] - originalRe[i]), Math.abs(fft.im[i] - originalIm[i]));
    }
    expect(worst).toBeLessThan(1e-10);
  });
});
