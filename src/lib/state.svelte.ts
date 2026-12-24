// App state: source, playback, ranges, crop, spec fields, plan, jobs, settings.
import { convertFileSrc } from "@tauri-apps/api/core";
import * as ipc from "./ipc";
import { load, save } from "./persist";
import { describeEdit } from "./history";
import * as zoomMath from "./zoom";
import { siteOf, refusal } from "./sites";
import * as ramp from "./ramp";
import * as rot from "./rotation";
import { fitIn, indexAt, joinedInfo, lens, orderFor, remapPoints, remapSegments, remapTime, startsOf, type TimelineClip } from "./clips";
import { AUDIO_LABEL, BUILTIN_PRESETS, CODECS_BY_CONTAINER, CRF_RANGE, audioCodecFor } from "./presets";
import { fitRatio, fromView, isFull, move, ratioOf, round, toView, viewSize, type AspectLock, type View as Turn } from "./crop";
import * as seg from "./segments";
import { fmtTime } from "./time";
import { motionWarnings } from "./motion";
import { exactBox, percentBox, stepBox, withLimit, type Box, type ResMode } from "./resolution";
import type {
  Adjust,
  Codec,
  ConfigInfo,
  Container,
  Crop,
  Effort,
  EncodeSpec,
  Job,
  MediaInfo,
  PlanInfo,
  Playback,
  Preset,
  PresetEntry,
  Rate,
  Background,
  Canvas,
  Rotate,
  RotatePoint,
  Segment,
  Settings,
  SpeedPoint,
  StabMethod,
  ToolsStatus,
  ZoomPoint,
  WatermarkPlace,
} from "./types";

export type SubsKind = "off" | "embedded" | "file";

export const DEFAULT_SETTINGS: Settings = {
  ffmpegPath: null,
  ytdlpPath: null,
  ytdlpArgs: [],
  downloadDir: null,
  keepDir: null,
  outputDir: null,
  outputMode: null,
  ytdlpCookies: null,
  nameTemplate: "{name}_{start}-{end}",
  lastPreset: null,
  presets: [],
};

/** Split an argument line into words; double quotes group words with spaces. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2]);
  return out;
}

/** The timeline track's height: standard and tallest, px. */
/** Size limit aim in percent: webm.py's `-l` (1000/1024 of the limit), plan.rs DEFAULT_SIZE_TARGET */
export const SIZE_TARGET_DEFAULT = 100000 / 1024;
/** a percentage to at most 2 decimals: 97.65625 -> "97.66" */
export const fmtPct = (p: number) => String(Math.round(p * 100) / 100);
export const TRACK_MIN = 26;
/** the track's standard height: thumbnails large enough to see */
export const TRACK_STD = 72;
export const TRACK_MAX = 240;

/** "3.5 s", "1:05" */
const fmtSecs = (s: number) => (s < 60 ? `${Math.round(s * 10) / 10} s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

const numOrNull = (v: number | null | undefined): number | null =>
  v === null || v === undefined || !Number.isFinite(v) || v <= 0 ? null : v;

/** maxWidth/maxHeight are u32 on the Rust side, so a fraction would fail to deserialize. */
const intOrNull = (v: number | null | undefined): number | null => {
  const n = numOrNull(v);
  return n === null ? null : Math.max(1, Math.round(n));
};

export type CanvasMode = "auto" | "9:16" | "16:9" | "1:1" | "4:5" | "ratio" | "size";

/** The frame for a w x h picture, as the engine's canvas.rs frame_size: the canvas's own size
 *  (exact), or the smallest frame of its shape that holds the picture; even numbers. */
export function frameSize(c: Canvas, w: number, h: number): [number, number] {
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  if (c.exact) return [Math.max(2, Math.floor(c.w / 2) * 2), Math.max(2, Math.floor(c.h / 2) * 2)];
  const r = c.w / c.h;
  return w / h > r ? [even(w), even(w / r)] : [even(h * r), even(h)];
}

/** Settings that belong to the file being edited, kept with its edit (EditMemory.opts) so a
 *  file opened again looks and plays as it was left (Settings > Files > Opening a file again). */
const FILE_OPTIONS = [
  "speed", "playback", "fadeIn", "fadeOut", "denoise", "stabilize", "smoothSlowmo", "deinterlace", "tonemap",
  "volumeDb", "normalize", "audioTrack", "subsKind", "subsTrack", "subsFile", "subsDelay",
  "captionText", "title", "outputName",
  "canvas", "canvasRW", "canvasRH", "canvasW", "canvasH", "frameFill", "frameBg",
] as const;

/** Option fields remembered in localStorage between runs (not tied to one source). */
const REMEMBERED = [
  "presetName", "container", "codec", "rateMode", "maxBytes", "crf", "maxBitrateK", "autoScale",
  "maxWidth", "maxHeight", "fps", "speed", "playback", "denoise", "stabilize", "smoothSlowmo", "fadeIn", "fadeOut", "effort",
  "twoPass", "audioOn", "audioBitrateK", "volumeDb", "normalize", "separate", "aspect",
  "resMode", "resStep", "resPct", "exactEdge", "exactVal", "stepBy",
  "logoPath", "logoCorner", "logoSize", "logoOpacity", "logoX", "logoY", "logoSpacing", "logoAngle",
  "captionFont", "captionColor", "captionOutlineColor", "captionOutline",
  "canvas", "canvasRW", "canvasRH", "canvasW", "canvasH", "frameFill", "frameBg",
] as const;

/** The remembered options still restored when the app starts from the preset (Settings >
 *  Files > On start): how things are laid out and chosen, not what an encode does. The logo
 *  file is not among them, so a watermark is never added without being picked again. */
const KEPT_ON_FRESH_START: ReadonlySet<string> = new Set([
  "aspect", "resStep", "resPct", "exactEdge", "exactVal", "stepBy", "canvasRW", "canvasRH", "canvasW", "canvasH",
  "logoCorner", "logoSize", "logoOpacity", "logoX", "logoY", "logoSpacing", "logoAngle",
  "captionFont", "captionColor", "captionOutlineColor", "captionOutline",
]);

export const NEUTRAL_ADJUST: Adjust = { brightness: 0, contrast: 1, saturation: 1, gamma: 1, hue: 0, curve: [], temperature: 0, tint: 0 };

export const isNeutral = (a: Adjust) =>
  a.brightness === 0 && a.contrast === 1 && a.saturation === 1 && a.gamma === 1 && a.hue === 0 && !a.temperature && !a.tint && a.curve.every(([x, y]) => Math.abs(x - y) < 1e-4);

export type View = "editor" | "batch" | "splits" | "queue";

/** Per-file changes a batch item can make to the global settings. */
export type ItemOverrides = {
  segments: Segment[];
  crop: Crop | null;
  /** undefined = the global frame rate cap */
  fps?: number | null;
  audioOff: boolean;
};

/** A short message in the top-right stack (Toasts.svelte). */
export type Toast = {
  id: number;
  kind: "done" | "over" | "failed" | "info";
  title: string;
  text: string;
  /** a file the toast offers to play or reveal */
  path: string | null;
};

/** Display refresh rates offered for the motion check. */
export const REFRESH_RATES = [50, 60, 75, 90, 100, 120, 144, 165, 240];

/** One undo step: the files on the timeline (their ids), ranges, output order, selected range, crop, rotation, flips, adjustments. */
type EditSnap = {
  clips: number[];
  filled: number[];
  segments: Segment[];
  order: number[] | null;
  sel: number;
  crop: Crop | null;
  rotate: Rotate;
  mirror: boolean;
  vflip: boolean;
  adjust: Adjust;
  speedRamp: SpeedPoint[];
  rotatePoints: RotatePoint[];
  zoom: ZoomPoint[];
  zoomLevel: number;
};
/** followV 2: follow keyframes are 0..1 of the whole picture; before, of the crop */
type EditMemory = {
  segments: Segment[];
  order: number[] | null;
  crop: Crop | null;
  speedRamp?: SpeedPoint[];
  /** rotation keyframes, and the Rotate setting (with or without them) */
  rotatePoints?: RotatePoint[];
  rotate?: Rotate;
  mirror?: boolean;
  vflip?: boolean;
  adjust?: Adjust;
  /** the file's own settings (FILE_OPTIONS) as they were left */
  opts?: Record<string, unknown>;
  zoom?: ZoomPoint[];
  followV?: number;
  zoomLevel?: number;
  t: number;
};

function loadRecent(): string[] {
  const r = load<unknown>("recent");
  return Array.isArray(r) ? r.filter((p): p is string => typeof p === "string").slice(0, 10) : [];
}

export type SampleState = {
  busy: boolean;
  at: number;
  path: string | null;
  sizeBytes: number | null;
  kbps: number | null;
  error: string | null;
};

class AppState {
  // tools and settings
  tools = $state<ToolsStatus | null>(null);
  /** RIFE (Settings > Tools > Interpolation) is installed; null until known */
  rifeInstalled = $state<boolean | null>(null);
  async refreshRife() {
    this.rifeInstalled = !!(await ipc.toolInstalled("rife").catch(() => null));
  }
  settings = $state<Settings>({ ...DEFAULT_SETTINGS });
  jobs = $state<Job[]>([]);
  settingsOpen = $state(false);
  keysOpen = $state(false);
  /** Recently opened files, newest first (localStorage, per machine). */
  recent = $state<string[]>(loadRecent());
  /** Settings > Look: the sidebar's width can be changed by dragging its edge (per machine). */
  sideResize = $state(load<boolean>("sideResize") ?? false);
  setSideResize(on: boolean) {
    this.sideResize = on;
    save("sideResize", on);
  }
  /** Settings > Look: the timeline can be made taller by dragging its top edge (per machine). */
  timelineResize = $state(load<boolean>("timelineResize") ?? false);
  setTimelineResize(on: boolean) {
    this.timelineResize = on;
    save("timelineResize", on);
  }
  /** The timeline track's height when it is resizable, px (26 is the standard). */
  trackHeight = $state(Math.min(TRACK_MAX, Math.max(TRACK_MIN, load<number>("trackHeight") ?? TRACK_STD)));
  setTrackHeight(h: number, remember = true) {
    this.trackHeight = Math.round(Math.min(TRACK_MAX, Math.max(TRACK_MIN, h)));
    if (remember) save("trackHeight", this.trackHeight);
  }
  get trackH(): number {
    return this.timelineResize ? this.trackHeight : TRACK_STD;
  }
  /** Settings > Files: keep and show the recent files list (per machine). */
  showRecent = $state(load<boolean>("showRecent") ?? true);
  setShowRecent(on: boolean) {
    this.showRecent = on;
    save("showRecent", on);
    // turned off: the list is not kept either
    if (!on) this.clearRecent();
  }
  clearRecent() {
    this.recent = [];
    save("recent", []);
  }
  ready = $state(false); // init() has loaded settings and restored the remembered options
  /** Jobs running or waiting. */
  activeJobs = $derived(this.jobs.filter((j) => j.status === "running" || j.status === "pending").length);
  runningJob = $derived(this.jobs.find((j) => j.status === "running") ?? null);
  /** Left side: the editor (player and timeline) or the queue. */
  view = $state<View>("editor");
  /** The batch item being edited in the editor (trim and crop), or null. */
  batchEdit = $state<{ id: number; name: string } | null>(null);
  /** Jobs that finished while the queue was not shown; cleared when it is. */
  unseen = $state({ done: 0, failed: 0 });
  urlOpen = $state(false);
  urlInitial = $state("");
  sample = $state<SampleState | null>(null);
  private sampleSeq = 0;
  /** Messages in the top-right stack, newest first. */
  toasts = $state<Toast[]>([]);
  private toastSeq = 0;
  /** config.toml lists and the preset files; null until loaded (the built-in list is used meanwhile). */
  config = $state<ConfigInfo | null>(null);

  // source
  media = $state<MediaInfo | null>(null);
  videoSrc = $state<string | null>(null);
  usingProxy = $state(false);
  /** The preview copy holds the source's own streams (full resolution). */
  proxyRemuxed = $state(false);
  proxyFraction = $state<number | null>(null); // non-null while a proxy is being made

  // ---------- several files on the timeline ----------

  /** The files on the timeline, one after another, when there are two or more; empty with one
   *  file. `media` then describes them as one source, and every time is timeline time. */
  clips = $state.raw<TimelineClip[]>([]);
  multi = $derived(this.clips.length > 1);
  /** ids of the clips zoomed to fill the first one's frame; the others are fitted, with bars */
  filled = $state<number[]>([]);
  /** what added clips start with: the last choice of Fill frame (remembered) */
  private fillNew = load<boolean>("fillClips") === true;
  /** the clips of another shape than the first: fitted, they have bars */
  oddClips = $derived.by((): number[] => {
    const v = this.clips[0]?.info.video;
    return v ? this.clips.filter((c) => Math.abs((c.info.video.width * v.height) / Math.max(1, c.info.video.height * v.width) - 1) > 0.0005).map((c) => c.id) : [];
  });
  allFilled = $derived(this.oddClips.length > 0 && this.oddClips.every((id) => this.filled.includes(id)));
  clipStarts = $derived(startsOf(lens(this.clips)));
  /** the file at the playhead: its player is `video` (with one file, just that player's id) */
  clipId = $state(0);
  /** the player whose picture shows: the last one until the next has its frame ready */
  shownId = $state(0);
  clipIndex = $derived(this.clips.findIndex((c) => c.id === this.clipId));
  /** where the file at the playhead starts on the timeline */
  clipOff = $derived(this.multi ? (this.clipStarts[this.clipIndex] ?? 0) : 0);
  /** the clip whose preview copy is being made */
  proxyFor = $state<number | null>(null);
  /** every mounted player, by clip id (Player.svelte) */
  els = new Map<number, HTMLVideoElement>();
  /** every file that was on this timeline, for undo */
  private clipPool = new Map<number, TimelineClip>();
  private nextClipId = 1;
  /** start the player at the playhead as soon as it can play */
  private playWhenReady = false;
  /** the file being tracked or searched for cuts, whose progress events count */
  workPath: string | null = null;
  busy = $state<string | null>(null);
  error = $state<string | null>(null);
  dragging = $state(false);
  /** files are dragged over the timeline */
  draggingClips = $state(false);

  // playback; the <video> element registers itself here
  video = $state.raw<HTMLVideoElement | null>(null);
  current = $state(0);
  paused = $state(true);
  loop = $state(false);
  private loopTouched = false;
  /** the preview's sound (not the encode's): muted, and the volume 0..1; remembered */
  muted = $state(load<boolean>("muted") === true);
  volume = $state(Math.min(1, Math.max(0, load<number>("volume") ?? 1)));

  toggleMute() {
    // unmuting at volume 0 would still be silent
    if (this.muted && this.volume === 0) this.setVolume(0.5);
    this.muted = !this.muted;
    save("muted", this.muted);
  }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, Math.round(v * 100) / 100));
    this.muted = this.volume === 0;
    save("volume", this.volume);
    save("muted", this.muted);
  }

  // ranges on the source timeline, sorted by start; empty = whole file
  segments = $state<Segment[]>([]);
  sel = $state(-1); // index of the selected range
  separate = $state(false); // each range as its own job
  /** Cut only: copy the streams without encoding. Not remembered between sessions. */
  streamCopy = $state(false);
  /** Timeline pictures (Settings), remembered. */
  showFilm = $state(load<boolean>("timelineFilm") ?? true);
  showWave = $state(load<boolean>("timelineWave") ?? false);
  /** Thumbnails from every frame (made after the key frame ones, cached), not only from key frames. Remembered. */
  exactThumbs = $state(load<boolean>("timelineExact") ?? true);
  /** Size limit: encode again when the file misses the limit (up to 4 attempts); off, one
   *  attempt. Remembered; off to start with. */
  sizeRetries = $state(load<boolean>("sizeRetries") ?? false);
  setSizeRetries(on: boolean) {
    this.sizeRetries = on;
    save("sizeRetries", on);
  }
  /** Size limit: the share of the limit an encode aims at, in percent. Remembered; webm.py's
   *  1000/1024 to start with (plan.rs DEFAULT_SIZE_TARGET). */
  sizeTarget = $state(load<number>("sizeTarget") ?? SIZE_TARGET_DEFAULT);
  setSizeTarget(pct: number) {
    this.sizeTarget = Number.isFinite(pct) ? Math.min(100, Math.max(50, pct)) : SIZE_TARGET_DEFAULT;
    save("sizeTarget", this.sizeTarget);
  }
  /** Add to queue starts the queue too, instead of leaving the job waiting; remembered */
  queueAutoStart = $state(load<boolean>("queueAutoStart") ?? false);
  setQueueAutoStart(on: boolean) {
    this.queueAutoStart = on;
    save("queueAutoStart", on);
  }
  setExactThumbs(on: boolean) {
    this.exactThumbs = on;
    save("timelineExact", on);
  }
  setTimelinePics(film: boolean, wave: boolean) {
    this.showFilm = film;
    this.showWave = wave;
    save("timelineFilm", film);
    save("timelineWave", wave);
  }
  /** Output order as range ids, once the edit strip has reordered them. */
  order = $state<number[] | null>(null);
  private nextSegId = 1;
  /** Play the ranges one after another in output order. */
  playEdit = $state(false);
  /** Play edit: id of the range being played (null between ranges after a seek). An id,
   *  not a position, so a reorder while it plays keeps the place. */
  private editId: number | null = null;
  /** Play edit: where the last seek sent the playhead, until tickEdit has found its range. */
  private editSeek: number | null = null;

  // crop, in source display pixels before rotate
  #cropMode = $state(false);
  /** what crop mode can change (the crop, the aspect lock, a follow path), as it was when
   *  crop mode was turned on: Esc puts it back (cancelCrop), Enter and Done keep the changes */
  private cropStart: { crop: Crop | null; aspect: AspectLock; zoom: ZoomPoint[] } | null = null;
  get cropMode() {
    return this.#cropMode;
  }
  set cropMode(on: boolean) {
    if (on && !this.#cropMode)
      this.cropStart = $state.snapshot({ crop: this.crop, aspect: this.aspect, zoom: this.zoomPoints }) as { crop: Crop | null; aspect: AspectLock; zoom: ZoomPoint[] };
    if (!on) this.cropStart = null;
    this.#cropMode = on;
  }
  /** Leaves crop mode without its changes. */
  cancelCrop() {
    const s = this.cropStart;
    if (s) {
      this.crop = s.crop;
      this.aspect = s.aspect;
      this.zoomPoints = s.zoom;
    }
    this.cropMode = false;
  }
  crop = $state<Crop | null>(null);
  aspect = $state<AspectLock>("free");

  // spec fields
  presetName = $state("");
  container = $state<Container>("webm");
  codec = $state<Codec>("vp9");
  rateMode = $state<"size" | "crf">("size");
  maxBytes = $state(4194304);
  crf = $state(30);
  maxBitrateK = $state<number | null>(null);
  autoScale = $state(true);
  // the preset's picture limit
  maxWidth = $state<number | null>(2048);
  maxHeight = $state<number | null>(2048);
  // output size: auto (size mode picks), source, a long-edge step, a percentage, or one exact edge
  resMode = $state<ResMode>("auto");
  resStep = $state(720);
  /** Steps are heights (default) or widths. */
  stepBy = $state<"height" | "width">("height");
  resPct = $state(50);
  exactEdge = $state<"w" | "h">("w");
  exactVal = $state(1280);
  /** Refresh rate of the display the output is meant for; a per-machine preference. */
  refreshHz = $state(load<number>("refreshHz") ?? 60);
  /** Sidebar tab. */
  tab = $state<"basic" | "advanced" | "info">(((t) => (t === "advanced" || t === "info" ? t : "basic"))(load<string>("tab")));
  /** The folder new outputs go to, as the backend resolves it (null = beside the source). */
  outputPath = $state<string | null>(null);
  fps = $state<number | null>(null);
  speed = $state(1);
  /** speed ramp points (file time) of the open file; with points they replace `speed` */
  speedRamp = $state<SpeedPoint[]>([]);
  /** the speed ramp lane is shown under the timeline */
  rampLane = $state(false);
  /** Advanced > Zoom: 1 = the crop (or the whole picture); more is closer, less shows more of the picture around the crop */
  zoomLevel = $state(1);
  /** the follow keyframes (the Follow lane): centre and zoom over file time (engine zoom.rs); empty = none.
   *  Follow has its own zoom, on its keyframes (the lane's slider sets all of them); the sidebar's
   *  zoomLevel is the zoom without Follow. */
  zoomPoints = $state<ZoomPoint[]>([]);
  /** the Follow lane is shown under the timeline */
  followLane = $state(false);
  playback = $state<Playback>("forward");
  deinterlace = $state(false);
  denoise = $state(false);
  stabilize = $state(false);
  smoothSlowmo = $state(false);
  tonemap = $state(false);
  rotate = $state<Rotate>(0);
  /** rotation keyframes of the open file (file time, engine rotation.rs); before the first, `rotate` */
  rotatePoints = $state<RotatePoint[]>([]);
  /** the Rotate lane is shown under the timeline */
  rotateLane = $state(false);
  /** the rotation keyframe open in the keyframe panel (its index), or null */
  rotateSel = $state<number | null>(null);
  /** The output's frame (engine canvas.rs): the picture's own shape (auto), a shape, a ratio of
   *  one's own (canvasRW : canvasRH), or an exact size (canvasW x canvasH). Remembered, like the
   *  resolution. */
  canvas = $state<CanvasMode>("auto");
  canvasRW = $state(21);
  canvasRH = $state(9);
  canvasW = $state(1080);
  canvasH = $state(1920);
  /** a picture of another shape than the frame (the canvas, a turned part) covers it, cut at the
   *  edges, instead of showing whole */
  frameFill = $state(false);
  /** around a picture that does not fill the frame: black, or a blurred copy of it */
  frameBg = $state<Background>("black");
  mirror = $state(false);
  vflip = $state(false);
  adjust = $state<Adjust>({ ...NEUTRAL_ADJUST, curve: [] });
  /** while the eye in Adjustments (or \) is held: the picture without the adjustments */
  adjustHold = $state(false);
  fadeIn = $state(0);
  fadeOut = $state(0);
  effort = $state<Effort>("best");
  twoPass = $state(true);
  audioOn = $state(false);
  audioTrack = $state(0);
  audioBitrateK = $state(96);
  volumeDb = $state(0);
  normalize = $state(false);
  subsKind = $state<SubsKind>("off");
  subsTrack = $state(0);
  subsFile = $state<string | null>(null);
  subsDelay = $state(0);
  subsFontSize = $state<number | null>(null);
  title = $state("");
  /** Caption on the picture; cleared when another file opens. */
  captionText = $state("");
  captionTop = $state(false);
  /** Caption placed where it was dragged on the player (or typed in), 0..1 of the room left */
  captionCustom = $state(false);
  captionX = $state(0.5);
  captionY = $state(0.9);
  captionSize = $state(7);
  /** Caption look; remembered. Font is a font file path, null = default bold sans. */
  captionFont = $state<string | null>(null);
  captionColor = $state("#ffffff");
  captionOutlineColor = $state("#000000");
  captionOutline = $state(7);
  /** Installed fonts for the caption font list; read on first use. */
  fonts = $state<ipc.FontFace[]>([]);
  private fontsAsked = false;
  loadFonts() {
    if (this.fontsAsked) return;
    this.fontsAsked = true;
    ipc.listFonts().then((f) => (this.fonts = f)).catch(() => (this.fontsAsked = false));
  }
  /** Music: a sound file that replaces or is mixed under the source's sound. */
  musicPath = $state<string | null>(null);
  musicMix = $state(false);
  musicVolume = $state(0);
  musicOffset = $state(0);

  /** Watermark image; remembered, and used for batch items too. */
  logoPath = $state<string | null>(null);
  logoCorner = $state<WatermarkPlace>("br");
  /** "custom" placement: 0..1 of the room beside and below the image (dragged on the player) */
  logoX = $state(1);
  logoY = $state(1);
  /** "tile": space between copies, as a multiple of the image width */
  logoSpacing = $state(0.5);
  /** degrees, clockwise; for "tile" the whole grid turns */
  logoAngle = $state(0);
  logoSize = $state(15);
  logoOpacity = $state(1);
  /** A sound file is encoded as a video with a still picture: this image, else
   *  the file's embedded cover. Cleared when another file opens. */
  coverPath = $state<string | null>(null);
  coverSize = $state<[number, number] | null>(null);
  /** the embedded cover extracted to the cache (asset URL), for the player */
  embeddedCoverUrl = $state<string | null>(null);
  extraArgs = $state("");
  outputName = $state("");

  // undo/redo of ranges, output order, crop, rotation, flips and adjustments; see noteEdit()
  /** Every edit state of the open file, oldest first, with what changed and when; `at` is the
   *  current one. Undo and redo move `at`; the History panel jumps to any step. */
  steps = $state.raw<{ snap: EditSnap; label: string; time: number }[]>([]);
  at = $state(0);
  historyOpen = $state(false);
  /** the name of the next step, when it is not a plain edit (restoring the last edit of a file) */
  private nextLabel: string | null = null;
  private restoring = false;
  canUndo = $state(false);
  canRedo = $state(false);

  // plan result
  plan = $state<PlanInfo | null>(null);
  planError = $state<string | null>(null);
  private planSeq = 0;

  // ---------- derived ----------

  duration = $derived(this.media?.duration ?? 0);
  /** the open file has sound and no video */
  audioOnly = $derived(!!this.media?.audioOnly);
  /** the picture shown for a sound file, and its size */
  stillUrl = $derived(this.coverPath ? convertFileSrc(this.coverPath) : this.embeddedCoverUrl);
  stillSize = $derived.by((): [number, number] | null => {
    const m = this.media;
    if (!m?.audioOnly) return null;
    if (this.coverPath) return this.coverSize;
    return m.video.width > 0 ? [m.video.width, m.video.height] : null;
  });
  fpsSrc = $derived(this.media && this.media.video.fps > 0 ? this.media.video.fps : 30);
  minLen = $derived(1 / this.fpsSrc);
  hasRange = $derived(this.segments.length > 0);
  /** Ranges in output order (the order they are joined in). */
  outSegments = $derived.by((): Segment[] => {
    const o = this.order;
    if (!o) return this.segments;
    const byId = new Map(this.segments.map((s) => [s.id, s]));
    const list = o.map((id) => byId.get(id)).filter((s): s is Segment => !!s);
    // ranges added after the reorder go at the end
    for (const s of this.segments) if (!list.includes(s)) list.push(s);
    return list;
  });
  reordered = $derived(this.outSegments.some((s, i) => s !== this.segments[i]));
  selSeg = $derived<Segment | null>(this.segments[this.sel] ?? null);
  /** the range that plays after the one at the playhead (Play edit), or null */
  private nextRange = $derived.by((): number | null => {
    const list = this.outSegments;
    if (!this.multi || !this.playEdit || !list.length) return null;
    const i = list.findIndex((s) => this.current >= s.start - 1e-6 && this.current < s.end - 1e-6);
    return list[(i + 1) % list.length].start;
  });
  /** The players to have ready: the file at the playhead, its neighbours, and the next one to play. */
  players = $derived.by((): { id: number; src: string }[] => {
    if (!this.multi) return this.videoSrc ? [{ id: this.clipId, src: this.videoSrc }] : [];
    const i = this.clipIndex;
    const next = this.nextRange === null ? i : indexAt(lens(this.clips), this.nextRange);
    // in id order, whatever the timeline's: moving a <video> in the page stops it
    return this.clips
      .filter((c, k) => Math.abs(k - i) <= 1 || k === next || c.id === this.shownId)
      .sort((a, b) => a.id - b.id)
      .map((c) => ({ id: c.id, src: c.src }));
  });
  /** The selected range, or the whole file. */
  start = $derived(this.selSeg?.start ?? 0);
  end = $derived(this.selSeg?.end ?? this.duration);
  /** Source time that goes into the output (all ranges, or the whole file). */
  clipLen = $derived(this.hasRange ? seg.totalLength(this.segments) : this.duration);
  /** Length of the longest output file, after speed and boomerang. */
  outLen = $derived.by(() => {
    const back = this.playback === "boomerang" ? 2 : 1;
    const segs = this.hasRange ? this.outSegments : [{ start: 0, end: this.duration }];
    if (this.speedRamp.length) {
      const one = this.separate && segs.length > 1 ? Math.max(...segs.map((g) => ramp.outLength(this.speedRamp, [g]))) : ramp.outLength(this.speedRamp, segs);
      return one * back;
    }
    const src = this.separate && this.segments.length > 1 ? Math.max(...this.segments.map((s) => s.end - s.start)) : this.clipLen;
    return (src / (this.speed || 1)) * back;
  });

  presetEntries = $derived<PresetEntry[]>(
    this.config ? this.config.presets : BUILTIN_PRESETS.map((p) => ({ preset: p, group: "platform" as const, file: "" })),
  );
  presets = $derived<Preset[]>(this.presetEntries.map((e) => e.preset));
  defaultPreset = $derived(this.presets[0]?.name ?? "");
  /** Lists the UI offers, from config.toml (defaults until it is read). */
  stepList = $derived(this.config ? (this.stepBy === "width" ? this.config.widths : this.config.heights) : this.stepBy === "width" ? [426, 640, 854, 960, 1280, 1600, 1920, 2560, 3840] : [240, 360, 480, 540, 720, 900, 1080, 1440, 2160]);
  percentList = $derived(this.config?.percents ?? [25, 33, 50, 67, 75, 100]);
  fpsCaps = $derived(this.config?.fpsCaps ?? [10, 12, 15, 20, 24, 25, 30, 48, 50, 60, 120]);
  audioRates = $derived(this.config?.audioBitrates ?? [32, 48, 64, 80, 96, 112, 128, 160, 192, 256]);
  preset = $derived(this.presets.find((p) => p.name === this.presetName) ?? null);
  /** Settings that differ from what the selected preset sets (labels for the sidebar). */
  presetChanges = $derived.by((): string[] => {
    const p = this.preset;
    if (!p) return [];
    const out: string[] = [];
    if (p.container !== this.container || p.codec !== this.codec) out.push("format");
    if (p.rate.mode !== this.rateMode) out.push("rate mode");
    else if (p.rate.mode === "size" && p.rate.maxBytes !== this.maxBytes) out.push("size limit");
    else if (p.rate.mode === "crf" && (p.rate.crf !== this.crf || (p.rate.maxBitrateK ?? null) !== (this.maxBitrateK ?? null))) out.push("quality");
    if (p.autoScale !== this.autoScale || (p.autoScale ? this.resMode !== "auto" : this.resMode !== "source")) out.push("resolution");
    if ((p.maxWidth ?? null) !== (this.maxWidth ?? null) || (p.maxHeight ?? null) !== (this.maxHeight ?? null)) out.push("picture limit");
    if ((p.fps ?? null) !== (this.fps ?? null)) out.push("frame rate");
    // a file without sound cannot follow the preset's audio, so that is not a change
    const silent = !!this.media && !this.media.audio.length;
    if (!silent && (p.audioBitrateK === null ? this.audioOn : !this.audioOn || p.audioBitrateK !== this.audioBitrateK)) out.push("audio");
    if (p.effort !== this.effort || p.twoPass !== this.twoPass) out.push("encoder");
    return out;
  });

  ffmpegMissing = $derived(!!this.tools && (!this.tools.ffmpeg || !this.tools.ffprobe));
  ytdlpMissing = $derived(!!this.tools && !this.tools.ytdlp);
  audioCodec = $derived(audioCodecFor(this.container, this.codec));
  audioCodecName = $derived(AUDIO_LABEL[this.audioCodec]);
  crfRange = $derived(CRF_RANGE[this.codec]);

  /** The picture size before scaling: crop, then rotate. */
  baseW = $derived.by(() => this.baseSize()[0]);
  baseH = $derived.by(() => this.baseSize()[1]);
  /** Frame rate of the output (source fps x speed, or the cap). */
  outFps = $derived.by(() => {
    // a ramp: a steady output at the source rate (or the cap)
    if (this.speedRamp.length) return this.fps && this.fps > 0 && this.fps < this.fpsSrc - 0.01 ? this.fps : this.fpsSrc;
    const sp = this.speed || 1;
    // interpolation makes frames up to the source rate (or the cap)
    if (this.smoothSlowmo && sp < 1 && this.container !== "gif" && this.container !== "webp")
      return this.fps && this.fps > 0 ? Math.min(this.fps, this.fpsSrc) : this.fpsSrc;
    const r = this.fpsSrc * sp;
    return this.fps && this.fps > 0 && this.fps < r - 0.01 ? this.fps : r;
  });
  // with interpolation the output runs at the source rate, as at 1x
  motionIssues = $derived(
    this.media
      ? motionWarnings(this.fpsSrc, this.speedRamp.length || (this.smoothSlowmo && (this.speed || 1) < 1) ? 1 : this.speed || 1, numOrNull(this.fps), this.refreshHz)
      : [],
  );

  spec = $derived.by((): EncodeSpec | null => (this.media ? this.specFor(this.media, this.outSegments, true) : null));

  /** Warnings the UI adds on top of the ones from `plan`. */
  /** Stabilize without Gyroflow: vid.stab when ffmpeg has it, else deshake */
  get stabFallback(): StabMethod {
    return this.tools?.filters.vidstab ? "vidstab" : "deshake";
  }

  /** Stabilize's method: the one chosen in Settings when it is there (ffmpeg's vid.stab,
   *  the Gyroflow program); unset, vid.stab when ffmpeg has it */
  get stabMethod(): StabMethod {
    const chosen = this.settings.stabMethod ?? this.stabFallback;
    if (chosen === "vidstab" && !this.tools?.filters.vidstab) return "deshake";
    if (chosen === "gyroflow" && !this.settings.gyroflowPath) return this.stabFallback;
    return chosen;
  }

  uiWarnings = $derived.by((): string[] => {
    const w: string[] = [];
    // the preset's site does not take this format or codec (sites.ts)
    const no = refusal(siteOf(this.presetName), this.container, this.codec);
    if (no) w.push(`${no} Pick another format or codec, or another preset.`);
    const t = this.tools;
    if (t) {
      if (!this.codecAvailable(this.codec)) w.push(`This ffmpeg has no ${this.codec.toUpperCase()} encoder.`);
      if (this.container !== "audio" && this.audioOn && this.media?.audio.length && !t.encoders[this.audioCodec as keyof ToolsStatus["encoders"]])
        w.push(`This ffmpeg has no ${this.audioCodecName} encoder.`);
      if (this.subsKind !== "off" && !t.filters.subtitles) w.push("This ffmpeg has no subtitles filter; subtitles cannot be burned in.");
      if (this.stabilize && this.settings.stabMethod === "vidstab" && !t.filters.vidstab)
        w.push("Stabilize is set to vid.stab (Settings > Tools), but this ffmpeg has no vid.stab, so deshake is used.");
      if (this.stabilize && this.settings.stabMethod === "gyroflow" && !this.settings.gyroflowPath)
        w.push(`Stabilize is set to Gyroflow (Settings > Tools), but Gyroflow is not installed, so ${this.stabFallback === "vidstab" ? "vid.stab" : "deshake"} is used.`);
      if (this.smoothSlowmo && this.settings.interpMethod === "rife" && this.rifeInstalled === false)
        w.push("Interpolation is set to RIFE (Settings > Tools), but RIFE is not installed; the encode will stop with an error. Install it there, or choose the built-in method.");
      if (this.multi && this.smoothSlowmo && this.settings.interpMethod === "rife") w.push("RIFE works on one file; with several clips on the timeline the built-in interpolation is used.");
      if (this.multi && this.stabilize && this.stabMethod === "gyroflow") w.push(`Gyroflow works on one file; with several clips on the timeline ${this.stabFallback === "vidstab" ? "vid.stab" : "deshake"} is used.`);
    }
    const p = this.preset;
    if (this.media && p?.maxDuration && this.outLen > p.maxDuration + 1e-6)
      w.push(`Output is ${fmtTime(this.outLen)} long; "${p.name}" allows at most ${fmtTime(p.maxDuration)}.`);
    if (this.media && this.clipLen <= 0) w.push("The selected ranges are empty.");
    if (this.rateMode === "size" && !(this.maxBytes > 0)) w.push("Set a size limit above 0.");
    if (this.subsKind === "file" && !this.subsFile) w.push("Choose a subtitle file, or turn subtitles off.");
    w.push(...this.motionIssues);
    return w;
  });

  canEncode = $derived(
    !!this.spec &&
      !this.ffmpegMissing &&
      this.clipLen > 0 &&
      (this.streamCopy || ((!this.tools || this.codecAvailable(this.codec)) && (this.rateMode !== "size" || this.maxBytes > 0))),
  );

  /** The size limit or quality setting, as a job gets it. */
  get rate(): Rate {
    return this.rateMode === "size"
      ? { mode: "size", maxBytes: this.maxBytes }
      : { mode: "crf", crf: this.crf, maxBitrateK: numOrNull(this.maxBitrateK) };
  }

  /** Build a spec from the current fields for one source. `own` = the open file (crop, subs, title apply). */
  specFor(m: MediaInfo, segments: Segment[], own: boolean): EncodeSpec {
    let subs: EncodeSpec["subs"] = null;
    if (own) {
      if (this.subsKind === "embedded" && m.subs.some((s) => s.track === this.subsTrack)) subs = { kind: "embedded", track: this.subsTrack };
      else if (this.subsKind === "file" && this.subsFile) subs = { kind: "file", path: this.subsFile };
    }
    const track = own ? this.audioTrack : (m.audio[0]?.track ?? 0);
    const box = this.boxFor(m, own ? this.crop : null);
    // music gives a silent source sound, so audio is on with it
    const music = this.musicPath && this.container !== "audio" ? { path: this.musicPath, mix: this.musicMix, volumeDb: Number(this.musicVolume) || 0, offset: Math.max(0, Number(this.musicOffset) || 0) } : null;
    const audioOk = (this.audioOn && m.audio.some((a) => a.track === track)) || (!!music && (this.audioOn || !m.audio.length));
    return {
      input: m.path,
      clips: own && this.multi ? this.clips.map((c) => ({ path: c.path, duration: c.info.duration, fill: this.filled.includes(c.id) })) : [],
      segments: segments.map((s) => ({ start: s.start, end: s.end })),
      crop: own ? this.jobCrop : null,
      rotate: this.rotate,
      // the keyframes are the open file's own (file time): Batch and Splits items do not get them
      rotatePoints: own && this.rotatePoints.length ? rot.clean($state.snapshot(this.rotatePoints) as RotatePoint[]) : [],
      canvas: this.canvasSpec,
      fill: this.frameFill,
      background: this.frameBg,
      mirror: this.mirror,
      vflip: this.vflip,
      adjust: isNeutral(this.adjust) ? null : ($state.snapshot(this.adjust) as Adjust),
      maxWidth: intOrNull(box.w),
      maxHeight: intOrNull(box.h),
      autoScale: this.rateMode === "size" && this.resMode === "auto",
      fps: numOrNull(this.fps),
      speed: this.speed,
      // the ramp is the open file's own (file time): Batch and Splits items do not get it
      speedRamp: own ? (ramp.clean($state.snapshot(this.speedRamp) as SpeedPoint[])) : [],
      zoom: own && this.zoomPoints.length ? zoomMath.clean($state.snapshot(this.zoomPoints) as ZoomPoint[]) : [],
      followWindow: own && this.zoomPoints.length ? { w: this.zoomFrame.w, h: this.zoomFrame.h } : null,
      playback: this.playback,
      deinterlace: own ? this.deinterlace : m.video.interlaced,
      denoise: this.denoise,
      stabilize: this.stabilize,
      // Gyroflow steadies one file
      stabMethod: own && this.multi && this.stabMethod === "gyroflow" ? this.stabFallback : this.stabMethod,
      smoothSlowmo: this.smoothSlowmo,
      interpMethod: this.settings.interpMethod ?? "minterpolate",
      tonemap: own ? this.tonemap : m.video.hdr && !!this.tools?.filters.zscale,
      fadeIn: Math.max(0, this.fadeIn || 0),
      fadeOut: Math.max(0, this.fadeOut || 0),
      container: this.container,
      codec: this.codec,
      rate: this.rate,
      twoPass: this.rateMode === "size" ? true : this.twoPass,
      sizeRetries: this.sizeRetries,
      sizeTarget: this.sizeTarget / 100,
      effort: this.effort,
      audio: audioOk ? { track, bitrateK: this.audioBitrateK, volumeDb: this.volumeDb || 0, normalize: this.normalize } : null,
      subs,
      title: own ? this.title.trim() || null : null,
      music,
      overlay: this.logoPath && this.container !== "audio" ? {
              path: this.logoPath,
              corner: this.logoCorner,
              size: this.logoSize,
              opacity: this.logoOpacity,
              x: this.logoX,
              y: this.logoY,
              spacing: this.logoSpacing,
              angle: this.logoAngle,
            } : null,
      subsDelay: Number(this.subsDelay) || 0,
      subsFontSize: this.subsFontSize,
      caption: own && this.captionText.trim() && this.container !== "audio" ? {
              text: this.captionText,
              top: this.captionTop,
              custom: this.captionCustom,
              x: this.captionX,
              y: this.captionY,
              size: this.captionSize,
              font: this.captionFont,
              color: this.captionColor,
              outlineColor: this.captionOutlineColor,
              outline: this.captionOutline,
            } : null,
      extraArgs: splitArgs(this.extraArgs),
      outputName: own ? this.outputName.trim() || null : null,
      presetName: this.presetName || null,
      cover: own && m.audioOnly && this.coverPath ? this.coverPath : null,
      coverSize: own && m.audioOnly && this.coverPath ? this.coverSize : null,
      streamCopy: this.streamCopy,
    };
  }

  // ---------- undo ----------

  /** The edit state as text; a change in it is an edit. The selection alone is not. */
  editKey(): string {
    return JSON.stringify([this.fileIds, this.filled, this.segments, this.order, this.crop, this.rotate, this.mirror, this.vflip, this.adjust, this.speedRamp, this.zoomPoints, this.zoomLevel, this.rotatePoints]);
  }

  private get fileIds(): number[] {
    return this.multi ? this.clips.map((c) => c.id) : [this.clipId];
  }

  private snap(): EditSnap {
    const { segments, order, sel, crop, rotate, mirror, vflip, adjust, speedRamp, rotatePoints } = this;
    const zoom = this.zoomPoints;
    const zoomLevel = this.zoomLevel;
    return $state.snapshot({ clips: this.fileIds, filled: this.filled, segments, order, sel, crop, rotate, mirror, vflip, adjust, speedRamp, rotatePoints, zoom, zoomLevel }) as EditSnap;
  }

  private static key(s: EditSnap): string {
    return JSON.stringify([s.clips, s.filled, s.segments, s.order, s.crop, s.rotate, s.mirror, s.vflip, s.adjust, s.speedRamp, s.zoom, s.zoomLevel, s.rotatePoints]);
  }

  /**
   * Called a moment after the edit state stops changing (+page.svelte), so a
   * drag becomes one step. Records the previous state as an undo step.
   */
  noteEdit() {
    const now = this.snap();
    const cur = this.steps[this.at];
    const changed = !cur || AppState.key(cur.snap) !== AppState.key(now);
    if (this.restoring) {
      this.restoring = false;
    } else if (!cur) {
      this.steps = [{ snap: now, label: "Opened the file", time: Date.now() }];
      this.at = 0;
    } else if (changed) {
      // a new step drops the ones that were undone
      let list = [...this.steps.slice(0, this.at + 1), { snap: now, label: this.nextLabel ?? describeEdit(cur.snap, now), time: Date.now() }];
      if (list.length > 201) list = list.slice(list.length - 201);
      this.steps = list;
      this.at = list.length - 1;
    }
    this.nextLabel = null;
    if (changed) this.saveEditMemory(now);
    this.canUndo = this.at > 0;
    this.canRedo = this.at < this.steps.length - 1;
  }

  /** History panel, "Start fresh": every edit of the open file goes (ranges, order, crop,
   *  rotation, flips, adjustments, speed ramp, zoom, follow path), and with it the history and
   *  the edit this file would get back when opened again. The encode settings stay. */
  startFresh() {
    if (!this.media) return;
    this.cancelFollow();
    this.cropMode = false;
    this.playEdit = false;
    this.segments = [];
    this.order = null;
    this.sel = -1;
    this.crop = null;
    this.rotate = 0;
    this.rotatePoints = [];
    this.mirror = false;
    this.vflip = false;
    this.adjust = { ...NEUTRAL_ADJUST, curve: [] };
    this.speedRamp = [];
    this.zoomPoints = [];
    this.zoomLevel = 1;
    const now = this.snap();
    this.saveEditMemory(now);
    this.steps = [{ snap: now, label: "Started fresh", time: Date.now() }];
    this.at = 0;
    this.nextLabel = null;
    this.canUndo = false;
    this.canRedo = false;
  }

  /** History panel: go to step i (back or forward). */
  goToStep(i: number) {
    if (!this.media) return;
    // an edit still waiting is recorded first; it may drop undone steps, so find the step again
    const want = this.steps[i];
    this.noteEdit();
    const k = want ? this.steps.indexOf(want) : -1;
    const s = this.steps[k];
    if (!s || k === this.at) return;
    this.at = k;
    this.restore(s.snap);
    this.canUndo = this.at > 0;
    this.canRedo = this.at < this.steps.length - 1;
  }

  private restore(s: EditSnap) {
    this.restoring = true;
    const files = s.clips.map((id) => this.clipPool.get(id)).filter((c): c is TimelineClip => !!c);
    const moved = JSON.stringify(s.clips) !== JSON.stringify(this.fileIds) && files.length > 0;
    if (moved) this.setFiles(files);
    this.filled = s.filled ?? [];
    this.segments = s.segments;
    this.order = s.order;
    this.sel = Math.min(s.sel, s.segments.length - 1);
    this.crop = s.crop;
    this.rotate = s.rotate;
    this.mirror = s.mirror;
    this.vflip = s.vflip;
    this.adjust = s.adjust;
    this.speedRamp = s.speedRamp ?? [];
    this.rotatePoints = s.rotatePoints ?? [];
    this.zoomPoints = s.zoom ?? [];
    this.zoomLevel = s.zoomLevel ?? 1;
    if (moved) this.seek(Math.min(this.current, this.duration));
  }

  undo() {
    if (!this.media) return;
    this.noteEdit(); // an edit still waiting for its pause counts first
    if (this.at > 0) this.goToStep(this.at - 1);
  }

  redo() {
    if (!this.media) return;
    this.noteEdit();
    if (this.at < this.steps.length - 1) this.goToStep(this.at + 1);
  }

  private resetHistory() {
    this.steps = [];
    this.at = 0;
    this.nextLabel = null;
    this.restoring = false;
    this.canUndo = false;
    this.canRedo = false;
  }

  /** Picture size of a source after its crop and the rotation. */
  baseSize(m: MediaInfo | null = this.media, crop: Crop | null = this.crop): [number, number] {
    if (!m) return [0, 0];
    let w = m.video.width;
    let h = m.video.height;
    // a sound file: the size of its picture, which is never cropped
    if (m.audioOnly) {
      const s = m === this.media ? this.stillSize : null;
      return s ? [s[0], s[1]] : [w, h];
    }
    if (crop) [w, h] = [crop.w, crop.h];
    const r = m === this.media ? this.viewRotate : this.rotate;
    if (r === 90 || r === 270) [w, h] = [h, w];
    // the canvas, as the engine sizes it (not used with Follow)
    const c = this.canvasSpec;
    if (c && !(m === this.media && this.zoomPoints.length)) return frameSize(c, w, h);
    return [w, h];
  }

  /** The box the output is fitted in: the size mode's box within the preset's limit. */
  boxFor(m: MediaInfo, crop: Crop | null): Box {
    const limit: Box = { w: intOrNull(this.maxWidth), h: intOrNull(this.maxHeight) };
    const [w, h] = this.baseSize(m, crop);
    if (!w || !h) return limit;
    switch (this.resMode) {
      case "step":
        return withLimit(stepBox(this.stepBy, this.resStep), limit);
      case "percent":
        return withLimit(percentBox(w, h, this.resPct), limit);
      case "exact":
        return this.exactVal > 0 ? withLimit(exactBox(this.exactEdge, this.exactVal), limit) : limit;
      default:
        return limit;
    }
  }

  private remember(path: string) {
    if (!this.showRecent) return;
    const same = (p: string) => p.replace(/\\/g, "/").toLowerCase() === path.replace(/\\/g, "/").toLowerCase();
    this.recent = [path, ...this.recent.filter((p) => !same(p))].slice(0, 10);
    save("recent", this.recent);
  }

  forgetRecent(path: string) {
    this.recent = this.recent.filter((p) => p !== path);
    save("recent", this.recent);
  }

  /** Interface size (CSS zoom on the page), since browser zoom is turned off. */
  uiScale = $state(load<number>("uiScale") ?? 1);
  setUiScale(v: number) {
    this.uiScale = v;
    save("uiScale", v);
    this.applyUiScale();
  }
  applyUiScale() {
    try {
      document.documentElement.style.zoom = this.uiScale === 1 ? "" : String(this.uiScale);
    } catch {
      // no document (tests)
    }
  }

  setRefreshHz(hz: number) {
    this.refreshHz = hz;
    save("refreshHz", hz);
  }

  async refreshOutputDir() {
    try {
      this.outputPath = await ipc.outputDir();
    } catch {
      this.outputPath = null;
    }
  }

  setTab(t: "basic" | "advanced" | "info") {
    this.tab = t;
    save("tab", t);
  }

  // ---------- startup and remembered options ----------

  constructor() {
    // The preset field and its values are filled before any IPC answers: the
    // built-in presets and the remembered options are here already. init()
    // applies them again once the preset files (maybe edited) are read.
    this.applyPreset(this.defaultPreset, false);
    this.restoreOptions();
  }

  async init() {
    // The presets and settings are small files and come back at once; the tool
    // search (finding ffmpeg, reading its encoders and filters) can take seconds
    // on a cold start. The preset is shown from the first two, without waiting
    // for the tools; the codec is checked again when they arrive.
    const toolsP = ipc.toolsStatus();
    const jobsP = ipc.queueList();
    const [settings, config] = await Promise.allSettled([ipc.settingsGet(), ipc.configGet()]);
    if (config.status === "fulfilled") {
      this.config = config.value;
      this.stepBy = config.value.stepBy;
      if (config.value.errors.length) this.toast({ kind: "failed", title: "Some config files were not read", text: config.value.errors.join("\n"), path: null });
    } else this.error = `Could not read the config: ${ipc.errText(config.reason)}`;
    if (settings.status === "fulfilled") this.settings = { ...DEFAULT_SETTINGS, ...settings.value };
    else this.error = ipc.errText(settings.reason);
    const last = this.settings.lastPreset;
    this.applyPreset(last && this.presets.some((p) => p.name === last) ? last : this.defaultPreset, false);
    this.restoreOptions();
    void this.refreshOutputDir();
    // options changed from here on are saved
    this.ready = true;
    const [tools, jobs] = await Promise.allSettled([toolsP, jobsP]);
    if (tools.status === "fulfilled") {
      this.tools = tools.value;
      void this.refreshRife();
      // the preset's (or remembered) codec was chosen before the encoders were known
      if (!this.codecAvailable(this.codec)) this.setContainer(this.container);
    } else this.error = ipc.errText(tools.reason);
    if (jobs.status === "fulfilled") this.mergeJobs(jobs.value);
    try {
      const f = await ipc.initialFile();
      if (f) await this.open(f);
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  optionsSnapshot(): Record<string, unknown> {
    const o: Record<string, unknown> = {};
    for (const k of REMEMBERED) o[k] = this[k];
    // sound turned on only because a sound file is open is not remembered
    if (this.audioBeforeSound !== null) o.audioOn = this.audioBeforeSound;
    return o;
  }

  /** the Audio switch before a sound file turned it on; null when it did not */
  private audioBeforeSound: boolean | null = null;

  /** On start: "preset" takes the last used preset's values and leaves every other option at
   *  its default; "last" brings back the options from the last run. Remembered. */
  startWith = $state<"preset" | "last">(load<string>("startWith") === "last" ? "last" : "preset");
  setStartWith(v: "preset" | "last") {
    this.startWith = v;
    save("startWith", v);
  }

  private restoreOptions() {
    const o = load<Record<string, unknown>>("options");
    if (!o || typeof o !== "object") return;
    const self = this as unknown as Record<string, unknown>;
    const fresh = this.startWith === "preset";
    for (const k of REMEMBERED) {
      if (fresh && !KEPT_ON_FRESH_START.has(k)) continue;
      const v = o[k];
      if (v === undefined) continue;
      // only take values of the same type as the default (null allowed for nullable fields)
      const cur = self[k];
      if (v === null || cur === null || typeof v === typeof cur) self[k] = v;
    }
    if (!this.presets.some((p) => p.name === this.presetName)) this.presetName = this.defaultPreset;
    if ((this.canvas as string) === "custom") this.canvas = "size";
    if (!["auto", "9:16", "16:9", "1:1", "4:5", "ratio", "size"].includes(this.canvas)) this.canvas = "auto";
    if (!CODECS_BY_CONTAINER[this.container]?.includes(this.codec)) this.setContainer(this.container in CODECS_BY_CONTAINER ? this.container : "webm");
    const [lo, hi] = this.crfRange;
    this.crf = Math.min(hi, Math.max(lo, Number(this.crf) || this.crfRange[2]));
    // a remembered step from another list (steps were widths before 1.2) snaps to the nearest
    const steps = this.stepList;
    if (steps.length && !steps.includes(this.resStep))
      this.resStep = steps.reduce((b, x) => (Math.abs(x - this.resStep) < Math.abs(b - this.resStep) ? x : b), steps[0]);
  }

  saveOptions() {
    save("options", this.optionsSnapshot());
  }

  async refreshTools() {
    try {
      // an install from Settings changes settings.json too (the tool's path)
      this.settings = { ...this.settings, ...(await ipc.settingsGet()) };
      this.tools = await ipc.toolsStatus();
      void this.refreshRife();
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  // ---------- source ----------

  private openSeq = 0;

  /** Key of a file's remembered edit: path, size and duration, so a replaced file does not get it. */
  private static editMemoryKey(m: MediaInfo): string {
    return `${m.path.replace(/\\/g, "/").toLowerCase()}|${m.sizeBytes}|${m.duration.toFixed(3)}`;
  }

  /** The open file's own settings (FILE_OPTIONS). */
  fileOptions(): Record<string, unknown> {
    const self = this as unknown as Record<string, unknown>;
    return Object.fromEntries(FILE_OPTIONS.map((k) => [k, $state.snapshot(self[k])]));
  }
  /** The file's own settings differ from how a file opens without a remembered edit. */
  private fileOptionsChanged(m: MediaInfo): boolean {
    return (
      this.speed !== 1 || this.playback !== "forward" || this.fadeIn > 0 || this.fadeOut > 0 || this.denoise || this.stabilize ||
      this.smoothSlowmo || this.deinterlace !== m.video.interlaced || this.tonemap !== (m.video.hdr && !!this.tools?.filters.zscale) ||
      this.volumeDb !== 0 || this.normalize || this.audioTrack !== (m.audio[0]?.track ?? 0) || this.subsKind !== "off" ||
      this.subsDelay !== 0 || !!this.captionText.trim() || !!this.title.trim() || !!this.outputName.trim() || this.canvas !== "auto"
    );
  }
  /** Saves the open file's edit and settings now (the settings change without an undo step). */
  saveFileMemory() {
    if (this.media) this.saveEditMemory(this.snap());
  }

  /** Opening a file that was edited before (Settings > Files): its edit and its own settings as
   *  they were left (all), the edit only, or neither. Remembered. */
  reopenWith = $state<"all" | "edit" | "none">(((v) => (v === "edit" || v === "none" ? v : "all"))(load<string>("reopenWith")));
  setReopenWith(v: "all" | "edit" | "none") {
    this.reopenWith = v;
    save("reopenWith", v);
  }

  /** The edit and own settings of the last 40 files, so reopening a file brings them back. */
  private saveEditMemory(s: EditSnap) {
    const m = this.media;
    // the memory is one file's own; an edit of several files is not kept in it
    if (!m || this.multi) return;
    const key = AppState.editMemoryKey(m);
    const all = (load<Record<string, EditMemory>>("edits") ?? {}) as Record<string, EditMemory>;
    const opts = this.fileOptionsChanged(m) ? this.fileOptions() : undefined;
    const turned = s.rotate !== 0 || s.mirror || s.vflip || !isNeutral(s.adjust);
    if (!s.segments.length && !s.crop && !s.speedRamp.length && !s.rotatePoints.length && !s.zoom.length && s.zoomLevel === 1 && !turned && !opts)
      delete all[key];
    else
      all[key] = {
        segments: s.segments,
        order: s.order,
        crop: s.crop,
        speedRamp: s.speedRamp.length ? s.speedRamp : undefined,
        rotatePoints: s.rotatePoints.length ? s.rotatePoints : undefined,
        rotate: s.rotate || undefined,
        mirror: s.mirror || undefined,
        vflip: s.vflip || undefined,
        adjust: isNeutral(s.adjust) ? undefined : s.adjust,
        opts,
        zoom: s.zoom.length ? s.zoom : undefined,
        followV: s.zoom.length ? 2 : undefined,
        zoomLevel: s.zoomLevel !== 1 ? s.zoomLevel : undefined,
        t: Date.now(),
      };
    const keep = Object.entries(all).sort((a, b) => b[1].t - a[1].t).slice(0, 40);
    save("edits", Object.fromEntries(keep));
  }

  /** Closes the open file and goes back to the start page (the drop box and recent files).
   *  Its edit and own settings are saved first, so opening it again brings them back. */
  closeFile() {
    if (!this.media) return;
    // an edit still waiting for its pause is recorded and saved
    this.noteEdit();
    this.saveFileMemory();
    if (this.sample) this.closeSample();
    this.cancelFollow();
    if (this.proxyFraction !== null) ipc.proxyCancel().catch(() => {});
    this.video?.pause();
    this.fullView = false;
    this.openSeq++; // a probe still running for this file is ignored
    this.media = null;
    this.forgetClips();
    this.videoSrc = null;
    this.usingProxy = false;
    this.proxyFraction = null;
    this.current = 0;
    this.paused = true;
    this.segments = [];
    this.sel = -1;
    this.order = null;
    this.playEdit = false;
    this.loop = false;
    this.crop = null;
    this.cropMode = false;
    this.rotate = 0;
    this.rotatePoints = [];
    this.rotateSel = null;
    this.mirror = false;
    this.vflip = false;
    this.adjust = { ...NEUTRAL_ADJUST, curve: [] };
    this.speedRamp = [];
    this.zoomPoints = [];
    this.followSel = [];
    this.zoomLevel = 1;
    this.cuts = null;
    this.findingCuts = false;
    this.plan = null;
    this.planError = null;
    this.embeddedCoverUrl = null;
    this.resetHistory();
    this.historyOpen = false;
    this.setView("editor");
  }

  async open(path: string, restoreEdit = true): Promise<boolean> {
    // the newest open wins: a slow probe of an earlier file must not replace it
    const seq = ++this.openSeq;
    this.busy = "Reading file...";
    this.error = null;
    try {
      const info = await ipc.probe(path);
      if (seq !== this.openSeq) return false;
      this.video?.pause();
      this.forgetClips();
      this.media = info;
      this.usingProxy = false;
      this.proxyFraction = null;
      this.videoSrc = convertFileSrc(path);
      this.current = 0;
      this.paused = true;
      this.segments = [];
      this.sel = -1;
      this.order = null;
      this.playEdit = false;
      this.resetHistory();
      this.loop = false;
      this.loopTouched = false;
      this.crop = null;
      this.cropMode = false;
      this.plan = null;
      this.planError = null;
      this.rotate = 0;
      this.rotatePoints = [];
      this.rotateSel = null;
      this.mirror = false;
      this.vflip = false;
      this.adjust = { ...NEUTRAL_ADJUST, curve: [] };
      this.speedRamp = [];
      this.zoomPoints = [];
      this.zoomLevel = 1;
      this.deinterlace = info.video.interlaced;
      this.tonemap = info.video.hdr && !!this.tools?.filters.zscale;
      this.audioTrack = info.audio[0]?.track ?? 0;
      if (this.audioBeforeSound !== null) this.audioOn = this.audioBeforeSound;
      this.audioBeforeSound = null;
      if (!info.audio.length) this.audioOn = false;
      else if (this.preset) this.audioOn = this.preset.audioBitrateK !== null;
      // a sound file is opened for its sound; the switch goes back when another file opens
      if (info.audioOnly && !this.audioOn) {
        this.audioBeforeSound = false;
        this.audioOn = true;
      }
      this.subsTrack = info.subs.find((s) => s.textBased)?.track ?? 0;
      this.subsKind = "off";
      this.subsFile = null;
      this.subsDelay = 0;
      this.outputName = "";
      this.title = "";
      this.cuts = null;
      this.findingCuts = false;
      this.captionText = "";
      this.coverPath = null;
      this.coverSize = null;
      this.embeddedCoverUrl = null;
      if (info.audioOnly && info.video.width > 0) {
        ipc.coverPicture(path).then((p) => {
          if (this.media?.path === path) this.embeddedCoverUrl = convertFileSrc(p);
        }).catch(() => {});
      }
      this.remember(path);
      const mem = load<Record<string, EditMemory>>("edits")?.[AppState.editMemoryKey(info)];
      const withOpts = this.reopenWith === "all" && !!mem?.opts;
      const turned = !!mem && (!!mem.rotate || !!mem.mirror || !!mem.vflip || !!mem.adjust);
      if (
        restoreEdit &&
        this.reopenWith !== "none" &&
        mem &&
        (mem.segments.length || mem.crop || mem.speedRamp?.length || mem.rotatePoints?.length || mem.zoom?.length || (mem.zoomLevel ?? 1) !== 1 || turned || withOpts)
      ) {
        // the empty state is the first undo step, so Ctrl+Z drops the restored edit
        this.steps = [{ snap: this.snap(), label: "Opened the file", time: Date.now() }];
        this.at = 0;
        this.nextLabel = "Brought back the last edit of this file";
        this.segments = mem.segments.filter((g) => g.end > g.start && g.start < info.duration + 0.5);
        this.order = mem.order && mem.order.length === this.segments.length ? mem.order : null;
        this.crop = info.audioOnly ? null : mem.crop;
        this.speedRamp = (mem.speedRamp ?? []).filter((p) => p.t <= info.duration + 0.5);
        if (this.speedRamp.length) this.rampLane = true;
        if (!info.audioOnly) {
          this.rotatePoints = (mem.rotatePoints ?? []).filter((p) => p.t <= info.duration + 0.5);
          if (this.rotatePoints.length) this.rotateLane = true;
          this.rotate = ([0, 90, 180, 270] as const).find((r) => r === mem.rotate) ?? 0;
          this.mirror = !!mem.mirror;
          this.vflip = !!mem.vflip;
          if (mem.adjust) this.adjust = { ...NEUTRAL_ADJUST, ...mem.adjust, curve: mem.adjust.curve ?? [] };
        }
        if (withOpts && mem.opts) {
          // only values of the same type as now; a track or subtitle file that is no longer there is left out
          const self = this as unknown as Record<string, unknown>;
          for (const k of FILE_OPTIONS) {
            const v = mem.opts[k];
            if (v === undefined || (v !== null && self[k] !== null && typeof v !== typeof self[k])) continue;
            self[k] = v;
          }
          if (!info.audio.some((a) => a.track === this.audioTrack)) this.audioTrack = info.audio[0]?.track ?? 0;
          // (read back as SubsKind: it was set to "off" above, before the loop)
          const kind = this.subsKind as SubsKind;
          if (kind === "embedded" && !info.subs.some((s) => s.track === this.subsTrack)) this.subsKind = "off";
          if (kind === "file" && !this.subsFile) this.subsKind = "off";
        }
        this.zoomPoints = info.audioOnly ? [] : (mem.zoom ?? []).filter((p) => p.t <= info.duration + 0.5);
        this.zoomLevel = info.audioOnly ? 1 : (mem.zoomLevel ?? 1);
        // saved before Follow had its own zoom: keyframes at 1x used the sidebar zoom
        if (this.zoomPoints.length && this.zoomPoints.every((p) => p.zoom <= 1.001) && this.zoomLevel > 1.001) {
          this.zoomPoints = this.zoomPoints.map((p) => ({ ...p, zoom: this.zoomLevel }));
          this.zoomLevel = 1;
        }
        // saved when keyframes were 0..1 of the crop: now of the whole picture
        const vc = this.viewCrop;
        if (this.zoomPoints.length && !mem.followV && vc && this.viewW && this.viewH) {
          this.zoomPoints = this.zoomPoints.map((p) => ({ ...p, x: (vc.x + p.x * vc.w) / this.viewW, y: (vc.y + p.y * vc.h) / this.viewH }));
        }
        this.sel = this.segments.length ? 0 : -1;
        if (this.segments.length) this.loop = true;
        // the playhead at the selected range, not the first frame (the player seeks there
        // once the new video has loaded, Player.svelte onMeta)
        if (this.segments.length) this.seek(this.segments[this.sel].start);
        const parts = [
          this.segments.length ? `${this.segments.length} range${this.segments.length > 1 ? "s" : ""}` : "",
          mem.crop ? "the crop" : "",
          this.speedRamp.length ? "the speed ramp" : "",
          this.rotatePoints.length ? "the rotation keyframes" : this.rotate ? `the ${this.rotate}° rotation` : "",
          this.mirror || this.vflip ? "the flip" : "",
          mem.adjust ? "the adjustments" : "",
          this.zoomPoints.length ? "the follow path" : this.zoomLevel !== 1 ? "the zoom" : "",
        ].filter(Boolean);
        if (withOpts) parts.push("its settings (speed, filters, fades, sound, caption, canvas...)");
        const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
        this.toast({
          kind: "info",
          title: "Restored your last edit",
          text: `${what[0].toUpperCase()}${what.slice(1)} from the last time this file was open. Ctrl+Z removes the edit; Settings > Files sets what opening a file again brings back.`,
          path: null,
        });
      }
      return true;
    } catch (e) {
      if (seq === this.openSeq) this.error = `Could not open ${path}: ${ipc.errText(e)}`;
      return false;
    } finally {
      if (seq === this.openSeq) this.busy = null;
    }
  }

  /** One path opens it; several go on the timeline one after another, in name order. With the
   *  Queue shown they become one whole-file job each, with the current settings. */
  async openPaths(paths: string[]) {
    if (paths.length === 1) {
      await this.open(paths[0]);
      return;
    }
    if (!paths.length) return;
    this.error = null;
    if (this.view !== "queue") {
      const seq = ++this.openSeq;
      const { infos, failed } = await this.readClips(paths);
      if (seq !== this.openSeq) return;
      if (infos.length) {
        this.setView("editor");
        if (infos.length === 1) await this.open(infos[0].path);
        else await this.openFiles(infos);
      }
      if (failed.length) this.error = `Some files were not opened:\n${failed.join("\n")}`;
      return;
    }
    const specs: EncodeSpec[] = [];
    const failed: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      this.busy = `Reading file ${i + 1} of ${paths.length}...`;
      try {
        specs.push(this.specFor(await ipc.probe(paths[i]), [], false));
      } catch (e) {
        failed.push(`${paths[i]}: ${ipc.errText(e)}`);
      }
    }
    this.busy = null;
    if (specs.length) {
      try {
        const jobs = await ipc.queueAddMany(specs, false);
        for (const j of jobs) if (!this.jobs.some((x) => x.id === j.id)) this.jobs.push(j);
        this.setView("queue");
        this.toast({ kind: "info", title: `Added ${jobs.length} files to the queue`, text: "Press Start in the queue to encode them.", path: null });
      } catch (e) {
        failed.push(ipc.errText(e));
      }
    }
    if (failed.length) this.error = `Some files were not added:\n${failed.join("\n")}`;
  }

  /** Reads files for the timeline, in name order (clip 2 before clip 10). */
  private async readClips(paths: string[]): Promise<{ infos: MediaInfo[]; failed: string[] }> {
    const name = (p: string) => p.split(/[\\/]/).pop() ?? p;
    const sorted = [...paths].sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: "base" }));
    const infos: MediaInfo[] = [];
    const failed: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
      this.busy = `Reading file ${i + 1} of ${sorted.length}...`;
      try {
        const m = await ipc.probe(sorted[i]);
        if (m.audioOnly) failed.push(`${m.fileName}: it has no video. Add sound with Basic > Audio > Music.`);
        else if (m.still) failed.push(`${m.fileName}: pictures cannot go on the timeline. Splits > One after another joins pictures and videos.`);
        else if (!(m.duration > 0)) failed.push(`${m.fileName}: its length is not known.`);
        else infos.push(m);
      } catch (e) {
        failed.push(`${name(sorted[i])}: ${ipc.errText(e)}`);
      }
    }
    this.busy = null;
    return { infos, failed };
  }

  /** Opens files that were read as one timeline. */
  private async openFiles(infos: MediaInfo[]) {
    if (!(await this.open(infos[0].path, false))) return;
    this.appendClips(infos.slice(1));
    this.steps = [{ snap: this.snap(), label: `Opened ${infos.length} files`, time: Date.now() }];
    this.at = 0;
    this.nextLabel = null;
  }

  /** The timeline's Add clips button, and files dropped on the timeline: they go after the ones there. */
  async addClips(paths: string[]) {
    if (!paths.length) return;
    if (!this.media || this.audioOnly) return this.openPaths(paths);
    if (this.batchEdit) {
      this.toast({ kind: "info", title: "Not added", text: "This is one file of the batch. Save it to the batch or cancel first.", path: null });
      return;
    }
    const seq = this.openSeq;
    const { infos, failed } = await this.readClips(paths);
    if (seq !== this.openSeq || !this.media) return;
    if (infos.length) {
      this.noteEdit();
      this.appendClips(infos);
      this.nextLabel = infos.length === 1 ? `Added ${infos[0].fileName}` : `Added ${infos.length} clips`;
    }
    this.error = failed.length ? `Some files were not added:\n${failed.join("\n")}` : null;
  }

  /** The files on the timeline, also with one. */
  private get files(): TimelineClip[] {
    if (this.multi) return this.clips;
    if (!this.media || !this.videoSrc) return [];
    const proxy = this.usingProxy ? (this.proxyRemuxed ? "copy" : "480p") : "";
    return [{ id: this.clipId, path: this.media.path, info: $state.snapshot(this.media) as MediaInfo, src: this.videoSrc, proxy }];
  }

  private forgetClips() {
    this.clips = [];
    this.clipPool.clear();
    this.filled = [];
    this.shownId = this.clipId;
    this.playWhenReady = false;
    this.workPath = null;
  }

  /** Puts these files on the timeline; the times of the edit are the caller's. */
  private setFiles(next: TimelineClip[]) {
    const [w, h, sound] = [this.srcW, this.srcH, !!this.media?.audio.length];
    for (const c of [...this.files, ...next]) this.clipPool.set(c.id, c);
    this.clips = next.length > 1 ? next : [];
    this.media = next.length > 1 ? joinedInfo(next) : next[0].info;
    const now = next.find((c) => c.id === this.clipId);
    if (!now) this.enterClip(next[0]);
    else if (next.length === 1) this.shownId = now.id;
    // the crop is drawn on the first file's picture
    if (this.crop && w && h && (w !== this.srcW || h !== this.srcH)) {
      const k = this.srcW / w;
      if (Math.abs(this.srcH / h - k) < 0.01) this.crop = round({ x: this.crop.x * k, y: this.crop.y * k, w: this.crop.w * k, h: this.crop.h * k }, this.srcW, this.srcH);
      else {
        this.crop = null;
        this.toast({ kind: "info", title: "The crop was removed", text: "The first clip now has another shape, and the crop was drawn on the old one. Ctrl+Z brings it back.", path: null });
      }
    }
    const audio = this.media.audio;
    if (!audio.some((a) => a.track === this.audioTrack)) this.audioTrack = audio[0]?.track ?? 0;
    if (!audio.length) this.audioOn = false;
    else if (!sound) this.audioOn = this.preset ? this.preset.audioBitrateK !== null : true;
  }

  /** Changes the files on the timeline; ranges, keyframes, cuts and the playhead stay with theirs. */
  private changeFiles(next: TimelineClip[]) {
    const [from, to] = [lens(this.files), lens(next)];
    const selId = this.selSeg?.id;
    const at = remapTime(this.current, from, to);
    const segments = remapSegments($state.snapshot(this.segments) as Segment[], from, to);
    for (const s of segments) if (s.id === undefined) s.id = this.nextSegId++;
    const cuts = this.cuts;
    this.setFiles(next);
    this.segments = segments;
    if (this.order) this.order = this.order.filter((id) => segments.some((s) => s.id === id));
    this.sel = segments.length ? Math.max(0, segments.findIndex((s) => s.id === selId)) : -1;
    this.speedRamp = remapPoints($state.snapshot(this.speedRamp) as SpeedPoint[], from, to);
    this.rotatePoints = remapPoints($state.snapshot(this.rotatePoints) as RotatePoint[], from, to);
    this.zoomPoints = remapPoints($state.snapshot(this.zoomPoints) as ZoomPoint[], from, to);
    this.rotateSel = null;
    this.followSel = [];
    this.cuts = cuts && remapPoints(cuts.map((t) => ({ t })), from, to).map((c) => c.t);
    this.seek(at ?? Math.min(this.current, this.duration));
  }

  /** Files after the last one, each with a range over all of it, so its ends can be dragged
   *  to trim it and the Output strip can reorder it. */
  private appendClips(infos: MediaInfo[]) {
    const had = this.files;
    if (!had.length) return;
    const fresh = infos.map((info): TimelineClip => ({ id: this.nextClipId++, path: info.path, info, src: convertFileSrc(info.path), proxy: "" }));
    for (const c of fresh) if (c.id === this.clipId) c.id = this.nextClipId++;
    // several files without ranges: all of the timeline is the output, the new ones too
    const ranges = this.hasRange || !this.multi;
    if (ranges && !this.hasRange) this.segments = [{ start: 0, end: this.duration, id: this.nextSegId++ }];
    let at = this.duration;
    this.changeFiles([...had, ...fresh]);
    if (this.fillNew) this.filled = [...new Set([...this.filled, ...this.clips.map((c) => c.id)])];
    if (ranges)
      for (const c of fresh) {
        this.segments.push({ start: at, end: at + c.info.duration, id: this.nextSegId++ });
        at += c.info.duration;
      }
    if (this.sel < 0 && this.segments.length) this.sel = 0;
    if (!this.loopTouched) this.loop = true;
    // Play then plays the output: the ranges one after another
    this.playEdit = this.segments.length > 0;
    if (infos.some((m) => m.video.interlaced)) this.deinterlace = true;
    if (infos.some((m) => m.video.hdr) && this.tools?.filters.zscale) this.tonemap = true;
  }

  /** Clip row: the file at position `from` goes to position `to`. */
  moveClip(from: number, to: number) {
    const c = this.clips[from];
    if (!c || from === to || to < 0 || to >= this.clips.length) return;
    this.noteEdit();
    const next = this.clips.filter((x) => x !== c);
    next.splice(to, 0, c);
    // the output follows the clips, also when its ranges were put in an order of their own
    this.order = null;
    this.changeFiles(next);
    this.nextLabel = `Moved ${c.info.fileName} to place ${to + 1}`;
  }

  /** Fill frame: every clip zoomed to fill the first one's frame, or fitted whole. Clips added later follow. */
  fillAll(on: boolean) {
    this.noteEdit();
    this.filled = on ? this.clips.map((c) => c.id) : [];
    this.fillNew = on;
    save("fillClips", on);
    this.nextLabel = on ? "Clips fill the frame" : "Clips fitted whole";
  }

  /** Clip row: one clip zoomed to fill the frame, or fitted whole. */
  toggleFill(id: number) {
    this.noteEdit();
    const on = !this.filled.includes(id);
    this.filled = on ? [...this.filled, id] : this.filled.filter((x) => x !== id);
    const name = this.clips.find((c) => c.id === id)?.info.fileName ?? "Clip";
    this.nextLabel = on ? `${name} fills the frame` : `${name} fitted whole`;
  }

  /** Clip row: take a file off the timeline. */
  removeClip(i: number) {
    const c = this.clips[i];
    if (!c) return;
    this.noteEdit();
    this.changeFiles(this.clips.filter((x) => x !== c));
    // one file left, whole: as if it had been opened alone
    const s = this.segments[0];
    if (!this.multi && this.segments.length === 1 && s.start < 0.01 && s.end > this.duration - 0.01) this.clearRanges();
    if (!this.multi) this.playEdit = false;
    this.nextLabel = `Removed ${c.info.fileName}`;
  }

  /** The file at timeline time t: its place, and where its picture lies in the timeline's frame. */
  fileAt(t: number) {
    const m = this.media;
    if (!this.multi || !m) return { id: this.clipId, path: m?.path ?? "", src: this.videoSrc, off: 0, end: this.duration, box: { x: 0, y: 0, w: this.srcW, h: this.srcH }, k: 1, name: m?.fileName ?? "", fill: false };
    const i = indexAt(lens(this.clips), t);
    const c = this.clips[i];
    const fill = this.filled.includes(c.id);
    const box = fitIn(c.info.video.width, c.info.video.height, this.srcW, this.srcH, fill);
    return { id: c.id, path: c.path, src: c.src, off: this.clipStarts[i], end: this.clipStarts[i] + c.info.duration, box, k: box.w / Math.max(1, c.info.video.width), name: c.info.fileName, fill };
  }

  /** The playhead moves into another file: its player takes over. */
  private enterClip(c: TimelineClip) {
    const old = this.video;
    this.playWhenReady ||= !this.paused;
    this.clipId = c.id;
    this.videoSrc = c.src;
    this.usingProxy = c.proxy !== "";
    this.proxyRemuxed = c.proxy === "copy";
    this.queuedSeek = null;
    this.video = this.els.get(c.id) ?? null;
    if (old !== this.video) old?.pause();
  }

  /** Where a player that is not at the playhead waits, in its file's time: where playback would enter it. */
  waitTime(id: number): number {
    const i = this.clips.findIndex((c) => c.id === id);
    if (i < 0) return 0;
    const [a, b] = [this.clipStarts[i], this.clipStarts[i] + this.clips[i].info.duration];
    const n = this.nextRange;
    return this.frameTime(n !== null && n >= a - 1e-6 && n < b - 1e-6 ? n : a, i);
  }

  /** The player's time for timeline time t in file i: the middle of the frame that holds it. */
  private frameTime(t: number, i: number): number {
    const v = this.clips[i].info.video;
    const at = Math.max(0, t - this.clipStarts[i]);
    return v.vfr || !(v.fps > 0) ? at : (Math.floor(at * v.fps + 1e-4) + 0.5) / v.fps;
  }

  private proxying = new Set<string>();
  private proxyTurn: Promise<unknown> = Promise.resolve();
  /** A preview copy for one file of several; the backend makes one at a time. */
  private async clipProxy(id: number) {
    const c = this.clips.find((x) => x.id === id);
    if (!c || this.proxying.has(c.path)) return;
    if (c.proxy === "480p") {
      this.error = `The preview copy of ${c.info.fileName} cannot be played either. Encoding may still work.`;
      return;
    }
    this.proxying.add(c.path);
    const before = this.proxyTurn;
    let done = () => {};
    this.proxyTurn = new Promise<void>((r) => (done = r));
    await before;
    const here = () => this.clips.some((x) => x.id === id);
    try {
      if (!here()) return;
      this.proxyFor = id;
      this.proxyFraction = 0;
      const p = await ipc.makeProxy(c.path, c.proxy === "");
      const made: TimelineClip = { ...c, src: convertFileSrc(p.path), proxy: p.remuxed ? "copy" : "480p" };
      this.clipPool.set(id, made);
      if (!here()) return;
      this.clips = this.clips.map((x) => (x.id === id ? made : x));
      if (id === this.clipId) {
        this.videoSrc = made.src;
        this.usingProxy = true;
        this.proxyRemuxed = p.remuxed;
      }
    } catch (e) {
      const msg = ipc.errText(e);
      if (here() && msg !== "Canceled") this.error = `Could not make a preview copy of ${c.info.fileName}: ${msg}`;
    } finally {
      if (this.proxyFor === id) {
        this.proxyFor = null;
        this.proxyFraction = null;
      }
      this.proxying.delete(c.path);
      done();
    }
  }

  /** The webview cannot play the source: make an H.264 preview copy and play that. */
  async useProxy(id = this.clipId) {
    if (this.multi) return this.clipProxy(id);
    const m = this.media;
    if (!m || this.proxyFraction !== null) return;
    if (this.usingProxy && !this.proxyRemuxed) {
      this.error = "The preview copy cannot be played either. Encoding may still work.";
      return;
    }
    // a stream copy that does not play either: make the transcoded copy
    const remux = !this.usingProxy;
    this.proxyFraction = 0;
    try {
      const p = await ipc.makeProxy(m.path, remux);
      if (this.media?.path !== m.path) return; // another file was opened meanwhile
      // other files were added meanwhile: the copy goes to the clip
      const c = this.clips.find((x) => x.id === id);
      if (c) {
        const made: TimelineClip = { ...c, src: convertFileSrc(p.path), proxy: p.remuxed ? "copy" : "480p" };
        this.clipPool.set(id, made);
        this.clips = this.clips.map((x) => (x.id === id ? made : x));
        if (id !== this.clipId) return;
      }
      this.usingProxy = true;
      this.proxyRemuxed = p.remuxed;
      this.videoSrc = convertFileSrc(p.path);
    } catch (e) {
      const msg = ipc.errText(e);
      if (this.media?.path === m.path && msg !== "Canceled") this.error = `Could not make a preview copy: ${msg}`;
    } finally {
      if (this.media?.path === m.path) this.proxyFraction = null;
    }
  }

  // ---------- playback ----------

  /** the playhead at the last tick or seek: playback that crosses a range's end stops (or loops) there */
  private lastT = 0;

  /** True from a seek until the player shows the frame at the playhead (Player's seeked). */
  seekPending = $state(false);
  /** A seek asked for while the player was still seeking: done when that one ends, newest only. */
  queuedSeek: number | null = null;

  seek(t: number) {
    const d = this.duration || this.video?.duration || 0;
    const v = Math.min(Math.max(0, t), d > 0 ? d : t);
    this.current = v;
    this.lastT = v;
    if (this.multi) return this.seekClips(v);
    const el = this.video;
    if (!el) return;
    const at = this.videoTimeOf(v);
    // A new seek would cancel one under way, and with key frames seconds apart
    // each takes a few hundred ms: held keys or a drag would then show no
    // frame until they stop. Wait for it and go to the newest time.
    if (el.seeking) this.queuedSeek = at;
    else el.currentTime = at;
    this.seekPending = true;
    this.editSeek = v;
  }

  /** seek with several files: the file at v takes over, and its player goes to v. */
  private seekClips(v: number) {
    const c = this.clips[indexAt(lens(this.clips), v)];
    if (c.id !== this.clipId) this.enterClip(c);
    this.editSeek = v;
    const el = this.video;
    // not loaded yet: Player's onMeta seeks to the playhead once it is
    this.seekPending = true;
    if (!el || el.readyState < 1) return;
    const at = this.videoTimeOf(v);
    if (el.seeking) this.queuedSeek = at;
    else if (el.readyState >= 2 && Math.abs(el.currentTime - at) < 0.002) this.clipReady();
    else el.currentTime = at;
    this.resume();
  }
  /** The player at the playhead has its frame: it shows, and the one before it hides. */
  private clipReady() {
    this.seekPending = false;
    this.shownId = this.clipId;
  }
  private resume() {
    if (!this.playWhenReady || !this.video) return;
    this.playWhenReady = false;
    void this.video.play().catch(() => {});
  }
  /** Play from timeline time t. */
  private playFrom(t: number) {
    this.playWhenReady = this.multi;
    this.seek(t);
    if (this.video?.paused) void this.video.play().catch(() => {});
  }
  /** The playhead at the end of a range: with several files, on its last frame when it ends
   *  at a join, not on the first frame of the next file. */
  seekEnd(t: number) {
    const join = this.multi && this.clipStarts.some((s) => s > 0 && Math.abs(s - t) < 1e-3);
    this.seek(join ? t - 0.5 / this.fpsSrc : t);
  }

  /**
   * Where the player is sent for playhead time t: the middle of the frame that
   * holds t, as the engine counts it (plan.rs snap_to_frames). At a frame's exact
   * start (a typed 10.000) the player picks either neighbour depending on rounding.
   */
  videoTimeOf(t: number): number {
    if (this.multi) return this.frameTime(t, Math.max(0, this.clipIndex));
    const f = this.fpsSrc;
    if (!(f > 0) || this.media?.video.vfr || this.audioOnly) return t;
    return (Math.floor(t * f + 1e-4) + 0.5) / f;
  }

  /** Player: the video finished a seek. Returns false when a queued one started instead. */
  seekDone(): boolean {
    const el = this.video;
    if (el && this.queuedSeek !== null) {
      el.currentTime = this.queuedSeek;
      this.queuedSeek = null;
      return false;
    }
    this.clipReady();
    return true;
  }

  togglePlay() {
    const v = this.video;
    if (!v || !this.media) return;
    if (this.playWhenReady) {
      // going over to another file, which starts when it is ready: stop there instead
      this.playWhenReady = false;
      this.paused = true;
      v.pause();
      return;
    }
    if (v.paused && this.multi && !(this.playEdit && this.hasRange) && !this.selSeg && this.current >= this.duration - 0.05) return this.playFrom(0);
    if (v.paused && this.playEdit && this.outSegments.length) {
      // continue the edit from the range under the playhead, or from the first
      // (tickEdit finds the range from the playhead)
      const i = this.outSegments.findIndex((s) => this.current >= s.start && this.current < s.end - 0.01);
      if (i < 0) return this.playFrom(this.outSegments[0].start);
      this.editSeek = this.current;
      void v.play().catch(() => {});
      return;
    }
    if (v.paused) {
      // a selected range is what is being made: play it, from its start when the playhead is outside it
      const s = this.selSeg;
      if (s && (this.current >= s.end - 0.001 || this.current < s.start)) return this.playFrom(s.start);
      void v.play().catch(() => {});
    } else v.pause();
  }

  /** Sets the picture of a sound file (null = its embedded cover). Its size comes
   *  from ffprobe, which also lets the player load it. */
  async setCover(path: string | null) {
    if (!path) {
      this.coverPath = null;
      this.coverSize = null;
      return;
    }
    const src = this.media?.path;
    try {
      const info = await ipc.probe(path);
      if (this.media?.path !== src) return;
      if (!info.video.width || !info.video.height || info.audioOnly) throw new Error("ffprobe found no picture in it.");
      this.coverSize = [info.video.width, info.video.height];
      this.coverPath = path;
    } catch (e) {
      this.error = `Could not use ${path} as the picture: ${ipc.errText(e)}`;
    }
  }

  stepFrame(n: number) {
    if (!this.media || this.audioOnly) return;
    this.video?.pause();
    if (this.multi) {
      // a frame of the file at the playhead, or the nearest one of the file beside it
      const i = this.clipIndex;
      const { fps, vfr } = this.clips[i].info.video;
      const f = fps > 0 ? fps : 30;
      const [a, b] = [this.clipStarts[i], this.clipStarts[i] + this.clips[i].info.duration];
      const to = a + (Math.floor((this.current - a) * f + 1e-4) + n + (vfr ? 0 : 0.5)) / f;
      if (to < a) this.seek(i > 0 ? a - 0.5 / (this.clips[i - 1].info.video.fps || 30) : 0);
      else this.seek(to >= b - 1e-3 ? Math.min(b, this.duration - 0.5 / f) : to);
      return;
    }
    // to the middle of the frame: at a frame's exact start time rounding decides
    // which of two frames the player shows. The engine cuts at the frame that
    // holds a time (plan.rs snap_to_frames), so this is the frame that gets cut.
    const f = this.fpsSrc;
    if (!(f > 0)) return;
    const k = Math.floor(this.current * f + 1e-4) + n;
    this.seek((Math.max(0, k) + 0.5) / f);
  }

  /** Called every animation frame while playing. */
  tick() {
    const v = this.video;
    // several files: until the player at the playhead has its frame, its time is not the playhead's
    if (!v || (this.multi && (this.seekPending || v.readyState < 2))) return;
    const prev = this.lastT;
    this.current = this.clipOff + v.currentTime;
    this.lastT = this.current;
    if (this.playEdit) {
      this.tickEdit(v);
      return;
    }
    // at the end of the selected range: again from its start (loop), or stop there.
    // Only when playback runs across the end: after a click past it, playing goes on.
    const s = this.selSeg;
    if (s && !v.paused && prev < s.end && this.current >= s.end) {
      if (this.loop) this.seek(s.start);
      else {
        v.pause();
        this.seekEnd(s.end);
      }
    }
  }

  /** Play the edit: at the end of a range jump to the next one in output order. */
  private tickEdit(v: HTMLVideoElement) {
    const list = this.outSegments;
    if (!list.length) return;
    const under = (t: number) => list.find((s) => t >= s.start && t < s.end - 0.001);
    // After a seek (a click on the timeline or the output strip, a key) go on from
    // the range under the playhead. Between ranges it plays on into the next one.
    if (this.editSeek !== null) {
      this.editId = under(this.editSeek)?.id ?? null;
      this.editSeek = null;
    }
    // until the seek lands, the player's time can still be the old position
    if (this.seekPending && !v.ended) return;
    let i = list.findIndex((s) => s.id === this.editId);
    if (i < 0) {
      const s = under(this.current);
      if (s) this.editId = s.id ?? null;
      else if (!v.ended) return;
      i = s ? list.indexOf(s) : list.length - 1;
    }
    const s = list[i];
    if (this.current < s.end - 0.001 && !v.ended) return;
    let next = i + 1;
    if (next >= list.length) {
      next = 0;
      if (!this.loop) {
        v.pause();
        this.editSeek = null;
        this.seek(list[0].start);
        return;
      }
    }
    this.playFrom(list[next].start);
    this.editId = list[next].id ?? null;
    this.editSeek = null;
  }

  togglePlayEdit() {
    this.playEdit = !this.playEdit;
    if (this.playEdit && this.outSegments.length) {
      this.playFrom(this.outSegments[0].start);
    } else this.video?.pause();
  }

  /** Edit strip: move the range at output position `from` to position `to`. */
  moveOut(from: number, to: number) {
    const ids = this.outSegments.map((s) => s.id as number);
    if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) return;
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    if (this.multi) {
      // Play then plays the new order
      this.playEdit = true;
      // one range per clip: the clips themselves move, so their row and the output stay the same
      const byId = new Map(this.segments.map((s) => [s.id, s]));
      const files = orderFor(ids.map((x) => byId.get(x) as Segment), lens(this.clips));
      if (files) {
        const moved = this.fileAt((byId.get(id) as Segment).start);
        this.noteEdit();
        this.order = null;
        this.changeFiles(files.map((f) => this.clips.find((c) => c.id === f) as TimelineClip));
        this.nextLabel = `Moved ${moved.name} to place ${files.indexOf(moved.id) + 1}`;
        return;
      }
    }
    this.order = ids;
  }

  /** Edit strip: join the ranges in source order again. */
  resetOrder() {
    this.order = null;
  }

  onEnded() {
    if (this.playEdit && this.video && this.outSegments.length) {
      this.tickEdit(this.video);
      return;
    }
    const s = this.selSeg;
    if (this.multi) {
      // the end of a file: the end of the selected range too, or on into the next file
      const end = this.clipOff + (this.clips[this.clipIndex]?.info.duration ?? 0);
      const last = this.clipIndex === this.clips.length - 1;
      if (s && s.end > this.clipOff && s.end <= end + 0.02 && s.start < end) {
        if (this.loop) this.playFrom(s.start);
        else this.seekEnd(s.end);
      } else if (!last) this.playFrom(end);
      else if (this.loop && s) this.playFrom(s.start);
      return;
    }
    if (this.loop && s && this.video) {
      this.seek(s.start);
      void this.video.play().catch(() => {});
    }
  }

  // ---------- ranges ----------

  private applyEdit(e: seg.Edit | null) {
    if (!e || e.index < 0) return;
    const had = this.hasRange;
    for (const s of e.list) if (s.id === undefined) s.id = this.nextSegId++;
    this.segments = e.list;
    this.sel = e.index;
    if (!had && this.hasRange && !this.loopTouched) this.loop = true;
  }

  /** `I`: set the start of the range under or nearest the playhead. */
  markIn(t = this.current) {
    this.applyEdit(seg.setIn(this.segments, t, this.duration, this.minLen));
  }

  /** `O`: set the end of the range under or nearest the playhead. */
  markOut(t = this.current) {
    this.applyEdit(seg.setOut(this.segments, t, this.minLen));
  }

  /** `N`: start a new range at the playhead (5 s, or up to the next range). */
  addRange() {
    if (!this.media) return;
    const e = seg.addAt(this.segments, this.current, this.duration, 5, this.minLen);
    if (!e) {
      this.toast({ kind: "info", title: "No room for a range here", text: "The playhead is inside a range or too close to the next one. Move it to a free spot.", path: null });
      return;
    }
    this.applyEdit(e);
  }

  /** Set an edge of the selected range (time fields and handle drags). */
  setEdge(i: number, edge: "start" | "end", t: number) {
    if (i < 0 || i >= this.segments.length) return;
    this.segments = seg.setEdge(this.segments, i, edge, t, this.duration, this.minLen);
    this.sel = i;
  }

  /** Drag a range's body: move it so it starts at `start`, keeping its length. */
  moveRange(i: number, start: number) {
    if (i < 0 || i >= this.segments.length) return;
    this.segments = seg.moveTo(this.segments, i, start, this.duration);
    this.sel = i;
  }

  /** Time field "In": edit the selected range, or create one. */
  setSelStart(t: number) {
    if (this.selSeg) this.setEdge(this.sel, "start", t);
    else this.markIn(t);
  }

  setSelEnd(t: number) {
    if (this.selSeg) this.setEdge(this.sel, "end", t);
    else this.markOut(t);
  }

  setSelLength(len: number) {
    if (len <= 0) return;
    if (this.selSeg) this.setEdge(this.sel, "end", this.selSeg.start + len);
    else this.markOut(len);
  }

  removeRange(i = this.sel) {
    if (i < 0 || i >= this.segments.length) return;
    this.segments = this.segments.filter((_, k) => k !== i);
    this.sel = this.segments.length ? Math.min(i, this.segments.length - 1) : -1;
  }

  clearRanges() {
    this.segments = [];
    this.sel = -1;
    this.order = null;
    this.playEdit = false;
  }

  toggleLoop() {
    this.loopTouched = true;
    this.loop = !this.loop;
  }

  /** The picture fills the screen (the button at the top right of the picture, F; Esc or F
   *  leaves). +page.svelte makes the window full screen while it is on. */
  fullView = $state(false);
  toggleFullView(on = !this.fullView) {
    this.fullView = on && !!this.media && this.view === "editor";
  }

  // ---------- crop ----------

  get srcW() {
    return this.media?.video.width ?? 0;
  }
  get srcH() {
    return this.media?.video.height ?? 0;
  }

  setCrop(c: Crop | null) {
    if (!c || !this.media) {
      this.crop = null;
      return;
    }
    const r = round(c, this.srcW, this.srcH);
    this.crop = isFull(r, this.srcW, this.srcH) ? null : r;
  }

  // The crop as shown: the picture turned and flipped as the encode will (crop
  // mode shows it that way). The crop itself stays in source pixels.
  get turn(): Turn {
    return { rotate: this.viewRotate, mirror: this.mirror, vflip: this.vflip };
  }
  get viewW() {
    return viewSize(this.srcW, this.srcH, this.turn)[0];
  }
  get viewH() {
    return viewSize(this.srcW, this.srcH, this.turn)[1];
  }
  get viewCrop(): Crop | null {
    return this.crop ? toView(this.crop, this.srcW, this.srcH, this.turn) : null;
  }
  /** The box crop mode shows and edits, as shown. With a follow path it is Follow's view at
   *  the playhead (the crop's shape over Follow's zoom, where the path puts it): the crop's
   *  own position is not used then, so the box would not move the output. */
  get cropBox(): Crop | null {
    if (!this.zoomPoints.length || !this.viewW) return this.viewCrop;
    const v = this.outViewAt(this.current);
    return { x: v.x, y: v.y, w: v.w, h: v.h };
  }
  /** Crop mode's box changed. Without a follow path it is the crop. With one, moving the box
   *  moves every keyframe by the same amount (the whole path, so a tracked face can be framed
   *  lower or higher), and resizing it sets the crop's size at Follow's zoom. */
  setCropBox(c: Crop | null, commit = true) {
    const cur = this.cropBox;
    if (!this.zoomPoints.length || !c || !cur) {
      this.setViewCrop(c, commit);
      return;
    }
    const [W, H] = [this.viewW, this.viewH];
    const z = zoomMath.at(this.zoomPoints, this.current).zoom;
    if (Math.abs(c.w - cur.w) > 0.5 || Math.abs(c.h - cur.h) > 0.5) {
      // the crop is the view times the zoom, kept in the picture; its place does not matter
      const w = Math.min(W, c.w * z);
      const h = Math.min(H, c.h * z);
      this.setViewCrop({ x: (W - w) / 2, y: (H - h) / 2, w, h }, commit);
    }
    const dx = (c.x + c.w / 2 - (cur.x + cur.w / 2)) / W;
    const dy = (c.y + c.h / 2 - (cur.y + cur.h / 2)) / H;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      const cl = (v: number) => Math.min(1, Math.max(0, v));
      this.zoomPoints = this.zoomPoints.map((p) => ({ ...p, x: cl(p.x + dx), y: cl(p.y + dy) }));
    }
  }

  /** Crop mode with a follow path: the crop drawn on Follow's view `v` (the output at the
   *  playhead, `box` in its own pixels, as shown: upright). The view takes the box's shape
   *  and size, and the whole path moves by how far the box's middle is from the view's
   *  (turned onto the picture when the view is turned), so the tracking is kept. */
  applyFollowCrop(v: Crop & { rot: number }, box: Crop) {
    if (!this.zoomPoints.length || !this.viewW) return;
    const [W, H] = [this.viewW, this.viewH];
    const z = Math.max(1, zoomMath.at(this.zoomPoints, this.current).zoom);
    if (Math.abs(box.w - v.w) > 0.5 || Math.abs(box.h - v.h) > 0.5) {
      // the crop is the view times the zoom (viewAt); its own place is not used with a path
      const w = Math.min(W, box.w * z);
      const h = Math.min(H, box.h * z);
      this.setViewCrop({ x: (W - w) / 2, y: (H - h) / 2, w, h });
    }
    const [dx, dy] = [box.x + box.w / 2 - v.w / 2, box.y + box.h / 2 - v.h / 2];
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      const a = (-(v.rot || 0) * Math.PI) / 180;
      const [px, py] = [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
      const cl = (q: number) => Math.min(1, Math.max(0, q));
      this.zoomPoints = this.zoomPoints.map((p) => ({ ...p, x: cl(p.x + px / W), y: cl(p.y + py / H) }));
    }
  }

  /** Set the crop from one drawn on the shown picture; `commit` false while dragging (no rounding). */
  setViewCrop(c: Crop | null, commit = true) {
    const s = c ? fromView(c, this.srcW, this.srcH, this.turn) : null;
    if (commit) this.setCrop(s);
    else this.crop = s;
  }

  /** The aspect lock is the shape of the crop as shown (9:16 is upright on screen). */
  setAspect(a: AspectLock) {
    this.aspect = a;
    const r = ratioOf(a);
    if (r && this.media && this.zoomPoints.length && this.viewW) {
      // with a follow path: the largest view of that shape (the picture over Follow's zoom),
      // around the middle of the view as it is now
      const v = this.outViewAt(this.current);
      const z = Math.max(1, zoomMath.at(this.zoomPoints, this.current).zoom);
      const [mw, mh] = [this.viewW / z, this.viewH / z];
      const f = fitRatio({ x: 0, y: 0, w: mw, h: mh }, r, mw, mh);
      this.applyFollowCrop(v, { x: v.w / 2 - f.w / 2, y: v.h / 2 - f.h / 2, w: f.w, h: f.h });
    } else if (r && this.media) {
      const base = this.viewCrop ?? { x: 0, y: 0, w: this.viewW, h: this.viewH };
      this.setViewCrop(fitRatio(base, r, this.viewW, this.viewH));
    }
  }

  // ---------- keyframes on the lanes ----------

  /** The rule-of-thirds lines over the output while the Follow lane is shown; remembered. */
  thirds = $state(load<boolean>("thirds") ?? false);
  toggleThirds() {
    this.thirds = !this.thirds;
    save("thirds", this.thirds);
  }

  /** PgUp / PgDn: the playhead to the previous (-1) or next (1) keyframe on the lanes shown
   *  (all lanes' keyframes when none is shown). An open keyframe editor follows when the
   *  playhead lands on a keyframe of its lane. */
  jumpKey(dir: -1 | 1) {
    const lanes: [boolean, number[]][] = [
      [this.followLane, this.zoomPoints.map((p) => p.t)],
      [this.rotateLane, this.rotatePoints.map((p) => p.t)],
      [this.rampLane, this.speedRamp.map((p) => p.t)],
    ];
    const shown = lanes.filter(([on, ts]) => on && ts.length);
    const ts = [...new Set((shown.length ? shown : lanes).flatMap(([, t]) => t))].sort((a, b) => a - b);
    // past the frame the playhead is on: keyframes sit in a frame's middle
    const half = this.fpsSrc > 0 ? 0.5 / this.fpsSrc : 0.02;
    const t = dir > 0 ? ts.find((x) => x > this.current + half) : [...ts].reverse().find((x) => x < this.current - half);
    if (t === undefined) return;
    this.seek(t);
    if (this.followSelected.length === 1) {
      const f = this.zoomPoints.find((p) => Math.abs(p.t - t) < 1e-6);
      if (f) this.followSel = [f.t];
    }
    if (this.rotateSel !== null) {
      const r = this.rotatePoints.findIndex((p) => Math.abs(p.t - t) < 1e-6);
      if (r >= 0) this.rotateSel = r;
    }
  }

  // ---------- canvas (engine canvas.rs) ----------

  /** The canvas as the job gets it; null = the picture's own shape. */
  get canvasSpec(): Canvas | null {
    const c = this.canvas;
    if (c === "auto") return null;
    if (c === "size") {
      const w = Math.round(Number(this.canvasW));
      const h = Math.round(Number(this.canvasH));
      return w >= 16 && h >= 16 && w <= 8192 && h <= 8192 ? { w, h, exact: true } : null;
    }
    if (c === "ratio") {
      // whole numbers for the engine: 2.39 : 1 is sent as 239 : 100
      const [a, b] = [Number(this.canvasRW), Number(this.canvasRH)];
      if (!(a > 0 && b > 0 && a / b >= 0.05 && a / b <= 20)) return null;
      const w = Math.round(a * 1000);
      const h = Math.round(b * 1000);
      const g = (x: number, y: number): number => (y ? g(y, x % y) : x);
      const d = g(w, h) || 1;
      return { w: w / d, h: h / d, exact: false };
    }
    const [w, h] = c.split(":").map(Number);
    return { w, h, exact: false };
  }
  /** The canvas is used for the open file: set, and no Follow keyframes (Follow has its own view). */
  get canvasOn(): boolean {
    return !!this.canvasSpec && !!this.media && !this.audioOnly && !this.zoomPoints.length;
  }
  /** The output frame's shape (width over height) when the picture does not set it alone:
   *  a canvas, or rotation keyframes (the picture's shape at the first output frame). */
  get frameRatio(): number | null {
    const c = this.canvasOn ? this.canvasSpec : null;
    if (c) return c.w / c.h;
    return null;
  }

  // ---------- rotation keyframes (file time, kept sorted; engine rotation.rs) ----------

  /** The rotation keyframes turn the picture in the encode: they leave the Rotate setting
   *  somewhere, and Follow (which turns its own view) has no keyframes. */
  get rotating(): boolean {
    return !!this.media && !this.audioOnly && !this.zoomPoints.length && rot.active(this.rotate, this.rotatePoints);
  }
  /** The quarter turn the picture is shown at for cropping and sizing: with rotation keyframes,
   *  the frame's shape (the angle at the first output frame), else the Rotate setting. */
  get viewRotate(): Rotate {
    if (!this.rotating) return this.rotate;
    return rot.quarter(rot.frameAngle(this.rotate, this.rotatePoints, this.outSegments[0]?.start ?? 0, this.fpsSrc));
  }
  /** The angle of the frame at source time t (the Rotate setting without keyframes). */
  rotateAt(t: number): number {
    return this.rotatePoints.length ? rot.frameAngle(this.rotate, this.rotatePoints, t, this.fpsSrc) : this.rotate;
  }

  /** Adds a rotation keyframe on the frame at file time t (the angle there unless given); returns its index. */
  addRotateKey(t: number, angle?: number): number {
    const at = rot.onFrame(Math.min(Math.max(0, t), this.duration || t), this.fpsSrc);
    const a = rot.norm(angle ?? this.rotateAt(at));
    const next = rot.clean([...this.rotatePoints.filter((q) => Math.abs(q.t - at) >= 0.01), { t: at, angle: a, smooth: false }]);
    this.rotatePoints = next;
    this.rotateLane = true;
    return next.findIndex((q) => q.t === at);
  }

  /** Moves keyframe i in time (onto a frame, between its neighbours) and/or sets its angle or smooth. */
  setRotateKey(i: number, patch: Partial<RotatePoint>) {
    const p = [...this.rotatePoints];
    const q = p[i];
    if (!q) return;
    let t = q.t;
    if (patch.t !== undefined) {
      const lo = i > 0 ? p[i - 1].t + 0.01 : 0;
      const hi = i < p.length - 1 ? p[i + 1].t - 0.01 : this.duration || patch.t;
      t = rot.onFrame(Math.min(Math.max(lo, patch.t), Math.max(lo, hi)), this.fpsSrc);
      // the frame's middle can fall past a neighbour: then it stays
      if ((i > 0 && t <= p[i - 1].t) || (i < p.length - 1 && t >= p[i + 1].t)) t = q.t;
    }
    p[i] = { t, angle: patch.angle !== undefined ? rot.norm(patch.angle) : q.angle, smooth: patch.smooth ?? q.smooth };
    this.rotatePoints = p;
  }

  removeRotateKey(i: number) {
    this.rotatePoints = this.rotatePoints.filter((_, k) => k !== i);
    const s = this.rotateSel;
    if (s !== null) this.rotateSel = s === i ? null : s > i ? s - 1 : s;
  }

  clearRotateKeys() {
    this.rotatePoints = [];
    this.rotateSel = null;
  }

  /** Moves keyframe i by whole frames (keeping it between its neighbours) and shows that frame. */
  stepRotateKey(i: number, frames: number) {
    const q = this.rotatePoints[i];
    if (!q) return;
    this.setRotateKey(i, { t: q.t + frames / this.fpsSrc });
    this.seek(this.rotatePoints[i].t);
  }

  // ---------- speed ramp (points in file time, kept sorted) ----------

  /** Adds a point at file time t (at the ramp's speed there, or 1x); returns its index. */
  addRampPoint(t: number, speed?: number): number {
    const p = ramp.clean(this.speedRamp);
    const at = Math.min(Math.max(0, t), this.duration || t);
    const s = ramp.niceSpeed(speed ?? (p.length ? ramp.speedAt(p, at) : this.speed || 1));
    const next = ramp.clean([...p.filter((q) => Math.abs(q.t - at) >= 0.01), { t: at, speed: s }]);
    this.speedRamp = next;
    this.rampLane = true;
    return next.findIndex((q) => q.t === at);
  }

  /** Moves point i; it stays between its neighbours. */
  setRampPoint(i: number, t: number, speed: number) {
    const p = [...this.speedRamp];
    if (!p[i]) return;
    const lo = i > 0 ? p[i - 1].t + 0.01 : 0;
    const hi = i < p.length - 1 ? p[i + 1].t - 0.01 : this.duration || t;
    p[i] = { t: Math.min(Math.max(lo, t), Math.max(lo, hi)), speed: ramp.niceSpeed(speed) };
    this.speedRamp = p;
  }

  removeRampPoint(i: number) {
    this.speedRamp = this.speedRamp.filter((_, k) => k !== i);
  }

  clearRamp() {
    this.speedRamp = [];
  }

  // ---------- zoom (Advanced > Zoom) and the follow path (engine zoom.rs) ----------

  /** The zoom's frame, as shown: the crop, or the whole picture. */
  get zoomFrame(): Crop {
    return this.viewCrop ?? { x: 0, y: 0, w: this.viewW, h: this.viewH };
  }
  /** The widest zoom: the crop grown around its middle until one side reaches the picture's (1 without a crop). */
  get zoomMin(): number {
    const c = this.viewCrop;
    return c && this.viewW && this.viewH ? Math.min(1, Math.max(c.w / this.viewW, c.h / this.viewH)) : 1;
  }
  setZoomLevel(z: number) {
    if (!Number.isFinite(z)) return;
    this.zoomLevel = Math.round(Math.min(zoomMath.MAX_ZOOM, Math.max(this.zoomMin, z)) * 100) / 100;
  }
  /** Without a follow path: what the output shows, as shown (the frame scaled around its middle by the zoom, kept inside the picture). */
  get zoomView(): Crop {
    const f = this.zoomFrame;
    const z = Math.max(this.zoomMin, this.zoomLevel);
    if (Math.abs(z - 1) < 1e-9) return f;
    const w = Math.min(this.viewW, f.w / z);
    const h = Math.min(this.viewH, f.h / z);
    return {
      x: Math.min(Math.max(0, f.x + f.w / 2 - w / 2), this.viewW - w),
      y: Math.min(Math.max(0, f.y + f.h / 2 - h / 2), this.viewH - h),
      w,
      h,
    };
  }
  /** The crop the job gets (source pixels): the crop with the zoom in it; with a follow path the crop
   *  alone (the zoom then moves along the path in the encode). */
  get jobCrop(): Crop | null {
    // Follow: the crop is the view's shape and size, and the view moves over the whole picture
    if (this.zoomPoints.length) return null;
    if (Math.abs(this.zoomLevel - 1) < 1e-9 || !this.viewW) return this.crop ? { ...this.crop } : null;
    const r = round(fromView(this.zoomView, this.srcW, this.srcH, this.turn), this.srcW, this.srcH);
    return isFull(r, this.srcW, this.srcH) ? null : r;
  }
  /** What the output shows at source time t, as shown: Follow's view there (the crop's shape over
   *  Follow's zoom, anywhere on the picture, turned by `rot` degrees), or the global zoom's view. */
  outViewAt(t: number): Crop & { rot: number } {
    if (!this.zoomPoints.length) return { ...this.zoomView, rot: 0 };
    const f = this.zoomFrame;
    return zoomMath.viewAt(this.zoomPoints, t, f.w, f.h, this.viewW, this.viewH);
  }
  /** The follow keyframe on the frame that holds source time t (within half a frame), or -1. */
  followKeyAt(t: number): number {
    // a keyframe at a frame's start (the tracker's) and the playhead in its middle are half a frame apart
    const half = this.fpsSrc > 0 ? 0.55 / this.fpsSrc : 0.02;
    const i = this.followPointAt(t);
    return i >= 0 && Math.abs(this.zoomPoints[i].t - t) <= half + 1e-6 ? i : -1;
  }

  /** Follow's zoom: the largest of the keyframes' (the lane's slider sets them all; the keyframe
   *  panel sets one); 2x before the first one. */
  get followZoom(): number {
    return this.zoomPoints.length ? Math.max(...this.zoomPoints.map((p) => p.zoom)) : 2;
  }
  setFollowZoom(z: number) {
    if (!Number.isFinite(z)) return;
    const v = Math.round(Math.min(zoomMath.MAX_ZOOM, Math.max(zoomMath.MIN_ZOOM, z)) * 100) / 100;
    this.zoomPoints = this.zoomPoints.map((p) => ({ ...p, zoom: v }));
  }

  /** A follow keyframe at source time t, where the path is there now (the middle of
   *  the picture on the first one, at Follow's zoom); returns its index. */
  addFollowKey(t: number): number {
    let at = Math.min(Math.max(0, t), this.duration || t);
    // in the middle of its frame, where the player shows that frame
    const f = this.fpsSrc;
    if (f > 0) at = Math.round(((Math.floor(at * f + 1e-4) + 0.5) / f) * 1e6) / 1e6;
    // the path's zoom, centre and turn there (keyframes may each have their own zoom); the first at Follow's zoom
    const p = this.zoomPoints.length ? zoomMath.at(this.zoomPoints, at) : { zoom: this.followZoom, x: 0.5, y: 0.5, rot: 0 };
    const next = zoomMath.clean([...this.zoomPoints.filter((q) => Math.abs(q.t - at) >= 0.01), { t: at, zoom: p.zoom, x: p.x, y: p.y, rot: p.rot }]);
    this.zoomPoints = next;
    this.followLane = true;
    return next.findIndex((q) => q.t === at);
  }

  removeFollowKey(i: number) {
    const next = this.zoomPoints.filter((_, k) => k !== i);
    if (next.length) this.zoomPoints = next;
    else this.clearFollow();
  }

  /** The follow point nearest source time t (its index), or -1. */
  followPointAt(t: number): number {
    let best = -1;
    let d = Infinity;
    this.zoomPoints.forEach((p, i) => {
      if (Math.abs(p.t - t) < d) {
        d = Math.abs(p.t - t);
        best = i;
      }
    });
    return best;
  }

  /** Changes point i (time kept between its neighbours). */
  setZoomPoint(i: number, ch: Partial<ZoomPoint>) {
    const p = [...this.zoomPoints];
    const q = p[i];
    if (!q) return;
    const lo = i > 0 ? p[i - 1].t + 0.01 : 0;
    const hi = i < p.length - 1 ? p[i + 1].t - 0.01 : this.duration || q.t;
    const t = ch.t === undefined ? q.t : Math.min(Math.max(lo, ch.t), Math.max(lo, hi));
    const cl = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
    p[i] = {
      t,
      zoom: cl(ch.zoom ?? q.zoom, zoomMath.MIN_ZOOM, zoomMath.MAX_ZOOM),
      x: cl(ch.x ?? q.x, 0, 1),
      y: cl(ch.y ?? q.y, 0, 1),
      rot: ch.rot ?? q.rot ?? 0,
    };
    this.zoomPoints = p;
  }

  // ---------- follow a person (engine track.rs) ----------

  /** Drawing the box to follow on the picture. */
  followMode = $state(false);
  /** the box being drawn, in picture-as-shown pixels */
  followBox = $state<Crop | null>(null);
  /** while following: how far, 0..1 */
  following = $state<number | null>(null);
  /** while following: the tracker, as said in the progress and the toast */
  trackingWith = $state("");
  trackerLabel(method: string, device = ""): string {
    const name = method === "vittrack" ? "VitTrack" : method === "sam2" ? "SAM 2" : "the built-in tracker";
    const on = device === "cuda" ? " on the graphics card" : device === "mps" ? " on the graphics chip" : device === "cpu" && method === "sam2" ? " on the processor (slow)" : "";
    return name + on;
  }

  /** Follow the box drawn on the picture (as shown) from the playhead to the end of the
   *  selected range (or of the file), and make the follow path that keeps it in the picture. */
  /** Track follows the selected range only: from the playhead to the range's end. With the
   *  playhead outside the range, or within 0.2 s of its end, it goes to the range's start
   *  first, so the person or face is picked on that frame and the whole range is followed. */
  private toTrackStart() {
    const s = this.selSeg;
    if (s && (this.current < s.start || this.current > s.end - 0.2)) this.seek(s.start);
  }
  /** From the playhead to the selected range's end (the file's end without a range), or null
   *  with a note when the playhead is not in the range (it was moved after Track started). */
  private trackSpan(): [number, number] | null {
    const start = this.current;
    const s = this.selSeg;
    if (s && (start < s.start - 1e-3 || start > s.end - 0.2)) {
      this.toast({ kind: "info", title: "Nothing to follow", text: "Track follows the selected range from the playhead; put the playhead inside the range first.", path: null });
      return null;
    }
    // one file at a time is tracked
    const end = Math.min(s ? s.end : this.duration, this.fileAt(start).end);
    if (end - start < 0.2) {
      this.toast({ kind: "info", title: "Nothing to follow", text: "Put the playhead before the end of the range first.", path: null });
      return null;
    }
    return [start, end];
  }
  /** Track box...: draw the box around the person on the frame at the playhead (the range's start when it is outside the range). */
  startFollowBox() {
    this.cropMode = false;
    this.pointsMode = false;
    this.toTrackStart();
    this.followMode = true;
  }

  async follow(viewBox: Crop) {
    const m = this.media;
    if (!m || m.audioOnly || this.following !== null) return;
    this.followMode = false;
    this.followBox = null;
    const span = this.trackSpan();
    if (!span) return;
    const [start, end] = span;
    const f = this.fileAt(start);
    const inFrame = fromView(viewBox, this.srcW, this.srcH, this.turn);
    const src = { x: Math.max(0, (inFrame.x - f.box.x) / f.k), y: Math.max(0, (inFrame.y - f.box.y) / f.k), w: inFrame.w / f.k, h: inFrame.h / f.k };
    this.workPath = f.path;
    const rect = { x: Math.round(src.x), y: Math.round(src.y), w: Math.max(8, Math.round(src.w)), h: Math.max(8, Math.round(src.h)) };
    this.following = 0;
    // the setting names a tracker; it runs when installed (src-tauri install.rs), else the built-in one
    const want = this.settings.trackMethod ?? "";
    const have = want === "vittrack" || want === "sam2" ? await ipc.toolInstalled(want).catch(() => null) : null;
    this.trackingWith = this.trackerLabel(have ? want : "");
    try {
      const pts = (await ipc.trackBox(f.path, start - f.off, end - f.off, rect)).map((p) => ({
        ...p,
        t: p.t + f.off,
        x: f.box.x + p.x * f.k,
        y: f.box.y + p.y * f.k,
        w: p.w * f.k,
        h: p.h * f.k,
      }));
      if (this.filesMoved(f)) return;
      if (this.media?.path !== m.path || !pts.length) return;
      // the zoom's frame: the crop (or the whole picture) as shown
      const frame = this.zoomFrame;
      const first = toView({ x: pts[0].x - pts[0].w / 2, y: pts[0].y - pts[0].h / 2, w: pts[0].w, h: pts[0].h }, this.srcW, this.srcH, this.turn);
      // the box fills about 60% of the view, which leaves the camera room to hold still while the person moves
      const zoom = Math.round(Math.min(zoomMath.MAX_ZOOM, Math.max(zoomMath.MIN_ZOOM, 0.6 * Math.min(frame.w / first.w, frame.h / first.h))) * 100) / 100;
      // the person's centre on every tracked frame (0..1 of the frame)
      // Follow's own zoom: the keyframes' when there are some, else one where the box fills 60% of the view
      const z = this.zoomPoints.length ? this.followZoom : zoom;
      // the camera may leave the person off centre by 70% of the room between their box
      // (its size at that moment: VitTrack and SAM 2 follow it) and the view's edge
      // (as fractions of the whole picture, which Follow's view moves over)
      const [W, H] = [this.viewW, this.viewH];
      const band = (w: number, h: number) => ({
        mx: Math.max(0, ((frame.w / z / W - w / W) / 2) * 0.7),
        my: Math.max(0, ((frame.h / z / H - h / H) / 2) * 0.7),
      });
      const dense: zoomMath.CamPoint[] = pts.map((p) => {
        const c = toView({ x: p.x, y: p.y, w: 0, h: 0 }, this.srcW, this.srcH, this.turn);
        const b = toView({ x: p.x - p.w / 2, y: p.y - p.h / 2, w: p.w, h: p.h }, this.srcW, this.srcH, this.turn);
        return { t: Math.round(p.t * 1000) / 1000, zoom: z, x: c.x / W, y: c.y / H, ...band(b.w, b.h) };
      });
      const { mx, my } = band(first.w, first.h);
      // a steady camera path, then as few keyframes as keep within a tenth of that room of it
      const narrowest = Math.min(mx, my, ...dense.map((q) => Math.min(q.mx ?? mx, q.my ?? my)));
      const made = zoomMath.simplify(zoomMath.camera(dense, mx, my), Math.max(0.001, 0.1 * narrowest)).map((q) => ({ ...q, zoom: z }));
      const keep = this.zoomPoints.filter((q) => q.t < start - 0.01 || q.t > end + 0.01);
      this.zoomPoints = zoomMath.clean([...keep, ...made]);
      this.followSel = [];
      this.followLane = true;
      const weak = pts.filter((p) => p.score < 0.35).length;
      this.toast({
        kind: "info",
        title: `Following for ${fmtSecs(end - start)}: ${made.length} keyframes (${this.trackingWith})`,
        text: `At ${z}x (the zoom on the Follow lane).${weak ? ` In ${weak} of ${pts.length} frames the box was hard to find (something in front of it); it stayed where it was there.` : ""} Drag the picture to correct the view at the playhead; the keyframes are on the Follow lane under the timeline.`,
        path: null,
      });
    } catch (e) {
      if (ipc.errText(e) !== "Canceled") this.error = `Could not follow the box: ${ipc.errText(e)}`;
    } finally {
      this.following = null;
    }
  }

  // ---------- follow points (engine track.rs run_points) ----------

  /** Clicking points on the picture to follow; "face": one click on a face (OpenCV's face finder). */
  pointsMode = $state(false);
  pointsKind = $state<"points" | "face">("points");
  /** the points clicked, in picture-as-shown pixels (at most 2) */
  trackPts = $state<{ x: number; y: number }[]>([]);

  startPoints(kind: "points" | "face" = "points") {
    this.cropMode = false;
    this.followMode = false;
    this.toTrackStart();
    this.trackPts = [];
    this.pointsKind = kind;
    this.pointsMode = true;
    this.followLane = true;
  }

  addTrackPt(x: number, y: number) {
    if (!this.pointsMode) return;
    const p = { x: Math.min(Math.max(0, x), this.viewW), y: Math.min(Math.max(0, y), this.viewH) };
    if (this.pointsKind === "face") {
      // one click on the face starts it
      this.trackPts = [p];
      void this.trackPoints();
      return;
    }
    // a third click replaces the second
    this.trackPts = this.trackPts.length < 2 ? [...this.trackPts, p] : [this.trackPts[0], p];
  }

  /** Follow the clicked points from the playhead to the end of the range (or of the file).
   *  Follow's view centres on them (their middle); with two, it also turns so the line
   *  between them stays level. */
  async trackPoints() {
    const m = this.media;
    const pts = this.trackPts;
    if (!m || m.audioOnly || !pts.length || this.following !== null) return;
    this.pointsMode = false;
    this.trackPts = [];
    const span = this.trackSpan();
    if (!span) return;
    const [start, end] = span;
    const f = this.fileAt(start);
    this.workPath = f.path;
    const src = pts.map((p) => {
      const c = fromView({ x: p.x, y: p.y, w: 0, h: 0 }, this.srcW, this.srcH, this.turn);
      return [(c.x - f.box.x) / f.k, (c.y - f.box.y) / f.k] as [number, number];
    });
    const face = this.pointsKind === "face";
    this.following = 0;
    this.trackingWith = face ? "the face finder (OpenCV)" : pts.length > 1 ? "the point tracker (2 points: position and turn)" : "the point tracker";
    try {
      const [a, b] = [start - f.off, end - f.off];
      const got = face ? await ipc.trackFace(f.path, a, b, src[0]) : await ipc.trackPoints(f.path, a, b, src);
      if (this.filesMoved(f)) return;
      const fr = got.map((g) => ({ ...g, t: g.t + f.off, p: g.p.map(([x, y, s]) => [f.box.x + x * f.k, f.box.y + y * f.k, s] as [number, number, number]) }));
      if (this.media?.path !== m.path || !fr.length) return;
      const [W, H] = [this.viewW, this.viewH];
      const ts = fr.map((f) => f.t);
      const shown = fr.map((f) => f.p.map(([x, y]) => toView({ x, y, w: 0, h: 0 }, this.srcW, this.srcH, this.turn)));
      let cx = shown.map((ps) => ps.reduce((a, c) => a + c.x, 0) / ps.length / W);
      let cy = shown.map((ps) => ps.reduce((a, c) => a + c.y, 0) / ps.length / H);
      if (face) {
        // the face's middle: half the eyes' distance below them, across the face (as it is turned)
        cx = shown.map((ps, i) => cx[i] - ((ps[1].y - ps[0].y) * 0.5) / W);
        cy = shown.map((ps, i) => cy[i] + ((ps[1].x - ps[0].x) * 0.5) / H);
      }
      // the line between two points, -90..90 degrees, kept continuous; the picture turns the other way
      let rot = shown.map(() => 0);
      if (face || pts.length > 1) {
        let last = 0;
        rot = shown.map((ps, i) => {
          let a = (Math.atan2(ps[1].y - ps[0].y, ps[1].x - ps[0].x) * 180) / Math.PI;
          while (a > 90) a -= 180;
          while (a <= -90) a += 180;
          if (i > 0) {
            while (a - last > 90) a -= 180;
            while (a - last < -90) a += 180;
          }
          last = a;
          return -a;
        });
      }
      // a steady view: the frame-to-frame wobble smoothed out. The face finder looks at every
      // frame afresh and wobbles less than matched patches, so it gets less (it lags less):
      // on a dance clip 0.05 s kept the turn within 1.1 degrees of the face on average, 0.12 s 2.0
      const sigma = face ? 0.05 : 0.12;
      const sx = zoomMath.gauss(ts, cx, sigma);
      const sy = zoomMath.gauss(ts, cy, sigma);
      const sr = zoomMath.gauss(ts, rot, sigma);
      const z = this.zoomPoints.length ? this.followZoom : 2;
      const dense: ZoomPoint[] = ts.map((t, i) => ({ t: Math.round(t * 1000) / 1000, zoom: z, x: sx[i], y: sy[i], rot: sr[i] }));
      const made = zoomMath.simplify(dense, 0.002).map((q) => ({ ...q, zoom: z }));
      const keep = this.zoomPoints.filter((q) => q.t < start - 0.01 || q.t > end + 0.01);
      this.zoomPoints = zoomMath.clean([...keep, ...made]);
      this.followSel = [];
      this.followLane = true;
      const weak = fr.filter((g) => g.p.some((p) => p[2] < 0.5)).length;
      const turned = face || pts.length > 1 ? ` The view turns ${Math.round(Math.min(...sr))} to ${Math.round(Math.max(...sr))} degrees to keep ${face ? "the eyes" : "the line between the points"} level.` : "";
      this.toast({
        kind: "info",
        title: face
          ? `Following the face for ${fmtSecs(end - start)}: ${made.length} keyframes`
          : `Following ${pts.length} point${pts.length > 1 ? "s" : ""} for ${fmtSecs(end - start)}: ${made.length} keyframes`,
        text: `At ${z}x (the zoom on the Follow lane).${turned}${weak ? ` In ${weak} of ${fr.length} frames ${face ? "no face was found" : "a point was hard to find"}; it stayed where it was there.` : ""}`,
        path: null,
      });
    } catch (e) {
      if (ipc.errText(e) !== "Canceled") this.error = `Could not follow the ${face ? "face" : "points"}: ${ipc.errText(e)}`;
    } finally {
      this.following = null;
    }
  }

  /** The clips were rearranged while one was tracked: the times found are no longer its times. */
  private filesMoved(f: { id: number; off: number }): boolean {
    if (!this.multi || (this.clips.some((c) => c.id === f.id) && this.clipStarts[this.clips.findIndex((c) => c.id === f.id)] === f.off)) return false;
    this.toast({ kind: "info", title: "Tracking was dropped", text: "The clips on the timeline changed while it ran. Track again.", path: null });
    return true;
  }

  cancelPoints() {
    this.pointsMode = false;
    this.trackPts = [];
  }

  cancelFollow() {
    this.followMode = false;
    this.followBox = null;
    if (this.following !== null) void ipc.trackCancel().catch(() => {});
  }

  /** Remove the follow keyframes (Follow's zoom goes with them; the sidebar zoom stays). */
  clearFollow() {
    this.zoomPoints = [];
    this.followSel = [];
  }

  /** Adjustments > Auto is measuring frames. */
  autoColorBusy = $state(false);
  /** Settings > Tools > Auto color: how Auto finds the light's colour (wb.rs). Remembered. */
  wbMethod = $state<ipc.WbMethod>((load<string>("wbMethod") as ipc.WbMethod | null) ?? "combined");
  setWbMethod(m: ipc.WbMethod) {
    this.wbMethod = m;
    save("wbMethod", m);
  }
  /** Adjustments > Auto: white balance, levels and exposure measured on frames of the ranges
   *  (autocolor.rs). Sets temperature, tint, brightness, contrast and gamma; saturation, hue
   *  and the curve stay as they are. */
  async autoColor() {
    const m = this.media;
    if (!m || m.audioOnly || this.autoColorBusy) return;
    this.autoColorBusy = true;
    try {
      // several files: measured on the one at the playhead
      const f = this.fileAt(this.current);
      const segs = this.segments
        .map((s) => [Math.max(s.start, f.off) - f.off, Math.min(s.end, f.end) - f.off] as [number, number])
        .filter(([a, b]) => b - a > 0.01);
      const r = await ipc.autoColor(f.path, segs, this.wbMethod);
      if (this.media?.path !== m.path) return;
      const a = r.adjust;
      this.adjust = { ...this.adjust, temperature: a.temperature ?? 0, tint: a.tint ?? 0, brightness: a.brightness, contrast: a.contrast, gamma: a.gamma };
      this.toast({
        kind: "info",
        title: `Auto color, from ${r.frames} frames${this.multi ? ` of ${f.name}` : ""}`,
        text: `${r.notes.join(" ")} Hold the eye (or \\) to compare with the original; the sliders can change it; Reset all removes it.`,
        path: null,
      });
    } catch (e) {
      this.error = `Auto color: ${ipc.errText(e)}`;
    } finally {
      this.autoColorBusy = false;
    }
  }

  /** Set by the timeline: Z zooms it to the selection (Shift: the whole file). */
  zoomTimelineToSel: ((whole: boolean) => void) | null = null;

  /** The selected follow keyframes, by time (indices change as keyframes move past each other). */
  followSel = $state<number[]>([]);
  isFollowSel(t: number): boolean {
    return this.followSel.some((s) => Math.abs(s - t) < 1e-6);
  }
  /** The selection with keyframes that no longer exist left out. */
  get followSelected(): number[] {
    return this.followSel.filter((s) => this.zoomPoints.some((p) => Math.abs(p.t - s) < 1e-6));
  }
  selectAllFollow() {
    this.followSel = this.zoomPoints.map((p) => p.t);
  }
  /** Removes the selected keyframes. */
  removeSelectedFollow() {
    const next = this.zoomPoints.filter((p) => !this.isFollowSel(p.t));
    this.followSel = [];
    if (next.length) this.zoomPoints = next;
    else this.clearFollow();
  }
  /** Moves keyframes (from `from`, a copy taken when the drag began) whose time is in `ts` by
   *  dt seconds, all together, kept inside the file; the selection follows them. */
  moveFollowKeys(from: ZoomPoint[], ts: number[], dt: number) {
    const has = (t: number) => ts.some((s) => Math.abs(s - t) < 1e-6);
    const moving = from.filter((p) => has(p.t));
    if (!moving.length) return;
    const lo = Math.min(...moving.map((p) => p.t));
    const hi = Math.max(...moving.map((p) => p.t));
    const d = Math.min(Math.max(dt, -lo), Math.max(0, (this.duration || hi) - hi));
    const moved = moving.map((p) => ({ ...p, t: Math.round((p.t + d) * 1e6) / 1e6 }));
    // a keyframe left in place where a moved one lands gives way to it
    const kept = from.filter((p) => !has(p.t) && !moved.some((q) => Math.abs(q.t - p.t) < 0.01));
    this.zoomPoints = zoomMath.clean([...kept, ...moved]);
    this.followSel = moved.map((p) => p.t);
  }

  /** Arrow keys in crop mode, as shown on screen: move, or with `grow` change the size from the top-left corner. */
  nudgeCrop(dx: number, dy: number, grow: boolean) {
    const c = this.cropBox;
    if (!c || !this.media) return;
    const [W, H] = [this.viewW, this.viewH];
    if (grow) {
      const w = Math.min(Math.max(1, c.w + dx), W - c.x);
      const h = Math.min(Math.max(1, c.h + dy), H - c.y);
      this.setCropBox({ x: c.x, y: c.y, w, h }, false);
    } else this.setCropBox(move(c, dx, dy, W, H), false);
  }

  // ---------- container and codec ----------

  codecAvailable(c: Codec): boolean {
    // ToolsStatus from a build without the gif field: ffmpeg always has the GIF encoder
    return !this.tools || (this.tools.encoders[c as keyof ToolsStatus["encoders"]] ?? c === "gif");
  }

  /** WebM or MP4, whichever can hold the source's streams as they are (plan.rs `copy_container`). */
  copyContainer(m: MediaInfo | null = this.media): Container | null {
    if (!m) return null;
    const a = this.audioOn ? m.audio.find((t) => t.track === this.audioTrack)?.codec : undefined;
    const fits = (v: string[], au: string[]) => v.includes(m.video.codec) && (!a || au.includes(a));
    if (fits(["vp8", "vp9", "av1"], ["opus", "vorbis"])) return "webm";
    if (fits(["h264", "hevc", "av1", "mpeg4"], ["aac", "mp3", "opus", "ac3", "eac3", "flac", "alac"])) return "mp4";
    return null;
  }

  setStreamCopy(on: boolean) {
    this.streamCopy = on;
    const c = on ? this.copyContainer() : null;
    if (c && c !== this.container) this.setContainer(c);
  }

  setContainer(c: Container) {
    this.container = c;
    // audio-only output needs a track
    if (c === "audio" && (!this.media || this.media.audio.length)) this.audioOn = true;
    const list = CODECS_BY_CONTAINER[c];
    if (!list.includes(this.codec) || !this.codecAvailable(this.codec)) this.setCodec(list.find((k) => this.codecAvailable(k)) ?? list[0]);
  }

  /** Changing the codec moves CRF to that codec's default, since the scales differ. */
  setCodec(c: Codec) {
    if (c === this.codec) return;
    this.codec = c;
    this.crf = CRF_RANGE[c][2];
  }

  // ---------- presets (TOML files, Rust config.rs) ----------

  /** Read config.toml and the preset files again (after editing them by hand). */
  async reloadConfig(quiet = false) {
    try {
      this.config = await ipc.configGet();
      if (this.config.errors.length) this.toast({ kind: "failed", title: "Some config files were not read", text: this.config.errors.join("\n"), path: null });
      else if (!quiet) this.toast({ kind: "info", title: "Config reloaded", text: `${this.config.presets.length} presets`, path: null });
    } catch (e) {
      this.error = `Could not read the config: ${ipc.errText(e)}`;
    }
  }

  applyPreset(name: string, remember = true) {
    const p = this.presets.find((q) => q.name === name);
    if (!p) return;
    this.presetName = p.name;
    this.container = p.container in CODECS_BY_CONTAINER ? p.container : "webm";
    const list = CODECS_BY_CONTAINER[this.container];
    this.codec = list.includes(p.codec) && this.codecAvailable(p.codec) ? p.codec : (list.find((k) => this.codecAvailable(k)) ?? p.codec);
    if (p.rate.mode === "size") {
      this.rateMode = "size";
      this.maxBytes = p.rate.maxBytes;
    } else {
      this.rateMode = "crf";
      const [lo, hi] = CRF_RANGE[this.codec];
      this.crf = Math.min(hi, Math.max(lo, p.rate.crf));
      this.maxBitrateK = p.rate.maxBitrateK;
    }
    this.autoScale = p.autoScale;
    this.resMode = p.autoScale ? "auto" : "source";
    this.maxWidth = p.maxWidth;
    this.maxHeight = p.maxHeight;
    this.fps = p.fps;
    this.effort = p.effort;
    this.twoPass = p.twoPass;
    if (p.audioBitrateK === null) this.audioOn = false;
    else {
      this.audioBitrateK = p.audioBitrateK;
      this.audioOn = !this.media || this.media.audio.length > 0;
    }
    if (remember && this.settings.lastPreset !== p.name) void this.saveSettings({ ...this.settings, lastPreset: p.name });
  }

  /** The current fields as a preset. maxDuration is kept from the selected preset. */
  currentAsPreset(name: string): Preset {
    // a step becomes the preset's limit on that edge; a percentage or an exact
    // edge depends on the source and is not kept
    const step = this.resMode === "step";
    const lim = (v: number | null, edge: "height" | "width") => {
      const n = intOrNull(v);
      return step && this.stepBy === edge ? (n === null ? this.resStep : Math.min(n, this.resStep)) : n;
    };
    return {
      name,
      container: this.container,
      codec: this.codec,
      rate:
        this.rateMode === "size"
          ? { mode: "size", maxBytes: this.maxBytes }
          : { mode: "crf", crf: this.crf, maxBitrateK: numOrNull(this.maxBitrateK) },
      autoScale: this.resMode === "auto",
      maxWidth: lim(this.maxWidth, "width"),
      maxHeight: lim(this.maxHeight, "height"),
      fps: numOrNull(this.fps),
      audioBitrateK: this.audioOn ? this.audioBitrateK : null,
      effort: this.effort,
      twoPass: this.rateMode === "size" ? true : this.twoPass,
      maxDuration: this.preset?.maxDuration ?? null,
    };
  }

  private nameError(n: string, except: string | null = null): string | null {
    if (!n) return "Enter a name.";
    if (n !== except && this.presets.some((p) => p.name === n)) return "A preset has that name.";
    return null;
  }

  private async writePreset(p: Preset, file: string | null): Promise<string | null> {
    try {
      await ipc.presetSave($state.snapshot(p) as Preset, file);
      await this.reloadConfig(true);
      return null;
    } catch (e) {
      return ipc.errText(e);
    }
  }

  /** Save the current fields as a new preset file in presets/saved. Returns an error message, or null. */
  async savePresetAs(name: string): Promise<string | null> {
    const n = name.trim();
    const bad = this.nameError(n);
    if (bad) return bad;
    const err = await this.writePreset(this.currentAsPreset(n), null);
    if (!err) {
      this.presetName = n;
      void this.saveSettings({ ...this.settings, lastPreset: n });
    }
    return err;
  }

  /** Replace the selected preset's file with the current fields. */
  async overwritePreset(name: string): Promise<string | null> {
    const e = this.presetEntries.find((x) => x.preset.name === name);
    if (!e?.file) return "This preset has no file.";
    return this.writePreset({ ...this.currentAsPreset(name), maxDuration: e.preset.maxDuration }, e.file);
  }

  async renamePreset(from: string, to: string): Promise<string | null> {
    const n = to.trim();
    const e = this.presetEntries.find((x) => x.preset.name === from);
    if (!e?.file) return "This preset has no file.";
    const bad = this.nameError(n, from);
    if (bad) return bad;
    const err = await this.writePreset({ ...e.preset, name: n }, e.file);
    if (!err) {
      this.presetName = n;
      void this.saveSettings({ ...this.settings, lastPreset: n });
    }
    return err;
  }

  async deletePreset(name: string): Promise<string | null> {
    const e = this.presetEntries.find((x) => x.preset.name === name);
    if (!e?.file) return "This preset has no file.";
    try {
      await ipc.presetDelete(e.file);
    } catch (err) {
      return ipc.errText(err);
    }
    await this.reloadConfig(true);
    if (this.defaultPreset) this.applyPreset(this.defaultPreset);
    return null;
  }

  /** Write the platform presets again (missing or edited ones get their defaults back). */
  async restorePlatformPresets(): Promise<string | null> {
    try {
      await ipc.configRestorePlatform();
      await this.reloadConfig(true);
      return null;
    } catch (e) {
      return ipc.errText(e);
    }
  }

  /** Export the saved presets (presets/saved) as one JSON file. Returns an error message,
   *  null when done, or undefined when the dialog was canceled. */
  async exportPresets(): Promise<string | null | undefined> {
    try {
      const saved = this.presetEntries.filter((e) => e.group === "saved").map((e) => e.preset);
      return (await ipc.presetsExport($state.snapshot(saved) as Preset[])) === null ? undefined : null;
    } catch (e) {
      return ipc.errText(e);
    }
  }

  /** Import presets from a JSON file into presets/saved. A name in use gets " (imported)". */
  async importPresets(): Promise<string | null | undefined> {
    let got: Preset[];
    try {
      const r = await ipc.presetsImport();
      if (!r) return undefined;
      got = r;
    } catch (e) {
      return ipc.errText(e);
    }
    for (const p of got) {
      const name = this.presets.some((q) => q.name === p.name) ? `${p.name} (imported)` : p.name;
      try {
        await ipc.presetSave({ ...p, name }, null);
      } catch (e) {
        return ipc.errText(e);
      }
    }
    await this.reloadConfig(true);
    this.toast({ kind: "info", title: `Imported ${got.length} preset${got.length === 1 ? "" : "s"}`, text: "", path: null });
    return null;
  }

  /** Save settings to the backend. Returns an error message, or null. */
  async saveSettings(s: Settings): Promise<string | null> {
    try {
      await ipc.settingsSet($state.snapshot(s) as Settings);
      this.settings = s;
      void this.refreshOutputDir();
      return null;
    } catch (e) {
      const msg = ipc.errText(e);
      this.error = `Could not save settings: ${msg}`;
      return msg;
    }
  }

  // ---------- plan, sample, frame ----------

  async runPlan(spec: EncodeSpec | null) {
    const seq = ++this.planSeq;
    if (!spec || this.ffmpegMissing) {
      this.plan = null;
      this.planError = null;
      return;
    }
    try {
      const p = await ipc.plan(spec);
      if (seq !== this.planSeq) return;
      this.plan = p;
      this.planError = null;
    } catch (e) {
      if (seq !== this.planSeq) return;
      this.plan = null;
      this.planError = ipc.errText(e);
    }
  }

  // ---------- quality check (engine quality.rs) ----------

  /** The check of the current settings: VMAF of a 2 s probe, null while it runs or when it failed. */
  quality = $state<{ key: string; vmaf: number | null; busy: boolean; error: string | null } | null>(null);
  private qualityCache = new Map<string, number>();
  private qualitySeq = 0;

  /** Whether the current output can be checked (a video encode, ffmpeg with libvmaf). */
  get qualityCheckable(): boolean {
    return (
      !!this.media &&
      !this.audioOnly &&
      !this.ffmpegMissing &&
      !!this.tools?.filters.libvmaf &&
      !this.streamCopy &&
      !["gif", "webp", "audio"].includes(this.container)
    );
  }

  /** Runs automatically 1.5 s after the settings stop changing (+page.svelte); not while the queue encodes. */
  async runQualityCheck(spec: EncodeSpec | null) {
    const seq = ++this.qualitySeq;
    if (!spec || !this.qualityCheckable || !this.plan) {
      this.quality = null;
      return;
    }
    const snap = $state.snapshot(spec) as EncodeSpec;
    const key = JSON.stringify(snap);
    const cached = this.qualityCache.get(key);
    if (cached !== undefined) {
      this.quality = { key, vmaf: cached, busy: false, error: null };
      return;
    }
    if (this.runningJob) {
      // the check would slow the encode down; it runs when the queue is done
      if (this.quality?.key !== key) this.quality = null;
      return;
    }
    this.quality = { key, vmaf: null, busy: true, error: null };
    try {
      const v = await ipc.qualityCheck(snap);
      this.qualityCache.set(key, v);
      if (seq === this.qualitySeq) this.quality = { key, vmaf: v, busy: false, error: null };
    } catch (e) {
      if (seq !== this.qualitySeq) return;
      const msg = ipc.errText(e);
      this.quality = msg === "Canceled" ? null : { key, vmaf: null, busy: false, error: msg };
    }
  }

  /** Sample length in seconds (3, 6 or 10), remembered for the session. */
  sampleSecs = $state(3);

  /** Where a sample starts: the selected range's In point, wherever the playhead is; without
   *  ranges, the playhead. */
  get sampleFrom(): number {
    const g = this.segments[this.sel];
    return g ? g.start : this.current;
  }

  /** `P`: encode a few seconds (sampleSecs) from `at` with the current settings. */
  async runSample(at = this.sampleFrom) {
    const s = this.spec;
    if (!s || this.ffmpegMissing) return;
    const seq = ++this.sampleSeq;
    this.video?.pause();
    this.sample = { busy: true, at, path: null, sizeBytes: null, kbps: null, error: null };
    try {
      const path = await ipc.previewSample($state.snapshot(s) as EncodeSpec, at, this.sampleSecs);
      if (seq !== this.sampleSeq) return;
      // the sample's size and bitrate come from probing the file
      let sizeBytes: number | null = null;
      let kbps: number | null = null;
      try {
        const info = await ipc.probe(path);
        sizeBytes = info.sizeBytes;
        kbps = info.duration > 0 ? (info.sizeBytes * 8) / info.duration / 1000 : null;
      } catch {
        // the sample still plays without the numbers
      }
      if (seq !== this.sampleSeq) return;
      this.sample = { busy: false, at, path, sizeBytes, kbps, error: null };
    } catch (e) {
      if (seq !== this.sampleSeq) return;
      this.sample = { busy: false, at, path: null, sizeBytes: null, kbps: null, error: ipc.errText(e) };
    }
  }

  closeSample() {
    if (this.sample?.busy) ipc.sampleCancel().catch(() => {});
    this.sampleSeq++;
    this.sample = null;
  }

  /** `S`: save the frame at the playhead as a PNG, with the current crop. */
  /** Save the frame at the playhead: the source with the crop, or with `processed` as the encode sees it. */
  async exportFrame(processed = false) {
    const m = this.media;
    if (!m || this.ffmpegMissing) return;
    // a sound file has only the picture as the encode makes it
    if (m.audioOnly) processed = true;
    this.video?.pause();
    try {
      const s = this.spec;
      const f = this.fileAt(this.current);
      // the crop in the file's own pixels, and only where its picture is
      // (a clip that fills the frame reaches past it: the part in the frame)
      const c = this.crop ?? (f.fill ? { x: 0, y: 0, w: this.srcW, h: this.srcH } : null);
      const [cw, ch] = [f.box.w / f.k, f.box.h / f.k];
      const x = c ? Math.min(Math.max(0, (c.x - f.box.x) / f.k), cw - 2) : 0;
      const y = c ? Math.min(Math.max(0, (c.y - f.box.y) / f.k), ch - 2) : 0;
      const crop = c && { x, y, w: Math.max(2, Math.min((c.x + c.w - f.box.x) / f.k, cw) - x), h: Math.max(2, Math.min((c.y + c.h - f.box.y) / f.k, ch) - y) };
      const path =
        processed && s
          ? await ipc.exportFrameProcessed($state.snapshot(s) as EncodeSpec, this.current)
          : await ipc.exportFrame(f.path, this.current - f.off, crop);
      this.toast({ kind: "done", title: processed ? "Frame saved as encoded (filters and size)" : "Frame saved", text: path, path });
    } catch (e) {
      this.error = `Could not save the frame: ${ipc.errText(e)}`;
    }
  }

  // ---------- queue ----------

  mergeJobs(list: Job[]) {
    for (const j of list) this.upsertJob(j);
  }

  upsertJob(j: Job) {
    const i = this.jobs.findIndex((x) => x.id === j.id);
    const was = i >= 0 ? this.jobs[i].status : null;
    if (i >= 0) this.jobs[i] = j;
    else this.jobs.push(j);
    if (was === "running" && (j.status === "done" || j.status === "failed")) this.toastJob(j);
    // a job that just ended while the editor is shown: count it for the Queue tab's badge
    if (this.view !== "queue" && (was === "running" || was === "pending")) {
      if (j.status === "done") this.unseen = { ...this.unseen, done: this.unseen.done + 1 };
      else if (j.status === "failed") this.unseen = { ...this.unseen, failed: this.unseen.failed + 1 };
    }
  }

  toast(t: Omit<Toast, "id">) {
    this.toasts = [{ ...t, id: ++this.toastSeq }, ...this.toasts].slice(0, 6);
  }

  dismissToast(id: number) {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  private toastJob(j: Job) {
    const name = (j.output ?? j.spec.input).split(/[\\/]/).pop() ?? "";
    if (j.status === "failed") {
      this.toast({ kind: "failed", title: "Encode failed", text: `${name}\n${(j.error ?? "").split("\n").slice(-2).join("\n")}`, path: null });
      return;
    }
    const r = j.result;
    const mib = r ? `${(r.sizeBytes / 1048576).toFixed(2)} MiB` : "";
    const extra = r && r.attempts > 1 ? ` · ${r.attempts} attempts` : "";
    const warn = r?.warnings?.length ? `\n${r.warnings.join("\n")}` : "";
    this.toast({
      kind: r?.overLimit || r?.warnings?.length ? "over" : "done",
      title: r?.overLimit ? "Encoded, but over the size limit" : r?.warnings?.length ? "Encoded, but the output differs from the plan" : "Encode finished",
      text: `${name}\n${mib}${extra}${warn}`,
      path: j.output,
    });
  }

  /**
   * The spec for one batch file: the global settings (as for any file other
   * than the open one: no crop, subtitles, title or name; deinterlace and tone
   * map follow the source) plus the item's own trim, crop, frame rate cap and
   * audio switch.
   */
  specForItem(m: MediaInfo, o: ItemOverrides): EncodeSpec {
    const s = this.specFor(m, o.segments, false);
    if (o.crop) {
      s.crop = { ...o.crop };
      const box = this.boxFor(m, o.crop);
      s.maxWidth = intOrNull(box.w);
      s.maxHeight = intOrNull(box.h);
    }
    if (o.fps !== undefined) s.fps = numOrNull(o.fps);
    if (o.audioOff) s.audio = null;
    return s;
  }

  setView(v: View) {
    this.view = v;
    if (v !== "editor") this.fullView = false;
    if (v === "queue") this.unseen = { done: 0, failed: 0 };
  }

  /** Remove every finished, failed or canceled job from the list. */
  async clearFinished() {
    for (const j of this.jobs.filter((x) => x.status !== "running" && x.status !== "pending")) await this.removeJob(j.id);
  }

  /** Encode / Add to queue. With "Separate files" and several ranges, one job per range. */
  private lastEnqueue: { key: string; t: number } | null = null;

  async enqueue(start: boolean) {
    start ||= this.queueAutoStart;
    const s = this.spec;
    if (!s || !this.canEncode) return;
    const snap = $state.snapshot(s) as EncodeSpec;
    // a double click or a repeated Ctrl+E / Ctrl+Enter within a second adds the same job once
    const key = JSON.stringify([snap, this.separate, start]);
    const now = Date.now();
    if (this.lastEnqueue && this.lastEnqueue.key === key && now - this.lastEnqueue.t < 1000) return;
    this.lastEnqueue = { key, t: now };
    try {
      const got =
        this.separate && snap.segments.length > 1
          ? await ipc.queueAddMany(snap.segments.map((g) => ({ ...snap, segments: [g] })), start)
          : [await ipc.queueAdd(snap, start)];
      // a job-update for these jobs may have arrived first and is newer
      for (const j of got) if (!this.jobs.some((x) => x.id === j.id)) this.jobs.push(j);
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  /** The queue takes the next pending job when the running one ends. */
  queueStarted = $state(false);

  async pauseQueue() {
    try {
      await ipc.queuePause();
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  /** Put a finished, failed or canceled job back in the queue (at the end). */
  async retryJob(id: number) {
    try {
      const j = await ipc.queueRetry(id);
      this.jobs = [...this.jobs.filter((x) => x.id !== id), j];
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  /** Scene cut times of the open file (seconds), from "Find cuts"; null = not looked for. */
  cuts = $state<number[] | null>(null);
  findingCuts = $state(false);
  /** how far "Find cuts" has read the video, 0..1 */
  cutsFraction = $state(0);
  /** fewer cuts (only clear ones), normal, or more (also between similar shots); remembered */
  cutSensitivity = $state<ipc.CutSensitivity>(load<ipc.CutSensitivity>("cutSensitivity") ?? "normal");

  /** Progress of the file being searched, as the share of all of them. */
  private cutsDone = [0, 1];
  cutsProgress(f: number) {
    const [done, n] = this.cutsDone;
    this.cutsFraction = (done + Math.min(1, Math.max(0, f))) / n;
  }

  async findCuts(quiet = false) {
    const m = this.media;
    if (!m || m.audioOnly || this.findingCuts || this.ffmpegMissing) return;
    this.findingCuts = true;
    this.cutsFraction = 0;
    try {
      const seq = this.openSeq;
      const files = this.files;
      const found = new Map<number, number[]>();
      for (const [i, f] of files.entries()) {
        this.cutsDone = [i, files.length];
        this.workPath = f.path;
        found.set(f.id, await ipc.sceneCuts(f.path, this.cutSensitivity));
        if (seq !== this.openSeq) return;
      }
      // where the files are now: they may have been rearranged meanwhile
      const now = this.files;
      const at = startsOf(lens(now));
      const c = now.flatMap((f, i) => (found.get(f.id) ?? []).map((t) => t + at[i]));
      this.cuts = c;
      if (!quiet) this.toast({ kind: "info", title: `${c.length} scene cut${c.length === 1 ? "" : "s"} found`, text: "Range edges snap to them; [ and ] jump between them.", path: null });
    } catch (e) {
      if (this.media?.path === m.path && ipc.errText(e) !== "Canceled") this.error = `Could not find scene cuts: ${ipc.errText(e)}`;
    } finally {
      if (this.media?.path === m.path) this.findingCuts = false;
    }
  }

  /** The video was read once, so the cuts for another sensitivity come at once. */
  setCutSensitivity(s: ipc.CutSensitivity) {
    this.cutSensitivity = s;
    save("cutSensitivity", s);
    if (this.cuts !== null) void this.findCuts(true);
  }
  /** Seek to the previous (-1) or next (+1) scene cut. */
  jumpCut(dir: number) {
    const c = this.cuts;
    if (!c?.length) return;
    const t = this.current;
    const next = dir > 0 ? c.find((x) => x > t + 0.02) : [...c].reverse().find((x) => x < t - 0.02);
    if (next !== undefined) this.seek(next);
  }

  detectingCrop = $state(false);
  /** Set the crop to the source's black bars (ffmpeg cropdetect at three points). */
  async detectBars() {
    const m = this.media;
    if (!m || m.audioOnly || this.detectingCrop || this.ffmpegMissing) return;
    this.detectingCrop = true;
    try {
      const f = this.fileAt(this.current);
      const own = await ipc.detectCrop(f.path);
      if (this.media?.path !== m.path) return;
      // on the timeline's frame, and inside it
      const [x, y] = own ? [Math.max(0, f.box.x + own.x * f.k), Math.max(0, f.box.y + own.y * f.k)] : [0, 0];
      const c =
        own &&
        round(
          { x, y, w: Math.min(this.srcW, f.box.x + (own.x + own.w) * f.k) - x, h: Math.min(this.srcH, f.box.y + (own.y + own.h) * f.k) - y },
          this.srcW,
          this.srcH,
        );
      if (c) {
        this.setCrop(c);
        this.toast({ kind: "info", title: "Black bars cropped", text: `${c.w}x${c.h} at ${c.x},${c.y}. Ctrl+Z undoes it.`, path: null });
      } else this.toast({ kind: "info", title: "No black bars found", text: "Checked 2 seconds at a quarter, half and three quarters of the file.", path: null });
    } catch (e) {
      this.error = `Could not check for black bars: ${ipc.errText(e)}`;
    } finally {
      this.detectingCrop = false;
    }
  }

  /** Open a job's source in the editor with the job's ranges, crop and flips. */
  async editJob(j: Job) {
    const s = j.spec;
    const files = s.clips ?? [];
    if (files.length > 1) {
      // the timeline as it was: every file, in the job's order
      const infos: MediaInfo[] = [];
      try {
        for (const c of files) infos.push(await ipc.probe(c.path));
      } catch (e) {
        this.error = `Could not open the job's clips: ${ipc.errText(e)}`;
        return;
      }
      await this.openFiles(infos);
      if (!this.multi) return;
      this.filled = this.clips.filter((_, i) => files[i]?.fill).map((c) => c.id);
    } else if (!(await this.open(s.input, false))) return;
    // a joined job: only the ranges of its first file belong on this timeline
    this.segments = s.segments.filter((_, i) => !s.segmentSources?.[i] || s.segmentSources[i] === s.input).map((g) => ({ ...g }));
    this.order = null;
    this.sel = this.segments.length ? 0 : -1;
    this.crop = s.crop ? { ...s.crop } : null;
    this.rotate = s.rotate;
    this.rotatePoints = (s.rotatePoints ?? []).map((p) => ({ ...p }));
    if (this.rotatePoints.length) this.rotateLane = true;
    this.mirror = s.mirror;
    this.vflip = !!s.vflip;
    this.loop = this.segments.length > 0;
    this.setView("editor");
  }

  /** Move a job up (-1) or down (+1) in the list. */
  /** Moves a waiting job past its neighbour among the jobs still to run (finished ones are listed apart). */
  async moveJob(id: number, delta: number) {
    const live = this.jobs.filter((x) => x.status === "pending" || x.status === "running");
    const nb = live[live.findIndex((x) => x.id === id) + delta];
    if (!nb) return;
    try {
      this.jobs = await ipc.queueMove(id, this.jobs.findIndex((x) => x.id === nb.id));
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  async startQueue() {
    try {
      await ipc.queueStart();
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  async cancelJob(id: number) {
    try {
      await ipc.queueCancel(id);
      // a pending job is removed by the backend; a running one sends job-update
      const j = this.jobs.find((x) => x.id === id);
      if (j && j.status === "pending") this.jobs = this.jobs.filter((x) => x.id !== id);
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }

  async removeJob(id: number) {
    try {
      await ipc.queueRemove(id);
      this.jobs = this.jobs.filter((x) => x.id !== id);
    } catch (e) {
      this.error = ipc.errText(e);
    }
  }
}

export const app = new AppState();
app.applyUiScale();
