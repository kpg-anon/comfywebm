<script lang="ts">
  import { onMount } from "svelte";
  import { getVersion } from "@tauri-apps/api/app";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { installAppFeel } from "$lib/appfeel";
  import { installTooltips } from "$lib/tooltip";
  import KeysDialog from "$lib/components/KeysDialog.svelte";
  import Toasts from "$lib/components/Toasts.svelte";
  import ContextMenu from "$lib/components/ContextMenu.svelte";
  import UpdateNotice from "$lib/components/UpdateNotice.svelte";
  import BatchView from "$lib/components/BatchView.svelte";
  import { batch } from "$lib/batch.svelte";
  import SplitsView from "$lib/components/SplitsView.svelte";
  import { splits } from "$lib/splits.svelte";
  import Logo from "$lib/components/Logo.svelte";
  import { app, TRACK_STD } from "$lib/state.svelte";
  import * as ipc from "$lib/ipc";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { pickVideos } from "$lib/dialogs";
  import { installKeys } from "$lib/keys";
  import { fmtBytes } from "$lib/time";
  import Icon from "$lib/components/Icon.svelte";
  import Player from "$lib/components/Player.svelte";
  import Timeline from "$lib/components/Timeline.svelte";
  import Sidebar from "$lib/components/Sidebar.svelte";
  import { load as loadPref, save as savePref } from "$lib/persist";
  import { getCurrentWindow } from "@tauri-apps/api/window";

  // Window title: "comfywebm — file.mp4", with the running job's percentage in
  // front, so the taskbar and Alt+Tab show both.
  const winTitle = $derived.by(() => {
    const r = app.runningJob;
    const pct = r ? `${Math.round((r.progress?.fraction ?? 0) * 100)}% · ` : "";
    return `${pct}comfywebm${app.media ? ` — ${app.media.fileName}` : ""}`;
  });
  $effect(() => {
    const t = winTitle;
    getCurrentWindow().setTitle(t).catch(() => {});
  });
  // the picture's full-screen view: the window goes full screen with it (only on a change,
  // so a start does not touch the window)
  let wasFull = false;
  $effect(() => {
    const on = app.fullView;
    if (on === wasFull) return;
    wasFull = on;
    getCurrentWindow().setFullscreen(on).catch(() => {});
  });

  // Sidebar width: dragged on the splitter, double-click resets; remembered.
  // Only with Settings > Look > "Resizable sidebar"; otherwise the default width.
  const SIDE_DEFAULT = 330;
  let sideW = $state(Math.min(620, Math.max(280, loadPref<number>("sideWidth") ?? SIDE_DEFAULT)));
  let mainEl: HTMLDivElement;
  function splitDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const b = mainEl.getBoundingClientRect();
      // leave the preview at least 420 px
      sideW = Math.round(Math.min(620, Math.max(280, Math.min(b.right - ev.clientX, b.width - 420))));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      savePref("sideWidth", sideW);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }
  import Queue from "$lib/components/Queue.svelte";
  import HistoryPanel from "$lib/components/HistoryPanel.svelte";

  // Timeline height: dragged on the edge above it (Settings > Look > Timeline, "Resizable");
  // the track grows, the picture above gets smaller (it keeps at least 160 px).
  function tlSplitDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = app.trackHeight;
    const room = (preview?.getBoundingClientRect().height ?? 400) - 160;
    const move = (ev: PointerEvent) => app.setTrackHeight(h0 + Math.min(room, y0 - ev.clientY), false);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      app.setTrackHeight(app.trackHeight);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }
  import SettingsDialog from "$lib/components/SettingsDialog.svelte";
  import DropZone from "$lib/components/DropZone.svelte";
  import UrlDialog from "$lib/components/UrlDialog.svelte";
  import SampleDialog from "$lib/components/SampleDialog.svelte";

  async function openFile() {
    try {
      const files = await pickVideos();
      if (files.length) await app.openPaths(files);
    } catch (e) {
      app.error = ipc.errText(e);
    }
  }

  function openUrl(url = "") {
    if (app.urlOpen) return;
    app.urlInitial = url;
    app.urlOpen = true;
  }

  async function reveal(path: string) {
    try {
      await revealItemInDir(path);
    } catch (e) {
      app.error = ipc.errText(e);
    }
  }

  let version = $state("");
  const queueTitle = $derived(
    app.activeJobs
      ? `${app.activeJobs} job${app.activeJobs === 1 ? "" : "s"} running or waiting`
      : app.unseen.done || app.unseen.failed
        ? `${app.unseen.done} done, ${app.unseen.failed} failed since you last looked`
        : "Queue",
  );
  // the drop target: the player or the empty-state drop zone, or the queue list when the queue is shown
  let preview = $state<HTMLDivElement>();
  let queueView = $state<HTMLDivElement>();
  let batchView = $state<HTMLDivElement>();
  let splitsView = $state<HTMLDivElement>();

  /** Is a drag position over the timeline? Files dropped there are added to it. */
  function overTimeline(p: { x: number; y: number }): boolean {
    const el = app.view === "editor" && app.media && !app.audioOnly ? document.querySelector('[data-drop="clips"]') : null;
    const r = el?.getBoundingClientRect();
    const [x, y] = [p.x / devicePixelRatio, p.y / devicePixelRatio];
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }
  /** Is a drag position (physical pixels, from Tauri) over the drop target of the shown view? */
  function overPreview(p: { x: number; y: number }): boolean {
    const el = app.view === "queue" ? queueView : app.view === "batch" ? batchView : app.view === "splits" ? splitsView : preview;
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const x = p.x / devicePixelRatio;
    const y = p.y / devicePixelRatio;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  onMount(() => {
    const unlisten: (() => void)[] = [installKeys({ openFile, openUrl }), installAppFeel(), installTooltips()];
    getVersion()
      .then((v) => (version = v))
      .catch(() => {});
    // dev builds: the state object for testing over the DevTools protocol
    if (import.meta.env.DEV) Object.assign(window, { __cwm: app, __cwmBatch: batch, __cwmSplits: splits });
    let disposed = false;
    const keep = (p: Promise<() => void>) =>
      p.then((u) => (disposed ? u() : unlisten.push(u))).catch((e) => (app.error = ipc.errText(e)));

    keep(ipc.onJobUpdate((j) => app.upsertJob(j)));
    keep(ipc.onQueueState((s) => (app.queueStarted = s.started)));
    ipc.queueState().then((s) => (app.queueStarted = s.started)).catch(() => {});
    keep(
      ipc.onProxyProgress((p) => {
        if (app.proxyFraction !== null) app.proxyFraction = Math.min(1, Math.max(0, p.fraction));
      }),
    );
    keep(
      ipc.onTrackProgress((p) => {
        if (app.following !== null && p.path === app.workPath) app.following = Math.min(1, Math.max(0, p.fraction));
      }),
    );
    keep(
      ipc.onTrackDevice((d) => {
        if (app.following !== null) app.trackingWith = app.trackerLabel(d.method, d.device);
      }),
    );
    keep(
      ipc.onCutsProgress((p) => {
        if (app.findingCuts && p.path === app.workPath) app.cutsProgress(p.fraction);
      }),
    );
    // Drag-and-drop through Tauri: the browser's own drop event has no file paths.
    keep(
      getCurrentWebview().onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "enter" || p.type === "over") {
          app.dragging = overPreview(p.position);
          app.draggingClips = overTimeline(p.position);
        } else if (p.type === "leave") app.dragging = app.draggingClips = false;
        else if (p.type === "drop") {
          app.dragging = app.draggingClips = false;
          if (p.paths.length && overTimeline(p.position)) void app.addClips(p.paths);
          else if (p.paths.length && overPreview(p.position)) {
            // the batch view collects files (and folders); on the queue several files become
            // a job each; elsewhere they open in the editor, one or a timeline of several
            if (app.view === "batch") void batch.addPaths(p.paths);
            else if (app.view === "splits") void splits.addPaths(p.paths);
            else {
              if (p.paths.length === 1) app.setView("editor");
              void app.openPaths(p.paths);
            }
          }
        }
      }),
    );
    void app.init();
    return () => {
      disposed = true;
      for (const u of unlisten) u();
    };
  });

  // ask the engine for the plan about 150 ms after the spec stops changing
  $effect(() => {
    const spec = app.spec;
    void JSON.stringify(spec); // read every field so any change re-runs this
    void app.ffmpegMissing;
    const t = setTimeout(() => void app.runPlan(spec), 150);
    return () => clearTimeout(t);
  });

  // the quality check, 1.5 s after the spec stops changing (and again when the queue is done)
  $effect(() => {
    const spec = app.spec;
    void JSON.stringify(spec);
    void app.plan;
    void app.runningJob;
    const t = setTimeout(() => void app.runQualityCheck(spec), 1500);
    return () => clearTimeout(t);
  });

  // an undo step once the edit (ranges, order, crop, rotation, flips, adjustments) has stopped
  // changing for a moment, so a drag is one step
  $effect(() => {
    void app.editKey();
    if (!app.media) return;
    const t = setTimeout(() => app.noteEdit(), 350);
    return () => clearTimeout(t);
  });

  // the open file's own settings (speed, filters, caption, canvas...) are kept with its edit
  // shortly after they change; not on opening a file, which sets them itself
  let fileKeyPath: string | null = null;
  let fileKeyLast = "";
  $effect(() => {
    const key = JSON.stringify(app.fileOptions());
    const path = app.media?.path ?? null;
    if (!path || path !== fileKeyPath) {
      fileKeyPath = path;
      fileKeyLast = key;
      return;
    }
    if (key === fileKeyLast) return;
    const t = setTimeout(() => {
      fileKeyLast = key;
      app.saveFileMemory();
    }, 400);
    return () => clearTimeout(t);
  });

  // remember the option values (localStorage) shortly after they change
  $effect(() => {
    void JSON.stringify(app.optionsSnapshot());
    // before init() has restored the stored values there is nothing to save
    if (!app.ready) return;
    const t = setTimeout(() => app.saveOptions(), 300);
    return () => clearTimeout(t);
  });
</script>

<div class="app">
  <header>
    <span class="brand">
      <Logo size={26} />
      <span class="logo">comfywebm</span>
      {#if version}<span class="ver mono">v{version}</span>{/if}
    </span>
    <div class="views" role="tablist" aria-label="View">
      <button class="view" class:on={app.view === "editor"} role="tab" aria-selected={app.view === "editor"} onclick={() => app.setView("editor")}>
        <Icon name="film" size={13} />Editor
      </button>
      <button
        class="view"
        class:on={app.view === "batch"}
        role="tab"
        aria-selected={app.view === "batch"}
        title="Encode many files with the same settings, with a check of each file first"
        onclick={() => app.setView("batch")}
      >
        <Icon name="stack" size={13} />Batch
        {#if batch.items.length}<span class="badge plain">{batch.items.length}</span>{/if}
      </button>
      <button
        class="view"
        class:on={app.view === "splits"}
        role="tab"
        aria-selected={app.view === "splits"}
        title="Combine clips into one: one after another, side by side, stacked or in a grid"
        onclick={() => app.setView("splits")}
      >
        <Icon name="cut" size={13} />Splits
        {#if splits.clips.length}<span class="badge plain">{splits.clips.length}</span>{/if}
      </button>
      <button
        class="view"
        class:on={app.view === "queue"}
        role="tab"
        aria-selected={app.view === "queue"}
        title={queueTitle}
        onclick={() => app.setView("queue")}
      >
        <Icon name="queue" size={13} />Queue
        {#if app.activeJobs}
          <span class="badge busy" class:run={!!app.runningJob}>
            {#if app.runningJob}<i class="pulse"></i>{/if}{app.activeJobs}{#if app.runningJob?.progress}<span class="pct">· {Math.round(app.runningJob.progress.fraction * 100)}%</span>{/if}
          </span>
        {:else if app.unseen.failed}
          <span class="badge failed">{app.unseen.failed + app.unseen.done}</span>
        {:else if app.unseen.done}
          <span class="badge done">{app.unseen.done}</span>
        {/if}
      </button>
    </div>
    <button class="btn" onclick={openFile}><Icon name="open" size={14} />Open</button>
    <button class="btn" onclick={() => openUrl()}><Icon name="link" size={14} />URL</button>
    {#if app.media}
      <span class="file">
        <span class="fname">{app.media.fileName}</span>
        <button class="btn small icon closefile" title="Close the file and go back to the start page with the recent files (Ctrl+W). Its edit is kept for when you open it again." aria-label="Close the file" onclick={() => app.closeFile()}><Icon name="x" size={12} /></button>
        <span class="mono muted">
          {#if app.media.audioOnly}sound · {app.media.audio[0]?.codec ?? ""}{:else}{app.media.video.width}x{app.media.video.height} · {Math.round(app.media.video.fps * 100) / 100} fps · {app.multi ? `${app.clips.length} clips` : app.media.video.codec}{/if}
          · {fmtBytes(app.media.sizeBytes)}{app.media.video.interlaced ? " · interlaced" : ""}
        </span>
      </span>
    {:else}
      <span class="file"></span>
    {/if}
    {#if app.busy && app.media}<span class="muted">{app.busy}</span>{/if}
    <button class="btn icon" aria-label="Keys (? or F1)" onclick={() => (app.keysOpen = true)}><Icon name="keyboard" size={16} /></button>
    <button
      class="btn icon"
      class:on={app.historyOpen}
      disabled={!app.media || app.view !== "editor"}
      aria-label="Edit history (H): undo, redo, and every edit to go back to"
      onclick={() => (app.historyOpen = !app.historyOpen)}><Icon name="history" size={16} /></button>
    <button class="btn icon" aria-label="Settings" onclick={() => (app.settingsOpen = true)}><Icon name="gear" size={15} /></button>
  </header>

  {#if app.ffmpegMissing && app.media}
    <div class="banner err">
      <Icon name="warn" size={14} />
      <span>ffmpeg or ffprobe was not found. Encoding is not possible until the path is set.</span>
      <button class="btn small" onclick={() => (app.settingsOpen = true)}>Settings</button>
    </div>
  {/if}
  {#if app.batchEdit && app.view === "editor"}
    {@const be = app.batchEdit}
    <div class="banner edit">
      <Icon name="stack" size={14} />
      <span class="msg">Editing batch file <b>{be.name}</b>: set its ranges and crop, then save them to the batch.</span>
      <button class="btn small primary" onclick={() => batch.saveFromEditor()}>Save to batch</button>
      <button class="btn small" onclick={() => batch.cancelEdit()}>Cancel</button>
    </div>
  {/if}
  {#if app.error}
    <div class="banner err">
      <Icon name="warn" size={14} />
      <span class="msg">{app.error}</span>
      <button class="btn small icon" aria-label="Dismiss" onclick={() => (app.error = null)}><Icon name="x" size={12} /></button>
    </div>
  {/if}

  <div class="main" bind:this={mainEl} style:--side-w="{app.sideResize ? sideW : SIDE_DEFAULT}px">
    <div class="left" class:hidden={app.view !== "editor"}>
      <div class="preview" class:full={app.fullView} bind:this={preview}>
        {#if app.media}
          <Player />
        {:else}
          <DropZone onopen={openFile} onurl={openUrl} />
        {/if}
        {#if app.dragging}
          <div class="dropping"><div>Drop to open</div></div>
        {/if}
      </div>
      {#if app.media}
        {#if app.timelineResize}
          <div
            class="tlsplit"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Timeline height (double-click resets)"
            onpointerdown={tlSplitDown}
            ondblclick={() => app.setTrackHeight(TRACK_STD)}
          ></div>
        {/if}
        <Timeline />
      {/if}
    </div>
    {#if app.view === "batch"}
      <div class="left" bind:this={batchView}>
        <BatchView />
        {#if app.dragging}
          <div class="dropping"><div>Drop to add to the batch</div></div>
        {/if}
      </div>
    {/if}
    {#if app.view === "splits"}
      <div class="left" bind:this={splitsView}>
        <SplitsView />
        {#if app.dragging}
          <div class="dropping"><div>Drop to add clips</div></div>
        {/if}
      </div>
    {/if}
    {#if app.view === "queue"}
      <div class="left" bind:this={queueView}>
        <Queue />
        {#if app.dragging}
          <div class="dropping"><div>Drop to open</div></div>
        {/if}
      </div>
    {/if}
    {#if app.sideResize}
      <div
        class="splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="Sidebar width (double-click resets)"
        onpointerdown={splitDown}
        ondblclick={() => {
          sideW = SIDE_DEFAULT;
          savePref("sideWidth", sideW);
        }}
      ></div>
    {/if}
    <Sidebar />
  </div>

  {#if app.urlOpen}
    <UrlDialog />
  {/if}
  {#if app.historyOpen && app.media && app.view === "editor"}
    <HistoryPanel />
  {/if}
  {#if app.sample}
    <SampleDialog />
  {/if}
  {#if app.settingsOpen}
    <SettingsDialog />
  {/if}
  {#if app.keysOpen}
    <KeysDialog />
  {/if}
  <Toasts />
  <UpdateNotice />
  <ContextMenu />
</div>

<style>
  .app {
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    padding: 0 10px;
    border-bottom: 1px solid var(--border-muted);
    background: var(--header-bg);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-right: 4px;
  }
  .logo {
    font-family: var(--font-head);
    font-weight: 700;
    letter-spacing: 0.02em;
    color: var(--text-primary);
  }
  .ver {
    font-size: 10.5px;
    color: var(--text-muted);
    padding: 0 5px;
    border: 1px solid var(--border-muted);
    border-radius: var(--radius-sm);
  }
  .preview {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* the picture alone over the whole window (the window is full screen meanwhile); under dialogs */
  .preview.full {
    position: fixed;
    inset: 0;
    z-index: 45;
    background: var(--bg-stage);
  }
  .file {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 10px;
    overflow: hidden;
    white-space: nowrap;
  }
  .fname {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex-shrink: 1;
  }
  .closefile {
    align-self: center;
    flex-shrink: 0;
    min-width: 22px;
    height: 22px;
    padding: 0;
    justify-content: center;
  }
  .file .mono {
    font-size: 11px;
    flex-shrink: 0;
  }
  .banner {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 10px;
    border-bottom: 1px solid color-mix(in srgb, var(--red) 35%, transparent);
    background: color-mix(in srgb, var(--red) 10%, var(--bg-panel));
    font-size: 12px;
  }
  .banner .msg {
    flex: 1;
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  .main {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .splitter {
    flex: none;
    width: 5px;
    margin-right: -5px;
    position: relative;
    z-index: 3;
    cursor: col-resize;
  }
  /* the edge above the timeline (resizable timeline) */
  .tlsplit {
    flex: none;
    height: 5px;
    margin-bottom: -5px;
    position: relative;
    z-index: 3;
    cursor: row-resize;
  }
  .tlsplit:hover {
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .splitter:hover {
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .left {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  /* the editor stays mounted while the queue is shown, so playback state and the video element survive */
  .left.hidden {
    display: none;
  }
  .views {
    display: flex;
    gap: 2px;
    padding: 2px;
    border: var(--bw) solid var(--border);
    border-radius: var(--radius-seg);
    background: var(--bg-chip);
  }
  .view {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: calc(var(--ctl-h) - 6px);
    padding: 0 10px;
    border: 0;
    border-radius: calc(var(--radius-seg) - 2px);
    background: transparent;
    color: var(--text-muted);
    font-size: 12px;
    font-weight: var(--btn-weight);
    text-transform: var(--btn-case);
    cursor: pointer;
  }
  .view:hover {
    color: var(--text-primary);
  }
  .view.on {
    background: var(--accent-bg);
    color: var(--accent-strong);
    box-shadow: inset 0 0 0 1px var(--accent-line);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 17px;
    height: 17px;
    padding: 0 5px;
    border-radius: 9px;
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
    text-transform: none;
  }
  .badge.plain {
    background: var(--bg-hover);
    color: var(--text-secondary);
  }
  .banner.edit {
    border-bottom-color: color-mix(in srgb, var(--accent) 35%, transparent);
    background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel));
  }
  /* jobs waiting while the queue is paused: grey; a job encoding: orange; done: green; failed: red */
  .badge.busy {
    background: var(--bg-hover);
    color: var(--text-secondary);
  }
  .badge.busy.run {
    background: var(--orange);
    color: var(--text-inverse);
  }
  .badge.done {
    background: var(--green);
    color: var(--text-inverse);
  }
  .badge.failed {
    background: var(--red);
    color: var(--text-inverse);
  }
  .pct {
    font-weight: 600;
    opacity: 0.85;
  }
  .pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    animation: pulse 1.1s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.25;
    }
  }
  .dropping {
    position: absolute;
    inset: 0;
    z-index: 40;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--bg-app) 70%, transparent);
    pointer-events: none;
  }
  .dropping > div {
    padding: 24px 40px;
    border: 2px dashed var(--accent);
    border-radius: var(--radius-dialog);
    color: var(--accent-strong);
    font-size: 16px;
    font-weight: 600;
    background: var(--bg-panel);
  }
</style>
