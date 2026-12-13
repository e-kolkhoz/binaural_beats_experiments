export interface Mp3Probe {
  dataOffset: number;
  sampleRate: number;
  samplesPerFrame: number;
  channels: number;
  bitrateKbps: number;
  estimatedDurationSec: number;
}

export interface Mp3Chunk {
  bytes: ArrayBuffer;
  warmupSamplesAtSourceRate: number;
  bodySamplesAtSourceRate: number;
  byteEnd: number;
}

interface FrameHeader {
  version: 1 | 2 | 2.5;
  sampleRate: number;
  samplesPerFrame: number;
  channels: number;
  bitrateKbps: number;
  frameLength: number;
}

const BITRATE_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATE_MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const BASE_SAMPLE_RATES = [44100, 48000, 32000];

function parseFrameHeader(bytes: Uint8Array, offset: number): FrameHeader | null {
  if (offset + 4 > bytes.length) return null;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  if (versionBits === 1 || layerBits !== 1) return null;
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5;
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
  const bitrateKbps = (version === 1 ? BITRATE_MPEG1_L3 : BITRATE_MPEG2_L3)[bitrateIndex];
  const baseRate = BASE_SAMPLE_RATES[sampleRateIndex];
  const sampleRate = version === 1 ? baseRate : version === 2 ? baseRate / 2 : baseRate / 4;
  const padding = (b2 >> 1) & 1;
  const samplesPerFrame = version === 1 ? 1152 : 576;
  const coefficient = version === 1 ? 144 : 72;
  const frameLength = Math.floor(coefficient * bitrateKbps * 1000 / sampleRate) + padding;
  if (frameLength < 24) return null;
  const channels = ((b3 >> 6) & 0x03) === 3 ? 1 : 2;
  return { version, sampleRate, samplesPerFrame, channels, bitrateKbps, frameLength };
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  return true;
}

function findSequence(bytes: Uint8Array): { localOffset: number; header: FrameHeader } | null {
  for (let pos = 0; pos + 4 < bytes.length; pos++) {
    const first = parseFrameHeader(bytes, pos);
    if (!first) continue;
    let cursor = pos;
    let count = 0;
    while (count < 4) {
      const header = parseFrameHeader(bytes, cursor);
      if (!header || header.sampleRate !== first.sampleRate) break;
      cursor += header.frameLength;
      count++;
      if (cursor >= bytes.length) break;
    }
    if (count >= 4 || (count >= 2 && cursor >= bytes.length)) {
      return { localOffset: pos, header: first };
    }
  }
  return null;
}

function u32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function metadataInfo(bytes: Uint8Array, frameOffset: number, header: FrameHeader): { isMetadata: boolean; frameCount?: number } {
  const end = Math.min(bytes.length, frameOffset + header.frameLength, frameOffset + 220);
  let tagOffset = -1;
  let tag = '';
  for (const candidate of ['Xing', 'Info', 'VBRI']) {
    for (let pos = frameOffset + 4; pos + 4 <= end; pos++) {
      if (asciiAt(bytes, pos, candidate)) {
        tagOffset = pos;
        tag = candidate;
        break;
      }
    }
    if (tagOffset >= 0) break;
  }
  if (tagOffset < 0) return { isMetadata: false };
  if ((tag === 'Xing' || tag === 'Info') && tagOffset + 16 <= bytes.length) {
    const flags = u32be(bytes, tagOffset + 4);
    if ((flags & 1) !== 0) return { isMetadata: true, frameCount: u32be(bytes, tagOffset + 8) };
  }
  if (tag === 'VBRI' && tagOffset + 18 <= bytes.length) {
    return { isMetadata: true, frameCount: u32be(bytes, tagOffset + 14) };
  }
  return { isMetadata: true };
}

export async function probeMp3(file: File): Promise<Mp3Probe | null> {
  const firstSize = Math.min(file.size, 65536);
  if (firstSize < 32) return null;
  let bytes = new Uint8Array(await file.slice(0, firstSize).arrayBuffer());
  let baseOffset = 0;

  if (bytes.length >= 10 && asciiAt(bytes, 0, 'ID3')) {
    const id3Size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    baseOffset = 10 + id3Size + ((bytes[5] & 0x10) !== 0 ? 10 : 0);
    if (baseOffset >= file.size) return null;
    const size = Math.min(file.size - baseOffset, 65536);
    bytes = new Uint8Array(await file.slice(baseOffset, baseOffset + size).arrayBuffer());
  }

  const found = findSequence(bytes);
  if (!found) return null;
  let dataOffset = baseOffset + found.localOffset;
  const header = found.header;
  const frameEnd = Math.min(bytes.length, found.localOffset + header.frameLength);
  if (frameEnd - found.localOffset === header.frameLength) {
    const metadata = metadataInfo(bytes, found.localOffset, header);
    if (metadata.isMetadata) dataOffset += header.frameLength;
    const audioBytes = Math.max(0, file.size - dataOffset);
    let estimatedDurationSec = audioBytes / (header.bitrateKbps * 1000 / 8);
    if (metadata.isMetadata && metadata.frameCount) {
      estimatedDurationSec = metadata.frameCount * header.samplesPerFrame / header.sampleRate;
    }
    return {
      dataOffset,
      sampleRate: header.sampleRate,
      samplesPerFrame: header.samplesPerFrame,
      channels: header.channels,
      bitrateKbps: header.bitrateKbps,
      estimatedDurationSec,
    };
  }

  return {
    dataOffset,
    sampleRate: header.sampleRate,
    samplesPerFrame: header.samplesPerFrame,
    channels: header.channels,
    bitrateKbps: header.bitrateKbps,
    estimatedDurationSec: Math.max(0, file.size - dataOffset) / (header.bitrateKbps * 1000 / 8),
  };
}

interface ScannedFrame {
  offset: number;
  length: number;
}

function scanFrames(bytes: Uint8Array, sampleRate: number, absoluteOffset: number): ScannedFrame[] {
  const frames: ScannedFrame[] = [];
  let pos = 0;
  while (pos + 4 < bytes.length) {
    const header = parseFrameHeader(bytes, pos);
    if (header && header.sampleRate === sampleRate && pos + header.frameLength <= bytes.length) {
      frames.push({ offset: absoluteOffset + pos, length: header.frameLength });
      pos += header.frameLength;
    } else {
      pos++;
    }
  }
  return frames;
}

function copyFrames(window: Uint8Array, frames: ScannedFrame[], absoluteWindowStart: number, out: Uint8Array, outOffset: number): number {
  let written = outOffset;
  for (const frame of frames) {
    const local = frame.offset - absoluteWindowStart;
    out.set(window.subarray(local, local + frame.length), written);
    written += frame.length;
  }
  return written;
}

export async function* iterateMp3Chunks(file: File, probe: Mp3Probe, targetChunkBytes = 4 * 1024 * 1024): AsyncGenerator<Mp3Chunk> {
  const WARMUP_FRAMES = 8;
  const TAIL_FRAMES = 4;
  let effectiveFileEnd = file.size;
  if (file.size >= 128) {
    const tailTag = new Uint8Array(await file.slice(file.size - 128, file.size).arrayBuffer());
    if (asciiAt(tailTag, 0, 'TAG')) effectiveFileEnd -= 128;
  }

  let cursor = probe.dataOffset;
  const warmupHistory: Uint8Array[] = [];
  while (cursor < effectiveFileEnd) {
    const windowStart = cursor;
    const windowEnd = Math.min(effectiveFileEnd, cursor + targetChunkBytes + 65536);
    const window = new Uint8Array(await file.slice(windowStart, windowEnd).arrayBuffer());
    const frames = scanFrames(window, probe.sampleRate, windowStart).filter((frame) => frame.offset < effectiveFileEnd);
    if (frames.length === 0) break;

    let bodyCount = 0;
    let bodyBytes = 0;
    while (bodyCount < frames.length && (bodyBytes < targetChunkBytes || bodyCount === 0)) {
      bodyBytes += frames[bodyCount].length;
      bodyCount++;
    }
    const bodyFrames = frames.slice(0, bodyCount);
    const tailFrames = frames.slice(bodyCount, bodyCount + TAIL_FRAMES);
    if (bodyFrames.length === 0) break;

    const warmupBytesLength = warmupHistory.reduce((sum, frame) => sum + frame.length, 0);
    const totalBytes = warmupBytesLength + bodyBytes + tailFrames.reduce((sum, frame) => sum + frame.length, 0);
    const combined = new Uint8Array(totalBytes);
    let written = 0;
    for (const warmupFrame of warmupHistory) {
      combined.set(warmupFrame, written);
      written += warmupFrame.length;
    }
    written = copyFrames(window, bodyFrames, windowStart, combined, written);
    copyFrames(window, tailFrames, windowStart, combined, written);

    const warmupFrames = warmupHistory.length;
    const byteEnd = bodyFrames[bodyFrames.length - 1].offset + bodyFrames[bodyFrames.length - 1].length;
    yield {
      bytes: combined.buffer,
      warmupSamplesAtSourceRate: warmupFrames * probe.samplesPerFrame,
      bodySamplesAtSourceRate: bodyFrames.length * probe.samplesPerFrame,
      byteEnd,
    };

    const recent = bodyFrames.slice(-WARMUP_FRAMES);
    for (const frame of recent) {
      const local = frame.offset - windowStart;
      warmupHistory.push(window.slice(local, local + frame.length));
    }
    while (warmupHistory.length > WARMUP_FRAMES) warmupHistory.shift();
    if (byteEnd <= cursor) break;
    cursor = byteEnd;
  }
}
