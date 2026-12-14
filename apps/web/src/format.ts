import type { Clause } from "@specloop/core";

export const num = (n: number) => n.toLocaleString("en-US");

export const tokenSum = (t: { input: number; output: number }) => t.input + t.output;

/** 00:14 or, with tenths, 00:14.2. Hours appear only when needed: 1:02:03. */
export function clock(ms: number, tenths = false): string {
  const total = Math.max(0, ms) / 1000;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = tenths ? s.toFixed(1).padStart(4, "0") : String(Math.floor(s)).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const shortId = (id: string) => id.slice(0, 8);

/** "claude-opus-5-5" → "Claude Opus 5.5". Unknown names come back as they are. */
export function modelName(model: string | undefined): string {
  if (!model) return "Unknown model";
  if (model === "scripted") return "Scripted";
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (!m) return model;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  return `Claude ${family} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A clause as one sentence: "Given …, when …, then …". */
export function clauseSentence(c: Clause): string {
  return c.gwt ? `Given ${c.gwt.given}, when ${c.gwt.when}, then ${c.gwt.then}` : c.text;
}

/** A clock time today, for when a limit resets: "15:00". */
export const timeOfDay = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** A share Claude Code reports either as 0–1 or as 0–100, as a whole percentage: "80%". */
export const percent = (share: number) => `${Math.round(share <= 1 ? share * 100 : share)}%`;

export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
