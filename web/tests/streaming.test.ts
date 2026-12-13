import { describe, expect, it } from 'vitest';
import { butterBandpassSos, SosFilter, sosfiltInPlace } from '../src/dsp/butterworth';
import { analyzeStereo, AnalysisParams } from '../src/dsp/analysis';
import { StreamingAnalyzer } from '../src/dsp/streaming';
import { probeWav, iterateWavChunks } from '../src/audio/wavSlicer';
import { probeMp3, iterateMp3Chunks } from '../src/audio/mp3Slicer';

function expectCloseArray(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, label: string): void {
  expect(actual.length, `${label}: длина`).toBe(expected.length);
  let worst = 0;
  for (let i = 0; i < actual.length; i++) worst = Math.max(worst, Math.abs(actual[i] - expected[i]));
  expect(worst, label).toBeLessThanOrEqual(tolerance);
}

function maxAbs(values: ArrayLike<number>): number {
  let out = 0;
  for (let i = 0; i < values.length; i++) out = Math.max(out, Math.abs(values[i]));
  return out;
}

function params(overrides: Partial<AnalysisParams> = {}): AnalysisParams {
  return {
    sampleRate: 8000,
    lowcut: 200,
    highcut: 600,
    minFreq: 0.5,
    maxFreq: 50,
    fftSize: 'auto',
    speedMode: 'fast',
    computePhase: true,
    ...overrides,
  };
}

function makeSignal(seconds: number, sampleRate = 8000): { left: Float32Array; right: Float32Array } {
  const length = Math.floor(seconds * sampleRate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const envelope = 0.8 + 0.2 * Math.cos(2 * Math.PI * 6 * t);
    left[i] = 0.3 * envelope * Math.sin(2 * Math.PI * 420 * t);
    right[i] = 0.3 * envelope * Math.sin(2 * Math.PI * 460 * t);
  }
  return { left, right };
}

function pushInVariedChunks(analyzer: StreamingAnalyzer, left: Float32Array, right: Float32Array): void {
  const sizes = [1, 2, 17, 3, 1021, 4093, 1, 777, 31, 5000];
  let offset = 0;
  let sizeIndex = 0;
  while (offset < left.length) {
    const count = Math.min(sizes[sizeIndex++ % sizes.length], left.length - offset);
    analyzer.pushChunk(Float32Array.from(left.subarray(offset, offset + count)), Float32Array.from(right.subarray(offset, offset + count)));
    offset += count;
  }
}

describe('SosFilter', () => {
  it('по кускам бит-в-бит совпадает с фильтрацией целиком', () => {
    const sections = butterBandpassSos(5, 200, 600, 8000);
    const input = new Float64Array(4097);
    let seed = 17;
    for (let i = 0; i < input.length; i++) {
      seed = (seed * 48271) % 2147483647;
      input[i] = seed / 2147483647 - 0.5;
    }
    const whole = Float64Array.from(input);
    sosfiltInPlace(whole, sections);

    const chunked = Float64Array.from(input);
    const filter = new SosFilter(sections);
    let offset = 0;
    for (const size of [1, 7, 512, 31, 2048, 4096]) {
      if (offset >= chunked.length) break;
      const count = Math.min(size, chunked.length - offset);
      filter.processInPlace(chunked.subarray(offset, offset + count) as Float64Array, count);
      offset += count;
    }
    expectCloseArray(chunked, whole, 0, 'chunked sos');
  });
});

describe('StreamingAnalyzer', () => {
  it('совпадает с analyzeStereo при разных размерах чанков', () => {
    const source = makeSignal(12);
    const p = params();
    const reference = analyzeStereo(source.left, source.right, p);
    const analyzer = new StreamingAnalyzer(p);
    pushInVariedChunks(analyzer, source.left, source.right);
    const streamed = analyzer.finish();

    expectCloseArray(streamed.frequencies, reference.frequencies, 1e-12, 'frequencies');
    expectCloseArray(streamed.times, reference.times, 1e-12, 'times');
    expectCloseArray(streamed.bbSum, reference.bbSum, 1e-10 * Math.max(1, maxAbs(reference.bbSum)), 'bbSum');
    expectCloseArray(streamed.amSum, reference.amSum, 1e-10 * Math.max(1, maxAbs(reference.amSum)), 'amSum');
    expectCloseArray(streamed.phaseSum!, reference.phaseSum!, 1e-10 * Math.max(1, maxAbs(reference.phaseSum!)), 'phaseSum');
    expect(streamed.bbPeakFreq).toBe(reference.bbPeakFreq);
    expect(streamed.segmentCount).toBe(reference.segmentCount);
  });

  it('короткий сигнал обрабатывается через fallback без падения', () => {
    const source = makeSignal(1);
    const p = params();
    const reference = analyzeStereo(source.left, source.right, p);
    const analyzer = new StreamingAnalyzer(p);
    pushInVariedChunks(analyzer, source.left, source.right);
    const streamed = analyzer.finish();
    expect(streamed.nperseg).toBe(reference.nperseg);
    expect(streamed.segmentCount).toBe(reference.segmentCount);
    expect(streamed.bbPeakFreq).toBe(reference.bbPeakFreq);
  });
});

function makePcmWav(frames: number): Blob {
  const dataSize = frames * 2 * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000 * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < frames; i++) {
    view.setInt16(44 + i * 4, Math.round(12000 * Math.sin(i / 10)), true);
    view.setInt16(44 + i * 4 + 2, Math.round(10000 * Math.cos(i / 11)), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

describe('wavSlicer', () => {
  it('читает 16-bit PCM stereo WAV чанками', async () => {
    const frames = 501;
    const file = makePcmWav(frames) as unknown as File;
    const probe = await probeWav(file);
    expect(probe).not.toBeNull();
    expect(probe!.sampleRate).toBe(8000);
    expect(probe!.channels).toBe(2);
    expect(probe!.totalFrames).toBe(frames);

    let total = 0;
    let firstLeft = 0;
    let firstRight = 0;
    for await (const chunk of iterateWavChunks(file, probe!, 200)) {
      if (total === 0) {
        firstLeft = chunk.left[0];
        firstRight = chunk.right[0];
      }
      total += chunk.left.length;
    }
    expect(total).toBe(frames);
    expect(firstLeft).toBe(0);
    expect(firstRight).toBeCloseTo(10000 / 32768, 6);
  });
});

function makeSyntheticMp3(frameCount = 12): Blob {
  const frameLength = 417;
  const id3Payload = 20;
  const total = 10 + id3Payload + (frameCount + 1) * frameLength;
  const bytes = new Uint8Array(total);
  bytes.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, id3Payload], 0);
  const start = 10 + id3Payload;
  for (let frame = 0; frame <= frameCount; frame++) {
    const offset = start + frame * frameLength;
    bytes.set([0xff, 0xfb, 0x90, 0x00], offset);
  }
  const xing = start + 36;
  bytes.set([0x58, 0x69, 0x6e, 0x67], xing);
  bytes.set([0, 0, 0, 1], xing + 4);
  bytes.set([0, 0, 0, frameCount], xing + 8);
  return new Blob([bytes], { type: 'audio/mpeg' });
}

describe('mp3Slicer', () => {
  it('пропускает ID3v2 и Xing, нарезает MPEG L3 фреймы с warmup', async () => {
    const frameCount = 12;
    const file = makeSyntheticMp3(frameCount) as unknown as File;
    const probe = await probeMp3(file);
    expect(probe).not.toBeNull();
    expect(probe!.sampleRate).toBe(44100);
    expect(probe!.samplesPerFrame).toBe(1152);
    expect(probe!.dataOffset).toBe(30 + 417);
    expect(probe!.estimatedDurationSec).toBeCloseTo(frameCount * 1152 / 44100, 8);

    let bodySamples = 0;
    const warmups: number[] = [];
    let lastEnd = 0;
    for await (const chunk of iterateMp3Chunks(file, probe!, 1000)) {
      warmups.push(chunk.warmupSamplesAtSourceRate / 1152);
      bodySamples += chunk.bodySamplesAtSourceRate;
      lastEnd = chunk.byteEnd;
    }
    expect(bodySamples).toBe(frameCount * 1152);
    expect(warmups).toEqual([0, 3, 6, 8]);
    expect(lastEnd).toBe(file.size);
  });
});
