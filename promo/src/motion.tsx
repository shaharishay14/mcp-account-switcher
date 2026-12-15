import type { CSSProperties, ReactNode } from "react";
import { Easing, interpolate, useCurrentFrame } from "remotion";

// Motion rules from the landing page (site/style.css):
// easing cubic-bezier(0.22, 1, 0.36, 1), opacity 0 -> 1, copy rises 12px,
// media scales 0.98 -> 1, hero entrances 0.8 s, other reveals 1 s,
// 0.1 s between sibling cards. No blur, rotation, sideways travel or bounce.
export const FPS = 30;
export const EASE = Easing.bezier(0.22, 1, 0.36, 1);
export const HERO = Math.round(0.8 * FPS); // 24 frames
export const REVEAL = 1 * FPS; // 30 frames
export const STAGGER = Math.round(0.1 * FPS); // 3 frames

export const C = {
  ink: "#191919",
  muted: "#6f6e69",
  faint: "#a3a29d",
  line: "#ebeae7",
  soft: "#f7f6f3",
  gray: "#efeeeb",
  ring: "#e2e1dd",
  green: "#2f7d4f",
  greenBg: "#e6f3ea",
  amber: "#9a6200",
  amberBg: "#fbf0d9",
  red: "#c4302b",
  redBg: "#fbe4e2",
  shadow: "0 0 0 1px rgba(15,15,15,.08), 0 24px 48px -24px rgba(15,15,15,.35)",
  font: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, "DejaVu Sans Mono", monospace',
};

/** 0 -> 1 progress between `start` and `start + dur`, with the project easing. */
export const progress = (frame: number, start: number, dur: number) =>
  interpolate(frame, [start, start + dur], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE,
  });

type RiseProps = { at?: number; dur?: number; travel?: number; style?: CSSProperties; children: ReactNode };

/** Copy, mixed groups and cards: fade in while rising 12px. */
export const Rise = ({ at = 0, dur = REVEAL, travel = 12, style, children }: RiseProps) => {
  const t = progress(useCurrentFrame(), at, dur);
  return <div style={{ opacity: t, transform: `translateY(${(1 - t) * travel}px)`, ...style }}>{children}</div>;
};

/** Standalone media: fade in while scaling 0.98 -> 1, no travel. */
export const Grow = ({ at = 0, dur = REVEAL, style, children }: Omit<RiseProps, "travel">) => {
  const t = progress(useCurrentFrame(), at, dur);
  return <div style={{ opacity: t, transform: `scale(${0.98 + 0.02 * t})`, ...style }}>{children}</div>;
};


/** Characters of `text` shown so far, typing at `cps` characters per second from `start`. */
export const typed = (frame: number, text: string, start: number, cps = 28) =>
  text.slice(0, Math.max(0, Math.floor(((frame - start) / FPS) * cps)));
