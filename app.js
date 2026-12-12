// --- DOM Elements ---
const canvas = document.getElementById("nes-canvas");
const ctx = canvas.getContext("2d");
const emptyState = document.getElementById("empty-state");
const romNameEl = document.getElementById("rom-name");
const romInput = document.getElementById("rom-input");
const cheatInput = document.getElementById("cheat-input");
const cheatSelect = document.getElementById("cheat-pack-select");
const cheatSearch = document.getElementById("cheat-search");
const cheatListEl = document.getElementById("cheat-list");
const activeCountEl = document.getElementById("active-count");
const dropZone = document.getElementById("drop-zone");
const screenFrame = document.getElementById("screen-frame");

const btnPause = document.getElementById("btn-pause");
const btnReset = document.getElementById("btn-reset");
const btnMute = document.getElementById("btn-mute");
const btnCrt = document.getElementById("btn-crt");
const btnControls = document.getElementById("btn-controls");
const controlsModal = document.getElementById("controls-modal");
const keybindListEl = document.getElementById("keybind-list");

// --- State ---
const SCREEN_W = 256;
const SCREEN_H = 240;
const imageData = ctx.createImageData(SCREEN_W, SCREEN_H);
const framebufferU32 = new Uint32Array(imageData.data.buffer);

let isRunning = false;
let isPaused = false;
let isMuted = false;
let animFrameId = null;
let lastRomData = null;

// Cheat State
let allCheats = [];
let activeRamPatches = []; // { addr, val }
let activeRomPatches = []; // { addr, val, compare }
const origRomMem = new Uint8Array(0x8000);

// --- Controls (Editable & Saved) ---
const STORAGE_KEY = "lovebyte_keymap_v1";

const DEFAULT_KEYMAP = {
  UP: "KeyW",
  DOWN: "KeyS",
  LEFT: "KeyA",
  RIGHT: "KeyD",
  START: "Enter",
  SELECT: "Space",
  A: "ArrowUp",
  B: "ArrowLeft",
  TURBO_A: "ArrowDown",
  TURBO_B: "ArrowRight",
};

const CONTROL_GROUPS = [
  {
    title: "D-Pad & System",
    items: [
      { action: "UP", label: "Up" },
      { action: "DOWN", label: "Down" },
      { action: "LEFT", label: "Left" },
      { action: "RIGHT", label: "Right" },
      { action: "START", label: "Start" },
      { action: "SELECT", label: "Select" },
    ],
  },
  {
    title: "Action Buttons",
    items: [
      { action: "A", label: "A" },
      { action: "B", label: "B" },
      { action: "TURBO_A", label: "Turbo A" },
      { action: "TURBO_B", label: "Turbo B" },
    ],
  },
];

const DIRECT_NES_BUTTONS = {
  UP: jsnes.Controller.BUTTON_UP,
  DOWN: jsnes.Controller.BUTTON_DOWN,
  LEFT: jsnes.Controller.BUTTON_LEFT,
  RIGHT: jsnes.Controller.BUTTON_RIGHT,
  A: jsnes.Controller.BUTTON_A,
  B: jsnes.Controller.BUTTON_B,
  START: jsnes.Controller.BUTTON_START,
  SELECT: jsnes.Controller.BUTTON_SELECT,
};

let keymap = loadKeymap();
let listeningAction = null;
const heldActions = new Set();
let turboTick = 0;

function loadKeymap() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return saved ? { ...DEFAULT_KEYMAP, ...saved } : { ...DEFAULT_KEYMAP };
  } catch {
    return { ...DEFAULT_KEYMAP };
  }
}

function saveKeymap() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(keymap));
}

// --- Web Audio Ring Buffer ---
const AUDIO_BUFFER_SIZE = 8192;
const audioLeft = new Float32Array(AUDIO_BUFFER_SIZE);
const audioRight = new Float32Array(AUDIO_BUFFER_SIZE);
let audioWrite = 0;
let audioRead = 0;
let audioCtx = null;

function initAudio() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") audioCtx.resume();
    return;
  }
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AudioContext({ sampleRate: 44100 });
  const scriptNode = audioCtx.createScriptProcessor(1024, 0, 2);

  scriptNode.onaudioprocess = (e) => {
    const outL = e.outputBuffer.getChannelData(0);
    const outR = e.outputBuffer.getChannelData(1);
    for (let i = 0; i < outL.length; i++) {
      if (!isMuted && isRunning && !isPaused && audioRead !== audioWrite) {
        outL[i] = audioLeft[audioRead];
        outR[i] = audioRight[audioRead];
        audioRead = (audioRead + 1) % AUDIO_BUFFER_SIZE;
      } else {
        outL[i] = 0;
        outR[i] = 0;
      }
    }
  };
  scriptNode.connect(audioCtx.destination);
}

// --- JSNES Setup ---
const nes = new jsnes.NES({
  onFrame(frameBuffer) {
    for (let i = 0; i < SCREEN_W * SCREEN_H; i++) {
      framebufferU32[i] = 0xff000000 | frameBuffer[i];
    }
    ctx.putImageData(imageData, 0, 0);
  },
  onAudioSample(left, right) {
    const next = (audioWrite + 1) % AUDIO_BUFFER_SIZE;
    if (next !== audioRead) {
      audioLeft[audioWrite] = left;
      audioRight[audioWrite] = right;
      audioWrite = next;
    }
  },
});

// Snapshot unpatched PRG ROM bytes in $8000-$FFFF and apply active Game Genie / ROM patches
function syncRomRangeAndPatch(startAddr, length) {
  if (!nes.cpu || !nes.cpu.mem) return;
  const end = Math.min(0x10000, startAddr + length);
  for (let addr = Math.max(0x8000, startAddr); addr < end; addr++) {
    origRomMem[addr - 0x8000] = nes.cpu.mem[addr];
  }
  applyRomPatchesToRange(startAddr, end);
}

function applyRomPatchesToRange(startAddr = 0x8000, endAddr = 0x10000) {
  if (!nes.cpu || !nes.cpu.mem || activeRomPatches.length === 0) return;
  for (let i = 0; i < activeRomPatches.length; i++) {
    const p = activeRomPatches[i];
    if (p.addr >= startAddr && p.addr < endAddr) {
      const origByte = origRomMem[p.addr - 0x8000];
      if (p.compare === null || origByte === p.compare) {
        nes.cpu.mem[p.addr] = p.val;
      }
    }
  }
}

function refreshAllRomCheats() {
  if (!nes.cpu || !nes.cpu.mem) return;
  for (let i = 0; i < 0x8000; i++) {
    nes.cpu.mem[0x8000 + i] = origRomMem[i];
  }
  applyRomPatchesToRange(0x8000, 0x10000);
}

// Hook JSNES bank-switching methods so PRG bank swaps get patched immediately
function attachRomCheatHook() {
  if (!nes.mmap || nes.mmap._cheatHooked) return;

  syncRomRangeAndPatch(0x8000, 0x8000);

  const bankMethods = [
    { name: "loadRom", getRange: () => [0x8000, 0x8000] },
    { name: "load8kRomBank", getRange: (_bank, address) => [address, 0x2000] },
    { name: "load16kRomBank", getRange: (_bank, address) => [address, 0x4000] },
    { name: "load32kRomBank", getRange: (_bank, address) => [address, 0x8000] },
  ];

  for (const { name, getRange } of bankMethods) {
    if (typeof nes.mmap[name] === "function") {
      const origFn = nes.mmap[name].bind(nes.mmap);
      nes.mmap[name] = function (...args) {
        const res = origFn(...args);
        const [start, len] = getRange(...args);
        if (typeof start === "number" && start >= 0x8000) {
          syncRomRangeAndPatch(start, len);
        }
        return res;
      };
    }
  }

  nes.mmap._cheatHooked = true;
}

// --- Turbo Button Tick ---
function updateTurboButtons() {
  turboTick = (turboTick + 1) & 3;
  const turboPressed = turboTick < 2;

  if (heldActions.has("TURBO_A")) {
    if (turboPressed) nes.buttonDown(1, jsnes.Controller.BUTTON_A);
    else nes.buttonUp(1, jsnes.Controller.BUTTON_A);
  }

  if (heldActions.has("TURBO_B")) {
    if (turboPressed) nes.buttonDown(1, jsnes.Controller.BUTTON_B);
    else nes.buttonUp(1, jsnes.Controller.BUTTON_B);
  }
}

// --- Main Loop (60 FPS) ---
let lastTime = 0;
const FRAME_TIME = 1000 / 60;

function loop(now) {
  animFrameId = requestAnimationFrame(loop);
  if (!isRunning || isPaused) return;

  if (now - lastTime >= FRAME_TIME - 1) {
    lastTime = now;
    updateTurboButtons();
    applyActiveCheatsPerFrame();
    nes.frame();
    applyActiveCheatsPerFrame();
  }
}

function applyActiveCheatsPerFrame() {
  for (let i = 0; i < activeRamPatches.length; i++) {
    const p = activeRamPatches[i];
    nes.cpu.mem[p.addr] = p.val;
  }
  for (let i = 0; i < activeRomPatches.length; i++) {
    const p = activeRomPatches[i];
    const current = nes.cpu.mem[p.addr];
    if (current !== p.val) {
      origRomMem[p.addr - 0x8000] = current;
      if (p.compare === null || current === p.compare) {
        nes.cpu.mem[p.addr] = p.val;
      }
    }
  }
}

// --- Load ROM ---
function loadRomFile(file) {
  const reader = new FileReader();
  reader.onload = (e) => {
    const bytes = new Uint8Array(e.target.result);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    bootRom(binary, file.name);
  };
  reader.readAsArrayBuffer(file);
}

function bootRom(binaryStr, name) {
  initAudio();
  lastRomData = binaryStr;
  nes.loadROM(binaryStr);
  attachRomCheatHook();

  isRunning = true;
  isPaused = false;
  emptyState.style.display = "none";
  romNameEl.textContent = name;
  btnPause.disabled = false;
  btnReset.disabled = false;
  btnPause.textContent = "Pause";

  if (!animFrameId) animFrameId = requestAnimationFrame(loop);
  autoMatchCheatPack(name);
}

// --- Cheat Engine (Mesen JSON + NESten .cht) ---
const GG_ALPHABET = "APZLGITYEOXUKSVN";

function decodeGameGenie(code) {
  const clean = code.trim().toUpperCase();
  if (clean.length !== 6 && clean.length !== 8) return null;

  const n = [];
  for (const ch of clean) {
    const idx = GG_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    n.push(idx);
  }

  const addr =
    0x8000 |
    ((n[3] & 7) << 12) |
    ((n[5] & 7) << 8) |
    ((n[4] & 8) << 8) |
    ((n[2] & 7) << 4) |
    ((n[1] & 8) << 4) |
    (n[4] & 7) |
    (n[3] & 8);

  if (clean.length === 6) {
    const val = ((n[1] & 7) << 4) | ((n[0] & 8) << 4) | (n[0] & 7) | (n[5] & 8);
    return { addr, val, compare: null };
  } else {
    const val = ((n[1] & 7) << 4) | ((n[0] & 8) << 4) | (n[0] & 7) | (n[7] & 8);
    const compare = ((n[7] & 7) << 4) | ((n[6] & 8) << 4) | (n[6] & 7) | (n[5] & 8);
    return { addr, val, compare };
  }
}

function decodeHtmlEntities(str) {
  const txt = document.createElement("textarea");
  txt.innerHTML = str;
  return txt.value;
}

function parseCheatJson(json) {
  const list = Array.isArray(json.Cheats) ? json.Cheats : [];
  allCheats = list.map((c, idx) => {
    const lines = (c.Codes || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    const patches = [];
    for (const line of lines) {
      if (c.Type === "NesGameGenie") {
        const decoded = decodeGameGenie(line);
        if (decoded) patches.push({ kind: "rom", ...decoded });
      } else if (c.Type === "NesCustom") {
        const parts = line.split(":");
        if (parts.length >= 2) {
          const addr = parseInt(parts[0], 16);
          const val = parseInt(parts[1], 16);
          const compare = parts[2] !== undefined ? parseInt(parts[2], 16) : null;
          if (!isNaN(addr) && !isNaN(val)) {
            patches.push({
              kind: addr < 0x8000 ? "ram" : "rom",
              addr,
              val,
              compare,
            });
          }
        }
      }
    }

    const hasRom = patches.some((p) => p.kind === "rom");
    return {
      id: idx,
      description: decodeHtmlEntities(c.Description || "Unnamed Hack"),
      type: c.Type === "NesGameGenie" ? "GG" : hasRom ? "ROM" : "RAM",
      enabled: Boolean(c.Enabled),
      patches,
    };
  });

  rebuildActiveCheats();
  renderCheatList();
}

function parseNestenCht(text) {
  const raw = [];
  let cur = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k === "CheatName") {
      if (cur.CheatName && cur.Address && cur.SetValue !== undefined) raw.push(cur);
      cur = { CheatName: v };
    } else {
      cur[k] = v;
    }
  }
  if (cur.CheatName && cur.Address && cur.SetValue !== undefined) raw.push(cur);

  const cheats = raw.map((e) => {
    const code = e.ChkValue
      ? `${e.Address}:${e.SetValue}:${e.ChkValue}`
      : `${e.Address}:${e.SetValue}`;
    return {
      Description: e.CheatName,
      Type: "NesCustom",
      Enabled: false,
      Codes: code,
    };
  });
  parseCheatJson({ Cheats: cheats });
}

function rebuildActiveCheats() {
  activeRamPatches = [];
  activeRomPatches = [];
  let count = 0;

  for (const c of allCheats) {
    if (!c.enabled) continue;
    count++;
    for (const p of c.patches) {
      if (p.kind === "ram") activeRamPatches.push(p);
      else activeRomPatches.push(p);
    }
  }
  activeCountEl.textContent = `${count} active`;
  refreshAllRomCheats();
}

function renderCheatList() {
  const query = cheatSearch.value.trim().toLowerCase();
  const filtered = allCheats.filter((c) =>
    c.description.toLowerCase().includes(query)
  );

  if (filtered.length === 0) {
    cheatListEl.innerHTML = `<div class="cheat-empty">No matching hacks found.</div>`;
    return;
  }

  // Cap rendered DOM nodes at 150 for smooth scrolling on massive packs (800+ cheats)
  const visible = filtered.slice(0, 150);
  cheatListEl.innerHTML = "";

  for (const c of visible) {
    const item = document.createElement("div");
    item.className = `cheat-item ${c.enabled ? "active" : ""}`;
    item.innerHTML = `
      <div class="cheat-info">
        <span class="cheat-desc">${c.description}</span>
        <span class="cheat-meta">${c.type} · ${c.patches.length} code${c.patches.length === 1 ? "" : "s"}</span>
      </div>
      <div class="switch"></div>
    `;
    item.addEventListener("click", () => {
      c.enabled = !c.enabled;
      item.classList.toggle("active", c.enabled);
      rebuildActiveCheats();
    });
    cheatListEl.appendChild(item);
  }

  if (filtered.length > 150) {
    const hint = document.createElement("div");
    hint.className = "cheat-empty";
    hint.textContent = `Showing 150 of ${filtered.length} hacks — type in search to filter.`;
    cheatListEl.appendChild(hint);
  }
}

// --- Predefined Cheat Packs (from /cheats/index.json) ---
let availablePacks = [];

async function initCheatPacks() {
  try {
    const res = await fetch("cheats/index.json");
    if (!res.ok) return;
    availablePacks = await res.json();
    for (const filename of availablePacks) {
      const opt = document.createElement("option");
      opt.value = filename;
      opt.textContent = filename.replace(/\.json$/i, "");
      cheatSelect.appendChild(opt);
    }
  } catch {
    // Running without a local server or no index.json yet
  }
}

async function loadCheatPackByName(filename) {
  if (!filename) return;
  try {
    const res = await fetch(`cheats/${encodeURIComponent(filename)}`);
    if (!res.ok) return;
    const json = await res.json();
    parseCheatJson(json);
    cheatSelect.value = filename;
  } catch (err) {
    console.error("Failed to load cheat pack:", err);
  }
}

function normalizeTitle(name) {
  return name
    .replace(/\.(nes|json|cht)$/i, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function autoMatchCheatPack(romFilename) {
  const exactBase = romFilename.replace(/\.nes$/i, "").toLowerCase();
  const exactMatch = availablePacks.find(
    (f) => f.replace(/\.json$/i, "").toLowerCase() === exactBase
  );
  if (exactMatch) {
    loadCheatPackByName(exactMatch);
    return;
  }

  const normRom = normalizeTitle(romFilename);
  const fuzzyMatch = availablePacks.find(
    (f) => normalizeTitle(f) === normRom
  );
  if (fuzzyMatch) loadCheatPackByName(fuzzyMatch);
}

// --- Keyboard Input ---
window.addEventListener("keydown", (e) => {
  if (listeningAction) {
    e.preventDefault();
    keymap[listeningAction] = e.code;
    saveKeymap();
    listeningAction = null;
    renderKeybinds();
    return;
  }

  if (document.activeElement === cheatSearch) return;

  for (const [action, code] of Object.entries(keymap)) {
    if (e.code === code) {
      e.preventDefault();
      if (heldActions.has(action)) continue;
      heldActions.add(action);

      if (action === "TURBO_A") {
        turboTick = 0;
        nes.buttonDown(1, jsnes.Controller.BUTTON_A);
      } else if (action === "TURBO_B") {
        turboTick = 0;
        nes.buttonDown(1, jsnes.Controller.BUTTON_B);
      } else if (DIRECT_NES_BUTTONS[action] !== undefined) {
        nes.buttonDown(1, DIRECT_NES_BUTTONS[action]);
      }
    }
  }
});

window.addEventListener("keyup", (e) => {
  for (const [action, code] of Object.entries(keymap)) {
    if (e.code === code) {
      e.preventDefault();
      heldActions.delete(action);

      if (action === "TURBO_A") {
        if (!heldActions.has("A")) nes.buttonUp(1, jsnes.Controller.BUTTON_A);
      } else if (action === "TURBO_B") {
        if (!heldActions.has("B")) nes.buttonUp(1, jsnes.Controller.BUTTON_B);
      } else if (DIRECT_NES_BUTTONS[action] !== undefined) {
        nes.buttonUp(1, DIRECT_NES_BUTTONS[action]);
      }
    }
  }
});

// --- Controls Modal ---
function renderKeybinds() {
  keybindListEl.innerHTML = "";

  for (const group of CONTROL_GROUPS) {
    const col = document.createElement("div");
    col.className = "keybind-col";

    const heading = document.createElement("div");
    heading.className = "keybind-group-label";
    heading.textContent = group.title;
    col.appendChild(heading);

    for (const { action, label } of group.items) {
      const row = document.createElement("div");
      row.className = "keybind-row";
      const isListening = listeningAction === action;
      row.innerHTML = `
        <span>${label}</span>
        <button class="key-btn ${isListening ? "listening" : ""}">
          ${isListening ? "Press key..." : keymap[action]}
        </button>
      `;
      row.querySelector("button").addEventListener("click", () => {
        listeningAction = action;
        renderKeybinds();
      });
      col.appendChild(row);
    }

    keybindListEl.appendChild(col);
  }
}

btnControls.addEventListener("click", () => {
  renderKeybinds();
  controlsModal.classList.remove("hidden");
});

document.getElementById("btn-close-modal").addEventListener("click", () => {
  listeningAction = null;
  controlsModal.classList.add("hidden");
});

document.getElementById("btn-done-keys").addEventListener("click", () => {
  listeningAction = null;
  controlsModal.classList.add("hidden");
});

document.getElementById("btn-reset-keys").addEventListener("click", () => {
  keymap = { ...DEFAULT_KEYMAP };
  saveKeymap();
  listeningAction = null;
  renderKeybinds();
});

// --- UI Event Listeners ---
romInput.addEventListener("change", (e) => {
  if (e.target.files[0]) loadRomFile(e.target.files[0]);
});

function handleCheatFile(file) {
  const reader = new FileReader();
  reader.onload = (ev) => {
    const text = ev.target.result;
    if (file.name.toLowerCase().endsWith(".cht")) {
      parseNestenCht(text);
    } else {
      parseCheatJson(JSON.parse(text));
    }
  };
  reader.readAsText(file);
}

cheatInput.addEventListener("change", (e) => {
  if (e.target.files[0]) handleCheatFile(e.target.files[0]);
});

cheatSelect.addEventListener("change", (e) => loadCheatPackByName(e.target.value));
cheatSearch.addEventListener("input", renderCheatList);

btnPause.addEventListener("click", () => {
  isPaused = !isPaused;
  btnPause.textContent = isPaused ? "Resume" : "Pause";
});

btnReset.addEventListener("click", () => {
  if (lastRomData) {
    nes.loadROM(lastRomData);
    attachRomCheatHook();
    refreshAllRomCheats();
  }
});

btnMute.addEventListener("click", () => {
  isMuted = !isMuted;
  btnMute.textContent = isMuted ? "Sound: Off" : "Sound: On";
});

btnCrt.addEventListener("click", () => {
  const on = screenFrame.classList.toggle("crt");
  btnCrt.textContent = on ? "CRT: On" : "CRT: Off";
});

// Drag & Drop (.nes, .json, or .cht)
["dragenter", "dragover"].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  })
);

["dragleave", "drop"].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
  })
);

dropZone.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".nes")) {
    loadRomFile(file);
  } else if (lower.endsWith(".json") || lower.endsWith(".cht")) {
    handleCheatFile(file);
  }
});

// Init
initCheatPacks();
