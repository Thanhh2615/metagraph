/** Deduplicates concurrent async work by string key until the in-flight promise settles. */
export class SingleFlight<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  /** Joins an existing in-flight task for the key or starts a new one. */
  run(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const execution = (async (): Promise<T> => task())();
    const managed = execution.finally(() => {
      if (this.inFlight.get(key) === managed) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, managed);
    return managed;
  }

  /** Returns true when a task for the given key is currently in flight. */
  has(key: string): boolean {
    return this.inFlight.has(key);
  }

  /** Returns the number of distinct keys currently in flight. */
  size(): number {
    return this.inFlight.size;
  }
}
