import type { AnalysisResult } from '../dsp/analysis';
import { MAGMA } from './colormaps';

export interface DisplayOptions {
  heatmapScale: 'db' | 'linear';
  spectrumScale: 'db' | 'linear';
  norm: 'shared' | 'independent';
  dynamicRangeDb: number;
}

export type ChannelKind = 'bb' | 'am' | 'phase';

export interface HoverPoint {
  timeSec: number;
  freqHz: number;
}

export const DEFAULT_DISPLAY: DisplayOptions = { heatmapScale: 'db', spectrumScale: 'linear', norm: 'shared', dynamicRangeDb: 60 };

const COLORS = {
  bg: '#151820',
  panel: '#1a1d24',
  text: '#d8dbe2',
  muted: '#8b91a0',
  grid: '#303642',
  bb: '#ff9f6d',
  am: '#4f8cff',
  phase: '#6fe3a5',
  crosshair: '#f3f5f8',
};

export function heatmapGeometry(width: number, height: number) {
  return { left: 58, right: 78, top: 34, bottom: 40, width, height };
}

function setupCanvas(canvas: HTMLCanvasElement, logicalWidth?: number, logicalHeight?: number) {
  const width = logicalWidth ?? (canvas.clientWidth || 800);
  const height = logicalHeight ?? (canvas.clientHeight || 320);
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const pixelWidth = Math.max(1, Math.round(width * dpr));
  const pixelHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function powerOf(result: AnalysisResult, kind: ChannelKind): Float32Array | undefined {
  if (kind === 'bb') return result.bbPower;
  if (kind === 'am') return result.amPower;
  return result.phasePower;
}

function sumOf(result: AnalysisResult, kind: ChannelKind): Float64Array | undefined {
  if (kind === 'bb') return result.bbSum;
  if (kind === 'am') return result.amSum;
  return result.phaseSum;
}

function maxValue(values: ArrayLike<number>): number {
  let out = 0;
  for (let i = 0; i < values.length; i++) if (values[i] > out) out = values[i];
  return out;
}

function sharedMaximum(result: AnalysisResult): number {
  return Math.max(maxValue(result.bbPower), maxValue(result.amPower), 1e-300);
}

function sharedSumMaximum(result: AnalysisResult): number {
  return Math.max(maxValue(result.bbSum), maxValue(result.amSum), 1e-300);
}

function normalizedPower(value: number, maximum: number, display: DisplayOptions): number {
  if (!(maximum > 0)) return 0;
  if (display.heatmapScale === 'linear') return Math.min(1, Math.max(0, value / maximum));
  const db = 10 * Math.log10((value + maximum * 1e-12) / maximum);
  return Math.min(1, Math.max(0, (db + display.dynamicRangeDb) / display.dynamicRangeDb));
}

function titleOf(kind: ChannelKind): string {
  if (kind === 'bb') return 'BB + AM = L·R';
  if (kind === 'am') return 'AM = (L²+R²)/2';
  return 'Чистый BB (фазовый)';
}

function colorOf(kind: ChannelKind): string {
  if (kind === 'bb') return COLORS.bb;
  if (kind === 'am') return COLORS.am;
  return COLORS.phase;
}

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const candidates = [1, 2, 5, 10];
  for (const candidate of candidates) {
    if (candidate * power >= raw) return candidate * power;
  }
  return 10 * power;
}

function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: CanvasTextAlign = 'left', color = COLORS.muted): void {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

export function renderHeatmap(
  canvas: HTMLCanvasElement,
  result: AnalysisResult,
  kind: ChannelKind,
  display: DisplayOptions = DEFAULT_DISPLAY,
  hover?: HoverPoint,
  logicalWidth?: number,
  logicalHeight?: number,
): void {
  const data = powerOf(result, kind);
  if (!data) {
    const { ctx, width, height } = setupCanvas(canvas, logicalWidth, logicalHeight);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, height);
    drawText(ctx, 'Канал не рассчитан', width / 2, height / 2, 'center', COLORS.text);
    return;
  }

  const { ctx, width, height } = setupCanvas(canvas, logicalWidth, logicalHeight);
  const geom = heatmapGeometry(width, height);
  const plotW = width - geom.left - geom.right;
  const plotH = height - geom.top - geom.bottom;
  const rows = result.frequencies.length;
  const cols = result.times.length;
  const maximum = kind === 'phase' || display.norm === 'independent'
    ? Math.max(maxValue(data), 1e-300)
    : sharedMaximum(result);

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.font = '12px system-ui, sans-serif';
  drawText(ctx, titleOf(kind), geom.left, 17, 'left', COLORS.text);

  const offscreen = document.createElement('canvas');
  offscreen.width = cols;
  offscreen.height = rows;
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) throw new Error('Canvas 2D недоступен');
  const image = offCtx.createImageData(cols, rows);
  for (let y = 0; y < rows; y++) {
    const sourceRow = rows - 1 - y;
    for (let x = 0; x < cols; x++) {
      const normalized = normalizedPower(data[sourceRow * cols + x], maximum, display);
      const color = MAGMA[Math.min(255, Math.max(0, Math.round(normalized * 255)))];
      const index = (y * cols + x) * 4;
      image.data[index] = color[0];
      image.data[index + 1] = color[1];
      image.data[index + 2] = color[2];
      image.data[index + 3] = 255;
    }
  }
  offCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(offscreen, geom.left, geom.top, plotW, plotH);

  const fMin = result.frequencies[0];
  const fMax = result.frequencies[result.frequencies.length - 1];
  const tMin = result.times[0];
  const tMax = result.times[result.times.length - 1];
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.strokeRect(geom.left + 0.5, geom.top + 0.5, plotW - 1, plotH - 1);

  const fStep = niceStep(fMax - fMin, 5);
  ctx.font = '11px system-ui, sans-serif';
  for (let f = Math.ceil(fMin / fStep) * fStep; f <= fMax + 1e-9; f += fStep) {
    const y = geom.top + plotH - (f - fMin) / (fMax - fMin) * plotH;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(geom.left - 4, y);
    ctx.lineTo(geom.left, y);
    ctx.stroke();
    drawText(ctx, f.toFixed(fStep < 1 ? 1 : 0), geom.left - 8, y, 'right');
  }
  drawText(ctx, 'Гц', 15, geom.top + plotH / 2, 'center');

  const tStep = niceStep(Math.max(1e-9, tMax - tMin), 6);
  for (let t = Math.ceil(tMin / tStep) * tStep; t <= tMax + 1e-9; t += tStep) {
    const x = geom.left + (t - tMin) / Math.max(1e-9, tMax - tMin) * plotW;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(x, geom.top + plotH);
    ctx.lineTo(x, geom.top + plotH + 4);
    ctx.stroke();
    drawText(ctx, t.toFixed(tStep < 1 ? 1 : 0), x, geom.top + plotH + 15, 'center');
  }
  drawText(ctx, 'время, с', geom.left + plotW / 2, height - 9, 'center');

  const barX = geom.left + plotW + 18;
  const barW = 12;
  for (let y = 0; y < plotH; y++) {
    const color = MAGMA[Math.round((1 - y / Math.max(1, plotH - 1)) * 255)];
    ctx.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
    ctx.fillRect(barX, geom.top + y, barW, 1.5);
  }
  ctx.strokeStyle = COLORS.grid;
  ctx.strokeRect(barX + 0.5, geom.top + 0.5, barW, plotH - 1);
  if (display.heatmapScale === 'db') {
    drawText(ctx, '0 дБ', barX + barW + 7, geom.top, 'left');
    drawText(ctx, `−${display.dynamicRangeDb / 2}`, barX + barW + 7, geom.top + plotH / 2, 'left');
    drawText(ctx, `−${display.dynamicRangeDb}`, barX + barW + 7, geom.top + plotH, 'left');
  } else {
    drawText(ctx, 'max', barX + barW + 7, geom.top, 'left');
    drawText(ctx, '0.5', barX + barW + 7, geom.top + plotH / 2, 'left');
    drawText(ctx, '0', barX + barW + 7, geom.top + plotH, 'left');
  }

  if (hover && hover.timeSec >= tMin && hover.timeSec <= tMax && hover.freqHz >= fMin && hover.freqHz <= fMax) {
    const x = geom.left + (hover.timeSec - tMin) / Math.max(1e-9, tMax - tMin) * plotW;
    const y = geom.top + plotH - (hover.freqHz - fMin) / Math.max(1e-9, fMax - fMin) * plotH;
    ctx.strokeStyle = COLORS.crosshair;
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.moveTo(x, geom.top);
    ctx.lineTo(x, geom.top + plotH);
    ctx.moveTo(geom.left, y);
    ctx.lineTo(geom.left + plotW, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

export function spectrumGeometry(width: number, height: number) {
  return { left: 58, right: 18, top: 34, bottom: 40, width, height };
}

export function renderSpectrum(
  canvas: HTMLCanvasElement,
  result: AnalysisResult,
  kind: ChannelKind,
  display: DisplayOptions = DEFAULT_DISPLAY,
  hoverFreq?: number,
  logicalWidth?: number,
  logicalHeight?: number,
): void {
  const data = sumOf(result, kind);
  const { ctx, width, height } = setupCanvas(canvas, logicalWidth, logicalHeight);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.font = '12px system-ui, sans-serif';
  drawText(ctx, `Суммарный спектр: ${titleOf(kind)}`, 58, 17, 'left', COLORS.text);
  if (!data) {
    drawText(ctx, 'Канал не рассчитан', width / 2, height / 2, 'center', COLORS.text);
    return;
  }

  const geom = spectrumGeometry(width, height);
  const plotW = width - geom.left - geom.right;
  const plotH = height - geom.top - geom.bottom;
  const fMin = result.frequencies[0];
  const fMax = result.frequencies[result.frequencies.length - 1];
  const maximum = (kind === 'bb' || kind === 'am') && display.norm === 'shared'
    ? sharedSumMaximum(result)
    : Math.max(maxValue(data), 1e-300);
  const yOf = (value: number) => {
    if (display.spectrumScale === 'linear') return geom.top + plotH - Math.min(1, value / maximum) * plotH;
    const db = 10 * Math.log10((value + maximum * 1e-12) / maximum);
    const clipped = Math.max(-display.dynamicRangeDb, db);
    return geom.top + (clipped / -display.dynamicRangeDb) * plotH;
  };
  const xOf = (frequency: number) => geom.left + (frequency - fMin) / Math.max(1e-9, fMax - fMin) * plotW;

  ctx.strokeStyle = COLORS.grid;
  ctx.strokeRect(geom.left + 0.5, geom.top + 0.5, plotW - 1, plotH - 1);
  ctx.font = '11px system-ui, sans-serif';
  const range = fMax - fMin;
  const fStep = range <= 60 ? (range <= 25 ? 2 : 5) : 10;
  for (let f = Math.ceil(fMin / fStep) * fStep; f <= fMax + 1e-9; f += fStep) {
    const x = xOf(f);
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(x, geom.top);
    ctx.lineTo(x, geom.top + plotH);
    ctx.stroke();
    drawText(ctx, f.toFixed(fStep < 1 ? 1 : 0), x, geom.top + plotH + 15, 'center');
  }
  drawText(ctx, 'частота, Гц', geom.left + plotW / 2, height - 9, 'center');

  for (let i = 0; i <= 4; i++) {
    const fraction = i / 4;
    const y = geom.top + fraction * plotH;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(geom.left, y);
    ctx.lineTo(geom.left + plotW, y);
    ctx.stroke();
    const label = display.spectrumScale === 'db'
      ? `${Math.round(-fraction * display.dynamicRangeDb)} дБ`
      : (1 - fraction).toFixed(2);
    drawText(ctx, label, geom.left - 8, y, 'right');
  }

  ctx.strokeStyle = colorOf(kind);
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < data.length; i++) {
    const x = xOf(result.frequencies[i]);
    const y = yOf(data[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  let peakIndex = 0;
  for (let i = 1; i < data.length; i++) if (data[i] > data[peakIndex]) peakIndex = i;
  const peakX = xOf(result.frequencies[peakIndex]);
  const peakY = yOf(data[peakIndex]);
  ctx.fillStyle = colorOf(kind);
  ctx.beginPath();
  ctx.arc(peakX, peakY, 4, 0, 2 * Math.PI);
  ctx.fill();
  drawText(ctx, `max: ${result.frequencies[peakIndex].toFixed(1)} Гц`, geom.left + plotW, 17, 'right', colorOf(kind));

  if (hoverFreq !== undefined && hoverFreq >= fMin && hoverFreq <= fMax) {
    const x = xOf(hoverFreq);
    ctx.strokeStyle = COLORS.crosshair;
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.moveTo(x, geom.top);
    ctx.lineTo(x, geom.top + plotH);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

export function nearestSample(result: AnalysisResult, timeSec: number, freqHz: number) {
  let timeIndex = 0;
  for (let i = 1; i < result.times.length; i++) {
    if (Math.abs(result.times[i] - timeSec) < Math.abs(result.times[timeIndex] - timeSec)) timeIndex = i;
  }
  let freqIndex = 0;
  for (let i = 1; i < result.frequencies.length; i++) {
    if (Math.abs(result.frequencies[i] - freqHz) < Math.abs(result.frequencies[freqIndex] - freqHz)) freqIndex = i;
  }
  const cols = result.times.length;
  const index = freqIndex * cols + timeIndex;
  return {
    time: result.times[timeIndex],
    frequency: result.frequencies[freqIndex],
    bb: result.bbPower[index],
    am: result.amPower[index],
    phase: result.phasePower?.[index],
  };
}

export interface CompositeMeta {
  sourceName: string;
  paramsText: string;
}

export function exportCompositePng(result: AnalysisResult, display: DisplayOptions, meta: CompositeMeta): void {
  const hasPhase = Boolean(result.phasePower && result.phaseSum);
  const columns = hasPhase ? 3 : 2;
  const width = hasPhase ? 2400 : 1800;
  const plotW = Math.floor((width - 84) / columns);
  const heatH = Math.round(plotW * 0.85);
  const specH = 420;
  const height = 145 + heatH + 20 + specH + 70;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен');
  ctx.fillStyle = '#111318';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = COLORS.text;
  ctx.font = '700 34px system-ui, sans-serif';
  ctx.fillText('BW Detector — отчёт спектрального анализа', 42, 52);
  ctx.font = '20px system-ui, sans-serif';
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(`${meta.sourceName} · ${meta.paramsText}`, 42, 86);

  const kinds: ChannelKind[] = hasPhase ? ['bb', 'am', 'phase'] : ['bb', 'am'];
  kinds.forEach((kind, column) => {
    const heat = document.createElement('canvas');
    renderHeatmap(heat, result, kind, display, undefined, plotW, heatH);
    ctx.drawImage(heat, 42 + column * plotW, 145, plotW, heatH);
    const spectrum = document.createElement('canvas');
    renderSpectrum(spectrum, result, kind, display, undefined, plotW, specH);
    ctx.drawImage(spectrum, 42 + column * plotW, 145 + heatH + 20, plotW, specH);
  });

  ctx.fillStyle = COLORS.muted;
  ctx.font = '17px system-ui, sans-serif';
  ctx.fillText(`Пик BB+AM: ${result.bbPeakFreq.toFixed(2)} Гц · пик AM: ${result.amPeakFreq.toFixed(2)} Гц · контраст BB/AM: ${result.bbToAmAtBbPeakDb.toFixed(1)} дБ`, 42, height - 34);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'bw-detector-report.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}
