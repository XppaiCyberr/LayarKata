import "./panel.css";
import { connect, type CaptionEvent, type Status } from "./ws";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// Explicit HTTP helpers so POST endpoints never accidentally send GET.
async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} failed (${res.status})`);
  return res.json() as Promise<T>;
}

async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} failed (${res.status})`);
  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------- toast & error
let toastTimer: number | undefined;
function toast(msg: string): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), 2400);
}

function showError(msg: string): void {
  const banner = $("error-banner");
  $("error").textContent = msg;
  banner.hidden = !msg;
}
$("error-close").onclick = () => showError("");

// ---------------------------------------------------------------- tabs
const tabs = [...document.querySelectorAll<HTMLButtonElement>(".tab[data-tab]")];
const tabPanels = [...document.querySelectorAll<HTMLElement>(".tab-body[data-panel]")];
for (const tab of tabs) {
  tab.onclick = () => {
    const id = tab.dataset.tab!;
    for (const t of tabs) {
      const on = t.dataset.tab === id;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", String(on));
    }
    for (const p of tabPanels) p.classList.toggle("active", p.dataset.panel === id);
  };
}

// ---------------------------------------------------------------- status & engine actions
const PLAY_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>`;
const STOP_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>`;

let currentState: Status["state"] = "stopped";
let actionBusy = false;
let lastServerError = "";

const STATE_LABELS: Record<Status["state"], string> = {
  stopped: "Stopped",
  loading: "Loading model…",
  running: "Live",
  stopping: "Stopping…",
  error: "Error",
};

function showStatus(s: Status): void {
  currentState = s.state;

  const pill = $("state-pill");
  pill.className = `pill ${s.state}`;
  $("state-text").textContent = STATE_LABELS[s.state] ?? s.state;

  $("device").textContent = s.state === "running" && s.device ? s.device : s.device || "No mic active";
  $("proc").textContent = s.proc_ms ? `${s.proc_ms} ms` : "–";
  const modelChip = $("model-chip");
  modelChip.textContent = s.model.split("/").pop() ?? s.model;
  modelChip.title = s.model;

  const vram = $("vram-chip");
  vram.textContent = s.model_loaded ? "VRAM: loaded" : "VRAM: idle";
  vram.classList.toggle("loaded", s.model_loaded);

  // RMS -> rough dBFS meter (-60..0 dB)
  const db = s.level > 0 ? 20 * Math.log10(s.level) : -60;
  $("level").style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;

  if (s.error && s.error !== lastServerError) {
    lastServerError = s.error;
    showError(s.error);
  } else if (!s.error) {
    lastServerError = "";
  }

  const btn = $<HTMLButtonElement>("toggle");
  const isActive = s.state === "running" || s.state === "loading";
  const isStopping = s.state === "stopping";
  btn.className = `btn ${isActive || isStopping ? "btn-stop" : "btn-start"}`;
  btn.disabled = isStopping || actionBusy;
  $("toggle-icon").innerHTML = isActive || isStopping ? STOP_SVG : PLAY_SVG;
  $("toggle-label").textContent = isStopping ? "Stopping…" : isActive ? "Stop" : "Start";

  const unloadBtn = $<HTMLButtonElement>("unload");
  unloadBtn.hidden = !s.model_loaded || isActive || isStopping;
  unloadBtn.disabled = actionBusy;
}

async function runToggle(): Promise<void> {
  if (actionBusy) return;
  const stopping = currentState === "running" || currentState === "loading";
  actionBusy = true;
  $<HTMLButtonElement>("toggle").disabled = true;
  if (stopping) $("toggle-label").textContent = "Stopping…";
  showError("");
  try {
    const st = await apiPost<Status>(stopping ? "/api/stop" : "/api/start");
    showStatus(st);
    toast(stopping ? "Captioning stopped" : "Starting caption engine…");
  } catch (e) {
    showError(String(e));
  } finally {
    actionBusy = false;
    $<HTMLButtonElement>("toggle").disabled = currentState === "stopping";
  }
}

$("toggle").onclick = () => void runToggle();

$("unload").onclick = async () => {
  if (actionBusy) return;
  actionBusy = true;
  try {
    const st = await apiPost<Status>("/api/unload");
    showStatus(st);
    toast("Model unloaded from VRAM");
  } catch (e) {
    showError(String(e));
  } finally {
    actionBusy = false;
  }
};

$("clear").onclick = async () => {
  try {
    await apiPost("/api/clear");
    toast("Overlay cleared");
  } catch (e) {
    showError(String(e));
  }
};

async function sendTestCaption(): Promise<void> {
  const input = $<HTMLInputElement>("test-input");
  const text = input.value.trim();
  try {
    await apiPost("/api/test", text ? { text } : {});
    toast("Test caption sent to OBS");
  } catch (e) {
    showError(String(e));
  }
}
$("test").onclick = () => void sendTestCaption();
$<HTMLInputElement>("test-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void sendTestCaption();
  }
});

async function pollStatus(): Promise<void> {
  try {
    showStatus(await apiGet<Status>("/api/status"));
  } catch {
    /* server offline: WS chip indicates status */
  }
  setTimeout(pollStatus, 300);
}

// ---------------------------------------------------------------- settings (engine & filters)
type Cfg = {
  audio: { device: string | null };
  asr: {
    model: string;
    beam_size: number;
    final_beam_size: number;
    step_seconds: number;
    finalize_silence: number;
    max_utterance: number;
    vad_threshold: number;
    initial_prompt: string;
  };
  filters: { blocklist: string[]; replacements: Record<string, string> };
};
type Device = { label: string; is_default: boolean };

function setDirty(which: "engine" | "filters", dirty: boolean): void {
  $(`dirty-${which}`).hidden = !dirty;
}

async function populateDevices(selected: string | null): Promise<void> {
  const devices = await apiGet<Device[]>("/api/devices");
  const sel = $<HTMLSelectElement>("f-device");
  sel.replaceChildren(new Option("System default", ""));
  for (const d of devices) sel.add(new Option(d.label + (d.is_default ? " ★" : ""), d.label));
  sel.value = selected ?? "";
  if (sel.value !== (selected ?? "") && selected) {
    sel.add(new Option(`${selected} (saved)`, selected, true, true));
  }
}

async function loadSettings(): Promise<void> {
  const cfg = await apiGet<Cfg>("/api/config");
  await populateDevices(cfg.audio.device);

  const model = $<HTMLSelectElement>("f-model");
  if (![...model.options].some((o) => o.value === cfg.asr.model)) model.add(new Option(cfg.asr.model, cfg.asr.model));
  model.value = cfg.asr.model;

  $<HTMLInputElement>("f-silence").value = String(cfg.asr.finalize_silence);
  $<HTMLInputElement>("f-step").value = String(cfg.asr.step_seconds);
  $<HTMLInputElement>("f-maxutt").value = String(cfg.asr.max_utterance);
  $<HTMLInputElement>("f-vad").value = String(cfg.asr.vad_threshold);
  $<HTMLInputElement>("f-beam").value = String(cfg.asr.beam_size);
  $<HTMLInputElement>("f-fbeam").value = String(cfg.asr.final_beam_size);

  $<HTMLTextAreaElement>("f-prompt").value = cfg.asr.initial_prompt ?? "";
  $<HTMLTextAreaElement>("f-block").value = cfg.filters.blocklist.join("\n");
  $<HTMLTextAreaElement>("f-repl").value = Object.entries(cfg.filters.replacements ?? {})
    .map(([k, v]) => `${k} => ${v}`)
    .join("\n");

  setDirty("engine", false);
  setDirty("filters", false);
}

$("refresh-devices").onclick = async () => {
  try {
    const cur = $<HTMLSelectElement>("f-device").value || null;
    await populateDevices(cur);
    toast("Microphone list refreshed");
  } catch (e) {
    showError(String(e));
  }
};

$("engine-form").addEventListener("input", () => setDirty("engine", true));
$("filters-form").addEventListener("input", () => setDirty("filters", true));

$<HTMLFormElement>("engine-form").onsubmit = async (ev) => {
  ev.preventDefault();
  const btn = $<HTMLButtonElement>("save-engine");
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  btn.disabled = true;
  btn.textContent = "Applying…";
  showError("");
  try {
    await apiPost("/api/config", {
      audio: { device: $<HTMLSelectElement>("f-device").value || null },
      asr: {
        model: $<HTMLSelectElement>("f-model").value,
        finalize_silence: num("f-silence"),
        step_seconds: num("f-step"),
        max_utterance: num("f-maxutt"),
        vad_threshold: num("f-vad"),
        beam_size: num("f-beam"),
        final_beam_size: num("f-fbeam"),
      },
    });
    setDirty("engine", false);
    toast("Audio & model settings saved");
  } catch (e) {
    showError(String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = "Save & Apply";
  }
};

$<HTMLFormElement>("filters-form").onsubmit = async (ev) => {
  ev.preventDefault();
  const btn = $<HTMLButtonElement>("save-filters");
  const lines = (id: string) =>
    $<HTMLTextAreaElement>(id)
      .value.split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const replacements: Record<string, string> = {};
  for (const l of lines("f-repl")) {
    const idx = l.indexOf("=>");
    if (idx > 0) {
      const k = l.slice(0, idx).trim();
      const v = l.slice(idx + 2).trim();
      if (k) replacements[k] = v;
    }
  }
  btn.disabled = true;
  btn.textContent = "Applying…";
  showError("");
  try {
    await apiPost("/api/config", {
      asr: { initial_prompt: $<HTMLTextAreaElement>("f-prompt").value.trim() },
      filters: { blocklist: lines("f-block"), replacements },
    });
    setDirty("filters", false);
    toast("Filter settings saved");
  } catch (e) {
    showError(String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = "Save & Apply";
  }
};

// ---------------------------------------------------------------- overlay style & URL builder
const ovInputs = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#ov-form [data-k]")];
const defaults: Record<string, string> = {};
for (const el of ovInputs) defaults[el.dataset.k!] = el.value;

const STORE = "overlay-params";

function syncControlVisuals(): void {
  for (const el of ovInputs) {
    const k = el.dataset.k!;
    const v = el.value;
    const readout = document.querySelector<HTMLElement>(`[data-val="${k}"]`);
    if (readout) {
      if (k === "size" || k === "stroke" || k === "margin") readout.textContent = `${v}px`;
      else if (k === "width") readout.textContent = `${v}%`;
      else if (k === "bg") readout.textContent = `${Math.round(Number(v) * 100)}%`;
      else if (k === "hold") readout.textContent = Number(v) === 0 ? "Never" : `${v}s`;
      else readout.textContent = v;
    }
    const seg = document.querySelector<HTMLElement>(`[data-seg="${k}"]`);
    if (seg) {
      for (const b of seg.querySelectorAll<HTMLButtonElement>("button[data-v]")) {
        b.classList.toggle("active", b.dataset.v === v);
      }
    }
    const chk = document.querySelector<HTMLInputElement>(`input[data-check="${k}"]`);
    if (chk) chk.checked = v === "1";
    if (k === "accent") {
      for (const sw of document.querySelectorAll<HTMLButtonElement>("#accent-swatches button[data-swatch]")) {
        sw.classList.toggle("active", sw.dataset.swatch!.toLowerCase() === v.toLowerCase());
      }
    }
  }
}

try {
  const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, string>;
  for (const el of ovInputs) if (saved[el.dataset.k!] !== undefined) el.value = saved[el.dataset.k!];
} catch {
  /* ignore */
}

// Wire segmented buttons & switches to their hidden [data-k] inputs.
for (const seg of document.querySelectorAll<HTMLElement>("[data-seg]")) {
  const k = seg.dataset.seg!;
  const hidden = document.querySelector<HTMLInputElement>(`#ov-form [data-k="${k}"]`)!;
  for (const b of seg.querySelectorAll<HTMLButtonElement>("button[data-v]")) {
    b.onclick = () => {
      hidden.value = b.dataset.v!;
      updateOverlayUrl();
    };
  }
}
for (const chk of document.querySelectorAll<HTMLInputElement>("input[data-check]")) {
  const k = chk.dataset.check!;
  const hidden = document.querySelector<HTMLInputElement>(`#ov-form [data-k="${k}"]`)!;
  chk.onchange = () => {
    hidden.value = chk.checked ? "1" : "0";
    updateOverlayUrl();
  };
}
for (const sw of document.querySelectorAll<HTMLButtonElement>("#accent-swatches button[data-swatch]")) {
  sw.onclick = () => {
    const input = document.querySelector<HTMLInputElement>('#ov-form [data-k="accent"]')!;
    input.value = sw.dataset.swatch!;
    updateOverlayUrl();
  };
}

function overlayUrl(): string {
  const p = new URLSearchParams();
  const store: Record<string, string> = {};
  for (const el of ovInputs) {
    const k = el.dataset.k!;
    let v = el.value.trim();
    store[k] = v;
    if (!v || v === defaults[k]) continue;
    if (k === "color" || k === "bgcolor" || k === "accent") v = v.replace("#", "");
    p.set(k, v);
  }
  localStorage.setItem(STORE, JSON.stringify(store));
  const qs = p.toString();
  return `${location.origin}/overlay/${qs ? `?${qs}` : ""}`;
}

let previewTimer: number | undefined;
function updateOverlayUrl(): void {
  syncControlVisuals();
  const url = overlayUrl();
  $<HTMLInputElement>("ov-url").value = url;
  $<HTMLAnchorElement>("open-ov").href = url;
  const previewUrl = `${url}${url.includes("?") ? "&" : "?"}preview=1`;
  clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => {
    $<HTMLIFrameElement>("preview").src = previewUrl;
  }, 140);
}

for (const el of ovInputs) el.addEventListener("input", updateOverlayUrl);

$("reset-style").onclick = () => {
  for (const el of ovInputs) el.value = defaults[el.dataset.k!];
  localStorage.removeItem(STORE);
  updateOverlayUrl();
  toast("Overlay style reset to defaults");
};

$("copy").onclick = async () => {
  await navigator.clipboard.writeText($<HTMLInputElement>("ov-url").value);
  toast("OBS Browser Source URL copied");
};

// Preview backdrop & aspect ratio switchers
const ASPECTS = {
  landscape: { w: 1920, h: 1080, label: "1920 × 1080 · Responsive" },
  portrait: { w: 1080, h: 1920, label: "1080 × 1920 · Vertical 9:16" },
  strip: { w: 1920, h: 320, label: "1920 × 320 · Lower-Third Strip" },
} as const;
type AspectKey = keyof typeof ASPECTS;

let currentBg = "checker";
let currentAspect: AspectKey = "landscape";

function applyPreviewClasses(): void {
  $("preview-wrap").className = `preview ${currentBg} ${currentAspect}`;
  $("preview-res").textContent = ASPECTS[currentAspect].label;
  fitPreview();
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#bg-mode button[data-bg]")) {
  b.onclick = () => {
    currentBg = b.dataset.bg!;
    for (const x of document.querySelectorAll<HTMLButtonElement>("#bg-mode button")) {
      x.classList.toggle("active", x === b);
    }
    applyPreviewClasses();
  };
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#aspect-mode button[data-aspect]")) {
  b.onclick = () => {
    currentAspect = b.dataset.aspect as AspectKey;
    for (const x of document.querySelectorAll<HTMLButtonElement>("#aspect-mode button")) {
      x.classList.toggle("active", x === b);
    }
    applyPreviewClasses();
  };
}

function fitPreview(): void {
  const wrap = $("preview-wrap");
  const iframe = $<HTMLIFrameElement>("preview");
  const { w, h } = ASPECTS[currentAspect];
  iframe.style.width = `${w}px`;
  iframe.style.height = `${h}px`;
  iframe.style.transform = `scale(${wrap.clientWidth / w})`;
}
new ResizeObserver(fitPreview).observe($("preview-wrap"));

// ---------------------------------------------------------------- live transcript
const log = $("log");
const logEmpty = $("log-empty");
let partialEl: HTMLParagraphElement | null = null;
let finalLines: string[] = [];

function updateLineCount(): void {
  const shown = log.querySelectorAll("p:not(.partial)").length;
  $("line-count").textContent = `${shown} ${shown === 1 ? "line" : "lines"}`;
  logEmpty.hidden = shown > 0 || partialEl !== null;
}

function addFinal(text: string, test?: boolean): void {
  const p = document.createElement("p");
  const t = document.createElement("time");
  const ts = new Date().toLocaleTimeString();
  t.textContent = ts;
  const span = document.createElement("span");
  if (test) {
    const tag = document.createElement("span");
    tag.className = "test-tag";
    tag.textContent = "test";
    span.append(tag);
  }
  span.append(text);
  p.append(t, span);
  if (partialEl) partialEl.before(p);
  else log.append(p);
  if (!test) finalLines.push(`[${ts}] ${text}`);
  while (log.querySelectorAll("p").length > 300) {
    log.querySelector("p")?.remove();
  }
  log.scrollTop = log.scrollHeight;
  updateLineCount();
}

$("clear-log").onclick = () => {
  for (const p of log.querySelectorAll("p")) p.remove();
  partialEl = null;
  finalLines = [];
  updateLineCount();
  toast("Transcript log cleared");
};

$("copy-log").onclick = async () => {
  if (!finalLines.length) {
    toast("Nothing to copy yet");
    return;
  }
  await navigator.clipboard.writeText(finalLines.join("\n"));
  toast(`Copied ${finalLines.length} lines`);
};

function onEvent(e: CaptionEvent): void {
  switch (e.type) {
    case "hello":
      showStatus(e.status);
      for (const f of e.recent) addFinal(f.text);
      break;
    case "status":
      showStatus(e);
      break;
    case "final":
      partialEl?.remove();
      partialEl = null;
      addFinal(e.text, e.test);
      break;
    case "partial": {
      const txt = `${e.stable} ${e.unstable}`.trim();
      if (!txt) {
        partialEl?.remove();
        partialEl = null;
        updateLineCount();
        break;
      }
      if (!partialEl) {
        partialEl = document.createElement("p");
        partialEl.className = "partial";
        log.append(partialEl);
      }
      partialEl.textContent = `… ${txt}`;
      log.scrollTop = log.scrollHeight;
      updateLineCount();
      break;
    }
  }
}

connect(onEvent, (ok) => {
  const chip = $("conn-chip");
  chip.className = `chip conn ${ok ? "ok" : "bad"}`;
  $("conn").textContent = ok ? "connected" : "offline";
});

updateOverlayUrl();
fitPreview();
loadSettings().catch((e) => showError(String(e)));
pollStatus();
