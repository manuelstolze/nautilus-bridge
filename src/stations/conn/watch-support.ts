import { WATCHER_SUBJECT, type WatchEvent } from "../../shared/watch-events.ts";

// Small helpers that every part of the watcher uses.

export const WATCH = "watch";

export function defaultSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done();
    const onAbort = (): void => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function defaultOnSignal(handler: (signal: string) => void): () => void {
  const listener = (signal: NodeJS.Signals) => handler(signal);
  process.on("SIGINT", listener);
  process.on("SIGTERM", listener);
  process.on("SIGHUP", listener);
  process.on("SIGUSR1", listener);
  return () => {
    process.off("SIGINT", listener);
    process.off("SIGTERM", listener);
    process.off("SIGHUP", listener);
    process.off("SIGUSR1", listener);
  };
}

// Lets signal handlers run between the steps of a poll.
export function yieldToEvents(): Promise<void> {
  return new Promise((done) => setImmediate(done));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The subject of an event as standard output names it.
export function subjectName(event: WatchEvent): string {
  const { attributes } = event;
  return String(attributes["change.id"] ?? attributes["host.name"] ?? WATCHER_SUBJECT);
}
