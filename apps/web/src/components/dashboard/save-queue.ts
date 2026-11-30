/**
 * Runs writes one at a time and, while one is in flight, keeps only the newest value.
 * Autosave needs both: overlapping writes could land out of order (an older layout
 * overwriting a newer one), and each write must carry the revision the previous one returned.
 */
export function createLatestQueue<T>(write: (value: T) => Promise<void>, onError: (error: unknown, value: T) => void) {
  let pending: { value: T } | null = null;
  let running: Promise<void> | null = null;

  async function drain() {
    while (pending) {
      const { value } = pending;
      pending = null;
      try {
        await write(value);
      } catch (error) {
        onError(error, value);
      }
    }
    running = null;
  }

  return {
    /** Queues `value`, replacing anything not yet started; resolves once the queue is empty. */
    push(value: T): Promise<void> {
      pending = { value };
      running ??= drain();
      return running;
    },
    /** Drops a queued value that has not started yet. */
    clear() {
      pending = null;
    },
    /** Resolves once nothing is queued or in flight. */
    settled(): Promise<void> {
      return running ?? Promise.resolve();
    },
    /** True while a write is queued or in flight. */
    get busy() {
      return running !== null;
    },
  };
}
