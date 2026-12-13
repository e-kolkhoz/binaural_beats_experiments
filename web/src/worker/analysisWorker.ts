import { analyzeStereo, AnalysisParams, AnalysisResult } from '../dsp/analysis';
import { StreamingAnalyzer } from '../dsp/streaming';

interface RunMessage {
  type: 'run';
  left: Float32Array;
  right: Float32Array;
  params: AnalysisParams;
}

interface StreamInitMessage {
  type: 'streamInit';
  params: AnalysisParams;
  expectedSamples?: number;
}

interface StreamChunkMessage {
  type: 'streamChunk';
  left: Float32Array;
  right: Float32Array;
}

interface StreamFinishMessage {
  type: 'streamFinish';
}

type WorkerMessage = RunMessage | StreamInitMessage | StreamChunkMessage | StreamFinishMessage;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

let streamingAnalyzer: StreamingAnalyzer | null = null;

function transferableOf(result: AnalysisResult): Transferable[] {
  const buffers: Transferable[] = [
    result.frequencies.buffer,
    result.times.buffer,
    result.bbPower.buffer,
    result.amPower.buffer,
    result.bbSum.buffer,
    result.amSum.buffer,
  ];
  if (result.phasePower) buffers.push(result.phasePower.buffer);
  if (result.phaseSum) buffers.push(result.phaseSum.buffer);
  return buffers;
}

function postError(error: unknown): void {
  scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
}

scope.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === 'run') {
      const result = analyzeStereo(message.left, message.right, message.params, (stage, fraction) => {
        scope.postMessage({ type: 'progress', stage, fraction });
      });
      scope.postMessage({ type: 'result', result }, transferableOf(result));
    } else if (message.type === 'streamInit') {
      streamingAnalyzer = new StreamingAnalyzer(message.params, { expectedSamples: message.expectedSamples });
      scope.postMessage({ type: 'ready' });
    } else if (message.type === 'streamChunk') {
      if (!streamingAnalyzer) throw new Error('Потоковый анализ не инициализирован');
      const ack = streamingAnalyzer.pushChunk(message.left, message.right);
      scope.postMessage({ type: 'ack', ...ack });
    } else if (message.type === 'streamFinish') {
      if (!streamingAnalyzer) throw new Error('Потоковый анализ не инициализирован');
      const result = streamingAnalyzer.finish();
      streamingAnalyzer = null;
      scope.postMessage({ type: 'result', result }, transferableOf(result));
    }
  } catch (error) {
    postError(error);
  }
};
