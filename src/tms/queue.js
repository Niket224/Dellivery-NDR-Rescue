import { setTimeout as sleep } from 'node:timers/promises';

// One dispatcher per API key in this process. All attempts consume quota.
const queues = new Map();
export function queueFor(key) {
  if (!queues.has(key)) queues.set(key, new RequestQueue());
  return queues.get(key);
}

export class RequestQueue {
  #reads = [];
  #writes = [];
  #background = [];
  #wake;
  #starts = [];
  #blockedUntil = 0;
  #running = false;
  #consecutiveWrites = 0;

  constructor(now = Date.now, wait = sleep) {
    this.now = now;
    this.wait = wait;
  }

  pause(ms) {
    this.#blockedUntil = Math.max(this.#blockedUntil, this.now() + ms);
  }

  submit(write, run, background=false) {
    return new Promise((resolve, reject) => {
      const jobs = background ? this.#background : write ? this.#writes : this.#reads;
      jobs.push({ run, resolve, reject });
      if (!background) this.#wake?.();
      if (!this.#running) void this.#drain();
    });
  }

  async #drain() {
    this.#running = true;
    while (this.#writes.length || this.#reads.length || this.#background.length) {
      const now = this.now();
      while (this.#starts[0] <= now - 60_000) this.#starts.shift();
      const quotaReset = this.#starts.length >= 30 ? this.#starts[0] + 60_000 : 0;
      const delay = Math.max(this.#blockedUntil, quotaReset) - now;
      if (delay > 0) {
        await this.wait(Math.min(delay, 2_147_483_647));
        continue; // Choose the next job after waiting so writes can jump ahead.
      }
      // Leave six starts available for interactive reads and writes. A customer
      // can interrupt this soft wait, but never the hard quota or Retry-After.
      if (!this.#reads.length && !this.#writes.length && this.#starts.length>=24) {
        const ms=this.#starts[0]+60000-now;
        const controller=new AbortController();
        this.#wake=()=>controller.abort();
        try {
          await Promise.race([this.wait(ms,undefined,{signal:controller.signal}),
            new Promise(resolve=>controller.signal.addEventListener('abort',resolve,{once:true}))]);
        } catch (e) { if (!controller.signal.aborted) throw e; }
        finally { this.#wake=undefined; }
        continue;
      }
      // Fairness between interactive writes and reads.
      const write = this.#writes.length && (!this.#reads.length || this.#consecutiveWrites < 4);
      const job = write ? this.#writes.shift() : this.#reads.shift() ?? this.#background.shift();
      this.#consecutiveWrites = write ? this.#consecutiveWrites + 1 : 0;
      this.#starts.push(now);
      try {
        job.resolve(await job.run());
      } catch (error) {
        job.reject(error);
      }
    }
    this.#running = false;
  }
}
