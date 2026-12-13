import { butterBandpassSos, SosFilter } from './butterworth';
import { isPowerOfTwo, Radix2FFT } from './fft';
import type { AnalysisParams, AnalysisResult } from './analysis';
import { summarizeSpectralAnalysis } from './analysis';
import { computePairedSpectrogram, computePhaseSpectrogram, largestPowerOfTwoAtMost, notebookFftSize, tukeyPeriodic } from './spectrogram';

export interface StreamingOptions {
  expectedSamples?: number;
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

export class StreamingAnalyzer {
  private readonly filterL: SosFilter;
  private readonly filterR: SosFilter;
  private readonly decimationFactor: number;
  private readonly effectiveSampleRate: number;
  private readonly nperseg: number;
  private readonly noverlap: number;
  private readonly step: number;
  private readonly minBin: number;
  private readonly maxBin: number;
  private readonly rowCount: number;
  private readonly frequencies: Float64Array;
  private readonly window: Float64Array;
  private readonly scale: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private bufFill = 0;
  private decPhase = 0;
  private totalSourceSamples = 0;
  private totalEffectiveSamples = 0;
  private isMono = true;
  private readonly started: number;

  private readonly bbCols: Float32Array[] = [];
  private readonly amCols: Float32Array[] = [];
  private readonly phaseCols: Float32Array[] = [];
  private readonly bbSum: Float64Array;
  private readonly amSum: Float64Array;
  private readonly phaseSum?: Float64Array;

  private readonly fft: Radix2FFT;
  private readonly inputRe: Float64Array;
  private readonly inputIm: Float64Array;
  private readonly spectrumRe: Float64Array;
  private readonly spectrumIm: Float64Array;
  private readonly analyticLRe: Float64Array;
  private readonly analyticLIm: Float64Array;
  private readonly analyticRRe: Float64Array;
  private readonly analyticRIm: Float64Array;
  private readonly xrRe: Float64Array;
  private readonly xrIm: Float64Array;
  private readonly mags: Float64Array;
  private readonly phase: Float64Array;
  private readonly zero: Float64Array;

  constructor(private readonly params: AnalysisParams, options: StreamingOptions = {}) {
    const started = performance.now();
    this.started = started;
    if (!(params.sampleRate > 0)) throw new Error('Частота дискретизации должна быть положительной');
    const nyquist = params.sampleRate / 2;
    if (!(params.lowcut > 0) || !(params.highcut > params.lowcut) || !(params.highcut < nyquist)) {
      throw new Error(`Нужно 0 < lowcut < highcut < Nyquist (${nyquist.toFixed(1)} Гц)`);
    }
    if (!(params.minFreq >= 0) || !(params.maxFreq > params.minFreq)) throw new Error('Нужно 0 <= minFreq < maxFreq');

    this.filterL = new SosFilter(butterBandpassSos(params.order ?? 5, params.lowcut, params.highcut, params.sampleRate));
    this.filterR = new SosFilter(butterBandpassSos(params.order ?? 5, params.lowcut, params.highcut, params.sampleRate));

    this.decimationFactor = params.speedMode === 'fast'
      ? Math.max(1, Math.floor(params.sampleRate / Math.max(4000, 4.5 * params.highcut)))
      : 1;
    this.effectiveSampleRate = params.sampleRate / this.decimationFactor;

    const expectedEffective = options.expectedSamples !== undefined
      ? Math.ceil(options.expectedSamples / this.decimationFactor)
      : undefined;
    const notebook = notebookFftSize(this.effectiveSampleRate);
    let nperseg: number;
    if (params.fftSize === 'auto') {
      nperseg = notebook;
      if (expectedEffective !== undefined) {
        const cap = largestPowerOfTwoAtMost(expectedEffective);
        nperseg = Math.max(256, Math.min(notebook, cap));
      }
    } else {
      if (!isPowerOfTwo(params.fftSize)) throw new Error('Размер FFT должен быть степенью двух');
      nperseg = params.fftSize;
      if (expectedEffective !== undefined) {
        const cap = largestPowerOfTwoAtMost(expectedEffective);
        if (cap >= 256) nperseg = Math.min(nperseg, cap);
      }
    }
    if (nperseg < 256) throw new Error('Аудио слишком короткое для спектрального анализа');
    this.nperseg = nperseg;
    this.noverlap = Math.floor(nperseg / 8);
    this.step = nperseg - this.noverlap;

    const half = nperseg / 2;
    let minBin = 0;
    while (minBin <= half && minBin * this.effectiveSampleRate / nperseg < params.minFreq) minBin++;
    let firstAboveMax = minBin;
    while (firstAboveMax <= half && firstAboveMax * this.effectiveSampleRate / nperseg <= params.maxFreq) firstAboveMax++;
    this.maxBin = Math.min(firstAboveMax, half);
    this.minBin = minBin;
    this.rowCount = this.maxBin - minBin + 1;
    if (this.rowCount < 1) throw new Error('В выбранном частотном диапазоне нет FFT-бинов');

    this.frequencies = new Float64Array(this.rowCount);
    for (let row = 0; row < this.rowCount; row++) {
      this.frequencies[row] = (minBin + row) * this.effectiveSampleRate / nperseg;
    }

    this.window = tukeyPeriodic(nperseg, 0.25);
    let windowPower = 0;
    for (let i = 0; i < nperseg; i++) windowPower += this.window[i] * this.window[i];
    this.scale = 1 / (this.effectiveSampleRate * windowPower);

    this.bufL = new Float32Array(nperseg);
    this.bufR = new Float32Array(nperseg);
    this.bbSum = new Float64Array(this.rowCount);
    this.amSum = new Float64Array(this.rowCount);
    if (params.computePhase) this.phaseSum = new Float64Array(this.rowCount);

    this.fft = new Radix2FFT(nperseg);
    this.inputRe = new Float64Array(nperseg);
    this.inputIm = new Float64Array(nperseg);
    this.spectrumRe = new Float64Array(nperseg);
    this.spectrumIm = new Float64Array(nperseg);
    this.analyticLRe = new Float64Array(nperseg);
    this.analyticLIm = new Float64Array(nperseg);
    this.analyticRRe = new Float64Array(nperseg);
    this.analyticRIm = new Float64Array(nperseg);
    this.xrRe = new Float64Array(nperseg);
    this.xrIm = new Float64Array(nperseg);
    this.mags = new Float64Array(nperseg);
    this.phase = new Float64Array(nperseg);
    this.zero = new Float64Array(nperseg);
  }

  pushChunk(left: Float32Array, right: Float32Array): { processedSamples: number; segmentCount: number } {
    if (left.length !== right.length) throw new Error('Длины левого и правого каналов не совпадают');
    if (left.length === 0) return { processedSamples: this.totalSourceSamples, segmentCount: this.bbCols.length };

    if (this.isMono) {
      for (let i = 0; i < left.length; i += 64) {
        if (Math.abs(left[i] - right[i]) >= 1e-7) {
          this.isMono = false;
          break;
        }
      }
    }

    this.filterL.processInPlace(left);
    this.filterR.processInPlace(right);

    let i = this.decPhase;
    for (; i < left.length; i += this.decimationFactor) {
      this.bufL[this.bufFill] = left[i];
      this.bufR[this.bufFill] = right[i];
      this.bufFill++;
      this.totalEffectiveSamples++;
      if (this.bufFill === this.nperseg) {
        this.processSegment();
        this.bufL.copyWithin(0, this.step, this.nperseg);
        this.bufR.copyWithin(0, this.step, this.nperseg);
        this.bufFill = this.noverlap;
      }
    }
    this.decPhase = i - left.length;
    this.totalSourceSamples += left.length;
    return { processedSamples: this.totalSourceSamples, segmentCount: this.bbCols.length };
  }

  private processSegment(): void {
    const nperseg = this.nperseg;
    let meanBb = 0;
    let meanAm = 0;
    for (let i = 0; i < nperseg; i++) {
      const l = this.bufL[i];
      const r = this.bufR[i];
      const bb = l * r;
      const am = 0.5 * (l * l + r * r);
      this.inputRe[i] = bb;
      this.inputIm[i] = am;
      meanBb += bb;
      meanAm += am;
    }
    meanBb /= nperseg;
    meanAm /= nperseg;
    for (let i = 0; i < nperseg; i++) {
      this.inputRe[i] = (this.inputRe[i] - meanBb) * this.window[i];
      this.inputIm[i] = (this.inputIm[i] - meanAm) * this.window[i];
    }

    this.fft.transform(this.inputRe, this.inputIm);
    const zRe = this.fft.re;
    const zIm = this.fft.im;
    const half = nperseg / 2;
    const bbCol = new Float32Array(this.rowCount);
    const amCol = new Float32Array(this.rowCount);

    for (let row = 0; row < this.rowCount; row++) {
      const k = this.minBin + row;
      const mirror = (nperseg - k) % nperseg;
      const bbRe = 0.5 * (zRe[k] + zRe[mirror]);
      const bbIm = 0.5 * (zIm[k] - zIm[mirror]);
      const amRe = 0.5 * (zIm[k] + zIm[mirror]);
      const amIm = -0.5 * (zRe[k] - zRe[mirror]);
      const oneSided = k !== 0 && k !== half ? 2 : 1;
      const bbValue = oneSided * this.scale * (bbRe * bbRe + bbIm * bbIm);
      const amValue = oneSided * this.scale * (amRe * amRe + amIm * amIm);
      bbCol[row] = bbValue;
      amCol[row] = amValue;
      this.bbSum[row] += bbValue;
      this.amSum[row] += amValue;
    }
    this.bbCols.push(bbCol);
    this.amCols.push(amCol);

    if (this.params.computePhase && this.phaseSum) this.processPhaseSegment();
  }

  private processPhaseSegment(): void {
    const nperseg = this.nperseg;
    const half = nperseg / 2;
    for (let i = 0; i < nperseg; i++) {
      this.inputRe[i] = this.bufL[i];
      this.inputIm[i] = this.bufR[i];
    }
    this.fft.transform(this.inputRe, this.inputIm);
    this.spectrumRe.set(this.fft.re);
    this.spectrumIm.set(this.fft.im);

    for (let k = 0; k < nperseg; k++) {
      if (k <= half) {
        const factor = k === 0 || k === half ? 1 : 2;
        const xl = unpackRealSpectrum(this.spectrumRe, this.spectrumIm, nperseg, k, false);
        const xr = unpackRealSpectrum(this.spectrumRe, this.spectrumIm, nperseg, k, true);
        this.inputRe[k] = factor * xl.re;
        this.inputIm[k] = factor * xl.im;
        this.xrRe[k] = factor * xr.re;
        this.xrIm[k] = factor * xr.im;
      } else {
        this.inputRe[k] = 0;
        this.inputIm[k] = 0;
        this.xrRe[k] = 0;
        this.xrIm[k] = 0;
      }
    }

    this.fft.inverse(this.inputRe, this.inputIm);
    this.analyticLRe.set(this.fft.re);
    this.analyticLIm.set(this.fft.im);
    this.fft.inverse(this.xrRe, this.xrIm);
    this.analyticRRe.set(this.fft.re);
    this.analyticRIm.set(this.fft.im);

    let meanMag = 0;
    for (let i = 0; i < nperseg; i++) {
      this.mags[i] = Math.hypot(this.analyticLRe[i], this.analyticLIm[i]) * Math.hypot(this.analyticRRe[i], this.analyticRIm[i]);
      meanMag += this.mags[i];
    }
    meanMag /= nperseg;
    const eps = 1e-6 * meanMag + 1e-20;

    let meanPhase = 0;
    for (let i = 0; i < nperseg; i++) {
      this.phase[i] = (this.analyticLRe[i] * this.analyticRRe[i] + this.analyticLIm[i] * this.analyticRIm[i]) / (this.mags[i] + eps);
      meanPhase += this.phase[i];
    }
    meanPhase /= nperseg;
    for (let i = 0; i < nperseg; i++) {
      this.inputRe[i] = (this.phase[i] - meanPhase) * this.window[i];
      this.inputIm[i] = 0;
    }

    this.fft.transform(this.inputRe, this.zero);
    const phaseCol = new Float32Array(this.rowCount);
    for (let row = 0; row < this.rowCount; row++) {
      const k = this.minBin + row;
      const oneSided = k !== 0 && k !== half ? 2 : 1;
      const value = oneSided * this.scale * (this.fft.re[k] * this.fft.re[k] + this.fft.im[k] * this.fft.im[k]);
      phaseCol[row] = value;
      this.phaseSum![row] += value;
    }
    this.phaseCols.push(phaseCol);
  }

  private flattenColumns(cols: Float32Array[], segmentCount: number): Float32Array {
    const out = new Float32Array(this.rowCount * segmentCount);
    for (let row = 0; row < this.rowCount; row++) {
      for (let segment = 0; segment < segmentCount; segment++) {
        out[row * segmentCount + segment] = cols[segment][row];
      }
    }
    return out;
  }

  private fallbackFinish(): AnalysisResult {
    const fallbackNperseg = largestPowerOfTwoAtMost(this.bufFill);
    const left = this.bufL.subarray(0, this.bufFill) as Float32Array;
    const right = this.bufR.subarray(0, this.bufFill) as Float32Array;
    const spectrogram = computePairedSpectrogram(left, right, {
      sampleRate: this.effectiveSampleRate,
      nperseg: fallbackNperseg,
      minFreq: this.params.minFreq,
      maxFreq: this.params.maxFreq,
    });
    let phasePower: Float32Array | undefined;
    let phaseSum: Float64Array | undefined;
    if (this.params.computePhase) {
      const phase = computePhaseSpectrogram(left, right, {
        sampleRate: this.effectiveSampleRate,
        nperseg: fallbackNperseg,
        minFreq: this.params.minFreq,
        maxFreq: this.params.maxFreq,
      });
      phasePower = phase.phasePower;
      phaseSum = phase.phaseSum;
    }
    const summary = summarizeSpectralAnalysis({
      frequencies: spectrogram.frequencies,
      bbSum: spectrogram.bbSum,
      amSum: spectrogram.amSum,
      phaseSum,
      isMono: this.isMono,
      effectiveSampleRate: this.effectiveSampleRate,
      nperseg: fallbackNperseg,
    });
    return {
      frequencies: spectrogram.frequencies,
      times: spectrogram.times,
      bbPower: spectrogram.bbPower,
      amPower: spectrogram.amPower,
      bbSum: spectrogram.bbSum,
      amSum: spectrogram.amSum,
      phasePower,
      phaseSum,
      ...summary,
      sourceSampleRate: this.params.sampleRate,
      effectiveSampleRate: this.effectiveSampleRate,
      decimationFactor: this.decimationFactor,
      nperseg: fallbackNperseg,
      noverlap: spectrogram.noverlap,
      segmentCount: spectrogram.segmentCount,
      duration: this.totalSourceSamples / this.params.sampleRate,
      computeMs: performance.now() - this.started,
      isMono: this.isMono,
    };
  }

  finish(): AnalysisResult {
    if (this.bbCols.length === 0) {
      if (this.bufFill >= 256) return this.fallbackFinish();
      throw new Error('Аудио слишком короткое для спектрального анализа');
    }

    const segmentCount = this.bbCols.length;
    const times = new Float64Array(segmentCount);
    for (let segment = 0; segment < segmentCount; segment++) {
      times[segment] = (this.nperseg / 2 + segment * this.step) / this.effectiveSampleRate;
    }
    const phasePower = this.params.computePhase ? this.flattenColumns(this.phaseCols, segmentCount) : undefined;
    const summary = summarizeSpectralAnalysis({
      frequencies: this.frequencies,
      bbSum: this.bbSum,
      amSum: this.amSum,
      phaseSum: this.phaseSum,
      isMono: this.isMono,
      effectiveSampleRate: this.effectiveSampleRate,
      nperseg: this.nperseg,
    });

    return {
      frequencies: this.frequencies,
      times,
      bbPower: this.flattenColumns(this.bbCols, segmentCount),
      amPower: this.flattenColumns(this.amCols, segmentCount),
      bbSum: this.bbSum,
      amSum: this.amSum,
      phasePower,
      phaseSum: this.phaseSum,
      ...summary,
      sourceSampleRate: this.params.sampleRate,
      effectiveSampleRate: this.effectiveSampleRate,
      decimationFactor: this.decimationFactor,
      nperseg: this.nperseg,
      noverlap: this.noverlap,
      segmentCount,
      duration: this.totalSourceSamples / this.params.sampleRate,
      computeMs: performance.now() - this.started,
      isMono: this.isMono,
    };
  }
}
