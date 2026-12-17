import "./overlay.css";
import { connect, type CaptionEvent, type OverlayStyle } from "./ws";

/**
 * Live-synced OBS Browser Source overlay.
 *
 * Styles automatically sync in real time from the Studio Panel over WebSocket
 * (set http://127.0.0.1:7777/overlay/ once in OBS and never re-paste!).
 * Any URL query param explicitly provided still overrides the synced value.
 */
const q = new URLSearchParams(location.search);
const numParam = (k: string, d: number) => (q.has(k) && !Number.isNaN(Number(q.get(k))) ? Number(q.get(k)) : d);
const hex = (v: string) => (v.startsWith("#") || v.startsWith("rgb") ? v : `#${v}`);

const root = document.documentElement.style;
const box = document.getElementById("captions")!;
const linesEl = document.getElementById("lines")!;

const isPreview = q.get("preview") === "1";

const DEFAULT_STYLE: OverlayStyle = {
  style: "pop",
  accent: "#facc15",
  speed: "normal",
  size: 44,
  font: "",
  weight: "700",
  color: "#ffffff",
  bgcolor: "#000000",
  bg: 0.55,
  stroke: 0,
  lines: 2,
  hold: 6,
  width: 80,
  margin: 48,
  pos: "bottom",
  align: "center",
  partial: true,
  upper: false,
};

let activeStyle: OverlayStyle = { ...DEFAULT_STYLE };
let maxLines = 2;
let holdMs = 6000;
let showPartial = true;
let baseStaggerMs = 65;

function contrastInk(colorHex: string): string {
  const c = colorHex.replace("#", "");
  if (c.length < 6) return "#0a0c10";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.56 ? "#0a0c10" : "#ffffff";
}

function applyStyle(serverStyle?: Partial<OverlayStyle>): void {
  const merged: OverlayStyle = { ...DEFAULT_STYLE, ...activeStyle, ...(serverStyle ?? {}) };
  // URL params act as explicit per-source overrides if present.
  const styleName = (q.get("style") ?? merged.style) as OverlayStyle["style"];
  const validStyle = (["pop", "karaoke", "pill", "typewriter"] as const).includes(styleName) ? styleName : "pop";
  const speed = (q.get("speed") ?? merged.speed) as OverlayStyle["speed"];
  const size = numParam("size", Number(merged.size) || 44);
  const margin = numParam("margin", Number(merged.margin) || 48);
  const font = q.has("font") ? q.get("font")! : merged.font ?? "";
  const weight = q.get("weight") ?? String(merged.weight || "700");
  const color = hex(q.get("color") ?? merged.color ?? "#ffffff");
  const accent = hex(q.get("accent") ?? merged.accent ?? "#facc15");
  const bgcolor = (q.get("bgcolor") ?? merged.bgcolor ?? "#000000").replace("#", "");
  const bgAlpha = numParam("bg", Number(merged.bg ?? 0.55));
  const stroke = numParam("stroke", Number(merged.stroke ?? 0));
  const lines = Math.max(1, numParam("lines", Number(merged.lines) || 2));
  const hold = Math.max(0, numParam("hold", Number(merged.hold ?? 6)));
  const width = numParam("width", Number(merged.width) || 80);
  const pos = (q.get("pos") ?? merged.pos) === "top" ? "top" : "bottom";
  const align = (q.get("align") ?? merged.align ?? "center") as OverlayStyle["align"];
  const partial = q.has("partial") ? q.get("partial") !== "0" : merged.partial !== false;
  const upper = q.has("upper") ? q.get("upper") === "1" : Boolean(merged.upper);

  activeStyle = {
    style: validStyle,
    accent,
    speed,
    size,
    font,
    weight,
    color,
    bgcolor: `#${bgcolor}`,
    bg: bgAlpha,
    stroke,
    lines,
    hold,
    width,
    margin,
    pos,
    align,
    partial,
    upper,
  };

  box.classList.remove("style-pop", "style-karaoke", "style-pill", "style-typewriter");
  box.classList.add(`style-${validStyle}`);
  box.classList.toggle("top", pos === "top");
  box.classList.toggle("upper", upper);

  root.setProperty("--size-num", String(size));
  root.setProperty("--margin-num", String(margin));
  root.setProperty("--font", font ? `${font}, "Segoe UI", sans-serif` : `"Segoe UI", "Inter", "Noto Sans", sans-serif`);
  root.setProperty("--weight", weight);
  root.setProperty("--color", color);
  if (q.has("draft")) root.setProperty("--draft", hex(q.get("draft")!));
  root.setProperty("--accent", accent);
  root.setProperty("--accent-ink", contrastInk(accent));
  root.setProperty("--stroke", `${stroke}px`);
  root.setProperty("--lines", String(lines));
  root.setProperty("--width", `${width}%`);
  root.setProperty("--align", align);

  const [r, g, b] = [0, 2, 4].map((i) => parseInt(bgcolor.slice(i, i + 2), 16) || 0);
  root.setProperty("--bg", `rgba(${r}, ${g}, ${b}, ${bgAlpha})`);

  maxLines = lines;
  holdMs = hold * 1000;
  showPartial = partial;
  baseStaggerMs = speed === "fast" ? 35 : speed === "smooth" ? 105 : 65;

  trimOldLines();
  trimOverflow();
}

type Token = { text: string; draft: boolean };

interface LineNode {
  el: HTMLParagraphElement;
  bg: HTMLSpanElement;
  spans: HTMLSpanElement[];
  tokens: Token[];
  live: boolean;
}

const lineNodes: LineNode[] = [];
let liveLine: LineNode | null = null;
let revealTimers: number[] = [];
let settleTimer: number | undefined;
let hideTimer: number | undefined;
let demoTimers: number[] = [];
let demoActive = false;

const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function tokenize(text: string, draft: boolean): Token[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ text: w, draft }));
}

function clearRevealTimers(): void {
  for (const id of revealTimers) clearTimeout(id);
  revealTimers = [];
  clearTimeout(settleTimer);
}

function stopDemo(): void {
  for (const id of demoTimers) clearTimeout(id);
  demoTimers = [];
  if (demoActive) {
    demoActive = false;
    clearAllLines();
  }
}

function clearAllLines(): void {
  clearRevealTimers();
  lineNodes.length = 0;
  liveLine = null;
  linesEl.replaceChildren();
}

function createLine(live: boolean): LineNode {
  const el = document.createElement("p");
  el.className = live ? "line live" : "line final";
  const bg = document.createElement("span");
  bg.className = "line-bg";
  el.appendChild(bg);
  linesEl.appendChild(el);
  const node: LineNode = { el, bg, spans: [], tokens: [], live };
  lineNodes.push(node);
  trimOldLines();
  return node;
}

function trimOldLines(): void {
  while (lineNodes.length > maxLines) {
    const old = lineNodes.shift()!;
    if (old === liveLine) liveLine = null;
    old.el.remove();
  }
}

function trimOverflow(): void {
  while (lineNodes.length > 1 && linesEl.scrollHeight > linesEl.clientHeight + 2) {
    const old = lineNodes.shift()!;
    if (old === liveLine) liveLine = null;
    old.el.remove();
  }
}

function setActiveWord(node: LineNode, span: HTMLSpanElement | null): void {
  for (const ln of lineNodes) {
    for (const s of ln.spans) s.classList.remove("active");
  }
  if (span && node.spans.includes(span)) {
    span.classList.add("active");
  }
}

function appendWord(node: LineNode, token: Token, animate: boolean): HTMLSpanElement {
  if (node.spans.length > 0) {
    node.bg.appendChild(document.createTextNode(" "));
  }
  const s = document.createElement("span");
  s.className = animate ? "w enter" : "w";
  if (token.draft) s.classList.add("draft");
  s.textContent = token.text;
  node.bg.appendChild(s);
  node.spans.push(s);
  node.tokens.push(token);
  trimOverflow();
  return s;
}

function popLastWord(node: LineNode): void {
  const s = node.spans.pop();
  node.tokens.pop();
  if (!s) return;
  const prev = s.previousSibling;
  if (prev && prev.nodeType === Node.TEXT_NODE) prev.remove();
  s.remove();
}

function syncLineWords(node: LineNode, target: Token[], isFinal: boolean): void {
  clearRevealTimers();

  while (node.spans.length > target.length) {
    popLastWord(node);
  }

  const existing = node.spans.length;
  for (let i = 0; i < existing; i++) {
    const span = node.spans[i];
    const tok = target[i];
    if (span.textContent !== tok.text) {
      const sameRoot = clean(span.textContent ?? "") === clean(tok.text);
      span.textContent = tok.text;
      if (!sameRoot) {
        span.classList.remove("enter");
        void span.offsetWidth;
        span.classList.add("enter");
      }
    }
    span.classList.toggle("draft", tok.draft);
    node.tokens[i] = tok;
  }

  const added = target.slice(existing);
  if (added.length > 0) {
    const maxBudget = isFinal && existing === 0 ? 700 : 260;
    const stepMs = Math.min(baseStaggerMs, Math.max(20, Math.floor(maxBudget / added.length)));

    added.forEach((tok, idx) => {
      const reveal = () => {
        const span = appendWord(node, tok, true);
        setActiveWord(node, span);
      };
      if (idx === 0) {
        reveal();
      } else {
        revealTimers.push(window.setTimeout(reveal, idx * stepMs));
      }
    });

    if (isFinal) {
      const totalMs = (added.length - 1) * stepMs + 520;
      settleTimer = window.setTimeout(() => setActiveWord(node, null), totalMs);
    }
  } else if (isFinal) {
    settleTimer = window.setTimeout(() => setActiveWord(node, null), 350);
  }
}

function showBox(): void {
  box.classList.remove("hidden");
  armHide();
}

function armHide(): void {
  if (!holdMs || demoActive) return;
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    if (liveLine) return armHide();
    box.classList.add("hidden");
    window.setTimeout(() => {
      if (box.classList.contains("hidden")) {
        clearAllLines();
        if (isPreview) startDemo();
      }
    }, 400);
  }, holdMs);
}

// ---------------------------------------------------------------- preview demo loop
const DEMO_LINES = [
  "Halo semuanya, selamat datang di siaran langsung!",
  "Setiap kata muncul langsung secara realtime di OBS.",
];

function startDemo(): void {
  if (!isPreview || demoActive) return;
  demoActive = true;
  clearAllLines();
  box.classList.remove("hidden");

  const runCycle = () => {
    if (!demoActive) return;
    const wordGap = Math.max(150, baseStaggerMs * 3.6);
    clearAllLines();
    let t = 180;
    DEMO_LINES.forEach((sentence, lineIdx) => {
      const words = sentence.split(" ");
      demoTimers.push(
        window.setTimeout(() => {
          if (!demoActive) return;
          const node = createLine(lineIdx === 1 && showPartial);
          words.forEach((w, wIdx) => {
            demoTimers.push(
              window.setTimeout(() => {
                if (!demoActive) return;
                const isDraft = showPartial && lineIdx === 1 && wIdx >= words.length - 2;
                const span = appendWord(node, { text: w, draft: isDraft }, true);
                setActiveWord(node, span);
              }, wIdx * wordGap),
            );
          });
          demoTimers.push(
            window.setTimeout(() => {
              if (!demoActive) return;
              for (const s of node.spans) s.classList.remove("draft");
              setActiveWord(node, null);
            }, words.length * wordGap + 350),
          );
        }, t),
      );
      t += words.length * wordGap + 750;
    });
    demoTimers.push(window.setTimeout(runCycle, t + 1400));
  };
  runCycle();
}

// ---------------------------------------------------------------- events
function onEvent(e: CaptionEvent): void {
  switch (e.type) {
    case "hello":
      if (e.overlay) applyStyle(e.overlay);
      break;
    case "style":
      applyStyle(e.overlay);
      break;
    case "partial": {
      if (!showPartial) return;
      const tokens = [...tokenize(e.stable, false), ...tokenize(e.unstable, true)];
      if (!tokens.length) {
        if (liveLine) {
          clearRevealTimers();
          const idx = lineNodes.indexOf(liveLine);
          if (idx >= 0) lineNodes.splice(idx, 1);
          liveLine.el.remove();
          liveLine = null;
        }
        if (!lineNodes.length) {
          box.classList.add("hidden");
          if (isPreview) startDemo();
        }
        return;
      }
      stopDemo();
      if (!liveLine) liveLine = createLine(true);
      syncLineWords(liveLine, tokens, false);
      showBox();
      break;
    }
    case "final": {
      const tokens = tokenize(e.text, false);
      if (!tokens.length) return;
      stopDemo();
      const node = liveLine ?? createLine(false);
      node.live = false;
      node.el.className = "line final";
      liveLine = null;
      syncLineWords(node, tokens, true);
      showBox();
      break;
    }
    case "clear":
      stopDemo();
      clearAllLines();
      box.classList.add("hidden");
      if (isPreview) startDemo();
      break;
  }
}

applyStyle();
box.classList.add("hidden");
if (isPreview) startDemo();
connect(onEvent, undefined, q.get("ws") ?? undefined);
