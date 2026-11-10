/**
 * In-process per-key mutex. Each key owns a promise chain; `run` executes `fn`
 * only after all previously scheduled work for that key has settled. Used to
 * serialize ingests, deletes, and manual edits of the same resource.
 */
export class KeyedMutex {
  private chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(() => fn());
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.chains.get(key) === tail) {
        this.chains.delete(key);
      }
    }
  }
}
