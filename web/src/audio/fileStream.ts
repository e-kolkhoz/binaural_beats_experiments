import type { AnalysisParams, AnalysisResult } from '../dsp/analysis';
import type { AnalysisClient } from '../worker/analysisClient';
import { probeMp3, iterateMp3Chunks } from './mp3Slicer';
import { probeWav, iterateWavChunks } from './wavSlicer';

export type StreamingParams = Omit<AnalysisParams, 'sampleRate'>;

export interface StreamedFileAnalysis {
  result: AnalysisResult;
  sampleRate: number;
  durationSec: number;
  isMono: boolean;
}

function abortError(): Error {
  const error = new Error('Анализ отменён');
  error.name = 'AbortError';
  return error;
}

function throwIfCancelled(isCancelled: () => boolean): void {
  if (isCancelled()) throw abortError();
}

async function createAudioContext(preferredSampleRate?: number): Promise<AudioContext> {
  if (preferredSampleRate !== undefined) {
    try {
      return new AudioContext({ sampleRate: preferredSampleRate });
    } catch {
      try {
        return new AudioContext();
      } catch {
        // Продолжаем со стандартным конструктором ниже.
      }
    }
  }
  return new AudioContext();
}

async function createMp3DecodeContext(probeSampleRate: number, params: StreamingParams): Promise<AudioContext> {
  if (params.speedMode === 'fast' && params.highcut < 3500) {
    try {
      return new AudioContext({ sampleRate: 8000 });
    } catch {
      try {
        return new AudioContext({ sampleRate: probeSampleRate });
      } catch {
        return new AudioContext();
      }
    }
  }
  try {
    return new AudioContext({ sampleRate: probeSampleRate });
  } catch {
    return new AudioContext();
  }
}

function validateBand(params: StreamingParams, sampleRate: number): void {
  if (!(params.lowcut > 0) || !(params.highcut > params.lowcut) || !(params.highcut < sampleRate / 2)) {
    throw new Error(`Для этого аудио нужно 0 < lowcut < highcut < ${(sampleRate / 2).toFixed(1)} Гц`);
  }
}

async function analyzeWav(
  file: File,
  params: StreamingParams,
  client: AnalysisClient,
  onProgress: (stage: string, fraction: number) => void,
  isCancelled: () => boolean,
): Promise<StreamedFileAnalysis | null> {
  const probe = await probeWav(file);
  if (!probe) return null;
  validateBand(params, probe.sampleRate);
  await client.startStream({ ...params, sampleRate: probe.sampleRate }, probe.totalFrames);
  onProgress('Потоковый анализ WAV', 0);
  for await (const chunk of iterateWavChunks(file, probe)) {
    throwIfCancelled(isCancelled);
    await client.pushStreamChunk(chunk.left, chunk.right);
    onProgress('Потоковый анализ WAV', Math.min(0.98, chunk.processedFrames / probe.totalFrames));
  }
  throwIfCancelled(isCancelled);
  const result = await client.finishStream();
  return { result, sampleRate: probe.sampleRate, durationSec: probe.durationSec, isMono: result.isMono };
}

async function analyzeMp3(
  file: File,
  params: StreamingParams,
  client: AnalysisClient,
  onProgress: (stage: string, fraction: number) => void,
  isCancelled: () => boolean,
): Promise<StreamedFileAnalysis | null> {
  const probe = await probeMp3(file);
  if (!probe) return null;
  const context = await createMp3DecodeContext(probe.sampleRate, params);
  try {
    const decodeSampleRate = context.sampleRate;
    validateBand(params, decodeSampleRate);
    const expectedSamples = Math.ceil(probe.estimatedDurationSec * decodeSampleRate);
    await client.startStream({ ...params, sampleRate: decodeSampleRate }, expectedSamples);
    onProgress('Потоковый анализ MP3', 0);

    for await (const chunk of iterateMp3Chunks(file, probe)) {
      throwIfCancelled(isCancelled);
      const decoded = await context.decodeAudioData(chunk.bytes);
      const ratio = decoded.sampleRate / probe.sampleRate;
      const startSample = Math.min(decoded.length, Math.round(chunk.warmupSamplesAtSourceRate * ratio));
      const wantedSamples = Math.round(chunk.bodySamplesAtSourceRate * ratio);
      const available = Math.max(0, decoded.length - startSample);
      const count = Math.min(wantedSamples, available);
      if (count > 0) {
        const left = new Float32Array(count);
        const right = new Float32Array(count);
        decoded.copyFromChannel(left, 0, startSample);
        const rightChannel = decoded.numberOfChannels > 1 ? 1 : 0;
        decoded.copyFromChannel(right, rightChannel, startSample);
        await client.pushStreamChunk(left, right);
      }
      onProgress('Потоковый анализ MP3', Math.min(0.98, chunk.byteEnd / file.size));
    }

    throwIfCancelled(isCancelled);
    const result = await client.finishStream();
    return { result, sampleRate: probe.sampleRate, durationSec: result.duration, isMono: result.isMono };
  } finally {
    void context.close();
  }
}

async function analyzeFallback(
  file: File,
  params: StreamingParams,
  client: AnalysisClient,
  onProgress: (stage: string, fraction: number) => void,
  isCancelled: () => boolean,
): Promise<StreamedFileAnalysis> {
  const context = params.speedMode === 'fast' && params.highcut < 3500
    ? await createAudioContext(8000)
    : await createAudioContext();
  try {
    onProgress('Декодирование аудио', 0.02);
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    validateBand(params, decoded.sampleRate);
    await client.startStream({ ...params, sampleRate: decoded.sampleRate }, decoded.length);

    const framesPerChunk = 262144;
    const rightChannel = decoded.numberOfChannels > 1 ? 1 : 0;
    for (let offset = 0; offset < decoded.length; offset += framesPerChunk) {
      throwIfCancelled(isCancelled);
      const count = Math.min(framesPerChunk, decoded.length - offset);
      const left = new Float32Array(count);
      const right = new Float32Array(count);
      decoded.copyFromChannel(left, 0, offset);
      decoded.copyFromChannel(right, rightChannel, offset);
      await client.pushStreamChunk(left, right);
      onProgress('Потоковый анализ аудио', Math.min(0.98, (offset + count) / decoded.length));
    }

    throwIfCancelled(isCancelled);
    const result = await client.finishStream();
    return { result, sampleRate: decoded.sampleRate, durationSec: decoded.duration, isMono: result.isMono };
  } finally {
    void context.close();
  }
}

export async function analyzeAudioFile(
  file: File,
  params: StreamingParams,
  client: AnalysisClient,
  onProgress: (stage: string, fraction: number) => void,
  isCancelled: () => boolean,
): Promise<StreamedFileAnalysis> {
  const wav = await analyzeWav(file, params, client, onProgress, isCancelled);
  if (wav) return wav;
  const mp3 = await analyzeMp3(file, params, client, onProgress, isCancelled);
  if (mp3) return mp3;
  return analyzeFallback(file, params, client, onProgress, isCancelled);
}
