import { butterBandpassSos, sosfiltInPlace } from './butterworth';
import { isPowerOfTwo } from './fft';
import { computePairedSpectrogram, computePhaseSpectrogram, largestPowerOfTwoAtMost, notebookFftSize } from './spectrogram';

export interface AnalysisParams {
  sampleRate: number;
  lowcut: number;
  highcut: number;
  order?: number;
  minFreq: number;
  maxFreq: number;
  fftSize: 'auto' | number;
  speedMode: 'fast' | 'original';
  computePhase: boolean;
}

export interface AnalysisResult {
  frequencies: Float64Array;
  times: Float64Array;
  bbPower: Float32Array;
  amPower: Float32Array;
  bbSum: Float64Array;
  amSum: Float64Array;
  phasePower?: Float32Array;
  phaseSum?: Float64Array;
  bbPeakFreq: number;
  bbPeakPower: number;
  amPeakFreq: number;
  amPeakPower: number;
  phasePeakFreq?: number;
  bbToAmAtBbPeakDb: number;
  sourceSampleRate: number;
  effectiveSampleRate: number;
  decimationFactor: number;
  nperseg: number;
  noverlap: number;
  segmentCount: number;
  duration: number;
  computeMs: number;
  isMono: boolean;
}

function argmax(values: Float64Array): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
}

export interface SpectralSummaryInput {
  frequencies: Float64Array;
  bbSum: Float64Array;
  amSum: Float64Array;
  phaseSum?: Float64Array;
  isMono: boolean;
  effectiveSampleRate: number;
  nperseg: number;
}

export interface SpectralSummary {
  bbPeakFreq: number;
  bbPeakPower: number;
  amPeakFreq: number;
  amPeakPower: number;
  phasePeakFreq?: number;
  bbToAmAtBbPeakDb: number;
}

export function summarizeSpectralAnalysis(input: SpectralSummaryInput): SpectralSummary {
  const bbPeakIndex = argmax(input.bbSum);
  const amPeakIndex = argmax(input.amSum);
  const ratioDb = 10 * Math.log10((input.bbSum[bbPeakIndex] + 1e-30) / (input.amSum[bbPeakIndex] + 1e-30));

  return {
    bbPeakFreq: input.frequencies[bbPeakIndex],
    bbPeakPower: input.bbSum[bbPeakIndex],
    amPeakFreq: input.frequencies[amPeakIndex],
    amPeakPower: input.amSum[amPeakIndex],
    phasePeakFreq: input.phaseSum ? input.frequencies[argmax(input.phaseSum)] : undefined,
    bbToAmAtBbPeakDb: ratioDb,
  };
}

export function analyzeStereo(
  leftIn: Float32Array,
  rightIn: Float32Array,
  params: AnalysisParams,
  onProgress?: (stage: string, fraction: number) => void,
): AnalysisResult {
  const started = performance.now();
  if (leftIn.length !== rightIn.length) throw new Error('Длины левого и правого каналов не совпадают');
  if (leftIn.length < 256) throw new Error('Аудио слишком короткое для спектрального анализа');
  if (!(params.sampleRate > 0)) throw new Error('Частота дискретизации должна быть положительной');

  let isMono = true;
  const stride = 64;
  for (let i = 0; i < leftIn.length; i += stride) {
    if (Math.abs(leftIn[i] - rightIn[i]) >= 1e-7) {
      isMono = false;
      break;
    }
  }

  onProgress?.('Фильтрация', 0.02);
  const left = Float32Array.from(leftIn);
  const right = Float32Array.from(rightIn);
  const sections = butterBandpassSos(params.order ?? 5, params.lowcut, params.highcut, params.sampleRate);
  sosfiltInPlace(left, sections);
  sosfiltInPlace(right, sections);
  onProgress?.('Фильтрация', 0.12);

  let decimationFactor = 1;
  let effectiveSampleRate = params.sampleRate;
  let workLeft = left;
  let workRight = right;
  if (params.speedMode === 'fast') {
    decimationFactor = Math.max(1, Math.floor(params.sampleRate / Math.max(4000, 4.5 * params.highcut)));
    if (decimationFactor > 1) {
      const length = Math.ceil(left.length / decimationFactor);
      const decLeft = new Float32Array(length);
      const decRight = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        decLeft[i] = left[i * decimationFactor];
        decRight[i] = right[i * decimationFactor];
      }
      workLeft = decLeft;
      workRight = decRight;
      effectiveSampleRate = params.sampleRate / decimationFactor;
    }
  }

  const target = params.fftSize === 'auto' ? notebookFftSize(effectiveSampleRate) : params.fftSize;
  if (!isPowerOfTwo(target)) throw new Error('Размер FFT должен быть степенью двух');
  const maxPow2 = largestPowerOfTwoAtMost(workLeft.length);
  const nperseg = Math.min(target, maxPow2);
  if (nperseg < 256) throw new Error('Аудио слишком короткое для спектрального анализа');

  onProgress?.('Спектрограмма BB и AM', 0.15);
  const spectrogram = computePairedSpectrogram(workLeft, workRight, {
    sampleRate: effectiveSampleRate,
    nperseg,
    minFreq: params.minFreq,
    maxFreq: params.maxFreq,
    onProgress: (fraction) => onProgress?.('Спектрограмма BB и AM', 0.15 + fraction * (params.computePhase ? 0.55 : 0.8)),
  });

  let phasePower: Float32Array | undefined;
  let phaseSum: Float64Array | undefined;
  if (params.computePhase) {
    onProgress?.('Фазовый канал', 0.72);
    const phase = computePhaseSpectrogram(workLeft, workRight, {
      sampleRate: effectiveSampleRate,
      nperseg,
      minFreq: params.minFreq,
      maxFreq: params.maxFreq,
      onProgress: (fraction) => onProgress?.('Фазовый канал', 0.72 + fraction * 0.25),
    });
    phasePower = phase.phasePower;
    phaseSum = phase.phaseSum;
  }

  const summary = summarizeSpectralAnalysis({
    frequencies: spectrogram.frequencies,
    bbSum: spectrogram.bbSum,
    amSum: spectrogram.amSum,
    phaseSum,
    isMono,
    effectiveSampleRate,
    nperseg,
  });

  onProgress?.('Готово', 1);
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
    sourceSampleRate: params.sampleRate,
    effectiveSampleRate,
    decimationFactor,
    nperseg,
    noverlap: spectrogram.noverlap,
    segmentCount: spectrogram.segmentCount,
    duration: spectrogram.duration,
    computeMs: performance.now() - started,
    isMono,
  };
}
