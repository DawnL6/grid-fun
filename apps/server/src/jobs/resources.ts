const MAX_API_RSS_BYTES = 512 * 1024 * 1024;
const MAX_EVENT_LOOP_LAG_MS = 200;

/** Protects API responsiveness before admitting another CPU-heavy job. */
export function canStartGeneration(rssBytes: number, eventLoopLagMs: number) {
  return rssBytes < MAX_API_RSS_BYTES && eventLoopLagMs < MAX_EVENT_LOOP_LAG_MS;
}
