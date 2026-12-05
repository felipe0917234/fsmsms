'use strict';
const { sleep } = require('./util');

/** Token bucket simples: `capacity` chamadas em rajada, depois 1 a cada `refillMs`. */
class RateLimiter {
  constructor(capacity, refillMs) {
    this.capacity = capacity; this.refillMs = refillMs;
    this.tokens = capacity; this.last = Date.now(); this.queue = Promise.resolve();
  }
  _refill() {
    const now = Date.now();
    const add = (now - this.last) / this.refillMs;
    if (add > 0) { this.tokens = Math.min(this.capacity, this.tokens + add); this.last = now; }
  }
  take() {
    const run = async () => {
      this._refill();
      if (this.tokens < 1) { await sleep(Math.ceil((1 - this.tokens) * this.refillMs)); this._refill(); }
      this.tokens -= 1;
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}
module.exports = { RateLimiter };
