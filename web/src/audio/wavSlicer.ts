export interface WavProbe {
  dataOffset: number;
  dataSize: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number;
  totalFrames: number;
  durationSec: number;
}

function ascii(view: DataView, offset: number, text: string): boolean {
  if (offset + text.length > view.byteLength) return false;
  for (let i = 0; i < text.length; i++) if (view.getUint8(offset + i) !== text.charCodeAt(i)) return false;
  return true;
}

export async function probeWav(file: File): Promise<WavProbe | null> {
  const size = Math.min(file.size, 65536);
  if (size < 44) return null;
  const view = new DataView(await file.slice(0, size).arrayBuffer());
  if (!ascii(view, 0, 'RIFF') || !ascii(view, 8, 'WAVE')) return null;

  let offset = 12;
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number; blockAlign: number } | null = null;
  let dataOffset = -1;
  let dataSize = -1;
  while (offset + 8 <= view.byteLength) {
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (ascii(view, offset, 'fmt ') && chunkStart + 16 <= view.byteLength) {
      fmt = {
        audioFormat: view.getUint16(chunkStart, true),
        channels: view.getUint16(chunkStart + 2, true),
        sampleRate: view.getUint32(chunkStart + 4, true),
        bitsPerSample: view.getUint16(chunkStart + 14, true),
        blockAlign: view.getUint16(chunkStart + 12, true),
      };
    } else if (ascii(view, offset, 'data')) {
      dataOffset = chunkStart;
      dataSize = Math.min(chunkSize, Math.max(0, file.size - chunkStart));
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (!fmt || dataOffset < 0 || dataSize <= 0) return null;
  const supported = (fmt.audioFormat === 1 && [8, 16, 24, 32].includes(fmt.bitsPerSample)) ||
    (fmt.audioFormat === 3 && fmt.bitsPerSample === 32);
  if (!supported || fmt.channels < 1 || fmt.blockAlign < 1) return null;
  const totalFrames = Math.floor(dataSize / fmt.blockAlign);
  if (totalFrames < 1) return null;
  return {
    dataOffset,
    dataSize,
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    audioFormat: fmt.audioFormat,
    totalFrames,
    durationSec: totalFrames / fmt.sampleRate,
  };
}

export async function* iterateWavChunks(
  file: File,
  probe: WavProbe,
  framesPerChunk = 262144,
): AsyncGenerator<{ left: Float32Array; right: Float32Array; processedFrames: number }> {
  const bytesPerFrame = Math.floor(probe.dataSize / probe.totalFrames);
  const bytesPerSample = probe.bitsPerSample / 8;
  let frameOffset = 0;
  while (frameOffset < probe.totalFrames) {
    const count = Math.min(framesPerChunk, probe.totalFrames - frameOffset);
    const byteStart = probe.dataOffset + frameOffset * bytesPerFrame;
    const byteCount = count * bytesPerFrame;
    const bytes = new Uint8Array(await file.slice(byteStart, byteStart + byteCount).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const left = new Float32Array(count);
    const right = new Float32Array(count);

    for (let frame = 0; frame < count; frame++) {
      const base = frame * bytesPerFrame;
      for (let channel = 0; channel < 2; channel++) {
        const sourceChannel = Math.min(channel, probe.channels - 1);
        const pos = base + sourceChannel * bytesPerSample;
        let value = 0;
        if (probe.audioFormat === 3) {
          value = view.getFloat32(pos, true);
        } else if (probe.bitsPerSample === 8) {
          value = (view.getUint8(pos) - 128) / 128;
        } else if (probe.bitsPerSample === 16) {
          value = view.getInt16(pos, true) / 32768;
        } else if (probe.bitsPerSample === 24) {
          const raw = view.getUint8(pos) | (view.getUint8(pos + 1) << 8) | (view.getUint8(pos + 2) << 16);
          const signed = raw & 0x800000 ? raw - 0x1000000 : raw;
          value = signed / 8388608;
        } else if (probe.bitsPerSample === 32) {
          value = view.getInt32(pos, true) / 2147483648;
        }
        if (channel === 0) left[frame] = value;
        else right[frame] = value;
      }
    }

    frameOffset += count;
    yield { left, right, processedFrames: frameOffset };
  }
}
