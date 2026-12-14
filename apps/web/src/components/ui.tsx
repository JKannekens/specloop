import type { ReactNode } from "react";
import { API, ApiError, OfflineError, type RunState } from "../api.js";

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#7CB7FF" strokeWidth={size > 30 ? 1.5 : 2} strokeLinecap="round" aria-hidden="true">
      <path d="M4 12a8 8 0 0 1 14-5.3" />
      <path d="M20 12a8 8 0 0 1-14 5.3" />
      <path d="M18 3v4h-4" />
      <path d="M6 21v-4h4" />
    </svg>
  );
}

const STATE_CHIP: Record<RunState, { label: string; color: string; icon?: ReactNode }> = {
  queued: {
    label: "Queued",
    color: "",
    icon: <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="3" fill="none" stroke="#9AA3AF" strokeWidth="1.5" /></svg>,
  },
  running: {
    label: "Running",
    color: "blue",
    icon: <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="4" fill="#7CB7FF" /></svg>,
  },
  passed: { label: "✓ Passed", color: "green" },
  failed: { label: "✗ Failed", color: "orange" },
  blocked: { label: "⊘ Blocked", color: "orange" },
  "tests-incomplete": { label: "! Tests incomplete", color: "yellow" },
  "budget-exceeded": { label: "! Budget reached", color: "yellow" },
  "agent-stopped": { label: "! Claude declined", color: "yellow" },
  "rate-limited": { label: "! Plan limit reached", color: "yellow" },
  stopped: {
    label: "Stopped",
    color: "",
    icon: <svg width="8" height="8" aria-hidden="true"><rect width="8" height="8" rx="1" fill="#C3C9D1" /></svg>,
  },
  interrupted: { label: "◌ Interrupted", color: "" },
  crashed: { label: "✗ Crashed", color: "orange" },
};

export function StateChip({ state, children }: { state: RunState; children?: ReactNode }) {
  const c = STATE_CHIP[state] ?? { label: state, color: "" };
  return (
    <span className={`chip ${c.color}`}>
      {c.icon}
      {children ?? c.label}
    </span>
  );
}

export function Stat({ label, value, note, color }: { label: string; value: ReactNode; note?: ReactNode; color?: string }) {
  return (
    <div className="panel stat">
      <div className="label">{label}</div>
      <div className="value" style={color ? { color } : undefined}>
        {value}
      </div>
      {note !== undefined && <div className="note">{note}</div>}
    </div>
  );
}

export function Bar({ value, color, thick }: { value: number; color?: string; thick?: boolean }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div className={`bar${thick ? " thick" : ""}`} aria-hidden="true">
      <div style={{ width: `${pct}%`, ...(color ? { background: color } : {}) }} />
    </div>
  );
}

/** What to show when a request failed: the server is down, or it said no. */
export function ErrorCard({ error, retry }: { error: Error; retry?: () => void }) {
  if (error instanceof OfflineError) {
    return (
      <div className="card" role="alert">
        <span className="chip orange">Server offline</span>
        <div className="headline">{error.message}</div>
        <div className="body">Start it from the repo root:</div>
        <div className="cmd">pnpm -r build && pnpm --filter @specloop/server start</div>
        <div className="body dim">
          The dashboard looks for it at <span className="mono">{API}</span>. Set <span className="mono">VITE_SPECLOOP_API</span> to use another address.
        </div>
        {retry && (
          <div>
            <button type="button" className="btn" onClick={retry}>
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }
  if (isMissingCredentials(error)) return <ClaudeUnavailable message={error.message} />;
  return (
    <div className="card" role="alert">
      <span className="chip orange">{error instanceof ApiError && error.status === 404 ? "Not found" : "Error"}</span>
      <div className="body">{error.message}</div>
      {retry && (
        <div>
          <button type="button" className="btn" onClick={retry}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

/** The server refuses Claude runs when it has no credentials, and says so mentioning `ant auth login`. */
export const isMissingCredentials = (e: Error) => e instanceof ApiError && /ant auth login/.test(e.message);

export function ClaudeUnavailable({ message }: { message: string }) {
  return (
    <div className="card" role="alert">
      <span className="chip yellow">Claude unavailable</span>
      <div className="headline">No Claude credentials found on the server</div>
      <div className="body">
        Sign in once with the Anthropic CLI on the machine running the server, or set an API key there. The demo still works without either.
      </div>
      <div className="cmd">ant auth login</div>
      <div className="body dim">{message}</div>
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <div className="dim" role="status">
      Loading {what}…
    </div>
  );
}
