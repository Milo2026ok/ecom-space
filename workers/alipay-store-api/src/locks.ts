/**
 * Worker 实例内串行锁：按 key 串行化读改写，避免同一 isolate 内的并发竞态。
 * 跨 isolate 仍由 D1 条件更新 + 唯一索引兜底，因此锁只是第一道防线。
 */
const keyLocks = new Map<string, Promise<void>>();

export async function withKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  keyLocks.set(key, chained);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (keyLocks.get(key) === chained) {
      keyLocks.delete(key);
    }
  }
}
