import { useCallback, useEffect, useRef, useState } from "react";
import { api, type RunMeta, type StoredEvent, isFinal } from "./api.js";

/**
 * Load data and keep the last answer per key, so going back to a page shows it at once while
 * it reloads. `pollMs` reloads on a timer while the tab is visible.
 */
const cache = new Map<string, unknown>();

export interface Loaded<T> {
  data: T | undefined;
  error: Error | undefined;
  reload: () => void;
}

export function useLoad<T>(key: string | null, load: () => Promise<T>, opts: { pollMs?: number } = {}): Loaded<T> {
  const [data, setData] = useState<T | undefined>(() => (key ? (cache.get(key) as T | undefined) : undefined));
  const [error, setError] = useState<Error>();
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!key) return;
    let live = true;
    setData(cache.get(key) as T | undefined);
    const run = () =>
      loadRef.current().then(
        (d) => {
          if (!live) return;
          cache.set(key, d);
          setData(d);
          setError(undefined);
        },
        (e: Error) => live && setError(e),
      );
    void run();
    const timer = opts.pollMs
      ? setInterval(() => document.visibilityState === "visible" && void run(), opts.pollMs)
      : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [key, tick, opts.pollMs]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

export type Connection = "loading" | "live" | "reconnecting" | "done";

/**
 * A run's events: the whole list for a finished run, or a live SSE stream for one that is
 * still going. EventSource reconnects by itself and sends Last-Event-ID, so the server
 * resumes where the stream dropped.
 */
export function useRunEvents(initial: RunMeta | undefined): {
  events: StoredEvent[];
  meta: RunMeta | undefined;
  connection: Connection;
  error: Error | undefined;
} {
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [meta, setMeta] = useState(initial);
  const [connection, setConnection] = useState<Connection>("loading");
  const [error, setError] = useState<Error>();
  const id = initial?.id;
  const finalAtStart = initial ? isFinal(initial.state) : false;

  useEffect(() => setMeta(initial), [initial]);

  useEffect(() => {
    if (!id) return;
    setEvents([]);
    setConnection("loading");
    if (finalAtStart) {
      let live = true;
      api.events(id).then(
        (es) => {
          if (!live) return;
          setEvents(es);
          setConnection("done");
        },
        (e: Error) => live && setError(e),
      );
      return () => {
        live = false;
      };
    }

    const source = new EventSource(api.eventsUrl(id));
    let lastSeq = 0;
    source.addEventListener("open", () => setConnection("live"));
    source.addEventListener("run-event", (m) => {
      const e = JSON.parse((m as MessageEvent<string>).data) as StoredEvent;
      if (e.seq <= lastSeq) return;
      lastSeq = e.seq;
      setEvents((prev) => [...prev, e]);
      // A queued run sends its first event when it starts; the new state only comes with `end`.
      setMeta((m) => (m?.state === "queued" ? { ...m, state: "running", startedAt: e.at } : m));
      setConnection("live");
    });
    // A queued run that starts or stops waiting for the Claude plan's limit, for example.
    source.addEventListener("meta", (m) => {
      setMeta(JSON.parse((m as MessageEvent<string>).data) as RunMeta);
    });
    source.addEventListener("end", (m) => {
      setMeta(JSON.parse((m as MessageEvent<string>).data) as RunMeta);
      setConnection("done");
      source.close(); // otherwise EventSource reconnects to a finished stream
    });
    source.addEventListener("error", () => {
      setConnection(source.readyState === EventSource.CLOSED ? "done" : "reconnecting");
    });
    return () => source.close();
  }, [id, finalAtStart]);

  return { events, meta, connection, error };
}

/** The current time, ticking while `active`. */
export function useNow(active: boolean, everyMs = 100): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs]);
  return now;
}
