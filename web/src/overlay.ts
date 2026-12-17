import "./overlay.css";
import { connect, type CaptionEvent } from "./ws";

/**
 * URL params (all optional):
 *   style=pop      pop | karaoke | pill | typewriter
 *   accent=facc15  active-word highlight color (hex without #)
 *   speed=normal   fast | normal | smooth (word-by-word reveal pacing)
 *   size=44        base font size at 1920x1080 (scales responsively)
 *   font=Inter     font family
 *   weight=700
 *   color=ffffff   text color (hex without #)
 *   draft=ffffff99 color of unconfirmed words
 *   bg=0.55        background opacity (0 = none)
 *   bgcolor=000000
 *   stroke=0       outline width in px
 *   lines=2        max visible lines
 *   hold=6         seconds before captions fade out after speech stops (0 = never)
 *   width=80       box width in % of the source
 *   margin=48      base edge margin (scales responsively)
 *   pos=bottom     bottom | top
 *   align=center   left | center | right
 *   partial=1      show live draft words (0 = only finished lines)
 *   upper=0        UPPERCASE text
 *   ws=ws://...    connect to a different server
 *   preview=1      loop a live word-by-word Indonesian demo when idle (panel preview only)
 */
const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) && !Number.isNaN(Number(q.get(k))) ? Number(q.get(k)) : d);
const hex = (v: string) => (v.startsWith("#") || v.startsWith("rgb") ? v : `#${v}`);

const root = document.documentElement.style;
const box = document.getElementById("captions")!;
const linesEl = document.getElementById("lines")!;

const styleName = (["pop", "karaoke", "pill", "typewriter"] as const).includes(
  (q.get("style") ?? "pop") as "pop" | "karaoke" | "pill" | "typewriter",
)
  ? q.get("style") ?? "pop"
  : "pop";
box.classList.add(`style-${styleName}`);

const speedParam = q.get("speed") ?? "normal";
const BASE_STAGGER_MS = speedParam === "fast" ? 35 : speedParam === "smooth" ? 105 : 65;

function contrastInk(colorHex: string): string {
  const c = colorHex.replace("#", "");
  if (c.length < 6) return "#0a0c10";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.56 ? "#0a0c10" : "#ffffff";
}

if (q.has("size")) root.setProperty("--size-num", String(num("size", 44)));
if (q.has("margin")) root.setProperty("--margin-num", String(num("margin", 48)));
if (q.has("font")) root.setProperty("--font", `${q.get("font")}, sans-serif`);
if (q.has("weight")) root.setProperty("--weight", q.get("weight")!);
if (q.has("color")) root.setProperty("--color", hex(q.get("color")!));
if (q.has("draft")) root.setProperty("--draft", hex(q.get("draft")!));
if (q.has("accent")) {
  const acc = hex(q.get("accent")!);
  root.setProperty("--accent", acc);
  root.setProperty("--accent-ink", contrastInk(acc));
}
if (q.has("stroke")) root.setProperty("--stroke", `${num("stroke", 0)}px`);
if (q.has("lines")) root.setProperty("--lines", String(num("lines", 2)));
if (q.has("width")) root.setProperty("--width", `${num("width", 80)}%`);
if (q.has("align")) root.setProperty("--align", q.get("align")!);
if (q.has("bg") || q.has("bgcolor")) {
  const c = (q.get("bgcolor") ?? "000000").replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) || 0);
  root.setProperty("--bg", `rgba(${r}, ${g}, ${b}, ${num("bg", 0.55)})`);
}
if (q.get("pos") === "top") box.classList.add("top");
if (q.get("upper") === "1") box.classList.add("upper");

const maxLines = Math.max(1, num("lines", 2));
const holdMs = num("hold", 6) * 1000;
const showPartial = q.get("partial") !== "0";
const isPreview = q.get("preview") === "1";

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
  // Never keep more line nodes than maxLines so older sentences don't peek/clip above.
  while (lineNodes.length > maxLines) {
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

function trimOverflow(): void {
  while (lineNodes.length > 1 && linesEl.scrollHeight > linesEl.clientHeight + 2) {
    const old = lineNodes.shift()!;
    if (old === liveLine) liveLine = null;
    old.el.remove();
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

/**
 * Reconcile a line against target tokens:
 * - Already-displayed words update in place without re-animating (zero flicker).
 * - Newly appended words reveal sequentially one-by-one with active highlight gliding across them.
 */
function syncLineWords(node: LineNode, target: Token[], isFinal: boolean): void {
  clearRevealTimers();

  // Trim trailing words if Whisper shortened the hypothesis.
  while (node.spans.length > target.length) {
    popLastWord(node);
  }

  // Update existing words in place.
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

  // Reveal newly arrived words one-by-one.
  const added = target.slice(existing);
  if (added.length > 0) {
    const maxBudget = isFinal && existing === 0 ? 700 : 260;
    const stepMs = Math.min(BASE_STAGGER_MS, Math.max(20, Math.floor(maxBudget / added.length)));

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

  const wordGap = Math.max(150, BASE_STAGGER_MS * 3.6);
  const runCycle = () => {
    if (!demoActive) return;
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

box.classList.add("hidden");
if (isPreview) startDemo();
connect(onEvent, undefined, q.get("ws") ?? undefined);
