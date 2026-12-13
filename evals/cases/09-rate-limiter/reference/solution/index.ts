export interface LimiterOptions {
  capacity: number;
  refillPerSecond: number;
  now?: () => number;
}

const positive = (x: unknown): x is number => typeof x === "number" && x > 0;

export class RateLimiter {
  private readonly capacity: number;
  private readonly rate: number;
  private readonly now: () => number;
  private tokens: number;
  private last: number;

  constructor(options: LimiterOptions) {
    if (!positive(options.capacity) || !positive(options.refillPerSecond)) {
      throw new RangeError("capacity and refillPerSecond must be positive numbers");
    }
    this.capacity = options.capacity;
    this.rate = options.refillPerSecond;
    this.now = options.now ?? Date.now;
    this.tokens = options.capacity;
    this.last = this.now();
  }

  private refill(): void {
    const t = this.now();
    if (t > this.last) {
      this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.rate);
      this.last = t;
    }
  }

  private checkCost(cost: number): void {
    if (!positive(cost) || cost > this.capacity) throw new RangeError(`Invalid cost: ${cost}`);
  }

  tryTake(cost = 1): boolean {
    this.checkCost(cost);
    this.refill();
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  available(): number {
    this.refill();
    return this.tokens;
  }

  msUntil(cost = 1): number {
    this.checkCost(cost);
    this.refill();
    if (this.tokens >= cost) return 0;
    return Math.ceil(((cost - this.tokens) / this.rate) * 1000);
  }
}
