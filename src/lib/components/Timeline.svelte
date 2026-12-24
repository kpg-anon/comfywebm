<script lang="ts">
  import { untrack } from "svelte";
  import { app } from "$lib/state.svelte";
  import { fmtTime } from "$lib/time";
  import Icon from "./Icon.svelte";
  import TimeField from "./TimeField.svelte";
  import CropBar from "./CropBar.svelte";
  import EditStrip from "./EditStrip.svelte";
  import SpeedLane from "./SpeedLane.svelte";
  import FollowLane from "./FollowLane.svelte";
  import RotateLane from "./RotateLane.svelte";
  import ClipLane from "./ClipLane.svelte";
  import { pickVideos } from "$lib/dialogs";

  import { convertFileSrc } from "@tauri-apps/api/core";
  import * as ipc from "$lib/ipc";

  let track = $state<HTMLDivElement>() as HTMLDivElement;

  /** the files on the timeline and where each starts; with one file, that file */
  const parts = $derived(
    app.multi
      ? app.clips.map((c, i) => ({ id: c.id, path: c.path, info: c.info, start: app.clipStarts[i] }))
      : app.media
        ? [{ id: 0, path: app.media.path, info: app.media, start: 0 }]
        : [],
  );
  async function addClips() {
    try {
      await app.addClips(await pickVideos("Add clips to the timeline"));
    } catch (e) {
      app.error = ipc.errText(e);
    }
  }

  // Filmstrips and waveforms behind the track, by file. Made in the background, one file
  // after another, after a file opens (cached on disk).
  let films = $state.raw<Record<string, { url: string; n: number }>>({});
  // Slots across the whole (zoomed) strip at the picture's aspect ratio, as
  // high as the track; each shows the sprite tile nearest its middle.
  const strips = $derived.by(() => {
    if (!trackW || !dur) return [];
    return parts.flatMap(({ id, path, info: m, start }) => {
      const f = films[path];
      if (!f || !m.video.height) return [];
      const slotW = (app.trackH * m.video.width) / m.video.height;
      const count = Math.max(1, Math.min(400, Math.round((trackW * zoom * (m.duration / dur)) / Math.max(12, slotW))));
      return [
        {
          id,
          ...f,
          left: (start / dur) * 100,
          width: (m.duration / dur) * 100,
          slots: Array.from({ length: count }, (_, i) => i),
          pick: (k: number) => Math.min(f.n - 1, Math.floor(((k + 0.5) / count) * f.n)),
        },
      ];
    });
  });
  // the files by path, so rearranging them does not load anything again
  const filmKey = $derived(app.audioOnly || !app.showFilm || app.ffmpegMissing ? "[]" : JSON.stringify([...new Set(parts.map((p) => p.path))].sort()));
  $effect(() => {
    const paths: string[] = JSON.parse(filmKey);
    const exact = app.exactThumbs;
    const had = untrack(() => films);
    // (kept in a plain object here: reading `films` would run this effect again on each change)
    let now = Object.fromEntries(paths.filter((p) => had[p]).map((p) => [p, had[p]]));
    films = now;
    let live = true;
    // a newer request ends the one before it (lib.rs), so they are made one after another:
    // the key frame strips first (about a second each), then the ones from every frame
    void (async () => {
      for (const all of exact ? [false, true] : [false])
        for (const path of paths) {
          if (!live) return;
          if (!all && now[path]) continue;
          try {
            const [p, n] = await ipc.timelineThumbs(path, all);
            if (live) films = now = { ...now, [path]: { url: convertFileSrc(p), n } };
          } catch {
            // no strip for this file
          }
        }
    })();
    return () => (live = false);
  });
  let waves = $state.raw<Record<string, string>>({});
  /** a file's sound track in the output: the chosen one, or its first when it has fewer (plan.rs) */
  const trackOf = (audio: { track: number }[]) => (audio.some((a) => a.track === app.audioTrack) ? app.audioTrack : 0);
  const waveId = (path: string, t: number) => `${t}|${path}`;
  const waveKey = $derived(
    !app.showWave || app.ffmpegMissing
      ? "[]"
      : JSON.stringify(parts.filter((p) => p.info.audio.length).map((p) => [p.path, trackOf(p.info.audio)]).sort()),
  );
  $effect(() => {
    const list: [string, number][] = JSON.parse(waveKey);
    const had = untrack(() => waves);
    let now = Object.fromEntries(list.map(([p, t]) => waveId(p, t)).filter((k) => had[k]).map((k) => [k, had[k]]));
    waves = now;
    let live = true;
    void (async () => {
      for (const [path, t] of list) {
        if (!live) return;
        if (now[waveId(path, t)]) continue;
        try {
          const p = await ipc.timelineWave(path, t);
          if (live) waves = now = { ...now, [waveId(path, t)]: convertFileSrc(p) };
        } catch {
          // no waveform for this file
        }
      }
    })();
    return () => (live = false);
  });
  const sounds = $derived(
    parts.flatMap(({ id, path, info: m, start }) => {
      const url = m.audio.length ? waves[waveId(path, trackOf(m.audio))] : undefined;
      return url && dur ? [{ id, url, left: (start / dur) * 100, width: (m.duration / dur) * 100 }] : [];
    }),
  );
  /** joins between files, in timeline time */
  const joins = $derived(app.multi ? app.clipStarts.slice(1) : []);
  /** another range touches this edge: its handle is drawn inside the range, so both can be grabbed */
  const touches = (i: number, t: number) => app.segments.some((s, k) => k !== i && (Math.abs(s.start - t) < 1e-3 || Math.abs(s.end - t) < 1e-3));
  let drag = $state<
    | { kind: "seek" }
    | { kind: "start" | "end"; i: number; snaps: number[] }
    // Ctrl + drag on a range's body moves the range, keeping its length (past a few pixels)
    | { kind: "move"; i: number; x0: number; t0: number; start0: number; moved: boolean; snaps: number[] }
    | null
  >(null);
  /** Snap distance in pixels for range edges; Alt while dragging turns snapping off. */
  const SNAP_PX = 7;
  let trackW = $state(0);
  /** Time under the pointer while it is over the track. */
  let hoverT = $state<number | null>(null);
  /** the file under the pointer, once its thumbnails are there */
  const hover = $derived.by(() => {
    const t = hoverT;
    if (t === null) return null;
    const part = parts.findLast((p) => t >= p.start) ?? parts[0];
    const film = part && films[part.path];
    return film ? { part, film } : null;
  });
  /** Ctrl is held: a range shows the move cursor (Ctrl + drag moves it) */
  let ctrlHeld = $state(false);
  $effect(() => {
    const set = (e: KeyboardEvent) => (ctrlHeld = e.ctrlKey || e.metaKey);
    const off = () => (ctrlHeld = false);
    window.addEventListener("keydown", set);
    window.addEventListener("keyup", set);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", set);
      window.removeEventListener("keyup", set);
      window.removeEventListener("blur", off);
    };
  });

  const dur = $derived(app.duration || 0);
  const many = $derived(app.segments.length > 1);

  // Zoom: the track shows [viewStart, viewStart + viewLen]. 1 = the whole file.
  // The deepest zoom shows about 20 frames (at least 0.4 s).
  let zoom = $state(1);
  let viewStart = $state(0);
  const viewLen = $derived(dur > 0 ? dur / zoom : 0);
  const maxZoom = $derived(dur > 0 ? Math.max(1, dur / Math.max(0.4, 20 / app.fpsSrc)) : 1);
  const zoomed = $derived(zoom > 1.001);

  const clampStart = (s: number, len = viewLen) => Math.min(Math.max(0, s), Math.max(0, dur - len));
  /** Position of time t on the track in percent (outside 0..100 when off view). */
  const pct = (t: number) => (viewLen > 0 ? ((Math.min(Math.max(t, 0), dur) - viewStart) / viewLen) * 100 : 0);

  function timeAt(e: { clientX: number }) {
    const b = track.getBoundingClientRect();
    const f = b.width > 0 ? (e.clientX - b.left) / b.width : 0;
    return Math.min(Math.max(viewStart + Math.min(Math.max(f, 0), 1) * viewLen, 0), dur);
  }

  /** Zoom to z, keeping time `at` under the same spot (fraction `frac` of the width). */
  function setZoom(z: number, at = app.current, frac = viewLen > 0 ? (at - viewStart) / viewLen : 0.5) {
    const nz = Math.min(maxZoom, Math.max(1, z));
    const len = dur / nz;
    zoom = nz;
    viewStart = clampStart(at - Math.min(Math.max(frac, 0), 1) * len, len);
  }

  /** Zoom so lo..hi fills the track, with a little room on each side. */
  function zoomSpan(lo: number, hi: number) {
    if (!(hi > lo)) return;
    const pad = (hi - lo) * 0.08;
    setZoom(dur / (hi - lo + 2 * pad), lo - pad, 0);
  }
  /** Z: the selected Follow keyframes (two or more), else the selected range. Shift+Z: the whole file. */
  function zoomToSelection(whole = false) {
    if (!app.media) return;
    if (whole) return setZoom(1);
    const ks = app.followSelected;
    if (ks.length > 1) return zoomSpan(Math.min(...ks), Math.max(...ks));
    const g = app.selSeg;
    if (g) zoomSpan(g.start, g.end);
  }
  $effect(() => {
    app.zoomTimelineToSel = zoomToSelection;
    return () => (app.zoomTimelineToSel = null);
  });

  // Drag across the ruler: the timeline zooms to that span; a click there seeks.
  let rsel = $state<{ a: number; b: number; x0: number } | null>(null);
  function rulerDown(e: PointerEvent) {
    if (e.button !== 0 || !app.media) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const t = timeAt(e);
    rsel = { a: t, b: t, x0: e.clientX };
  }
  function rulerUp(e: PointerEvent) {
    if (!rsel) return;
    const { a, b, x0 } = rsel;
    rsel = null;
    if (Math.abs(e.clientX - x0) < 4) app.seek(a);
    else zoomSpan(Math.min(a, b), Math.max(a, b));
  }

  // a new file starts unzoomed (also adding the first clip; rearranging clips keeps the zoom)
  const zoomFor = $derived(app.multi ? "" : app.media?.path);
  $effect(() => {
    void zoomFor;
    zoom = 1;
    viewStart = 0;
  });

  // keep the playhead in view: page forward or back when it leaves
  $effect(() => {
    const t = app.current;
    if (!zoomed || drag) return;
    const s = untrack(() => viewStart);
    if (t < s || t > s + viewLen) viewStart = clampStart(t - viewLen * 0.1);
  });

  // Ctrl+wheel zooms at the pointer; the wheel alone pans while zoomed.
  // Added by hand because the listener must be able to call preventDefault.
  $effect(() => {
    const el = track;
    const onWheel = (e: WheelEvent) => {
      if (!app.media) return;
      const d = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (e.ctrlKey) {
        e.preventDefault();
        const b = el.getBoundingClientRect();
        const frac = b.width > 0 ? (e.clientX - b.left) / b.width : 0.5;
        setZoom(zoom * Math.pow(1.0015, -d), timeAt(e), frac);
      } else if (zoomed) {
        e.preventDefault();
        const dx = Math.abs(e.deltaX) > Math.abs(d) ? e.deltaX : d;
        viewStart = clampStart(viewStart + (dx / 600) * viewLen);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  /** The wheel over the Follow lane zooms at the pointer (`frac` across the lane); Shift+wheel pans. */
  function laneWheel(e: WheelEvent, frac: number) {
    const d = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (e.shiftKey) {
      // Windows turns Shift+wheel into a sideways scroll
      const dx = Math.abs(e.deltaX) > Math.abs(d) ? e.deltaX : d;
      if (zoomed) viewStart = clampStart(viewStart + (dx / 600) * viewLen);
      return;
    }
    setZoom(zoom * Math.pow(1.0015, -d), viewStart + frac * viewLen, frac);
  }

  // ruler: about one label per 90 px
  const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const ticks = $derived.by(() => {
    if (!viewLen || !trackW) return [];
    const want = viewLen / Math.max(1, trackW / 90);
    const step = STEPS.find((s) => s >= want) ?? 7200;
    const out: { t: number; label: string }[] = [];
    for (let t = Math.ceil(viewStart / step) * step; t <= viewStart + viewLen + 1e-9; t += step) out.push({ t, label: label(t, step) });
    return out;
  });

  // five small ticks per labelled step
  const minorTicks = $derived.by(() => {
    if (!viewLen || !trackW || ticks.length < 2) return [];
    const step = (ticks[1].t - ticks[0].t) / 5;
    const out: number[] = [];
    for (let t = Math.ceil(viewStart / step) * step; t <= viewStart + viewLen + 1e-9; t += step) {
      if (!ticks.some((k) => Math.abs(k.t - t) < step / 2)) out.push(t);
    }
    return out;
  });

  function label(t: number, step: number) {
    const s = fmtTime(t);
    // fmtTime gives m:ss.mmm; keep tenths only when the step needs them
    return step < 1 ? s.replace(/(\.\d)\d\d$/, "$1") : s.replace(/\.\d+$/, "");
  }

  // overview bar (shown while zoomed): click or drag to move the view
  let ovDrag = false;
  function ovMove(e: PointerEvent) {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = ((e.clientX - b.left) / Math.max(1, b.width)) * dur;
    viewStart = clampStart(t - viewLen / 2);
  }

  function down(e: PointerEvent, kind: "seek" | "start" | "end" | "body", i = -1) {
    if (!app.media || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // working on the ranges: Delete is for them again, not the Follow keyframes
    app.followSel = [];
    track.setPointerCapture(e.pointerId);
    if (kind === "body" && !(e.ctrlKey || e.metaKey)) {
      // a range stays put: a click or drag on it selects it and scrubs, as on the rest of the track
      app.sel = i;
      drag = { kind: "seek" };
      app.seek(timeAt(e));
    } else if (kind === "body") {
      app.sel = i;
      const t = timeAt(e);
      app.seek(t);
      const snaps = [0, dur, ...joins, ...(app.cuts ?? [])];
      app.segments.forEach((g, k) => k !== i && snaps.push(g.start, g.end));
      drag = { kind: "move", i, x0: e.clientX, t0: t, start0: app.segments[i].start, moved: false, snaps };
    } else if (kind === "seek") {
      drag = { kind: "seek" };
      app.seek(timeAt(e));
    } else {
      app.sel = i;
      // targets: the playhead where the drag began, the other ranges' edges, the file's ends
      const snaps = [0, dur, app.current, ...joins, ...(app.cuts ?? [])];
      app.segments.forEach((g, k) => k !== i && snaps.push(g.start, g.end));
      drag = { kind, i, snaps };
    }
  }

  function moveEv(e: PointerEvent) {
    if (app.media) hoverT = timeAt(e);
    if (!drag) return;
    let t = timeAt(e);
    if (drag.kind === "seek") app.seek(t);
    else if (drag.kind === "move") {
      if (!drag.moved) {
        if (Math.abs(e.clientX - drag.x0) < 3) return;
        drag.moved = true;
      }
      const s0 = app.segments[drag.i];
      if (!s0) return;
      const len = s0.end - s0.start;
      let start = drag.start0 + (t - drag.t0);
      // either end snaps to the other ranges' edges, scene cuts and the file's ends (Alt: no snapping)
      if (!e.altKey && trackW > 0) {
        let best = (SNAP_PX / trackW) * viewLen;
        for (const p of drag.snaps) {
          for (const [edge, off] of [[start, 0], [start + len, len]] as const) {
            if (Math.abs(p - edge) < best) {
              best = Math.abs(p - edge);
              start = p - off;
            }
          }
        }
      }
      app.moveRange(drag.i, start);
      // the picture shows the range's first frame
      const s = app.segments[drag.i];
      if (s) app.seek(s.start);
    } else {
      if (!e.altKey && trackW > 0) {
        const reach = (SNAP_PX / trackW) * viewLen;
        let best = reach;
        for (const s of drag.snaps) {
          if (Math.abs(s - t) < best) {
            best = Math.abs(s - t);
            t = s;
          }
        }
      }
      app.setEdge(drag.i, drag.kind, t);
      const s = app.segments[drag.i];
      if (s && drag.kind === "start") app.seek(s.start);
      else if (s) app.seekEnd(s.end);
    }
  }

  function up(e: PointerEvent) {
    if (!drag) return;
    track.releasePointerCapture(e.pointerId);
    drag = null;
  }
</script>

<div class="timeline" data-drop="clips">
  {#if app.draggingClips}
    <div class="dropclips">Drop to add to the timeline</div>
  {/if}
  <section class="panel tlp">
  {#if hover && hoverT !== null && !drag && dur > 0}
    {@const ph = 96}
    {@const v = hover.part.info.video}
    {@const pw = Math.round((ph * v.width) / Math.max(1, v.height))}
    {@const k = Math.min(hover.film.n - 1, Math.max(0, Math.floor(((hoverT - hover.part.start) / hover.part.info.duration) * hover.film.n)))}
    {@const x = (track?.offsetLeft ?? 0) + (pct(hoverT) / 100) * trackW}
    <div
      class="peek"
      style:left="{Math.min(Math.max(x - pw / 2, 4), (track?.offsetLeft ?? 0) + trackW - pw)}px"
      style:width="{pw}px"
      style:height="{ph}px"
      style:background-image="url('{hover.film.url}')"
      style:background-size="{hover.film.n * pw}px {ph}px"
      style:background-position="{-k * pw}px 0"
    ></div>
  {/if}
  <!-- the timeline zoom, on the ruler's right end -->
  <div class="rzoom">
    <div class="group zoom">
      <button class="btn icon" disabled={!app.media || !zoomed} aria-label="Zoom out (Ctrl+wheel)" onclick={() => setZoom(zoom / 2)}><Icon name="zoomOut" size={13} /></button>
      <button class="btn icon" disabled={!app.selSeg && app.followSelected.length < 2} aria-label={app.followSelected.length > 1 ? "Zoom to the selected keyframes (Z)" : "Zoom to the selected range (Z). Or drag across the ruler."} onclick={() => zoomToSelection()}><Icon name="fitSel" size={13} /></button>
      <button class="btn zl mono" disabled={!app.media || !zoomed} aria-label="Show the whole file (Shift+Z)" onclick={() => setZoom(1)}>{zoomed ? `${zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}x` : "Fit"}</button>
      <button class="btn icon" disabled={!app.media || zoom >= maxZoom} aria-label="Zoom in (Ctrl+wheel)" onclick={() => setZoom(zoom * 2)}><Icon name="zoomIn" size={13} /></button>
    </div>
  </div>
  <div
    class="ruler"
    class:live={!!app.media}
    aria-hidden="true"
    onpointerdown={rulerDown}
    onpointermove={(e) => {
      if (rsel) rsel.b = timeAt(e);
    }}
    onpointerup={rulerUp}
    onpointercancel={() => (rsel = null)}
  >
    {#if rsel}
      <span class="rsel" style:left="{pct(Math.min(rsel.a, rsel.b))}%" style:width="{Math.abs(pct(rsel.b) - pct(rsel.a))}%"></span>
    {/if}
    {#each minorTicks as t (t)}
      <span class="tick minor" style:left="{pct(t)}%"></span>
    {/each}
    {#each ticks as k (k.t)}
      <span class="tick" style:left="{pct(k.t)}%">{#if pct(k.t) < 97}<span class="tl mono" class:first={pct(k.t) < 3}>{k.label}</span>{/if}</span>
    {/each}
    {#if hoverT !== null}
      <span class="hover mono" style:left="{Math.min(94, Math.max(4, pct(hoverT)))}%">{fmtTime(hoverT)}</span>
    {/if}
  </div>
  <div
    class="track"
    style:height="{app.trackH}px"
    class:disabled={!app.media}
    class:zoomed
    class:ctrl={ctrlHeld}
    bind:this={track}
    bind:clientWidth={trackW}
    role="presentation"
    onpointerdown={(e) => down(e, "seek")}
    onpointermove={moveEv}
    onpointerup={up}
    onpointercancel={up}
    onpointerleave={() => (hoverT = null)}
  >
    {#if strips.length || sounds.length}
      <div class="clip">
        <div class="pics" style:left="{-(viewStart / (viewLen || 1)) * 100}%" style:width="{zoom * 100}%">
          {#each strips as f (f.id)}
            <div class="part" style:left="{f.left}%" style:width="{f.width}%">
              {#each f.slots as k (k)}
                <span
                  class="film"
                  style:left="{(k / f.slots.length) * 100}%"
                  style:width="{100 / f.slots.length}%"
                  style:background-image="url('{f.url}')"
                  style:background-size="{f.n * 100}% 100%"
                  style:background-position-x="{f.n > 1 ? (f.pick(k) / (f.n - 1)) * 100 : 0}%"
                ></span>
              {/each}
            </div>
          {/each}
          {#each sounds as w (w.id)}
            <div class="part" style:left="{w.left}%" style:width="{w.width}%"><div class="wave" style:mask-image="url('{w.url}')" style:-webkit-mask-image="url('{w.url}')"></div></div>
          {/each}
        </div>
      </div>
    {/if}
    {#each joins as j (j)}
      {#if pct(j) > 0 && pct(j) < 100}<span class="join" style:left="{pct(j)}%"></span>{/if}
    {/each}
    {#if app.cuts}
      {#each app.cuts as c (c)}
        {#if pct(c) >= 0 && pct(c) <= 100}<span class="cut" style:left="{pct(c)}%"></span>{/if}
      {/each}
    {/if}
    {#each app.segments as s, i (i)}
      <div
        class="sel"
        class:active={i === app.sel}
        style:left="{pct(s.start)}%"
        style:width="{pct(s.end) - pct(s.start)}%"
        role="presentation"
        onpointerdown={(e) => down(e, "body", i)}
      >
        {#if many}<span class="num">{i + 1}</span>{/if}
      </div>
      <div class="handle in" class:touch={touches(i, s.start)} class:active={i === app.sel} style:left="{pct(s.start)}%" role="presentation" onpointerdown={(e) => down(e, "start", i)}></div>
      <div class="handle out" class:touch={touches(i, s.end)} class:active={i === app.sel} style:left="{pct(s.end)}%" role="presentation" onpointerdown={(e) => down(e, "end", i)}></div>
    {/each}
    <div class="head" style:left="{pct(app.current)}%"></div>
  </div>

  {#if app.multi}
    <ClipLane {viewStart} {viewLen} />
  {/if}
  {#if app.media && !app.audioOnly && app.rampLane}
    <SpeedLane {viewStart} {viewLen} />
  {/if}
  {#if app.media && !app.audioOnly && app.rotateLane}
    <RotateLane {viewStart} {viewLen} />
  {/if}
  {#if app.media && !app.audioOnly && app.followLane}
    <FollowLane
      {viewStart}
      {viewLen}
      ontrack={() => {
        app.startFollowBox();
      }}
      onwheel={laneWheel}
    />
  {/if}

  {#if zoomed}
    <div
      class="overview"
      role="scrollbar"
      aria-controls="timeline"
      aria-valuenow={Math.round(viewStart)}
      tabindex="-1"
      onpointerdown={(e) => {
        ovDrag = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        ovMove(e);
      }}
      onpointermove={(e) => ovDrag && ovMove(e)}
      onpointerup={() => (ovDrag = false)}
    >
      {#each app.segments as s, i (i)}
        <span class="ovseg" style:left="{(s.start / dur) * 100}%" style:width="{((s.end - s.start) / dur) * 100}%"></span>
      {/each}
      <span class="ovwin" style:left="{(viewStart / dur) * 100}%" style:width="{(viewLen / dur) * 100}%"></span>
      <span class="ovhead" style:left="{(app.current / dur) * 100}%"></span>
    </div>
  {/if}

  {#if many}
    <EditStrip />
  {/if}
  </section>

  <!-- the controls: playback, the range, the video tools -->
  <section class="panel ctl">
    <div class="sec play">
      <header class="ph"><Icon name="playLine" size={14} /><span>Playback</span></header>
      <div class="bigtime mono" class:pending={app.seekPending && app.paused} title={app.seekPending && app.paused ? "The playhead; the picture is still loading this frame" : "The playhead"}>{app.media ? fmtTime(app.current) : "0:00.000"}</div>
      <div class="transport">
        <button class="btn icon" disabled={!app.media} onclick={() => app.seek(app.selSeg ? app.selSeg.start : 0)} aria-label="To the start of the range (Shift+I), or of the file"><Icon name="prevFrame" /></button>
        <button class="btn icon" disabled={!app.media || app.audioOnly} onclick={() => app.stepFrame(-1)} aria-label="One frame back (,)"><Icon name="stepBack" /></button>
        <button class="btn icon playbtn" disabled={!app.media} onclick={() => app.togglePlay()} aria-label="Play or pause (Space)"><Icon name={app.paused ? "play" : "pause"} /></button>
        <button class="btn icon" disabled={!app.media || app.audioOnly} onclick={() => app.stepFrame(1)} aria-label="One frame forward (.)"><Icon name="stepFwd" /></button>
        <button class="btn icon" disabled={!app.media} onclick={() => app.seekEnd(app.selSeg ? app.selSeg.end : app.duration)} aria-label="To the end of the range (Shift+O), or of the file"><Icon name="nextFrame" /></button>
      </div>
    </div>
    <div class="sec rng">
      <header class="ph"><Icon name="range" size={14} /><span>Range</span></header>
      <div class="fieldrow">
        <div class="times">
          <TimeField label="Time" value={app.media ? app.current : null} onset={(t) => app.seek(t)} />
          <TimeField label={many ? `In (range ${app.sel + 1})` : "In"} value={app.selSeg?.start ?? null} placeholder="start" onset={(t) => app.setSelStart(t)} />
          <TimeField label="Out" value={app.selSeg?.end ?? null} placeholder="end" onset={(t) => app.setSelEnd(t)} />
          <TimeField label="Length" value={app.media ? (app.selSeg ? app.selSeg.end - app.selSeg.start : app.duration) : null} onset={(t) => app.setSelLength(t)} />
        </div>
        {#if many}
          <div class="total">
            <span class="lbl">Total</span>
            <span class="mono">{fmtTime(app.clipLen)}</span>
          </div>
        {/if}
      </div>
        <div class="btnrow">
          <button class="btn" disabled={!app.media} onclick={() => app.markIn()}><Icon name="markIn" size={14} />In <kbd>I</kbd></button>
          <button class="btn" disabled={!app.media} onclick={() => app.markOut()}><Icon name="markOut" size={14} />Out <kbd>O</kbd></button>
          <button class="btn" disabled={!app.media} title="Add another range at the playhead (5 s, or up to the next range). Each range is a part of the file to keep; they are joined in the Output order." onclick={() => app.addRange()}><Icon name="plus" size={14} />Add range <kbd>N</kbd></button>
          <button class="btn" disabled={!app.media || app.audioOnly || !!app.busy || app.ffmpegMissing} title="Add videos to the timeline after the ones there, to join them into one file. Drag the clips under the timeline to rearrange them. Videos dropped on the timeline are added too." onclick={addClips}><Icon name="film" size={14} />Add clips</button>
          <button class="btn" disabled={app.sel < 0} onclick={() => app.removeRange()} aria-label="Remove the selected range">
            <Icon name="x" size={14} />Remove{#if many}&nbsp;<kbd>Del</kbd>{/if}
          </button>
          {#if many}
            <label class="sep"><input type="checkbox" bind:checked={app.separate} /> Separate files</label>
          {/if}
        </div>
    </div>
    <div class="sec tl-tools">
      <header class="ph"><Icon name="stack" size={14} /><span>Video tools</span></header>
        <div class="tools">
          <button
            class="btn"
            class:on={app.rampLane}
            disabled={!app.media || app.audioOnly}
            aria-pressed={app.rampLane}
            title="Speed ramp: change the speed over the clip with points on a lane under the timeline (0.25x to 4x). With points it replaces the Speed setting."
            onclick={() => (app.rampLane = !app.rampLane)}
          >
            <Icon name="speed" size={14} />Speed{#if app.speedRamp.length}<span class="cnt">{app.speedRamp.length}</span>{/if}
          </button>
          <button
            class="btn"
            class:on={app.followLane}
            disabled={!app.media || app.audioOnly}
            aria-pressed={app.followLane}
            title="Follow: keyframes on a lane under the timeline that move the zoomed view over the clip. Add them by hand and drag the picture to aim each one, or track a person to add them."
            onclick={() => (app.followLane = !app.followLane)}
          >
            <Icon name="follow" size={14} />Follow{#if app.zoomPoints.length}<span class="cnt">{app.zoomPoints.length}</span>{/if}
          </button>
          <button class="btn" class:on={app.cropMode} disabled={!app.media || app.audioOnly} aria-pressed={app.cropMode} onclick={() => (app.cropMode = !app.cropMode)}>
            <Icon name="crop" size={14} />Crop <kbd>C</kbd>
          </button>
          <button
            class="btn"
            class:on={app.rotateLane}
            disabled={!app.media || app.audioOnly}
            aria-pressed={app.rotateLane}
            title="Rotate: keyframes on a lane under the timeline that turn the picture partway through the clip, at once or smoothly (a phone video that goes sideways). Before the first keyframe the Rotate setting applies."
            onclick={() => (app.rotateLane = !app.rotateLane)}
          >
            <Icon name="rotate" size={14} />Rotate{#if app.rotatePoints.length}<span class="cnt">{app.rotatePoints.length}</span>{/if}
          </button>
          <button class="btn" disabled={!app.media || app.audioOnly || app.ffmpegMissing || app.findingCuts} title="Find where the picture cuts to a new shot (also jump cuts, and fades through black; flashes and lights are not cuts). Range edges then snap to the cuts, and [ and ] jump between them. Reads the whole video once." onclick={() => app.findCuts()}><Icon name="cut" size={14} />{app.findingCuts ? `Finding ${Math.round(app.cutsFraction * 100)}%` : app.cuts ? `${app.cuts.length} cuts` : "Find cuts"}</button>
          <button class="btn" disabled={!app.media || app.ffmpegMissing} onclick={() => app.runSample()}><Icon name="film" size={14} />Sample <kbd>P</kbd></button>
        </div>
    </div>
  </section>

  {#if app.cropMode}
    <!-- the crop as shown: turned and flipped like the picture -->
    <CropBar
      aspect={app.aspect}
      crop={app.viewCrop}
      W={app.viewW}
      H={app.viewH}
      onaspect={(a) => app.setAspect(a)}
      oncrop={(c) => app.setViewCrop(c)}
      ondone={() => (app.cropMode = false)}
      oncancel={() => app.cancelCrop()}
    />
  {/if}
</div>

<style>
  .cnt {
    margin-left: 2px;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--accent-bg);
    color: var(--accent-strong);
    font-size: 10px;
  }
  /* two panels: the timeline (header with its zoom, ruler, track, lanes) and the controls
     (playback, range, video tools), after the owner's mockup */
  .timeline {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 5px var(--pad-panel) 6px;
    border-top: 1px solid var(--border-muted);
    background: var(--bg-app);
  }
  .panel {
    position: relative;
    border: 1px solid var(--border-muted);
    border-radius: var(--radius, 8px);
    background: var(--bg-panel);
  }
  .tlp {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 2px 10px 6px;
  }
  /* the timeline zoom sits on the ruler's right end, over the labels there */
  .rzoom {
    position: absolute;
    top: 2px;
    right: 8px;
    z-index: 3;
    padding-left: 6px;
    background: var(--bg-panel);
  }
  .rzoom :global(.btn) {
    height: 20px;
    min-height: 0;
  }
  .rzoom :global(.btn.icon) {
    width: 24px;
  }
  .ph {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
  .ctl {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    padding: 5px 0 6px;
  }
  .sec {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 0 12px;
  }
  .sec + .sec {
    border-left: 1px solid var(--border-muted);
  }
  .sec .ph {
    justify-content: center;
    padding-bottom: 3px;
    border-bottom: 1px solid var(--border-muted);
  }
  .play {
    flex: 0 0 auto;
  }
  /* its buttons go onto a second line before the video tools are pushed under it */
  .rng {
    flex: 1 1 0;
    min-width: 550px;
  }
  .tl-tools {
    flex: 0 1 auto;
  }
  .bigtime {
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-input);
    color: var(--text-primary);
    font-size: 18px;
    line-height: 28px;
    text-align: center;
    letter-spacing: 0.02em;
  }
  .bigtime.pending {
    opacity: 0.55;
    transition: opacity 0s linear 150ms;
  }
  .transport {
    display: flex;
    gap: 5px;
    justify-content: center;
  }
  .transport :global(.btn.icon) {
    width: 30px;
    height: 26px;
  }
  .transport .playbtn {
    width: 40px !important;
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  .fieldrow {
    display: flex;
    justify-content: center;
    align-items: flex-end;
    gap: 10px;
  }
  .btnrow {
    display: flex;
    justify-content: center;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  /* two rows of three equal buttons: Speed, Follow, Crop / Rotate, Find cuts, Sample */
  .tools {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 6px;
    align-items: center;
  }
  .tools > :global(*) {
    grid-column: span 2;
  }
  .tools > :global(.btn) {
    justify-content: center;
  }
  .track {
    position: relative;
    height: 26px;
    border-radius: 3px;
    background: var(--bg-input);
    cursor: pointer;
    touch-action: none;
  }
  .track.zoomed {
    overflow: hidden;
  }
  .ruler {
    position: relative;
    height: 22px;
    margin-bottom: -2px;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
  }
  /* drag across it to zoom the timeline to that span */
  .ruler.live {
    pointer-events: auto;
    cursor: zoom-in;
  }
  .rsel {
    position: absolute;
    top: 2px;
    bottom: 0;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    border-left: 1px solid var(--accent);
    border-right: 1px solid var(--accent);
    pointer-events: none;
  }
  .tick {
    position: absolute;
    bottom: 0;
    width: 1px;
    height: 7px;
    background: var(--text-muted);
    opacity: 0.7;
  }
  /* the label at the very left is not centred on its tick (it would be cut off) */
  .tl.first {
    transform: none;
  }
  .tick.minor {
    height: 4px;
    opacity: 0.4;
  }
  .tl {
    position: absolute;
    bottom: 9px;
    left: 0;
    transform: translateX(-50%);
    font-size: 10px;
    line-height: 1;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .hover {
    position: absolute;
    top: 0;
    z-index: 1;
    transform: translateX(-50%);
    padding: 0 4px;
    border-radius: 3px;
    background: var(--bg-chip);
    box-shadow: 0 0 0 1px var(--border);
    color: var(--text-primary);
    font-size: 10px;
    line-height: 13px;
    white-space: nowrap;
  }
  .overview {
    position: relative;
    height: 8px;
    margin-top: -3px;
    border-radius: 3px;
    background: var(--bg-input);
    cursor: pointer;
    touch-action: none;
  }
  .ovseg {
    position: absolute;
    top: 2px;
    height: 4px;
    background: color-mix(in srgb, var(--range) 60%, transparent);
  }
  .ovwin {
    position: absolute;
    top: 0;
    height: 8px;
    border: 1px solid var(--accent);
    border-radius: 3px;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .ovhead {
    position: absolute;
    top: 0;
    width: 2px;
    height: 8px;
    margin-left: -1px;
    background: var(--playhead);
  }
  .zoom {
    gap: 2px;
  }
  .zl {
    min-width: 46px;
    padding: 0 6px;
    font-size: 11px;
  }
  .track.disabled {
    cursor: default;
    opacity: 0.5;
  }
  .timeline {
    position: relative;
  }
  .peek {
    position: absolute;
    bottom: calc(100% + 6px);
    z-index: 5;
    border-radius: var(--radius-sm, 4px);
    box-shadow: 0 0 0 1px var(--border), 0 4px 14px rgba(0, 0, 0, 0.5);
    background-repeat: no-repeat;
    pointer-events: none;
  }
  .cut {
    position: absolute;
    top: 2px;
    bottom: 2px;
    width: 2px;
    margin-left: -1px;
    background: var(--orange, #e8a33d);
    opacity: 0.85;
    pointer-events: none;
  }
  .clip {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: 3px;
    pointer-events: none;
  }
  .pics {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
  }
  .film {
    position: absolute;
    top: 0;
    bottom: 0;
    background-repeat: no-repeat;
    opacity: 0.45;
  }
  .wave {
    position: absolute;
    inset: 0;
    background: var(--accent);
    opacity: 0.55;
    mask-size: 100% 100%;
    -webkit-mask-size: 100% 100%;
  }
  .part {
    position: absolute;
    top: 0;
    bottom: 0;
  }
  /* where one file ends and the next begins */
  .join {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--bg-panel);
    pointer-events: none;
  }
  .dropclips {
    position: absolute;
    inset: 4px;
    z-index: 6;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 2px dashed var(--accent);
    border-radius: var(--radius, 8px);
    background: color-mix(in srgb, var(--bg-app) 80%, transparent);
    color: var(--text-primary);
    font-size: 15px;
    pointer-events: none;
  }
  .sel {
    position: absolute;
    top: 0;
    bottom: 0;
    cursor: pointer;
    border-radius: 4px;
    background: color-mix(in srgb, var(--range) 12%, transparent);
    border: 2px solid color-mix(in srgb, var(--range) 50%, transparent);
    overflow: hidden;
  }
  /* Ctrl + drag moves a range */
  .track.ctrl .sel {
    cursor: grab;
  }
  .sel.active {
    background: color-mix(in srgb, var(--range) 22%, transparent);
    border-color: var(--range);
  }
  .num {
    position: absolute;
    left: 6px;
    top: -1px;
    font-size: 10px;
    font-weight: 700;
    color: var(--text-primary);
    pointer-events: none;
  }
  /* the range's ends: a wider grip on its border */
  .handle {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 10px;
    margin-left: -5px;
    cursor: ew-resize;
  }
  .handle::after {
    content: "";
    position: absolute;
    left: 3px;
    top: 0;
    bottom: 0;
    width: 4px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--range) 55%, transparent);
  }
  /* two ranges end to end: each handle inside its own range */
  .handle.in.touch {
    margin-left: 0;
  }
  .handle.out.touch {
    margin-left: -10px;
  }
  .handle.in.touch::after {
    left: 0;
  }
  .handle.out.touch::after {
    left: 6px;
  }
  .handle.active::after {
    background: var(--range);
  }
  .handle.in {
    border-radius: 3px 0 0 3px;
  }
  .handle.out {
    border-radius: 0 3px 3px 0;
  }
  .head {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: var(--playhead);
    pointer-events: none;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
  }
  /* a marker on top of the playhead */
  .head::before {
    content: "";
    position: absolute;
    top: -1px;
    left: -5px;
    border-left: 6px solid transparent;
    border-right: 6px solid transparent;
    border-top: 8px solid var(--playhead);
  }
  .group {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
  }
  .times {
    display: grid;
    grid-template-columns: repeat(4, 104px);
    gap: 8px;
  }
  .total {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 4px;
    font-size: 12px;
  }
  .lbl {
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .sep {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 4px;
    font-size: 12px;
    cursor: pointer;
  }
  .btn kbd {
    font-size: 10px;
    padding: 0 3px;
    color: var(--text-muted);
  }
</style>
