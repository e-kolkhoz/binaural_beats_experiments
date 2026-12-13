import { describe, expect, it } from 'vitest';
import { analyzeStereo, AnalysisParams } from '../src/dsp/analysis';
import { generatePreset } from '../src/dsp/synth';

function params(overrides: Partial<AnalysisParams> = {}): AnalysisParams {
  return {
    sampleRate: 44100,
    lowcut: 200,
    highcut: 600,
    minFreq: 0.5,
    maxFreq: 50,
    fftSize: 'auto',
    speedMode: 'fast',
    computePhase: false,
    ...overrides,
  };
}

function nearestIndex(frequencies: Float64Array, frequency: number): number {
  let best = 0;
  for (let i = 1; i < frequencies.length; i++) {
    if (Math.abs(frequencies[i] - frequency) < Math.abs(frequencies[best] - frequency)) best = i;
  }
  return best;
}

describe('analysis pipeline', () => {
  it('bb40: пик 40 Гц и высокий контраст BB/AM', () => {
    const synth = generatePreset('bb40');
    const result = analyzeStereo(synth.left, synth.right, params());
    expect(result.bbPeakFreq).toBeGreaterThanOrEqual(39.7);
    expect(result.bbPeakFreq).toBeLessThanOrEqual(40.3);
    expect(result.bbToAmAtBbPeakDb).toBeGreaterThan(20);
  });

  it('am40: пики 40 Гц совпадают, контраст около нуля', () => {
    const synth = generatePreset('am40');
    const result = analyzeStereo(synth.left, synth.right, params());
    expect(result.bbPeakFreq).toBeGreaterThanOrEqual(39.7);
    expect(result.bbPeakFreq).toBeLessThanOrEqual(40.3);
    expect(result.amPeakFreq).toBeGreaterThanOrEqual(39.7);
    expect(result.amPeakFreq).toBeLessThanOrEqual(40.3);
    expect(Math.abs(result.bbToAmAtBbPeakDb)).toBeLessThan(2);
  });

  it('mixed_bb40_am6: AM показывает 6 Гц, фазовый канал выделяет 40 Гц', () => {
    const synth = generatePreset('mixed_bb40_am6');
    const result = analyzeStereo(synth.left, synth.right, params({ computePhase: true }));
    expect(result.phaseSum).toBeDefined();
    const am6 = result.amSum[nearestIndex(result.frequencies, 6)];
    const am40 = result.amSum[nearestIndex(result.frequencies, 40)];
    const phase6 = result.phaseSum![nearestIndex(result.frequencies, 6)];
    const phase40 = result.phaseSum![nearestIndex(result.frequencies, 40)];
    expect(am6).toBeGreaterThan(am40);
    expect(10 * Math.log10((phase40 + 1e-30) / (phase6 + 1e-30))).toBeGreaterThan(20);
  });

  it('fast и original дают пики в пределах одного FFT-бина', () => {
    const sampleRate = 48000;
    const length = 8 * sampleRate;
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      left[i] = 0.3 * Math.sin(2 * Math.PI * 420 * t);
      right[i] = 0.3 * Math.sin(2 * Math.PI * 460 * t);
    }
    const base = params({ sampleRate });
    const fast = analyzeStereo(left, right, { ...base, speedMode: 'fast' });
    const original = analyzeStereo(left, right, { ...base, speedMode: 'original' });
    const fastBin = fast.effectiveSampleRate / fast.nperseg;
    const originalBin = original.effectiveSampleRate / original.nperseg;
    expect(Math.abs(fast.bbPeakFreq - original.bbPeakFreq)).toBeLessThanOrEqual(Math.max(fastBin, originalBin) + 1e-9);
  });

  it('моно-вход распознаётся как mono', () => {
    const synth = generatePreset('am40');
    const result = analyzeStereo(synth.left, Float32Array.from(synth.left), params());
    expect(result.isMono).toBe(true);
  });
});
