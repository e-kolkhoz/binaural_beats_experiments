import type { AnalysisParams, AnalysisResult } from '../dsp/analysis';

type ProgressCallback = (stage: string, fraction: number) => void;

interface Pending<T> {
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

export class AnalysisClient {
  private worker: Worker | null = null;
  private pendingRun: Pending<AnalysisResult> | null = null;
  private pendingReady: Pending<void> | null = null;
  private pendingChunk: Pending<{ processedSamples: number; segmentCount: number }> | null = null;
  private pendingFinish: Pending<AnalysisResult> | null = null;
  private progressCallback: ProgressCallback | undefined;

  run(left: Float32Array, right: Float32Array, params: AnalysisParams, onProgress?: ProgressCallback): Promise<AnalysisResult> {
    this.cancel();
    const leftCopy = Float32Array.from(left);
    const rightCopy = Float32Array.from(right);
    const worker = this.createWorker();
    this.progressCallback = onProgress;

    return new Promise<AnalysisResult>((resolve, reject) => {
      this.pendingRun = { resolve, reject };
      worker.postMessage(
        { type: 'run', left: leftCopy, right: rightCopy, params },
        [leftCopy.buffer, rightCopy.buffer],
      );
    });
  }

  startStream(params: AnalysisParams, expectedSamples?: number): Promise<void> {
    this.cancel();
    const worker = this.createWorker();
    return new Promise<void>((resolve, reject) => {
      this.pendingReady = { resolve, reject };
      worker.postMessage({ type: 'streamInit', params, expectedSamples });
    });
  }

  pushStreamChunk(left: Float32Array, right: Float32Array): Promise<{ processedSamples: number; segmentCount: number }> {
    const worker = this.requireWorker();
    if (this.pendingChunk) return Promise.reject(new Error('Предыдущий аудиочанк ещё обрабатывается'));
    return new Promise((resolve, reject) => {
      this.pendingChunk = { resolve, reject };
      worker.postMessage({ type: 'streamChunk', left, right }, [left.buffer, right.buffer]);
    });
  }

  finishStream(): Promise<AnalysisResult> {
    const worker = this.requireWorker();
    return new Promise<AnalysisResult>((resolve, reject) => {
      this.pendingFinish = { resolve, reject };
      worker.postMessage({ type: 'streamFinish' });
    });
  }

  cancel(): void {
    const error = new Error('Анализ отменён');
    error.name = 'AbortError';
    this.rejectPending(error);
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.progressCallback = undefined;
  }

  private createWorker(): Worker {
    const worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
    worker.onerror = (event) => {
      this.rejectPending(new Error(event.message || 'Ошибка вычислительного worker'));
      this.cleanupWorker();
    };
    return worker;
  }

  private requireWorker(): Worker {
    if (!this.worker) throw new Error('Потоковый worker не запущен');
    return this.worker;
  }

  private handleMessage(message: any): void {
    if (message.type === 'progress') {
      this.progressCallback?.(message.stage, message.fraction);
      return;
    }
    if (message.type === 'error') {
      this.rejectPending(new Error(message.message));
      this.cleanupWorker();
      return;
    }
    if (message.type === 'ready' && this.pendingReady) {
      const pending = this.pendingReady;
      this.pendingReady = null;
      pending.resolve();
      return;
    }
    if (message.type === 'ack' && this.pendingChunk) {
      const pending = this.pendingChunk;
      this.pendingChunk = null;
      pending.resolve({ processedSamples: message.processedSamples, segmentCount: message.segmentCount });
      return;
    }
    if (message.type === 'result') {
      const pending = this.pendingFinish ?? this.pendingRun;
      this.pendingFinish = null;
      this.pendingRun = null;
      this.progressCallback = undefined;
      this.cleanupWorker();
      pending?.resolve(message.result as AnalysisResult);
    }
  }

  private rejectPending(error: Error): void {
    const pending = [this.pendingRun, this.pendingReady, this.pendingChunk, this.pendingFinish];
    this.pendingRun = null;
    this.pendingReady = null;
    this.pendingChunk = null;
    this.pendingFinish = null;
    for (const item of pending) item?.reject(error);
  }

  private cleanupWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
