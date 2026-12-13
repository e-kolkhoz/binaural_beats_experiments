export type PresetId = 'bb40' | 'am40' | 'mixed_bb40_am6' | 'sweep_bb5_4';

export interface SynthPresetMeta {
  id: PresetId;
  label: string;
  description: string;
  durationSec: number;
  sampleRate: number;
}

export const SYNTH_PRESETS: SynthPresetMeta[] = [
  { id: 'bb40', label: 'Чистый BB 40 Гц', description: '420 Гц слева и 460 Гц справа', durationSec: 30, sampleRate: 44100 },
  { id: 'am40', label: 'Чистый AM 40 Гц', description: '440 Гц с синфазной огибающей 40 Гц', durationSec: 30, sampleRate: 44100 },
  { id: 'mixed_bb40_am6', label: 'BB 40 Гц + AM 6 Гц', description: 'межканальное биение 40 Гц на фоне общей модуляции 6 Гц', durationSec: 30, sampleRate: 44100 },
  { id: 'sweep_bb5_4', label: 'Плавающий BB 5→4 Гц', description: 'медленный сдвиг разностной частоты и шум волн', durationSec: 45, sampleRate: 44100 },
];

function applyFade(left: Float32Array, right: Float32Array, sampleRate: number): void {
  const fade = Math.min(Math.floor(0.25 * sampleRate), Math.floor(left.length / 4));
  for (let i = 0; i < fade; i++) {
    const x = i / fade;
    const gain = x * x * (3 - 2 * x);
    left[i] *= gain;
    right[i] *= gain;
    const end = left.length - 1 - i;
    left[end] *= gain;
    right[end] *= gain;
  }
}

function finished(left: Float32Array, right: Float32Array, sampleRate: number, name: string) {
  applyFade(left, right, sampleRate);
  return { left, right, sampleRate, name };
}

function makeNoise(length: number): Float32Array {
  const noise = new Float32Array(length);
  let seed = 0x2f6e2b1;
  let smooth = 0;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = seed / 0xffffffff - 0.5;
    smooth += 0.0018 * (white - smooth);
    noise[i] = smooth;
  }
  let peak = 1e-12;
  for (const value of noise) peak = Math.max(peak, Math.abs(value));
  for (let i = 0; i < length; i++) noise[i] /= peak;
  return noise;
}

export function generatePreset(id: PresetId): { left: Float32Array; right: Float32Array; sampleRate: number; name: string } {
  const meta = SYNTH_PRESETS.find((preset) => preset.id === id);
  if (!meta) throw new Error('Неизвестный синтетический пресет');
  const sampleRate = meta.sampleRate;
  const length = Math.floor(meta.durationSec * sampleRate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const noise = id === 'sweep_bb5_4' ? makeNoise(length) : null;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    if (id === 'bb40') {
      left[i] = 0.35 * Math.sin(2 * Math.PI * 420 * t);
      right[i] = 0.35 * Math.sin(2 * Math.PI * 460 * t);
    } else if (id === 'am40') {
      const env = 0.5 * (1 + 0.8 * Math.cos(2 * Math.PI * 40 * t));
      const value = 0.35 * env * Math.sin(2 * Math.PI * 440 * t);
      left[i] = value;
      right[i] = value;
    } else if (id === 'mixed_bb40_am6') {
      const env = 0.55 + 0.45 * Math.cos(2 * Math.PI * 6 * t);
      left[i] = 0.35 * env * Math.sin(2 * Math.PI * 420 * t) + 0.25 * env * Math.sin(2 * Math.PI * 300 * t);
      right[i] = 0.35 * env * Math.sin(2 * Math.PI * 460 * t) + 0.25 * env * Math.sin(2 * Math.PI * 300 * t);
    } else {
      const phaseRight = 2 * Math.PI * (245 * t - t * t / 90);
      const wave = 0.055 * (noise?.[i] ?? 0) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 0.15 * t));
      left[i] = 0.30 * Math.sin(2 * Math.PI * 240 * t) + wave;
      right[i] = 0.30 * Math.sin(phaseRight) + wave;
    }
  }
  return finished(left, right, sampleRate, meta.label);
}
