import './styles.css';
import type { AnalysisResult } from './dsp/analysis';
import { generatePreset, PresetId } from './dsp/synth';
import { AnalysisClient } from './worker/analysisClient';
import { DEFAULT_DISPLAY, DisplayOptions, exportCompositePng, heatmapGeometry, nearestSample, renderHeatmap, renderSpectrum, spectrumGeometry } from './ui/plots';
import { initScienceModal } from './ui/modal';
import { analyzeAudioFile, StreamingParams } from './audio/fileStream';
import { probeMp3 } from './audio/mp3Slicer';
import { probeWav } from './audio/wavSlicer';

interface MemoryAudioSource {
  kind: 'memory';
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  name: string;
  isMono: boolean;
}

interface FileAudioSource {
  kind: 'file';
  file: File;
  name: string;
  sampleRate?: number;
  durationSec?: number;
  isMono?: boolean;
  formatLabel: string;
}

type AudioSourceData = MemoryAudioSource | FileAudioSource;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Не найден элемент #${id}`);
  return found as T;
}

const fileInput = element<HTMLInputElement>('audioFile');
const fileDrop = element<HTMLElement>('fileDrop');
const playButton = element<HTMLButtonElement>('playButton');
const sourceName = element<HTMLDivElement>('sourceName');
const sourceMeta = element<HTMLDivElement>('sourceMeta');
const lowcutInput = element<HTMLInputElement>('lowcut');
const highcutInput = element<HTMLInputElement>('highcut');
const minFreqInput = element<HTMLInputElement>('minFreq');
const maxFreqInput = element<HTMLInputElement>('maxFreq');
const fftSizeSelect = element<HTMLSelectElement>('fftSize');
const speedModeSelect = element<HTMLSelectElement>('speedMode');
const computePhaseInput = element<HTMLInputElement>('computePhase');
const analyzeButton = element<HTMLButtonElement>('analyzeButton');
const cancelButton = element<HTMLButtonElement>('cancelButton');
const saveButton = element<HTMLButtonElement>('saveButton');
const progressBar = element<HTMLProgressElement>('progress');
const statusText = element<HTMLSpanElement>('status');
const summary = element<HTMLElement>('summary');
const heatmapScaleSelect = element<HTMLSelectElement>('heatmapScaleSelect');
const spectrumScaleSelect = element<HTMLSelectElement>('spectrumScaleSelect');
const normSelect = element<HTMLSelectElement>('normSelect');
const inspector = element<HTMLDivElement>('inspector');
const plotsGrid = element<HTMLElement>('plotsGrid');

const heatmaps = {
  bb: element<HTMLCanvasElement>('bbHeatmap'),
  am: element<HTMLCanvasElement>('amHeatmap'),
  phase: element<HTMLCanvasElement>('phaseHeatmap'),
};
const spectra = {
  bb: element<HTMLCanvasElement>('bbSpectrum'),
  am: element<HTMLCanvasElement>('amSpectrum'),
  phase: element<HTMLCanvasElement>('phaseSpectrum'),
};

let source: AudioSourceData | null = null;
let result: AnalysisResult | null = null;
let hover: { timeSec: number; freqHz: number } | undefined;
let renderQueued = false;
let audioContext: AudioContext | null = null;
let playbackSource: AudioBufferSourceNode | null = null;
let playbackGain: GainNode | null = null;
let playbackAudio: HTMLAudioElement | null = null;
let playbackObjectUrl: string | null = null;
let analysisCounter = 0;
const client = new AnalysisClient();


function setStatus(text: string, fraction?: number): void {
  statusText.textContent = text;
  if (fraction !== undefined) progressBar.value = Math.max(0, Math.min(1, fraction));
}

function displayOptions(): DisplayOptions {
  return {
    ...DEFAULT_DISPLAY,
    heatmapScale: heatmapScaleSelect.value === 'linear' ? 'linear' : 'db',
    spectrumScale: spectrumScaleSelect.value === 'db' ? 'db' : 'linear',
    norm: normSelect.value === 'independent' ? 'independent' : 'shared',
  };
}

function controlParams(): StreamingParams {
  const lowcut = Number(lowcutInput.value);
  const highcut = Number(highcutInput.value);
  const minFreq = Number(minFreqInput.value);
  const maxFreq = Number(maxFreqInput.value);
  if (!(lowcut > 0) || !(highcut > lowcut)) {
    throw new Error('Должно выполняться условие 0 < lowcut < highcut');
  }
  if (!(minFreq >= 0) || !(maxFreq > minFreq)) throw new Error('Диапазон частот графика задан неверно');
  const fftValue = fftSizeSelect.value;
  return {
    lowcut,
    highcut,
    minFreq,
    maxFreq,
    fftSize: fftValue === 'auto' ? 'auto' : Number(fftValue),
    speedMode: speedModeSelect.value === 'original' ? 'original' : 'fast',
    computePhase: computePhaseInput.checked,
  };
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  if (minutes > 0) return `${minutes}:${String(secs).padStart(2, '0')}`;
  return `${seconds.toFixed(1)} с`;
}

function formatPower(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value >= 1e-3 || value === 0 ? value.toExponential(3) : value.toExponential(2);
}

function renderSummary(): void {
  if (!result) {
    summary.hidden = true;
    return;
  }
  summary.innerHTML = `
    <div class="metric"><div class="label">Пик BB + AM</div><div class="value">${result.bbPeakFreq.toFixed(2)} Гц</div></div>
    <div class="metric"><div class="label">Пик AM</div><div class="value">${result.amPeakFreq.toFixed(2)} Гц</div></div>
    <div class="metric"><div class="label">Контраст BB/AM на пике</div><div class="value">${result.bbToAmAtBbPeakDb.toFixed(1)} дБ</div></div>
    ${result.phasePeakFreq !== undefined ? `<div class="metric"><div class="label">Пик фазового BB</div><div class="value">${result.phasePeakFreq.toFixed(2)} Гц</div></div>` : ''}
    <div class="metric"><div class="label">Расчёт</div><div class="value">${result.computeMs.toFixed(0)} мс</div></div>
    <div class="metric"><div class="label">Длительность</div><div class="value">${formatDuration(result.duration)}</div></div>
    <div class="metric"><div class="label">Параметры</div><div class="value">f_s ${result.effectiveSampleRate.toFixed(0)} Гц${result.decimationFactor > 1 ? ` · M=${result.decimationFactor}` : ''} · FFT ${result.nperseg} · ${result.segmentCount} сегм.</div></div>
    ${result.isMono ? '<div class="mono-warning">Каналы совпадают: это моно-сигнал, поэтому бинауральные биения физически невозможны.</div>' : ''}
  `;
  summary.hidden = false;
}

function renderAll(): void {
  if (!result) return;
  const display = displayOptions();
  const hasPhase = Boolean(result.phasePower && result.phaseSum);
  plotsGrid.classList.toggle('three-columns', hasPhase);
  document.querySelectorAll('.phase-card').forEach((node) => {
    (node as HTMLElement).hidden = !hasPhase;
  });
  renderHeatmap(heatmaps.bb, result, 'bb', display, hover);
  renderHeatmap(heatmaps.am, result, 'am', display, hover);
  if (hasPhase) renderHeatmap(heatmaps.phase, result, 'phase', display, hover);
  renderSpectrum(spectra.bb, result, 'bb', display, hover?.freqHz);
  renderSpectrum(spectra.am, result, 'am', display, hover?.freqHz);
  if (hasPhase) renderSpectrum(spectra.phase, result, 'phase', display, hover?.freqHz);
  renderSummary();
  saveButton.disabled = false;
}

function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderAll();
  });
}

function updateInspectorFromHeatmap(): void {
  if (!result || !hover) {
    inspector.textContent = 'Наведите курсор на тепловую карту или спектр';
    return;
  }
  const sample = nearestSample(result, hover.timeSec, hover.freqHz);
  const ratio = 10 * Math.log10((sample.bb + 1e-30) / (sample.am + 1e-30));
  const phaseText = sample.phase !== undefined ? ` · Phase ${formatPower(sample.phase)}` : '';
  inspector.textContent = `t ${sample.time.toFixed(2)} с · f ${sample.frequency.toFixed(2)} Гц · BB+AM ${formatPower(sample.bb)} · AM ${formatPower(sample.am)} · BB/AM ${ratio.toFixed(1)} дБ${phaseText}`;
}

function updateInspectorFromSpectrum(freqHz: number): void {
  if (!result) return;
  let index = 0;
  for (let i = 1; i < result.frequencies.length; i++) {
    if (Math.abs(result.frequencies[i] - freqHz) < Math.abs(result.frequencies[index] - freqHz)) index = i;
  }
  const phaseText = result.phaseSum ? ` · PhaseΣ ${formatPower(result.phaseSum[index])}` : '';
  inspector.textContent = `f ${result.frequencies[index].toFixed(2)} Гц · BB+AMΣ ${formatPower(result.bbSum[index])} · AMΣ ${formatPower(result.amSum[index])}${phaseText}`;
}

function attachPlotInteractions(): void {
  (['bb', 'am', 'phase'] as const).forEach((kind) => {
    const canvas = heatmaps[kind];
    canvas.addEventListener('mousemove', (event) => {
      if (!result) return;
      const rect = canvas.getBoundingClientRect();
      const geom = heatmapGeometry(rect.width, rect.height);
      const plotW = rect.width - geom.left - geom.right;
      const plotH = rect.height - geom.top - geom.bottom;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x < geom.left || x > geom.left + plotW || y < geom.top || y > geom.top + plotH) return;
      const tMin = result.times[0];
      const tMax = result.times[result.times.length - 1];
      const fMin = result.frequencies[0];
      const fMax = result.frequencies[result.frequencies.length - 1];
      hover = {
        timeSec: tMin + (x - geom.left) / plotW * (tMax - tMin),
        freqHz: fMax - (y - geom.top) / plotH * (fMax - fMin),
      };
      updateInspectorFromHeatmap();
      scheduleRender();
    });
    canvas.addEventListener('mouseleave', () => {
      hover = undefined;
      updateInspectorFromHeatmap();
      scheduleRender();
    });
  });

  (['bb', 'am', 'phase'] as const).forEach((kind) => {
    const canvas = spectra[kind];
    canvas.addEventListener('mousemove', (event) => {
      if (!result) return;
      const rect = canvas.getBoundingClientRect();
      const geom = spectrumGeometry(rect.width, rect.height);
      const plotW = rect.width - geom.left - geom.right;
      const x = event.clientX - rect.left;
      if (x < geom.left || x > geom.left + plotW) return;
      const fMin = result.frequencies[0];
      const fMax = result.frequencies[result.frequencies.length - 1];
      const freqHz = fMin + (x - geom.left) / plotW * (fMax - fMin);
      hover = { timeSec: result.times[Math.floor(result.times.length / 2)], freqHz };
      updateInspectorFromSpectrum(freqHz);
      scheduleRender();
    });
    canvas.addEventListener('mouseleave', () => {
      hover = undefined;
      updateInspectorFromHeatmap();
      scheduleRender();
    });
  });
}

async function ensureAudioContext(): Promise<AudioContext> {
  if (!audioContext) audioContext = new AudioContext();
  if (audioContext.state === 'suspended') await audioContext.resume();
  return audioContext;
}

function stopPlayback(): void {
  if (playbackSource) {
    playbackSource.onended = null;
    try { playbackSource.stop(); } catch { /* already stopped */ }
    playbackSource.disconnect();
    playbackSource = null;
  }
  if (playbackGain) {
    playbackGain.disconnect();
    playbackGain = null;
  }
  if (playbackAudio) {
    playbackAudio.pause();
    playbackAudio.currentTime = 0;
    playbackAudio.src = '';
    playbackAudio = null;
  }
  if (playbackObjectUrl) {
    URL.revokeObjectURL(playbackObjectUrl);
    playbackObjectUrl = null;
  }
  playButton.textContent = 'Слушать';
}

async function togglePlayback(): Promise<void> {
  if (!source) return;
  if (playbackSource || playbackAudio) {
    stopPlayback();
    return;
  }

  if (source.kind === 'file') {
    playbackObjectUrl = URL.createObjectURL(source.file);
    const audio = new Audio(playbackObjectUrl);
    audio.volume = 0.5;
    audio.onended = () => stopPlayback();
    playbackAudio = audio;
    playButton.textContent = 'Стоп';
    try {
      await audio.play();
    } catch (error) {
      stopPlayback();
      setStatus(`Не удалось воспроизвести файл: ${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }

  const context = await ensureAudioContext();
  const buffer = context.createBuffer(2, source.left.length, source.sampleRate);
  buffer.getChannelData(0).set(source.left);
  buffer.getChannelData(1).set(source.right);
  const node = context.createBufferSource();
  const gain = context.createGain();
  gain.gain.value = 0.5;
  node.buffer = buffer;
  node.connect(gain);
  gain.connect(context.destination);
  node.onended = () => stopPlayback();
  playbackSource = node;
  playbackGain = gain;
  playButton.textContent = 'Стоп';
  node.start();
}

function setSource(data: AudioSourceData): void {
  stopPlayback();
  source = data;
  result = null;
  saveButton.disabled = true;
  sourceName.textContent = data.name;
  if (data.kind === 'memory') {
    const duration = data.left.length / data.sampleRate;
    sourceMeta.textContent = `${formatDuration(duration)} · ${data.sampleRate.toFixed(0)} Гц · ${data.isMono ? 'моно' : 'стерео'}`;
  } else {
    const sizeMb = data.file.size / 1024 / 1024;
    const details = [
      `${sizeMb >= 100 ? sizeMb.toFixed(0) : sizeMb.toFixed(1)} МБ`,
      data.formatLabel,
    ];
    if (data.durationSec) details.push(`≈${formatDuration(data.durationSec)}`);
    if (data.sampleRate) details.push(`${data.sampleRate.toFixed(0)} Гц`);
    sourceMeta.textContent = details.join(' · ');
  }
  analyzeButton.disabled = false;
  playButton.disabled = false;
}

async function runAnalysis(): Promise<void> {
  if (!source) return;
  let params: StreamingParams;
  try {
    params = controlParams();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error));
    return;
  }
  const currentSource = source;
  const runId = ++analysisCounter;
  analyzeButton.disabled = true;
  cancelButton.disabled = false;
  saveButton.disabled = true;
  setStatus('Запуск анализа…', 0);
  try {
    let next: AnalysisResult;
    if (currentSource.kind === 'memory') {
      if (params.highcut >= currentSource.sampleRate / 2) {
        throw new Error(`Должно выполняться условие highcut < ${currentSource.sampleRate / 2} Гц`);
      }
      next = await client.run(currentSource.left, currentSource.right, { ...params, sampleRate: currentSource.sampleRate }, (stage, fraction) => {
        setStatus(`${stage}: ${(fraction * 100).toFixed(0)}%`, fraction);
      });
    } else {
      const streamed = await analyzeAudioFile(
        currentSource.file,
        params,
        client,
        (stage, fraction) => setStatus(`${stage}: ${(fraction * 100).toFixed(0)}%`, fraction),
        () => runId !== analysisCounter,
      );
      next = streamed.result;
      if (source === currentSource) {
        currentSource.sampleRate = streamed.sampleRate;
        currentSource.durationSec = streamed.durationSec;
        currentSource.isMono = streamed.isMono;
        const sizeMb = currentSource.file.size / 1024 / 1024;
        sourceMeta.textContent = `${sizeMb >= 100 ? sizeMb.toFixed(0) : sizeMb.toFixed(1)} МБ · ${currentSource.formatLabel} · ${formatDuration(streamed.durationSec)} · ${streamed.sampleRate.toFixed(0)} Гц · ${streamed.isMono ? 'моно' : 'стерео'}`;
      }
    }
    if (runId !== analysisCounter) return;
    result = next;
    hover = undefined;
    setStatus(`Готово за ${next.computeMs.toFixed(0)} мс`, 1);
    renderAll();
  } catch (error) {
    if (runId !== analysisCounter) return;
    if (error instanceof Error && error.name === 'AbortError') {
      setStatus('Анализ отменён', 0);
    } else {
      setStatus(`Ошибка: ${error instanceof Error ? error.message : String(error)}`, 0);
    }
  } finally {
    if (runId === analysisCounter) {
      analyzeButton.disabled = false;
      cancelButton.disabled = true;
    }
  }
}

async function loadFile(file: File): Promise<void> {
  setStatus(`Проверка ${file.name}…`, 0);
  try {
    const [wav, mp3] = await Promise.all([probeWav(file), probeMp3(file)]);
    const extension = file.name.includes('.') ? file.name.split('.').pop()!.toUpperCase() : 'аудио';
    const formatLabel = wav ? 'WAV' : mp3 ? 'MP3' : extension;
    setSource({
      kind: 'file',
      file,
      name: file.name,
      sampleRate: wav?.sampleRate ?? mp3?.sampleRate,
      durationSec: wav?.durationSec ?? mp3?.estimatedDurationSec,
      formatLabel,
    });
    await runAnalysis();
  } catch (error) {
    setStatus(`Не удалось открыть аудио: ${error instanceof Error ? error.message : String(error)}`, 0);
  }
}

function initEvents(): void {
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void loadFile(file);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((name) => fileDrop.addEventListener(name, (event) => {
    event.preventDefault();
    fileDrop.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach((name) => fileDrop.addEventListener(name, (event) => {
    event.preventDefault();
    fileDrop.classList.remove('dragover');
  }));
  fileDrop.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) void loadFile(file);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      const presetId = button.dataset.preset as PresetId;
      const generated = generatePreset(presetId);
      setSource({ ...generated, kind: 'memory', isMono: false });
      void runAnalysis();
    });
  });

  playButton.addEventListener('click', () => void togglePlayback());
  analyzeButton.addEventListener('click', () => void runAnalysis());
  cancelButton.addEventListener('click', () => {
    analysisCounter++;
    client.cancel();
    cancelButton.disabled = true;
    analyzeButton.disabled = !source;
    setStatus('Анализ отменён', 0);
  });
  saveButton.addEventListener('click', () => {
    if (!result || !source) return;
    exportCompositePng(result, displayOptions(), {
      sourceName: source.name,
      paramsText: `BPF ${lowcutInput.value}–${highcutInput.value} Гц · FFT ${result.nperseg} · ${result.decimationFactor > 1 ? 'быстрый режим' : 'точный режим'}`,
    });
  });
  heatmapScaleSelect.addEventListener('change', renderAll);
  spectrumScaleSelect.addEventListener('change', renderAll);
  normSelect.addEventListener('change', renderAll);
  window.addEventListener('resize', scheduleRender);
}

initScienceModal();
initEvents();
attachPlotInteractions();
