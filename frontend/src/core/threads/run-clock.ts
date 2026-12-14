// The SDK keeps the reconnectable run ID in sessionStorage. A thread can
// have many runs, so a previous turn's start must never time the next turn.
const change = "deer-flow:run-clock";

export function readRunStart(threadId: string): number | null {
  if (typeof window === "undefined") return null;
  try {
    const run = window.sessionStorage.getItem(`lg:stream:${threadId}`);
    if (!run) return null;
    const entry = JSON.parse(
      window.sessionStorage.getItem(`deer-flow:run-clock:${threadId}`) ??
        "null",
    ) as { id?: string; start?: number } | null;
    return entry?.id === run &&
      typeof entry.start === "number" &&
      entry.start > 0 &&
      entry.start <= Date.now()
      ? entry.start
      : null;
  } catch {
    return null;
  }
}

export function rememberRunStart(
  threadId: string,
  runId: string,
  start: number,
) {
  if (typeof window === "undefined" || !Number.isFinite(start) || start <= 0)
    return;
  try {
    // A reconnect probe for an older run may resolve after the next send.
    if (
      window.sessionStorage.getItem(`lg:stream:${threadId}`) !== runId ||
      readRunStart(threadId) !== null
    )
      return;
    window.sessionStorage.setItem(
      `deer-flow:run-clock:${threadId}`,
      JSON.stringify({ id: runId, start: Math.min(start, Date.now()) }),
    );
    window.dispatchEvent(new Event(change));
  } catch {
    // A blocked storage API must not interrupt submission or stream recovery.
  }
}

export function subscribeRunClock(refresh: () => void) {
  window.addEventListener(change, refresh);
  return () => window.removeEventListener(change, refresh);
}
