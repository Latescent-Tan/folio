type Priority = 'visible' | 'adjacent' | 'thumbnail';

interface Job {
  priority: Priority;
  run: (signal: AbortSignal) => Promise<void>;
  onError: (reason: unknown) => void;
  controller?: AbortController;
  removed: boolean;
}

export function isRenderCancellation(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'RenderingCancelledException' || name === 'AbortError';
}

/** Queue shared by the reader and its sidebar. At most two renders, one background job. */
export class PdfRenderQueue {
  private readonly pending: Job[] = [];
  private readonly running = new Set<Job>();
  private cancelIdle?: () => void;
  private resumeTimer?: ReturnType<typeof setTimeout>;
  private interacting = false;

  schedule(priority: Priority, run: Job['run'], onError: Job['onError']) {
    const job: Job = { priority, run, onError, removed: false };
    this.pending.push(job);
    this.pump();
    return () => {
      job.removed = true;
      const index = this.pending.indexOf(job);
      if (index !== -1) this.pending.splice(index, 1);
      job.controller?.abort();
      this.pump();
    };
  }

  setInteracting(active: boolean) {
    this.interacting = active;
    this.deferBackground();
  }

  deferBackground() {
    if (this.resumeTimer !== undefined) clearTimeout(this.resumeTimer);
    this.cancelIdle?.();
    for (const job of this.running) {
      if (job.priority !== 'visible') job.controller?.abort();
    }
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined;
      this.pump();
    }, 150);
  }

  clear() {
    this.pending.length = 0;
    for (const job of this.running) {
      job.removed = true;
      job.controller?.abort();
    }
    this.cancelIdle?.();
    if (this.resumeTimer !== undefined) clearTimeout(this.resumeTimer);
    this.resumeTimer = undefined;
    this.interacting = false;
  }

  private pump() {
    while (this.running.size < 2) {
      const index = this.pending.findIndex(job => job.priority === 'visible');
      if (index === -1) break;
      this.start(this.pending.splice(index, 1)[0]);
    }
    if (!this.pending.length || this.running.size || this.interacting || this.resumeTimer !== undefined) {
      this.cancelIdle?.();
      return;
    }
    if (this.cancelIdle) return;
    const startBackground = () => {
      this.cancelIdle = undefined;
      const next = this.pending.findIndex(job => job.priority === 'adjacent');
      const job = this.pending.splice(Math.max(0, next), 1)[0];
      if (job) this.start(job);
    };
    if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      const id = requestIdleCallback(startBackground, { timeout: 500 });
      this.cancelIdle = () => { cancelIdleCallback(id); this.cancelIdle = undefined; };
    } else {
      const id = setTimeout(startBackground, 16);
      this.cancelIdle = () => { clearTimeout(id); this.cancelIdle = undefined; };
    }
  }

  private start(job: Job) {
    const controller = new AbortController();
    job.controller = controller;
    this.running.add(job);
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return job.run(controller.signal);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && !isRenderCancellation(error)) job.onError(error);
    }).finally(() => {
      this.running.delete(job);
      // Interrupted background work can resume only while the same row is still mounted.
      if (!job.removed && controller.signal.aborted) this.pending.push(job);
      this.pump();
    });
  }
}
