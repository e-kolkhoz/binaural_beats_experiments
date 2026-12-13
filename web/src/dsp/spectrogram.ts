import { Radix2FFT } from './fft';

export interface PairedSpectrogramOptions {
  sampleRate: number;
  nperseg: number;
  minFreq: number;
  maxFreq: number;
  onProgress?: (fraction: number) => void;
}

export interface PairedSpectrogramResult {
  frequencies: Float64Array;
  times: Float64Array;
  bbPower: Float32Array;
  amPower: Float32Array;
  bbSum: Float64Array;
  amSum: Float64Array;
  nperseg: number;
  noverlap: number;
  segmentCount: number;
  duration: number;
}

/** Periodic Tukey window used by scipy.signal.get_window(('tukey', 0.25), N). */
export function tukeyPeriodic(size: number, alpha = 0.25): Float64Array {
  if (size < 1) throw new Error('Размер окна должен быть положительным');
  if (size === 1) return Float64Array.from([1]);
  if (alpha <= 0) return new Float64Array(size).fill(1);

  const extended = size + 1;
  const width = Math.floor(alpha * (extended - 1) / 2);
  const out = new Float64Array(size);
  for (let n = 0; n < size; n++) {
    if (n <= width) {
      out[n] = 0.5 * (1 + Math.cos(Math.PI * (-1 + 2 * n / alpha / (extended - 1))));
    } else if (n < extended - width - 1) {
      out[n] = 1;
    } else {
      out[n] = 0.5 * (1 + Math.cos(Math.PI * (-2 / alpha + 1 + 2 * n / alpha / (extended - 1))));
    }
  }
  return out;
}

export function notebookFftSize(sampleRate: number): number {
  return Math.pow(2, Math.floor(Math.log2(sampleRate)) + 4);
}

export function largestPowerOfTwoAtMost(value: number): number {
  if (value < 2) return 1;
  return Math.pow(2, Math.floor(Math.log2(value)));
}

/**
 * Computes spectrograms of bb=left*right and am=(left²+right²)/2.
 * The two real signals are packed into one complex FFT as bb+i·am and separated by conjugate symmetry.
 */
export function computePairedSpectrogram(
  left: Float32Array,
  right: Float32Array,
  options: PairedSpectrogramOptions,
): PairedSpectrogramResult {
  if (left.length !== right.length) throw new Error('Длины левого и правого каналов не совпадают');
  const { sampleRate, nperseg, minFreq, maxFreq } = options;
  if (!(sampleRate > 0)) throw new Error('Частота дискретизации должна быть положительной');
  if (!(minFreq >= 0) || !(maxFreq > minFreq)) throw new Error('Нужно 0 <= minFreq < maxFreq');
  if (nperseg < 2 || left.length < nperseg) throw new Error('Аудио короче выбранного окна FFT');

  const noverlap = Math.floor(nperseg / 8);
  const step = nperseg - noverlap;
  const segmentCount = 1 + Math.floor((left.length - nperseg) / step);
  if (segmentCount < 1) throw new Error('Не удалось выделить ни одного FFT-окна');

  const half = nperseg / 2;
  let minBin = 0;
  while (minBin <= half && minBin * sampleRate / nperseg < minFreq) minBin++;
  let firstAboveMax = minBin;
  while (firstAboveMax <= half && firstAboveMax * sampleRate / nperseg <= maxFreq) firstAboveMax++;
  const maxBin = Math.min(firstAboveMax, half);
  const rowCount = maxBin - minBin + 1;
  if (rowCount < 1) throw new Error('В выбранном частотном диапазоне нет FFT-бинов');

  const frequencies = new Float64Array(rowCount);
  for (let row = 0; row < rowCount; row++) frequencies[row] = (minBin + row) * sampleRate / nperseg;

  const times = new Float64Array(segmentCount);
  for (let segment = 0; segment < segmentCount; segment++) {
    times[segment] = (nperseg / 2 + segment * step) / sampleRate;
  }

  const window = tukeyPeriodic(nperseg, 0.25);
  let windowPower = 0;
  for (let i = 0; i < nperseg; i++) windowPower += window[i] * window[i];
  const scale = 1 / (sampleRate * windowPower);

  const fft = new Radix2FFT(nperseg);
  const inputRe = new Float64Array(nperseg);
  const inputIm = new Float64Array(nperseg);
  const bbPower = new Float32Array(rowCount * segmentCount);
  const amPower = new Float32Array(rowCount * segmentCount);
  const bbSum = new Float64Array(rowCount);
  const amSum = new Float64Array(rowCount);

  for (let segment = 0; segment < segmentCount; segment++) {
    const start = segment * step;
    let meanBb = 0;
    let meanAm = 0;
    for (let i = 0; i < nperseg; i++) {
      const l = left[start + i];
      const r = right[start + i];
      const bb = l * r;
      const am = 0.5 * (l * l + r * r);
      inputRe[i] = bb;
      inputIm[i] = am;
      meanBb += bb;
      meanAm += am;
    }
    meanBb /= nperseg;
    meanAm /= nperseg;
    for (let i = 0; i < nperseg; i++) {
      inputRe[i] = (inputRe[i] - meanBb) * window[i];
      inputIm[i] = (inputIm[i] - meanAm) * window[i];
    }

    fft.transform(inputRe, inputIm);
    const zRe = fft.re;
    const zIm = fft.im;

    for (let row = 0; row < rowCount; row++) {
      const k = minBin + row;
      const mirror = (nperseg - k) % nperseg;

      const bbRe = 0.5 * (zRe[k] + zRe[mirror]);
      const bbIm = 0.5 * (zIm[k] - zIm[mirror]);
      const amRe = 0.5 * (zIm[k] + zIm[mirror]);
      const amIm = -0.5 * (zRe[k] - zRe[mirror]);

      const oneSided = k !== 0 && k !== half ? 2 : 1;
      const bbValue = oneSided * scale * (bbRe * bbRe + bbIm * bbIm);
      const amValue = oneSided * scale * (amRe * amRe + amIm * amIm);
      const index = row * segmentCount + segment;
      bbPower[index] = bbValue;
      amPower[index] = amValue;
      bbSum[row] += bbValue;
      amSum[row] += amValue;
    }
    options.onProgress?.((segment + 1) / segmentCount);
  }

  return {
    frequencies,
    times,
    bbPower,
    amPower,
    bbSum,
    amSum,
    nperseg,
    noverlap,
    segmentCount,
    duration: left.length / sampleRate,
  };
}


export interface PhaseSpectrogramResult {
  phasePower: Float32Array;
  phaseSum: Float64Array;
}

function unpackRealSpectrum(zRe: Float64Array, zIm: Float64Array, size: number, k: number, imaginaryInput: boolean): { re: number; im: number } {
  const mirror = (size - k) % size;
  if (!imaginaryInput) {
    return {
      re: 0.5 * (zRe[k] + zRe[mirror]),
      im: 0.5 * (zIm[k] - zIm[mirror]),
    };
  }
  return {
    re: 0.5 * (zIm[k] + zIm[mirror]),
    im: -0.5 * (zRe[k] - zRe[mirror]),
  };
}

/**
 * Phase-only cross-channel spectrogram. Hilbert envelopes cancel exactly for a pure common AM,
 * while the interaural frequency difference remains as a low-frequency phase beat.
 */
export function computePhaseSpectrogram(
  left: Float32Array,
  right: Float32Array,
  options: PairedSpectrogramOptions,
): PhaseSpectrogramResult {
  if (left.length !== right.length) throw new Error('Длины левого и правого каналов не совпадают');
  const { sampleRate, nperseg, minFreq, maxFreq } = options;
  const noverlap = Math.floor(nperseg / 8);
  const step = nperseg - noverlap;
  const segmentCount = 1 + Math.floor((left.length - nperseg) / step);
  if (segmentCount < 1) throw new Error('Не удалось выделить ни одного FFT-окна');

  const half = nperseg / 2;
  let minBin = 0;
  while (minBin <= half && minBin * sampleRate / nperseg < minFreq) minBin++;
  let firstAboveMax = minBin;
  while (firstAboveMax <= half && firstAboveMax * sampleRate / nperseg <= maxFreq) firstAboveMax++;
  const maxBin = Math.min(firstAboveMax, half);
  const rowCount = maxBin - minBin + 1;
  if (rowCount < 1) throw new Error('В выбранном частотном диапазоне нет FFT-бинов');

  const window = tukeyPeriodic(nperseg, 0.25);
  let windowPower = 0;
  for (let i = 0; i < nperseg; i++) windowPower += window[i] * window[i];
  const scale = 1 / (sampleRate * windowPower);

  const fft = new Radix2FFT(nperseg);
  const inputRe = new Float64Array(nperseg);
  const inputIm = new Float64Array(nperseg);
  const spectrumRe = new Float64Array(nperseg);
  const spectrumIm = new Float64Array(nperseg);
  const analyticLRe = new Float64Array(nperseg);
  const analyticLIm = new Float64Array(nperseg);
  const analyticRRe = new Float64Array(nperseg);
  const analyticRIm = new Float64Array(nperseg);
  const xrRe = new Float64Array(nperseg);
  const xrIm = new Float64Array(nperseg);
  const mags = new Float64Array(nperseg);
  const phase = new Float64Array(nperseg);
  const zero = new Float64Array(nperseg);
  const phasePower = new Float32Array(rowCount * segmentCount);
  const phaseSum = new Float64Array(rowCount);

  for (let segment = 0; segment < segmentCount; segment++) {
    const start = segment * step;
    for (let i = 0; i < nperseg; i++) {
      inputRe[i] = left[start + i];
      inputIm[i] = right[start + i];
    }
    fft.transform(inputRe, inputIm);
    spectrumRe.set(fft.re);
    spectrumIm.set(fft.im);

    for (let k = 0; k < nperseg; k++) {
      if (k <= half) {
        const factor = k === 0 || k === half ? 1 : 2;
        const xl = unpackRealSpectrum(spectrumRe, spectrumIm, nperseg, k, false);
        const xr = unpackRealSpectrum(spectrumRe, spectrumIm, nperseg, k, true);
        inputRe[k] = factor * xl.re;
        inputIm[k] = factor * xl.im;
        xrRe[k] = factor * xr.re;
        xrIm[k] = factor * xr.im;
      } else {
        inputRe[k] = 0;
        inputIm[k] = 0;
        xrRe[k] = 0;
        xrIm[k] = 0;
      }
    }

    fft.inverse(inputRe, inputIm);
    analyticLRe.set(fft.re);
    analyticLIm.set(fft.im);
    fft.inverse(xrRe, xrIm);
    analyticRRe.set(fft.re);
    analyticRIm.set(fft.im);

    let meanMag = 0;
    for (let i = 0; i < nperseg; i++) {
      mags[i] = Math.hypot(analyticLRe[i], analyticLIm[i]) * Math.hypot(analyticRRe[i], analyticRIm[i]);
      meanMag += mags[i];
    }
    meanMag /= nperseg;
    const eps = 1e-6 * meanMag + 1e-20;

    let meanPhase = 0;
    for (let i = 0; i < nperseg; i++) {
      phase[i] = (analyticLRe[i] * analyticRRe[i] + analyticLIm[i] * analyticRIm[i]) / (mags[i] + eps);
      meanPhase += phase[i];
    }
    meanPhase /= nperseg;
    for (let i = 0; i < nperseg; i++) {
      inputRe[i] = (phase[i] - meanPhase) * window[i];
      inputIm[i] = 0;
    }

    fft.transform(inputRe, zero);
    for (let row = 0; row < rowCount; row++) {
      const k = minBin + row;
      const oneSided = k !== 0 && k !== half ? 2 : 1;
      const value = oneSided * scale * (fft.re[k] * fft.re[k] + fft.im[k] * fft.im[k]);
      phasePower[row * segmentCount + segment] = value;
      phaseSum[row] += value;
    }
    options.onProgress?.((segment + 1) / segmentCount);
  }

  return { phasePower, phaseSum };
}
