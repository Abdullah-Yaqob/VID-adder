import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";

/** Longer side cap (4K) to avoid WASM memory blowups. */
const MAX_SIDE = 3840;
const FPS = 30;

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const browseBtn = document.getElementById("browseBtn");
const listSection = document.getElementById("listSection");
const clipList = document.getElementById("clipList");
const reverseBtn = document.getElementById("reverseBtn");
const clearBtn = document.getElementById("clearBtn");
const mergeBtn = document.getElementById("mergeBtn");
const includeAudio = document.getElementById("includeAudio");
const progressWrap = document.getElementById("progressWrap");
const progressBar = document.getElementById("progressBar");
const progressText = document.getElementById("progressText");
const errorMsg = document.getElementById("errorMsg");
const targetSize = document.getElementById("targetSize");

/** @type {{ file: File, id: string }[]} */
let clips = [];
let ffmpegInstance = null;
let loadPromise = null;

/** @type {{ step: number; total: number }} */
const mergeProgress = { step: 0, total: 1 };

let sizeHintToken = 0;
let sizeHintTimer = 0;

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @param {File} file
 * @returns {Promise<{ w: number; h: number }>}
 */
function readVideoDims(file) {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "metadata";
    const url = URL.createObjectURL(file);
    const cleanup = () => {
      URL.revokeObjectURL(url);
      v.removeAttribute("src");
    };
    v.addEventListener("loadedmetadata", () => {
      const w = v.videoWidth;
      const h = v.videoHeight;
      cleanup();
      if (w > 1 && h > 1) resolve({ w, h });
      else reject(new Error("dims"));
    });
    v.addEventListener("error", () => {
      cleanup();
      reject(new Error("load"));
    });
    v.src = url;
  });
}

/**
 * @param {File[]} files
 * @returns {Promise<{ W: number; H: number }>}
 */
async function pickOutputDimensions(files) {
  let best = { w: 1920, h: 1080, area: 1920 * 1080 };
  for (const file of files) {
    try {
      const { w, h } = await readVideoDims(file);
      const area = w * h;
      if (area > best.area) best = { w, h, area };
    } catch {
      /* keep best */
    }
  }
  let W = best.w;
  let H = best.h;
  const maxSide = Math.max(W, H);
  if (maxSide > MAX_SIDE) {
    const s = MAX_SIDE / maxSide;
    W = Math.round(W * s);
    H = Math.round(H * s);
  }
  W = Math.max(16, W - (W % 2));
  H = Math.max(16, H - (H % 2));
  return { W, H };
}

function showError(text) {
  errorMsg.textContent = text;
  errorMsg.hidden = !text;
}

function setProgress(pct, text) {
  progressWrap.hidden = false;
  progressBar.style.setProperty("--p", `${Math.min(100, Math.max(0, pct))}%`);
  progressText.textContent = text;
}

function hideProgress() {
  progressWrap.hidden = true;
  progressBar.style.setProperty("--p", "0%");
}

function clearDropOverlays() {
  clipList.querySelectorAll(".clip-item--over").forEach((el) => el.classList.remove("clip-item--over"));
}

function moveClip(id, delta) {
  const i = clips.findIndex((c) => c.id === id);
  if (i < 0) return;
  const j = i + delta;
  if (j < 0 || j >= clips.length) return;
  const [row] = clips.splice(i, 1);
  clips.splice(j, 0, row);
  syncUI();
}

function scheduleTargetSizeHint() {
  if (!clips.length) {
    targetSize.hidden = true;
    return;
  }
  targetSize.hidden = false;
  targetSize.textContent = "Measuring output size…";
  window.clearTimeout(sizeHintTimer);
  sizeHintTimer = window.setTimeout(async () => {
    const token = ++sizeHintToken;
    try {
      const { W, H } = await pickOutputDimensions(clips.map((c) => c.file));
      if (token !== sizeHintToken) return;
      targetSize.textContent = `Output ${W}×${H} — from your largest clip (long side ≤ ${MAX_SIDE}px)`;
    } catch {
      if (token !== sizeHintToken) return;
      targetSize.textContent = "Output size is chosen when you merge";
    }
  }, 300);
}

function renderList() {
  clipList.innerHTML = "";
  clips.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "clip-item";
    li.dataset.id = item.id;

    li.innerHTML = `
      <span class="clip-item__order" aria-hidden="true"></span>
      <span class="clip-item__handle" draggable="true" role="button" tabindex="0" aria-label="Drag to reorder" title="Drag to reorder">⋮⋮</span>
      <div class="clip-item__main">
        <span class="clip-item__name"></span>
        <span class="clip-item__meta"></span>
      </div>
      <div class="clip-item__tools">
        <button type="button" class="btn btn--icon btn--tool" data-up aria-label="Move up">↑</button>
        <button type="button" class="btn btn--icon btn--tool" data-down aria-label="Move down">↓</button>
        <button type="button" class="btn btn--icon btn--tool btn--danger" data-remove aria-label="Remove">×</button>
      </div>
    `;

    li.querySelector(".clip-item__order").textContent = String(index + 1);
    li.querySelector(".clip-item__name").textContent = item.file.name;
    li.querySelector(".clip-item__meta").textContent = formatSize(item.file.size);

    const up = li.querySelector("[data-up]");
    const down = li.querySelector("[data-down]");
    up.disabled = index === 0;
    down.disabled = index === clips.length - 1;
    up.addEventListener("click", (e) => {
      e.stopPropagation();
      moveClip(item.id, -1);
    });
    down.addEventListener("click", (e) => {
      e.stopPropagation();
      moveClip(item.id, 1);
    });
    li.querySelector("[data-remove]").addEventListener("click", (e) => {
      e.stopPropagation();
      clips = clips.filter((c) => c.id !== item.id);
      syncUI();
    });

    const handle = li.querySelector(".clip-item__handle");
    handle.addEventListener("dragstart", (e) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", item.id);
      li.classList.add("clip-item--dragging");
    });
    handle.addEventListener("dragend", () => {
      li.classList.remove("clip-item--dragging");
      clearDropOverlays();
    });

    handle.addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveClip(item.id, -1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        moveClip(item.id, 1);
      }
    });

    li.addEventListener("dragenter", (e) => {
      e.preventDefault();
      li.classList.add("clip-item--over");
    });
    li.addEventListener("dragleave", (e) => {
      if (!li.contains(e.relatedTarget)) li.classList.remove("clip-item--over");
    });
    li.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    });
    li.addEventListener("drop", (e) => {
      e.preventDefault();
      li.classList.remove("clip-item--over");
      const draggedId = e.dataTransfer.getData("text/plain");
      if (!draggedId || draggedId === item.id) return;
      const from = clips.findIndex((c) => c.id === draggedId);
      const to = index;
      if (from < 0) return;
      const [removed] = clips.splice(from, 1);
      clips.splice(to, 0, removed);
      syncUI();
    });

    clipList.appendChild(li);
  });
}

function syncUI() {
  listSection.hidden = clips.length === 0;
  mergeBtn.disabled = clips.length < 2;
  reverseBtn.disabled = clips.length < 2;
  renderList();
  scheduleTargetSizeHint();
}

function addFiles(fileList) {
  const next = [...clips];
  for (const file of fileList) {
    if (!file.type.startsWith("video/")) continue;
    next.push({ file, id: uid() });
  }
  clips = next;
  syncUI();
  showError("");
}

browseBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  if (fileInput.files?.length) addFiles(fileInput.files);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("dropzone--drag");
  });
});
["dragleave", "drop"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    if (ev === "drop" || !dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove("dropzone--drag");
    }
  });
});
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

reverseBtn.addEventListener("click", () => {
  if (clips.length < 2) return;
  clips.reverse();
  syncUI();
});

clearBtn.addEventListener("click", () => {
  clips = [];
  syncUI();
  showError("");
  hideProgress();
});

async function ensureFfmpeg() {
  if (ffmpegInstance?.loaded) return ffmpegInstance;
  if (loadPromise) return loadPromise;

  const ffmpeg = new FFmpeg();
  ffmpeg.on("log", ({ message }) => {
    if (message.includes("Error") || message.includes("error")) {
      console.warn("[ffmpeg]", message);
    }
  });
  ffmpeg.on("progress", ({ progress }) => {
    const total = mergeProgress.total > 0 ? mergeProgress.total : 1;
    const overall = (mergeProgress.step + progress) / total;
    const pct = Math.min(98, Math.round(8 + overall * 88));
    setProgress(
      pct,
      `Step ${mergeProgress.step + 1} of ${mergeProgress.total} — ${Math.round(progress * 100)}%`
    );
  });

  loadPromise = (async () => {
    setProgress(2, "Loading FFmpeg (first time may take a minute)…");
    const ver = "0.12.10";
    const base = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${ver}/dist/esm`;
    await ffmpeg.load({
      coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
    });
    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })();

  return loadPromise;
}

function extFor(file) {
  const m = /\.([a-z0-9]+)$/i.exec(file.name);
  return (m ? m[1] : "mp4").toLowerCase();
}

function filterTwoInputs(withAudio, W, H) {
  const scale0 = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}[v0]`;
  const scale1 = `[1:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}[v1]`;
  if (withAudio) {
    const a0 = `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,aresample=48000[a0]`;
    const a1 = `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,aresample=48000[a1]`;
    return `${scale0};${scale1};${a0};${a1};[v0][a0][v1][a1]concat=n=2:v=1:a=1[outv][outa]`;
  }
  return `${scale0};${scale1};[v0][v1]concat=n=2:v=1:a=0[outv]`;
}

async function mergeTwoFiles(ffmpeg, left, right, output, withAudio, W, H) {
  const filter = filterTwoInputs(withAudio, W, H);
  const args = [
    "-i",
    left,
    "-i",
    right,
    "-filter_complex",
    filter,
    "-map",
    "[outv]",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
  ];
  if (withAudio) args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "192k");
  else args.push("-an");
  args.push(output);
  await ffmpeg.exec(args);
}

mergeBtn.addEventListener("click", async () => {
  if (clips.length < 2) return;
  showError("");
  mergeBtn.disabled = true;
  setProgress(1, "Starting…");

  const n = clips.length;
  const steps = n - 1;
  mergeProgress.total = steps;

  try {
    const ffmpeg = await ensureFfmpeg();
    const withAudio = includeAudio.checked;

    setProgress(3, "Reading video dimensions…");
    const { W, H } = await pickOutputDimensions(clips.map((c) => c.file));
    setProgress(5, `Output ${W}×${H} — merging…`);

    const ext0 = extFor(clips[0].file);
    const ext1 = extFor(clips[1].file);
    const firstLeft = `c0.${ext0}`;
    const firstRight = `c1.${ext1}`;
    setProgress(6, `Reading clip 1 of ${n}…`);
    await ffmpeg.writeFile(firstLeft, await fetchFile(clips[0].file));
    setProgress(7, `Reading clip 2 of ${n}…`);
    await ffmpeg.writeFile(firstRight, await fetchFile(clips[1].file));

    let accIn = "acc0.mp4";
    let accOut = "acc1.mp4";

    mergeProgress.step = 0;
    await mergeTwoFiles(ffmpeg, firstLeft, firstRight, accIn, withAudio, W, H);
    await ffmpeg.deleteFile(firstLeft);
    await ffmpeg.deleteFile(firstRight);

    for (let i = 2; i < n; i++) {
      mergeProgress.step = i - 1;
      const ext = extFor(clips[i].file);
      const nextName = `next.${ext}`;
      setProgress(
        Math.min(8, 7 + Math.round(((i - 1) / steps) * 4)),
        `Reading clip ${i + 1} of ${n}…`
      );
      await ffmpeg.writeFile(nextName, await fetchFile(clips[i].file));
      await mergeTwoFiles(ffmpeg, accIn, nextName, accOut, withAudio, W, H);
      await ffmpeg.deleteFile(accIn);
      await ffmpeg.deleteFile(nextName);
      [accIn, accOut] = [accOut, accIn];
    }

    const data = await ffmpeg.readFile(accIn);
    const blob = new Blob([data], { type: "video/mp4" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `merged-${Date.now()}.mp4`;
    a.click();
    URL.revokeObjectURL(url);

    await ffmpeg.deleteFile(accIn);
    const otherAcc = accIn === "acc0.mp4" ? "acc1.mp4" : "acc0.mp4";
    try {
      await ffmpeg.deleteFile(otherAcc);
    } catch {
      /* unused ping-pong slot */
    }

    setProgress(100, "Done — download started.");
  } catch (err) {
    console.error(err);
    showError(
      err?.message?.includes("audio") || includeAudio.checked
        ? "Merge failed. Try turning off “Include audio” if some clips have no sound, or use shorter clips."
        : "Merge failed. Many large clips can exceed browser memory — try shorter files or fewer at once."
    );
    hideProgress();
  } finally {
    mergeProgress.step = 0;
    mergeProgress.total = 1;
    mergeBtn.disabled = clips.length < 2;
  }
});

syncUI();
