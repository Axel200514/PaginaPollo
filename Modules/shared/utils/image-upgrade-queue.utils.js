import { NetworkService } from "../../core/services/network.service.js";

export function canDirectLoadGridImage(sampleUrl) {
  if (!sampleUrl || typeof sampleUrl !== "string") return false;
  return Boolean(NetworkService.getAdaptiveConfig().directSampleInGrid && !NetworkService.isSlowNetwork());
}

export function canAutoUpgradeImage(targetUrl, baseUrl) {
  if (!targetUrl || !baseUrl || targetUrl === baseUrl) return false;
  return Boolean(NetworkService.getAdaptiveConfig().upgradeGridToSample && !NetworkService.isSlowNetwork());
}

export function settleWithTimeout(promise, cb, ms = 300) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb();
  };
  const timer = setTimeout(finish, ms);
  if (promise && typeof promise.then === "function") {
    promise.then(finish, finish);
  } else {
    finish();
  }
}

export class TaskQueue {
  constructor({ getMaxConcurrent, slotTimeoutMs = 8000, isPaused = null, onIdle = null }) {
    this.getMaxConcurrent = getMaxConcurrent;
    this.slotTimeoutMs = slotTimeoutMs;
    this.isPausedFn = isPaused;
    this.onIdle = onIdle;
    this.active = 0;
    this.queue = [];
  }

  hasPending() {
    return this.active > 0 || this.queue.length > 0;
  }

  isPaused() {
    if (!this.isPausedFn) return false;
    try { return Boolean(this.isPausedFn()); } catch { return false; }
  }

  flush() {
    const pending = this.queue.splice(0);
    for (const item of pending) {
      if (typeof item?.onSkip === "function") {
        try { item.onSkip(); } catch {}
      }
    }
  }

  enqueue(task) {
    if (!task) return;
    if (this.getMaxConcurrent() <= 0) {
      if (typeof task.onSkip === "function") {
        try { task.onSkip(); } catch {}
      }
      return;
    }
    if (task.priority) {
      this.queue.unshift(task);
    } else {
      this.queue.push(task);
    }
    this.drain();
  }

  drain() {
    const maxConcurrent = this.getMaxConcurrent();
    if (maxConcurrent <= 0) {
      this.flush();
      return;
    }
    if (this.isPaused()) return;

    while (this.active < maxConcurrent && this.queue.length > 0 && !this.isPaused()) {
      const next = this.queue.shift();
      if (typeof next?.run !== "function") continue;
      if (typeof next.shouldRun === "function" && !next.shouldRun()) {
        if (typeof next.onSkip === "function") {
          try { next.onSkip(); } catch {}
        }
        continue;
      }

      this.active += 1;
      let finished = false;
      let timer = null;

      const done = () => {
        if (finished) return;
        finished = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        this.active = Math.max(0, this.active - 1);
        this.drain();
      };

      if (this.slotTimeoutMs > 0) {
        timer = setTimeout(() => {
          timer = null;
          if (typeof next.onTimeout === "function") {
            try { next.onTimeout(); } catch {}
          }
          done();
        }, this.slotTimeoutMs);
      }

      try { next.run(done); } catch { done(); }
    }

    if (!this.hasPending() && typeof this.onIdle === "function") {
      try { this.onIdle(); } catch {}
    }
  }
}
