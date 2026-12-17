import "./panel.css";
import { DICT, type Lang } from "./i18n";
import { connect, type CaptionEvent, type OverlayStyle, type Status } from "./ws";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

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

// ---------------------------------------------------------------- language (ID / EN)
let lang: Lang = (localStorage.getItem("layarkata-lang") as Lang) === "id" ? "id" : "en";
const t = (key: string) => DICT[lang][key] ?? DICT.en[key] ?? key;

function applyLanguage(): void {
  localStorage.setItem("layarkata-lang", lang);
  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.dataset.i18n!;
    el.textContent = t(key).replace("{url}", `${location.origin}/overlay/`);
  }
  $<HTMLInputElement>("test-input").placeholder = t("test_placeholder");
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lang-switch button[data-lang]")) {
    b.classList.toggle("active", b.dataset.lang === lang);
  }
  if (lastStatus) showStatus(lastStatus);
  updateLineCount();
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#lang-switch button[data-lang]")) {
  b.onclick = () => {
    lang = b.dataset.lang as Lang;
    applyLanguage();
  };
}

// ---------------------------------------------------------------- quickstart banner
const QS_KEY = "layarkata-qs-hidden";
if (localStorage.getItem(QS_KEY) === "1") $("quickstart").hidden = true;
$("qs-close").onclick = () => {
  $("quickstart").hidden = true;
  localStorage.setItem(QS_KEY, "1");
};

// ---------------------------------------------------------------- toast & banners
let toastTimer: number | undefined;
function toast(msg: string): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), 2600);
}

function showError(msg: string): void {
  $("error").textContent = msg;
  $("error-banner").hidden = !msg;
}
$("error-close").onclick = () => showError("");

function showNotice(msg: string): void {
  $("notice").textContent = msg;
  $("notice-banner").hidden = !msg;
}
$("notice-close").onclick = () => showNotice("");

// ---------------------------------------------------------------- tabs
const tabs = [...document.querySelectorAll<HTMLButtonElement>(".tab[data-tab]")];
const tabPanels = [...document.querySelectorAll<HTMLElement>(".tab-body[data-panel]")];
for (const tab of tabs) {
  tab.onclick = () => {
    const id = tab.dataset.tab!;
    for (const tBtn of tabs) {
      const on = tBtn.dataset.tab === id;
      tBtn.classList.toggle("active", on);
      tBtn.setAttribute("aria-selected", String(on));
    }
    for (const p of tabPanels) p.classList.toggle("active", p.dataset.panel === id);
  };
}

// ---------------------------------------------------------------- status & engine actions
const PLAY_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>`;
const STOP_SVG = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>`;

let lastStatus: Status | null = null;
let currentState: Status["state"] = "stopped";
let actionBusy = false;
let lastServerError = "";
let lastServerNotice = "";

function showStatus(s: Status): void {
  lastStatus = s;
  currentState = s.state;

  const pill = $("state-pill");
  pill.className = `pill ${s.state}`;
  $("state-text").textContent = t(`state_${s.state}`);

  $("device").textContent = s.state === "running" && s.device ? s.device : s.device || t("no_mic");
  $("proc").textContent = s.proc_ms ? `${s.proc_ms} ms` : "–";

  const modelChip = $("model-chip");
  modelChip.textContent = s.model.split("/").pop() ?? s.model;
  modelChip.title = s.model;

  const vram = $("vram-chip");
  const devTag = s.compute_device === "cpu" ? "CPU" : "VRAM";
  vram.textContent = s.model_loaded ? `${devTag}: loaded` : `${devTag}: idle`;
  vram.classList.toggle("loaded", s.model_loaded);

  const db = s.level > 0 ? 20 * Math.log10(s.level) : -60;
  $("level").style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;

  if (s.error && s.error !== lastServerError) {
    lastServerError = s.error;
    showError(s.error);
  } else if (!s.error) {
    lastServerError = "";
  }

  if (s.notice && s.notice !== lastServerNotice) {
    lastServerNotice = s.notice;
    showNotice(s.notice);
  } else if (!s.notice) {
    lastServerNotice = "";
  }

  const btn = $<HTMLButtonElement>("toggle");
  const isActive = s.state === "running" || s.state === "loading";
  const isStopping = s.state === "stopping";
  btn.className = `btn ${isActive || isStopping ? "btn-stop" : "btn-start"}`;
  btn.disabled = isStopping || actionBusy;
  $("toggle-icon").innerHTML = isActive || isStopping ? STOP_SVG : PLAY_SVG;
  $("toggle-label").textContent = isStopping ? t("stopping") : isActive ? t("stop") : t("start");

  const unloadBtn = $<HTMLButtonElement>("unload");
  unloadBtn.hidden = !s.model_loaded || isActive || isStopping;
  unloadBtn.disabled = actionBusy;
}

async function runToggle(): Promise<void> {
  if (actionBusy) return;
  const stopping = currentState === "running" || currentState === "loading";
  actionBusy = true;
  $<HTMLButtonElement>("toggle").disabled = true;
  if (stopping) $("toggle-label").textContent = t("stopping");
  showError("");
  try {
    const st = await apiPost<Status>(stopping ? "/api/stop" : "/api/start");
    showStatus(st);
    toast(stopping ? t("toast_stopped") : t("toast_starting"));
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
    toast(t("toast_unloaded"));
  } catch (e) {
    showError(String(e));
  } finally {
    actionBusy = false;
  }
};

$("clear").onclick = async () => {
  try {
    await apiPost("/api/clear");
    toast(t("toast_cleared_ov"));
  } catch (e) {
    showError(String(e));
  }
};

async function sendTestCaption(): Promise<void> {
  const input = $<HTMLInputElement>("test-input");
  const text = input.value.trim();
  try {
    await apiPost("/api/test", text ? { text } : {});
    toast(t("toast_test_sent"));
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
  setTimeout(pollStatus, 350);
}

// ---------------------------------------------------------------- settings & models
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
  overlay?: Partial<OverlayStyle>;
};
type Device = { label: string; is_default: boolean };
type ModelItem = { id: string; name: string; tag: string; vram: string; size_gb: number; cached: boolean };
type ModelsResp = { cuda: boolean; models: ModelItem[] };

let modelCatalog: ModelItem[] = [];

function setDirty(which: "engine" | "filters", dirty: boolean): void {
  $(`dirty-${which}`).hidden = !dirty;
}

function updateModelHint(): void {
  const sel = $<HTMLSelectElement>("f-model").value;
  const m = modelCatalog.find((x) => x.id === sel);
  const hint = $("model-hint");
  if (!m) {
    hint.textContent = "";
    return;
  }
  hint.textContent = m.cached
    ? `✓ Cached locally (${m.vram} VRAM) — loads in ~2–3s.`
    : `↓ First-time download (~${m.size_gb} GB from Hugging Face, ${m.vram} VRAM).`;
}

async function populateModels(selected: string): Promise<void> {
  try {
    const resp = await apiGet<ModelsResp>("/api/models");
    modelCatalog = resp.models;
    if (!resp.cuda) {
      showNotice("No NVIDIA CUDA GPU detected — LayarKata will run on CPU (int8). Use the 'small' model for best speed.");
    }
    const sel = $<HTMLSelectElement>("f-model");
    sel.replaceChildren();
    for (const m of resp.models) {
      const badge = m.cached ? "✓ Ready" : `↓ ${m.size_gb} GB`;
      sel.add(new Option(`${m.name} · ${m.tag} [${badge}]`, m.id));
    }
    if (![...sel.options].some((o) => o.value === selected)) {
      sel.add(new Option(selected, selected));
    }
    sel.value = selected;
    updateModelHint();
  } catch {
    /* fallback to static options */
  }
}

$<HTMLSelectElement>("f-model").addEventListener("change", updateModelHint);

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
  await Promise.all([populateDevices(cfg.audio.device), populateModels(cfg.asr.model)]);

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

  if (cfg.overlay) loadOverlayStyleIntoForm(cfg.overlay);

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
  btn.textContent = t("applying");
  showError("");
  try {
    const chosenModel = $<HTMLSelectElement>("f-model").value;
    await apiPost("/api/config", {
      audio: { device: $<HTMLSelectElement>("f-device").value || null },
      asr: {
        model: chosenModel,
        finalize_silence: num("f-silence"),
        step_seconds: num("f-step"),
        max_utterance: num("f-maxutt"),
        vad_threshold: num("f-vad"),
        beam_size: num("f-beam"),
        final_beam_size: num("f-fbeam"),
      },
    });
    setDirty("engine", false);
    toast(t("toast_saved_engine"));
    void populateModels(chosenModel);
  } catch (e) {
    showError(String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = t("save_apply");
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
  btn.textContent = t("applying");
  showError("");
  try {
    await apiPost("/api/config", {
      asr: { initial_prompt: $<HTMLTextAreaElement>("f-prompt").value.trim() },
      filters: { blocklist: lines("f-block"), replacements },
    });
    setDirty("filters", false);
    toast(t("toast_saved_filters"));
  } catch (e) {
    showError(String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = t("save_apply");
  }
};

// ---------------------------------------------------------------- live-synced overlay style & presets
const ovInputs = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#ov-form [data-k]")];
const defaults: Record<string, string> = {};
for (const el of ovInputs) defaults[el.dataset.k!] = el.value;

const PRESETS: Record<string, Partial<OverlayStyle>> = {
  gaming: {
    style: "pop",
    accent: "#facc15",
    speed: "normal",
    size: 44,
    weight: "700",
    color: "#ffffff",
    bgcolor: "#000000",
    bg: 0.55,
    stroke: 0,
    lines: 2,
    align: "center",
    pos: "bottom",
    upper: false,
    partial: true,
  },
  tiktok: {
    style: "pill",
    accent: "#facc15",
    speed: "fast",
    size: 52,
    weight: "800",
    color: "#ffffff",
    bgcolor: "#000000",
    bg: 0,
    stroke: 3,
    lines: 2,
    align: "center",
    pos: "bottom",
    upper: true,
    partial: true,
  },
  podcast: {
    style: "typewriter",
    accent: "#38bdf8",
    speed: "smooth",
    size: 38,
    weight: "600",
    color: "#f8fafc",
    bgcolor: "#0f172a",
    bg: 0.72,
    stroke: 0,
    lines: 2,
    align: "left",
    pos: "bottom",
    upper: false,
    partial: true,
  },
  outline: {
    style: "karaoke",
    accent: "#4ade80",
    speed: "normal",
    size: 48,
    weight: "800",
    color: "#ffffff",
    bgcolor: "#000000",
    bg: 0,
    stroke: 4,
    lines: 2,
    align: "center",
    pos: "bottom",
    upper: false,
    partial: true,
  },
};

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
    const chk = document.querySelector<HTMLInputElement>(`input[data-check="${k}"]`);
    if (chk) chk.checked = v === "1";
    if (k === "accent") {
      for (const sw of document.querySelectorAll<HTMLButtonElement>("#accent-swatches button[data-swatch]")) {
        sw.classList.toggle("active", sw.dataset.swatch!.toLowerCase() === v.toLowerCase());
      }
    }
  }
  for (const seg of document.querySelectorAll<HTMLElement>("#ov-form [data-seg]")) {
    const k = seg.dataset.seg!;
    const input = document.querySelector<HTMLInputElement>(`#ov-form [data-k="${k}"]`);
    if (!input) continue;
    const v = input.value;
    for (const b of seg.querySelectorAll<HTMLButtonElement>("button[data-v]")) {
      b.classList.toggle("active", b.dataset.v === v);
    }
  }
}

function loadOverlayStyleIntoForm(style: Partial<OverlayStyle>): void {
  for (const el of ovInputs) {
    const k = el.dataset.k! as keyof OverlayStyle;
    const raw = style[k];
    if (raw === undefined) continue;
    if (typeof raw === "boolean") el.value = raw ? "1" : "0";
    else el.value = String(raw);
  }
  syncControlVisuals();
}

function readOverlayStyle(): OverlayStyle {
  const get = (k: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`#ov-form [data-k="${k}"]`)!.value;
  return {
    style: get("style") as OverlayStyle["style"],
    accent: get("accent"),
    speed: get("speed") as OverlayStyle["speed"],
    size: Number(get("size")),
    font: get("font").trim(),
    weight: get("weight"),
    color: get("color"),
    bgcolor: get("bgcolor"),
    bg: Number(get("bg")),
    stroke: Number(get("stroke")),
    lines: Number(get("lines")),
    hold: Number(get("hold")),
    width: Number(get("width")),
    margin: Number(get("margin")),
    pos: get("pos") as OverlayStyle["pos"],
    align: get("align") as OverlayStyle["align"],
    partial: get("partial") === "1",
    upper: get("upper") === "1",
  };
}

function setActivePreset(name: string | null): void {
  for (const pBtn of document.querySelectorAll<HTMLButtonElement>("#presets button[data-preset]")) {
    pBtn.classList.toggle("active", pBtn.dataset.preset === name);
  }
}

let syncTimer: number | undefined;
function pushOverlayStyleLive(fromPreset = false): void {
  if (!fromPreset) setActivePreset(null);
  syncControlVisuals();
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    void apiPost("/api/overlay", readOverlayStyle()).catch((e) => showError(String(e)));
  }, 70);
}

for (const el of ovInputs) el.addEventListener("input", () => pushOverlayStyleLive());

for (const seg of document.querySelectorAll<HTMLElement>("[data-seg]")) {
  const k = seg.dataset.seg!;
  const hidden = document.querySelector<HTMLInputElement>(`#ov-form [data-k="${k}"]`)!;
  for (const b of seg.querySelectorAll<HTMLButtonElement>("button[data-v]")) {
    b.onclick = () => {
      hidden.value = b.dataset.v!;
      pushOverlayStyleLive();
    };
  }
}
for (const chk of document.querySelectorAll<HTMLInputElement>("input[data-check]")) {
  const k = chk.dataset.check!;
  const hidden = document.querySelector<HTMLInputElement>(`#ov-form [data-k="${k}"]`)!;
  chk.onchange = () => {
    hidden.value = chk.checked ? "1" : "0";
    pushOverlayStyleLive();
  };
}
for (const sw of document.querySelectorAll<HTMLButtonElement>("#accent-swatches button[data-swatch]")) {
  sw.onclick = () => {
    const input = document.querySelector<HTMLInputElement>('#ov-form [data-k="accent"]')!;
    input.value = sw.dataset.swatch!;
    pushOverlayStyleLive();
  };
}
for (const pBtn of document.querySelectorAll<HTMLButtonElement>("#presets button[data-preset]")) {
  pBtn.onclick = () => {
    const name = pBtn.dataset.preset!;
    const preset = PRESETS[name];
    if (!preset) return;
    loadOverlayStyleIntoForm(preset);
    setActivePreset(name);
    pushOverlayStyleLive(true);
    toast(t("toast_preset"));
  };
}

$("reset-style").onclick = () => {
  for (const el of ovInputs) el.value = defaults[el.dataset.k!];
  pushOverlayStyleLive();
  toast(t("toast_reset"));
};

// Permanent live-synced OBS URL (never changes when tweaking sliders!)
const permanentOverlayUrl = `${location.origin}/overlay/`;
$<HTMLInputElement>("ov-url").value = permanentOverlayUrl;
$<HTMLAnchorElement>("open-ov").href = permanentOverlayUrl;
$<HTMLIFrameElement>("preview").src = `${permanentOverlayUrl}?preview=1`;

$("copy").onclick = async () => {
  await navigator.clipboard.writeText(permanentOverlayUrl);
  toast(t("toast_copied"));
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

// ---------------------------------------------------------------- live transcript & SRT export
const log = $("log");
const logEmpty = $("log-empty");
let partialEl: HTMLParagraphElement | null = null;
let finalLines: string[] = [];

function updateLineCount(): void {
  const shown = log.querySelectorAll("p:not(.partial)").length;
  $("line-count").textContent = lang === "id" ? `${shown} baris` : `${shown} ${shown === 1 ? "line" : "lines"}`;
  logEmpty.hidden = shown > 0 || partialEl !== null;
}

function addFinal(text: string, test?: boolean): void {
  const p = document.createElement("p");
  const tEl = document.createElement("time");
  const ts = new Date().toLocaleTimeString();
  tEl.textContent = ts;
  const span = document.createElement("span");
  if (test) {
    const tag = document.createElement("span");
    tag.className = "test-tag";
    tag.textContent = "test";
    span.append(tag);
  }
  span.append(text);
  p.append(tEl, span);
  if (partialEl) partialEl.before(p);
  else log.append(p);
  if (!test) finalLines.push(`[${ts}] ${text}`);
  while (log.querySelectorAll("p").length > 300) {
    log.querySelector("p")?.remove();
  }
  log.scrollTop = log.scrollHeight;
  updateLineCount();
}

$("clear-log").onclick = async () => {
  for (const p of log.querySelectorAll("p")) p.remove();
  partialEl = null;
  finalLines = [];
  updateLineCount();
  await apiPost("/api/transcript/clear").catch(() => {});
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

$("export-srt").onclick = async () => {
  try {
    const res = await fetch("/api/transcript.srt");
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const srt = await res.text();
    if (!srt.trim()) {
      toast(t("toast_srt_empty"));
      return;
    }
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `LayarKata_${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.srt`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(t("toast_srt_ok"));
  } catch (e) {
    showError(String(e));
  }
};

function onEvent(e: CaptionEvent): void {
  switch (e.type) {
    case "hello":
      showStatus(e.status);
      if (e.overlay) loadOverlayStyleIntoForm(e.overlay);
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

applyLanguage();
syncControlVisuals();
fitPreview();
loadSettings().catch((e) => showError(String(e)));
pollStatus();
