/**
 * Runs `send` at most once per `intervalMs`: at once when idle, else once at
 * the end of the interval. `send` reads the latest state itself, so the calls
 * folded into one lose nothing.
 */
export class Throttle {
  private last = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly send: () => void;
  private readonly intervalMs: number;

  constructor(send: () => void, intervalMs: number) {
    this.send = send;
    this.intervalMs = intervalMs;
  }

  call(): void {
    if (this.timer) return;
    const wait = this.last + this.intervalMs - Date.now();
    if (wait <= 0) this.run();
    else this.timer = setTimeout(() => this.run(), wait);
  }

  /** Send what is pending now, if anything is. */
  flush(): void {
    if (this.timer) this.run();
  }

  private run(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.last = Date.now();
    this.send();
  }
}
