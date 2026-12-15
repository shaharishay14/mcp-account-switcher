import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Sequence, interpolate, useCurrentFrame } from "remotion";
import { LOGOS } from "./logos";
import { C, Grow, HERO, Rise, STAGGER, progress, typed } from "./motion";

// Scene timing in frames (30 fps), in the landing page's black-and-white look.
const SCENES = {
  hook: { from: 0, len: 100 },
  pain: { from: 100, len: 120 },
  hero: { from: 220, len: 120 },
  orbit: { from: 340, len: 255 },
  chat: { from: 595, len: 210 },
  table: { from: 805, len: 200 },
  add: { from: 1005, len: 120 },
  features: { from: 1125, len: 120 },
  outro: { from: 1245, len: 135 },
};
export const PROMO_FRAMES = SCENES.outro.from + SCENES.outro.len;

const FADE = 8; // opacity-only crossfade between scenes
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/* ---------- building blocks ---------- */

const Scene = ({ len, last, children }: { len: number; last?: boolean; children: ReactNode }) => {
  const f = useCurrentFrame();
  const out = last ? 1 : interpolate(f, [len - FADE, len], [1, 0], clamp);
  const inn = interpolate(f, [0, FADE], [0, 1], clamp);
  return <AbsoluteFill style={{ opacity: Math.min(inn, out), alignItems: "center", justifyContent: "center" }}>{children}</AbsoluteFill>;
};

/** White page with a soft warm light that drifts slowly, and faint dashed rings turning in the corners. */
const Background = () => {
  const f = useCurrentFrame();
  const x = 50 + Math.sin(f / 90) * 12;
  const y = 40 + Math.cos(f / 110) * 8;
  return (
    <AbsoluteFill style={{ background: `radial-gradient(1100px 700px at ${x}% ${y}%, #f6f5f1 0%, #ffffff 65%)` }}>
      <svg width="1920" height="1080" style={{ position: "absolute", inset: 0 }}>
        {[
          [1920, 1080],
          [0, 0],
        ].map(([cx, cy], k) =>
          [260, 380, 500].map((r, i) => (
            <circle
              key={`${k}-${r}`}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={C.ring}
              strokeDasharray="4 10"
              strokeWidth={1.5}
              opacity={0.8}
              transform={`rotate(${(i % 2 ? -1 : 1) * f * 0.08} ${cx} ${cy})`}
            />
          )),
        )}
      </svg>
    </AbsoluteFill>
  );
};

const h1: CSSProperties = { fontSize: 150, lineHeight: 1.02, letterSpacing: "-0.05em", fontWeight: 700, margin: 0, textAlign: "center" };
const h2: CSSProperties = { fontSize: 96, lineHeight: 1.06, letterSpacing: "-0.045em", fontWeight: 700, margin: 0, textAlign: "center" };

const Logo = ({ name, size = 40 }: { name: string; size?: number }) => {
  const l = LOGOS[name];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flex: "none", display: "block" }}>
      <path fill={l.fill} d={l.d} />
    </svg>
  );
};

const Mark = ({ size = 44 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ flex: "none" }}>
    <rect width="24" height="24" rx="6" fill={C.ink} />
    <path d="M7 9h9m-3-3 3 3-3 3M17 15H8m3-3-3 3 3 3" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Tile = ({ name, size = 92, glow = 0 }: { name: string; size?: number; glow?: number }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: size * 0.28,
      background: "#fff",
      display: "grid",
      placeItems: "center",
      boxShadow: `0 0 0 1px rgba(15,15,15,.06), 0 10px 26px -12px rgba(15,15,15,.3), 0 0 0 ${glow * 12}px rgba(63,207,142,${0.25 * glow})`,
    }}
  >
    <Logo name={name} size={size * 0.48} />
  </div>
);

type State = "ok" | "warn" | "bad";
const STATE: Record<State, { fg: string; bg: string }> = {
  ok: { fg: C.green, bg: C.greenBg },
  warn: { fg: C.amber, bg: C.amberBg },
  bad: { fg: C.red, bg: C.redBg },
};
const StateChip = ({ state, children, size = 28 }: { state: State; children: ReactNode; size?: number }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      gap: size * 0.35,
      padding: `${size * 0.22}px ${size * 0.6}px`,
      borderRadius: 999,
      fontSize: size,
      fontWeight: 550,
      color: STATE[state].fg,
      background: STATE[state].bg,
      whiteSpace: "nowrap",
    }}
  >
    <span style={{ width: size * 0.32, height: size * 0.32, borderRadius: 99, background: STATE[state].fg }} />
    {children}
  </span>
);

const Chip = ({ on, children, size = 24 }: { on?: boolean; children: ReactNode; size?: number }) => (
  <span
    style={{
      fontWeight: 550,
      fontSize: size,
      borderRadius: 999,
      padding: `${size * 0.12}px ${size * 0.55}px`,
      background: on ? C.ink : C.gray,
      color: on ? "#fff" : C.muted,
      whiteSpace: "nowrap",
    }}
  >
    {children}
  </span>
);

const Button = ({ dark = true, pressed, children, size = 32, style }: { dark?: boolean; pressed?: boolean; children: ReactNode; size?: number; style?: CSSProperties }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      padding: `${size * 0.45}px ${size * 0.9}px`,
      borderRadius: 999,
      fontWeight: 600,
      fontSize: size,
      background: dark ? C.ink : C.gray,
      color: dark ? "#fff" : C.ink,
      transform: `scale(${pressed ? 0.99 : 1})`,
      whiteSpace: "nowrap",
      ...style,
    }}
  >
    {children}
  </span>
);

/** Pointer that glides between points, with a ripple on each click. */
const Cursor = ({ path, clicks = [] }: { path: { at: number; x: number; y: number }[]; clicks?: number[] }) => {
  const f = useCurrentFrame();
  let x = path[0].x;
  let y = path[0].y;
  for (let i = 1; i < path.length; i++) {
    if (f >= path[i - 1].at) {
      const t = progress(f, path[i - 1].at, path[i].at - path[i - 1].at);
      x = path[i - 1].x + (path[i].x - path[i - 1].x) * t;
      y = path[i - 1].y + (path[i].y - path[i - 1].y) * t;
    }
  }
  const click = clicks.find((c) => f >= c && f < c + 14);
  const ct = click === undefined ? 0 : (f - click) / 14;
  const pressed = click !== undefined && f < click + 4;
  const show = progress(f, path[0].at, 8);
  return (
    <div style={{ position: "absolute", inset: 0, opacity: show }}>
      {click !== undefined ? (
        <div
          style={{
            position: "absolute",
            left: x - 40,
            top: y - 40,
            width: 80,
            height: 80,
            borderRadius: 99,
            border: `3px solid ${C.ink}`,
            opacity: 0.35 * (1 - ct),
            transform: `scale(${0.3 + ct})`,
          }}
        />
      ) : null}
      <svg
        width="56"
        height="56"
        viewBox="0 0 24 24"
        style={{ position: "absolute", left: x - 6, top: y - 4, transform: `scale(${pressed ? 0.88 : 1})`, filter: "drop-shadow(0 6px 10px rgba(0,0,0,.22))" }}
      >
        <path d="M3 2l18 8-8 2.5L10.5 21z" fill={C.ink} stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    </div>
  );
};

const Card = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => (
  <div style={{ background: "#fff", borderRadius: 28, boxShadow: C.shadow, ...style }}>{children}</div>
);

/* ---------- 1. the problem ---------- */

const Hook = () => {
  const f = useCurrentFrame();
  const orgs = ["personal", "acme", "client"];
  const active = f < 60 ? 0 : -1; // the one login covers one org, then it's gone
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
      <Grow dur={HERO}>
        <Tile name="Supabase" size={130} />
      </Grow>
      <Rise at={6} dur={HERO} style={{ marginTop: 56 }}>
        <h1 style={h1}>3 Supabase orgs.</h1>
      </Rise>
      <Rise at={20} dur={HERO}>
        <h1 style={{ ...h1, color: C.faint }}>1 connector login.</h1>
      </Rise>
      <div style={{ display: "flex", gap: 18, marginTop: 52 }}>
        {orgs.map((o, i) => (
          <Rise key={o} at={36 + i * STAGGER}>
            <Chip size={34} on={i === active}>
              {o}
            </Chip>
          </Rise>
        ))}
      </div>
    </div>
  );
};

/* ---------- 2. how switching feels today ---------- */

const Pain = () => {
  const f = useCurrentFrame();
  const steps = [
    { at: 26, state: "warn" as State, label: "Signed out", button: "Log in", who: "none" },
    { at: 52, state: "ok" as State, label: "Connected", button: "Disconnect", who: "acme" },
    { at: 78, state: "warn" as State, label: "Signed out", button: "Log in", who: "none" },
    { at: 102, state: "ok" as State, label: "Connected", button: "Disconnect", who: "client" },
  ];
  const now = [...steps].reverse().find((s) => f >= s.at) ?? { state: "ok" as State, label: "Connected", button: "Disconnect", who: "personal" };
  const clicks = steps.map((s) => s.at - 2);
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 70 }}>
        <Rise>
          <h2 style={h2}>
            Switching today:
            <br />
            <span style={{ color: C.faint }}>disconnect, reconnect, repeat.</span>
          </h2>
        </Rise>
        <Grow at={6}>
          <Card style={{ width: 1100, padding: "34px 40px", display: "flex", alignItems: "center", gap: 28 }}>
            <Tile name="Supabase" size={84} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 36, fontWeight: 700, letterSpacing: "-0.02em" }}>Supabase connector</div>
              <div style={{ fontSize: 28, color: C.muted, marginTop: 6 }}>
                org: <b style={{ color: C.ink, fontWeight: 600 }}>{now.who}</b>
              </div>
            </div>
            <StateChip state={now.state}>{now.label}</StateChip>
            <Button dark={now.button === "Log in"} pressed={clicks.some((c) => f >= c && f < c + 4)} size={30} style={{ minWidth: 150, justifyContent: "center" }}>
              {now.button}
            </Button>
          </Card>
        </Grow>
        <Rise at={30} style={{ fontSize: 34, color: C.muted, fontWeight: 500 }}>
          Every switch: sign out, sign in, pick the org again.
        </Rise>
      </div>
      <Cursor
        path={[
          { at: 0, x: 1650, y: 980 },
          { at: 22, x: 1365, y: 624 },
        ]}
        clicks={clicks}
      />
    </AbsoluteFill>
  );
};

/* ---------- 3. the answer ---------- */

const Hero = () => {
  const f = useCurrentFrame();
  const click = 92;
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ position: "absolute", top: 60, left: 80, display: "flex", alignItems: "center", gap: 16, fontWeight: 700, fontSize: 34, letterSpacing: "-0.02em", opacity: progress(f, 0, HERO) }}>
        <Mark /> Account Switcher
      </div>
      <Rise dur={HERO}>
        <h1 style={{ ...h1, fontSize: 176 }}>
          Every account,
          <br />
          one connector.
        </h1>
      </Rise>
      <Rise at={12} dur={HERO} style={{ marginTop: 40, maxWidth: 1180, fontSize: 38, lineHeight: 1.45, color: C.muted, textAlign: "center" }}>
        Your agent talks to one MCP server. It holds all your Supabase orgs, Notion workspaces and Gmail inboxes, and sends each call to the right one.
      </Rise>
      <Rise at={24} dur={HERO} style={{ marginTop: 52, display: "flex", gap: 20 }}>
        <Button pressed={f >= click && f < click + 4} size={34}>
          Install free
        </Button>
        <Button dark={false} size={34}>
          View on GitHub
        </Button>
      </Rise>
      <Cursor
        path={[
          { at: 50, x: 1500, y: 1020 },
          { at: 86, x: 800, y: 862 },
        ]}
        clicks={[click]}
      />
    </AbsoluteFill>
  );
};

/* ---------- 4. the logo orbit, as on the landing page ---------- */

const INNER = ["Supabase", "Notion", "Linear", "GitHub", "Gmail"];
const INNER_DEG = [-90, -18, 54, 126, 198];
const OUTER = ["Google Drive", "Google Calendar", "Sentry", "Atlassian", "Claude", "Cursor", "Jira"];
const OUTER_DEG = [-70, -19, 33, 84, 136, 187, 239];
const R1 = 335;
const R2 = 430;
const CX = 960;
const CY = 592;
const TILE = 88;

const CORE_ROWS: { logo: string; name: string; chips: string[] }[] = [
  { logo: "Supabase", name: "supabase", chips: ["personal", "acme", "client"] },
  { logo: "Gmail", name: "gmail", chips: ["work", "personal"] },
  { logo: "Notion", name: "notion", chips: ["team", "side"] },
  { logo: "Linear", name: "linear", chips: ["company"] },
];

const Orbit = () => {
  const f = useCurrentFrame();
  const ringDraw = progress(f, 4, 40);
  const spinIn = f * 0.22;
  const spinOut = -f * 0.13;
  const say = "Use acme for Supabase";
  const sayAt = 110;
  const switchAt = sayAt + 26;
  const typedSay = typed(f, say, sayAt, 30);
  const supaActive = f >= switchAt ? "acme" : "personal";

  // The call: a beam from the gateway to the Supabase tile, right after the switch.
  const supaA = ((-90 + spinIn) * Math.PI) / 180;
  const sx = CX + Math.cos(supaA) * R1;
  const sy = CY + Math.sin(supaA) * R1;
  const beam = progress(f, switchAt + 4, 16);
  const beamFade = interpolate(f, [switchAt + 50, switchAt + 70], [1, 0], clamp);
  const glow = interpolate(f, [switchAt + 16, switchAt + 28, switchAt + 80, switchAt + 100], [0, 1, 1, 0], clamp);
  const pulse = (f - switchAt - 20) / 30; // the travelling dot loops along the beam

  const ring = (names: string[], r: number, base: number[], spin: number, start: number) =>
    names.map((n, i) => {
      const a = ((base[i] + spin) * Math.PI) / 180;
      const t = progress(f, start + i * 4, 22);
      return (
        <div
          key={n}
          style={{
            position: "absolute",
            left: CX + Math.cos(a) * r - TILE / 2,
            top: CY + Math.sin(a) * r - TILE / 2,
            opacity: t,
            transform: `scale(${0.6 + 0.4 * t})`,
          }}
        >
          <Tile name={n} size={TILE} glow={n === "Supabase" ? glow : 0} />
        </div>
      );
    });

  const bx = CX + (sx - CX) * beam;
  const by = CY + (sy - CY) * beam;
  const pt = pulse - Math.floor(pulse);

  return (
    <AbsoluteFill>
      <Rise style={{ position: "absolute", top: 28, width: "100%" }}>
        <h2 style={{ ...h2, fontSize: 62 }}>Every tool you use. Every account you have.</h2>
      </Rise>
      <svg width="1920" height="1080" style={{ position: "absolute", inset: 0 }}>
        {[R1, R2].map((r, i) => (
          <circle
            key={r}
            cx={CX}
            cy={CY}
            r={r}
            fill="none"
            stroke={C.ring}
            strokeWidth={2}
            strokeDasharray="6 9"
            opacity={ringDraw}
            transform={`rotate(${(i ? -1 : 1) * f * 0.1} ${CX} ${CY})`}
          />
        ))}
        {/* Ripples from the gateway, one every two seconds. */}
        {[0, 1, 2, 3, 4].map((k) => {
          const start = 30 + k * 50;
          const t = (f - start) / 110;
          if (t < 0 || t > 1) return null;
          return <circle key={k} cx={CX} cy={CY} r={230 + t * 300} fill="none" stroke={C.ink} strokeWidth={2} opacity={0.1 * (1 - t)} />;
        })}
        {beam > 0 ? (
          <g opacity={beamFade}>
            <line x1={CX} y1={CY} x2={bx} y2={by} stroke={C.ink} strokeWidth={3} strokeLinecap="round" strokeDasharray="2 10" />
            {beam >= 1 ? <circle cx={CX + (sx - CX) * pt} cy={CY + (sy - CY) * pt} r={8} fill="#3FCF8E" /> : <circle cx={bx} cy={by} r={8} fill="#3FCF8E" />}
          </g>
        ) : null}
      </svg>
      {ring(OUTER, R2, OUTER_DEG, spinOut, 20)}
      {ring(INNER, R1, INNER_DEG, spinIn, 34)}
      <Grow at={26} style={{ position: "absolute", left: CX - 240, top: CY - 168 }}>
        <Card style={{ width: 480, padding: "18px 22px 16px", borderRadius: 24 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: C.mono, fontSize: 19, color: C.muted, marginBottom: 8 }}>
            <span style={{ width: 11, height: 11, borderRadius: 99, background: C.green }} />
            gateway.example.com/mcp
          </div>
          {CORE_ROWS.map((row) => (
            <div key={row.name} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderTop: `1px solid ${C.line}` }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 12, fontWeight: 650, fontSize: 23 }}>
                <Logo name={row.logo} size={24} />
                {row.name}
              </span>
              <span style={{ display: "flex", gap: 6 }}>
                {row.chips.map((c, i) => (
                  <Chip key={c} size={18} on={row.name === "supabase" ? c === supaActive : i === 0}>
                    {c}
                  </Chip>
                ))}
              </span>
            </div>
          ))}
          <div style={{ marginTop: 10, fontSize: 22, color: f >= sayAt ? C.ink : C.faint, background: C.soft, borderRadius: 14, padding: "12px 16px", minHeight: 28 }}>
            {f >= sayAt ? `“${typedSay}${typedSay.length < say.length ? "▍" : "”"}` : "Ask in your own words…"}
          </div>
        </Card>
      </Grow>
    </AbsoluteFill>
  );
};

/* ---------- 5. a chat ---------- */

type Turn = { kind: "user"; at: number; text: string } | { kind: "result"; at: number; lines: string[]; account: string } | { kind: "guard"; at: number };
const TURNS: Turn[] = [
  { kind: "user", at: 6, text: "List my Supabase projects" },
  { kind: "result", at: 38, lines: ["blog", "portfolio"], account: "personal" },
  { kind: "user", at: 68, text: "Now the ones in acme" },
  { kind: "result", at: 98, lines: ["acme-web", "acme-api"], account: "acme" },
  { kind: "user", at: 128, text: "Run “delete from orders”" },
  { kind: "guard", at: 158 },
];

const Chat = () => {
  const f = useCurrentFrame();
  const shown = TURNS.filter((t) => f >= t.at);
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <Rise style={{ position: "absolute", top: 60, width: "100%" }}>
        <h2 style={{ ...h2, fontSize: 84 }}>
          Switch with a word. <span style={{ color: C.faint }}>See who acted.</span>
        </h2>
      </Rise>
      <Grow at={4} style={{ position: "absolute", top: 220 }}>
        <Card style={{ width: 1320, height: 700, overflow: "hidden", position: "relative" }}>
          <div style={{ height: 80, borderBottom: `1px solid ${C.line}`, display: "flex", alignItems: "center", gap: 14, padding: "0 34px" }}>
            <Mark size={34} />
            <span style={{ fontWeight: 650, fontSize: 26 }}>Account Switcher</span>
            <StateChip state="ok" size={20}>
              Connected
            </StateChip>
          </div>
          <div style={{ padding: "30px 46px", display: "flex", flexDirection: "column", gap: 22 }}>
            {shown.map((t, i) => {
              if (t.kind === "user") {
                const txt = typed(f, t.text, t.at, 40);
                return (
                  <Rise key={i} at={t.at} dur={16} style={{ alignSelf: "flex-end" }}>
                    <div style={{ background: C.gray, borderRadius: 26, padding: "16px 28px", fontSize: 30, fontWeight: 500, minHeight: 38 }}>{txt || " "}</div>
                  </Rise>
                );
              }
              if (t.kind === "result") {
                return (
                  <Rise key={i} at={t.at} dur={22} style={{ alignSelf: "flex-start" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 30 }}>
                      <Tile name="Supabase" size={56} />
                      {t.lines.map((l) => (
                        <span key={l} style={{ background: C.soft, boxShadow: `0 0 0 1px ${C.line}`, borderRadius: 14, padding: "8px 18px", fontWeight: 600 }}>
                          {l}
                        </span>
                      ))}
                      <span style={{ fontSize: 24, color: C.muted, marginLeft: 8 }}>account</span>
                      <Chip on size={24}>
                        {t.account}
                      </Chip>
                    </div>
                  </Rise>
                );
              }
              return (
                <Rise key={i} at={t.at} dur={22} style={{ alignSelf: "flex-start" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 18, background: C.soft, borderRadius: 20, padding: "16px 24px", fontSize: 28 }}>
                    <StateChip state="bad" size={24}>
                      Write guard
                    </StateChip>
                    <span>Name the account to change data.</span>
                    <span style={{ fontWeight: 700 }}>Nothing ran.</span>
                  </div>
                </Rise>
              );
            })}
          </div>
        </Card>
      </Grow>
    </AbsoluteFill>
  );
};

/* ---------- 6. the connections table ---------- */

type RowProps = { name: string; tag?: boolean; state: State; label: string; action?: ReactNode; at: number; hl?: boolean; dots?: boolean };
const Row = ({ name, tag, state, label, action, at, hl, dots }: RowProps) => (
  <Rise at={at} dur={22}>
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 1fr 300px",
        alignItems: "center",
        padding: "20px 28px 20px 96px",
        borderTop: `1px solid ${C.line}`,
        background: hl ? C.soft : "transparent",
        fontSize: 30,
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 14, fontWeight: 550 }}>
        {name}
        {tag ? <Chip size={20}>default</Chip> : null}
      </span>
      <span>
        <StateChip state={state} size={24}>
          {label}
        </StateChip>
      </span>
      <span style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 18 }}>
        {action}
        <span style={{ color: C.muted, fontSize: 30, letterSpacing: 2, padding: "0 10px", borderRadius: 10, background: dots ? C.gray : "transparent" }}>···</span>
      </span>
    </div>
  </Rise>
);

const Group = ({ logo, name, host, at }: { logo: string; name: string; host: string; at: number }) => (
  <Rise at={at} dur={22}>
    <div style={{ display: "flex", alignItems: "center", gap: 18, padding: "20px 28px 16px", fontSize: 30 }}>
      <Tile name={logo} size={52} />
      <b style={{ fontWeight: 700 }}>{name}</b>
      <span style={{ color: C.muted, fontSize: 24, fontFamily: C.mono }}>{host}</span>
    </div>
  </Rise>
);

const Table = () => {
  const f = useCurrentFrame();
  const loginAt = 50;
  const menuAt = 92;
  const fieldAt = 110;
  const renameStart = 116;
  const renameClick = 152;
  const clientOk = f >= loginAt + 6;
  const menuOpen = f >= menuAt && f < renameClick + 6;
  const menuT = progress(f, menuAt, 14);
  const newName = "acme-prod";
  const field = f < renameStart ? "acme" : typed(f, newName, renameStart, 18) || "";
  const acmeName = f >= renameClick + 2 ? newName : "acme";
  const renamedFlash = interpolate(f, [renameClick + 2, renameClick + 10, renameClick + 34, renameClick + 46], [0, 1, 1, 0], clamp);

  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div style={{ position: "absolute", top: 60, width: 1440 }}>
        <Rise style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontSize: 92, fontWeight: 700, letterSpacing: "-0.045em", lineHeight: 1 }}>Connections</div>
            <div style={{ display: "flex", gap: 12, marginTop: 22 }}>
              <StateChip state="ok" size={24}>
                {clientOk ? 4 : 3} connected
              </StateChip>
              {clientOk ? null : (
                <StateChip state="warn" size={24}>
                  1 not logged in
                </StateChip>
              )}
              <StateChip state="bad" size={24}>
                1 with errors
              </StateChip>
            </div>
          </div>
          <div style={{ fontSize: 32, color: C.muted, maxWidth: 560, textAlign: "right", lineHeight: 1.35 }}>Green is ready. Amber needs a login. Red needs a look.</div>
        </Rise>
        <Grow at={8} style={{ marginTop: 36 }}>
          <Card style={{ padding: "4px 0 6px", position: "relative", overflow: "visible" }}>
            <Group logo="Supabase" name="supabase" host="mcp.supabase.com" at={10} />
            <Row name="personal" tag state="ok" label="Connected" at={13} />
            <Row
              name={acmeName}
              state="ok"
              label="Connected"
              at={16}
              hl={menuOpen || renamedFlash > 0}
              dots={menuOpen}
              action={renamedFlash > 0 ? <span style={{ fontSize: 24, color: C.green, opacity: renamedFlash, fontWeight: 600 }}>Renamed</span> : null}
            />
            <Row
              name="client"
              state={clientOk ? "ok" : "warn"}
              label={clientOk ? "Connected" : "Not logged in"}
              at={19}
              action={clientOk ? null : <Button size={24} pressed={f >= loginAt && f < loginAt + 4}>Log in</Button>}
            />
            <Group logo="Gmail" name="gmail" host="gmailmcp.googleapis.com" at={22} />
            <Row name="work" tag state="ok" label="Connected" at={25} />
            <Row name="personal" state="bad" label="Expired" at={28} action={<Button dark={false} size={24}>Log in again</Button>} />
            {menuOpen ? (
              <div style={{ position: "absolute", right: 20, top: 268, width: 540, opacity: menuT, transform: `translateY(${(1 - menuT) * 12}px)`, zIndex: 2 }}>
                <Card style={{ padding: 18, borderRadius: 20 }}>
                  <div style={{ display: "flex", gap: 12 }}>
                    <div style={{ flex: 1, boxShadow: `0 0 0 ${f >= fieldAt ? 2 : 1}px ${f >= fieldAt ? C.ink : C.line}`, borderRadius: 12, padding: "10px 16px", fontSize: 28 }}>
                      {field}
                      {f >= fieldAt && f < renameClick ? <span style={{ opacity: Math.floor(f / 8) % 2 ? 1 : 0 }}>▍</span> : null}
                    </div>
                    <Button size={26} style={{ borderRadius: 12 }} pressed={f >= renameClick && f < renameClick + 4}>
                      Rename
                    </Button>
                  </div>
                  <div style={{ borderTop: `1px solid ${C.line}`, margin: "14px 0 4px" }} />
                  {["Test", "Log in again", "Make default", "Log out"].map((m) => (
                    <div key={m} style={{ fontSize: 27, padding: "9px 6px" }}>
                      {m}
                    </div>
                  ))}
                  <div style={{ fontSize: 27, padding: "9px 6px", color: C.red }}>Delete</div>
                </Card>
              </div>
            ) : null}
          </Card>
        </Grow>
      </div>
      <Cursor
        path={[
          { at: 22, x: 1720, y: 1040 },
          { at: 46, x: 1515, y: 553 },
          { at: 84, x: 1515, y: 553 },
          { at: 90, x: 1624, y: 472 },
          { at: 102, x: 1624, y: 472 },
          { at: 108, x: 1300, y: 566 },
          { at: 142, x: 1300, y: 566 },
          { at: 148, x: 1575, y: 566 },
        ]}
        clicks={[loginAt, menuAt, fieldAt, renameClick]}
      />
    </AbsoluteFill>
  );
};

/* ---------- 7. add a tool ---------- */

const PRESETS = ["Supabase", "Notion", "Linear", "Sentry", "Atlassian", "Gmail", "Google Drive", "Google Calendar", "GitHub"];
const Add = () => {
  const f = useCurrentFrame();
  const pick = 44;
  const name = typed(f, "personal", 58, 20);
  const addAt = 92;
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 54 }}>
        <Rise>
          <h2 style={h2}>
            Add a tool. <span style={{ color: C.faint }}>Log in each account.</span>
          </h2>
        </Rise>
        <Grow at={6}>
          <div style={{ width: 1500, background: C.soft, borderRadius: 32, padding: 40, boxSizing: "border-box" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 16, justifyContent: "center" }}>
              {PRESETS.map((p, i) => {
                const on = p === "Gmail" && f >= pick;
                const t = progress(f, 10 + i * 2, 18);
                return (
                  <span
                    key={p}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 12,
                      padding: "14px 24px",
                      borderRadius: 999,
                      background: "#fff",
                      fontSize: 28,
                      fontWeight: 500,
                      boxShadow: on ? `0 0 0 3px ${C.ink}` : `0 0 0 1px ${C.line}`,
                      opacity: t,
                      transform: `translateY(${(1 - t) * 12}px) scale(${on && f < pick + 4 ? 0.99 : 1})`,
                    }}
                  >
                    <Logo name={p} size={28} />
                    {p}
                  </span>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 16, marginTop: 30, opacity: progress(f, pick, 14) }}>
              <div style={{ flex: 1, background: "#fff", borderRadius: 14, boxShadow: `0 0 0 ${name ? 2 : 1}px ${name ? C.ink : C.line}`, padding: "16px 22px", fontSize: 28, color: name ? C.ink : C.faint }}>
                {name || "First account name, like work"}
              </div>
              <Button size={28} style={{ borderRadius: 14 }} pressed={f >= addAt && f < addAt + 4}>
                Add
              </Button>
            </div>
            <div style={{ height: 70, marginTop: 20, display: "flex", alignItems: "center", gap: 18, fontSize: 28, opacity: progress(f, addAt + 4, 16), background: "#fff", borderRadius: 16, padding: "0 22px", boxShadow: `0 0 0 1px ${C.line}` }}>
              <Logo name="Gmail" size={30} />
              <b style={{ fontWeight: 650 }}>gmail</b>
              <span style={{ color: C.muted }}>personal</span>
              <span style={{ flex: 1 }} />
              <StateChip state="warn" size={24}>
                Not logged in
              </StateChip>
              <Button size={24}>Log in</Button>
            </div>
          </div>
        </Grow>
      </div>
      <Cursor
        path={[
          { at: 20, x: 1650, y: 1000 },
          { at: 40, x: 1470, y: 490 },
          { at: 84, x: 1470, y: 490 },
          { at: 90, x: 1617, y: 657 },
        ]}
        clicks={[pick, addAt]}
      />
    </AbsoluteFill>
  );
};

/* ---------- 8. features ---------- */

const FEATURES = [
  { t: "Switch with a word", d: "“Use acme for Supabase” changes the active account." },
  { t: "Writes are never a guess", d: "Send, delete and change tools need the account named." },
  { t: "Always says who acted", d: "Every result ends with the account it used." },
  { t: "Your keys stay yours", d: "OS keychain, or AES-256-GCM on your own server." },
  { t: "Ready-made tools", d: "Supabase, Notion, Linear, Gmail, GitHub and more." },
];
const Features = () => {
  const f = useCurrentFrame();
  const ms = interpolate(progress(f, 30, 40), [0, 1], [0, 0.7]);
  const card: CSSProperties = { background: C.soft, borderRadius: 24, padding: "32px 34px", height: 220, boxSizing: "border-box" };
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 56 }}>
      <Rise>
        <h2 style={h2}>Built for real work.</h2>
      </Rise>
      <Rise at={8} style={{ display: "grid", gridTemplateColumns: "repeat(3, 520px)", gap: 22 }}>
        {FEATURES.map((x) => (
          <div key={x.t} style={card}>
            <div style={{ fontSize: 34, fontWeight: 650, letterSpacing: "-0.015em", marginBottom: 12 }}>{x.t}</div>
            <div style={{ fontSize: 27, color: C.muted, lineHeight: 1.4 }}>{x.d}</div>
          </div>
        ))}
        <div style={{ ...card, background: C.ink, color: "#fff" }}>
          <div style={{ fontSize: 34, fontWeight: 650, marginBottom: 14 }}>Fast</div>
          <div style={{ fontSize: 76, fontWeight: 700, letterSpacing: "-0.04em", lineHeight: 1 }}>{ms.toFixed(1)} ms</div>
          <div style={{ fontSize: 27, color: "#bdbcb7", marginTop: 10 }}>added per call</div>
        </div>
      </Rise>
    </div>
  );
};

/* ---------- 9. sign-off ---------- */

const Outro = () => {
  const f = useCurrentFrame();
  const all = [...INNER, ...OUTER];
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <svg width="1920" height="1080" style={{ position: "absolute", inset: 0 }}>
        <ellipse cx={960} cy={540} rx={820} ry={430} fill="none" stroke={C.ring} strokeWidth={2} strokeDasharray="6 9" opacity={progress(f, 0, 30)} />
      </svg>
      {all.map((n, i) => {
        const a = ((i / all.length) * 360 + f * 0.18) * (Math.PI / 180);
        const t = progress(f, 8 + i * 2, 24);
        return (
          <div key={n} style={{ position: "absolute", left: 960 + Math.cos(a) * 820 - 38, top: 540 + Math.sin(a) * 430 - 38, opacity: t, transform: `scale(${0.6 + 0.4 * t})` }}>
            <Tile name={n} size={76} />
          </div>
        );
      })}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <Rise dur={HERO} style={{ display: "flex", alignItems: "center", gap: 16, fontWeight: 700, fontSize: 40, letterSpacing: "-0.02em" }}>
          <Mark size={52} /> Account Switcher
        </Rise>
        <Rise at={6} dur={HERO} style={{ marginTop: 36 }}>
          <h1 style={{ ...h1, fontSize: 132 }}>Your accounts, one place.</h1>
        </Rise>
        <Rise at={14} dur={HERO} style={{ marginTop: 26, fontSize: 36, color: C.muted }}>
          Free, open source and self-hosted.
        </Rise>
        <Rise at={22} dur={HERO} style={{ marginTop: 46 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 20, background: "#fff", borderRadius: 999, padding: "12px 12px 12px 36px", boxShadow: C.shadow }}>
            <code style={{ fontFamily: C.mono, fontSize: 27 }}>./scripts/install.sh</code>
            <Button size={24}>{f > 75 ? "Copied" : "Copy"}</Button>
          </div>
        </Rise>
      </div>
    </AbsoluteFill>
  );
};

/* ---------- timeline ---------- */

const PARTS: [keyof typeof SCENES, () => JSX.Element][] = [
  ["hook", Hook],
  ["pain", Pain],
  ["hero", Hero],
  ["orbit", Orbit],
  ["chat", Chat],
  ["table", Table],
  ["add", Add],
  ["features", Features],
  ["outro", Outro],
];

export const Promo = () => (
  <AbsoluteFill style={{ fontFamily: C.font, color: C.ink, WebkitFontSmoothing: "antialiased" }}>
    <Background />
    {PARTS.map(([key, Part]) => (
      <Sequence key={key} from={SCENES[key].from} durationInFrames={SCENES[key].len}>
        <Scene len={SCENES[key].len} last={key === "outro"}>
          <Part />
        </Scene>
      </Sequence>
    ))}
  </AbsoluteFill>
);
