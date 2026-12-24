<script lang="ts">
  // The files of a timeline of several, under the track and in line with it: drag a block to
  // rearrange the files (their ranges and keyframes go with them), click it to jump to its
  // start, x to take it off the timeline.
  import { app } from "$lib/state.svelte";
  import { fmtTime } from "$lib/time";
  import Icon from "./Icon.svelte";

  let { viewStart, viewLen }: { viewStart: number; viewLen: number } = $props();

  let lane: HTMLDivElement;
  let drag = $state<{ from: number; x0: number; dx: number; moved: boolean; to: number } | null>(null);

  const pct = (t: number) => (viewLen > 0 ? ((t - viewStart) / viewLen) * 100 : 0);
  const blocks = $derived(
    app.clips.map((c, i) => {
      const [a, b] = [app.clipStarts[i], app.clipStarts[i] + c.info.duration];
      // the part of the file in view, so its name shows while zoomed in
      const [l, r] = [Math.max(0, pct(a)), Math.min(100, pct(b))];
      return { c, i, a, l, w: r - l };
    }),
  );
  /** where the dragged file would go: the join it lands on, in percent of the lane */
  const mark = $derived.by(() => {
    if (!drag?.moved || drag.to === drag.from) return null;
    // `to` is its place once it is taken out, so past itself the join is one further
    const k = drag.to > drag.from ? drag.to + 1 : drag.to;
    return pct(k < app.clips.length ? app.clipStarts[k] : app.duration);
  });

  function down(e: PointerEvent, i: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { from: i, x0: e.clientX, dx: 0, moved: false, to: i };
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    drag.dx = e.clientX - drag.x0;
    if (!drag.moved && Math.abs(drag.dx) < 5) return;
    drag.moved = true;
    const b = lane.getBoundingClientRect();
    const t = viewStart + ((e.clientX - b.left) / Math.max(1, b.width)) * viewLen;
    // dropped on another clip, it takes that clip's place
    drag.to = Math.max(0, app.clipStarts.findLastIndex((s) => t >= s));
  }
  function up() {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.moved) app.moveClip(d.from, d.to);
    else app.seek(app.clipStarts[d.from]);
  }
</script>

<div class="lane" bind:this={lane} aria-label="Clips on the timeline">
  {#each blocks as { c, i, a, l, w } (c.id)}
    {#if w > 0}
      <div
        class="blk"
        class:here={c.id === app.clipId}
        class:dragging={drag?.moved && drag.from === i}
        style:left="{l}%"
        style:width="{w}%"
        style:transform={drag?.moved && drag.from === i ? `translateX(${drag.dx}px)` : null}
        role="button"
        tabindex="-1"
        title="{c.info.fileName}: {fmtTime(c.info.duration)}, from {fmtTime(a)}. Drag to rearrange the clips; click to go to its start."
        onpointerdown={(e) => down(e, i)}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={() => (drag = null)}
      >
        <span class="n">{i + 1}</span>
        <span class="name">{c.info.fileName}</span>
        {#if app.oddClips.includes(c.id)}
          {@const on = app.filled.includes(c.id)}
          <button
            class="rm"
            class:on
            aria-pressed={on}
            aria-label="Zoom {c.info.fileName} to fill the frame"
            title={on ? "Zoomed to fill the first clip's frame. Click to show it whole, with black bars." : "Another shape than the first clip, so it has black bars. Click to zoom it until it fills the frame."}
            onpointerdown={(e) => e.stopPropagation()}
            onclick={() => app.toggleFill(c.id)}><Icon name="full" size={10} /></button
          >
        {/if}
        <button
          class="rm"
          aria-label="Take {c.info.fileName} off the timeline"
          title="Take this clip off the timeline (the file is not touched)"
          onpointerdown={(e) => e.stopPropagation()}
          onclick={() => app.removeClip(i)}><Icon name="x" size={10} /></button
        >
      </div>
    {/if}
  {/each}
  {#if mark !== null}<span class="ins" style:left="{mark}%"></span>{/if}
</div>

<style>
  .lane {
    position: relative;
    height: 20px;
    overflow: hidden;
    border-radius: var(--radius-sm);
    background: var(--bg-input);
  }
  .blk {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 2px 0 6px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-chip);
    color: var(--text-secondary);
    font-size: 11px;
    overflow: hidden;
    cursor: grab;
    touch-action: none;
    user-select: none;
  }
  .blk.here {
    border-color: var(--accent);
    color: var(--text-primary);
  }
  .blk.dragging {
    z-index: 2;
    opacity: 0.75;
    cursor: grabbing;
  }
  .n {
    font-weight: 700;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .rm {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: none;
    border-radius: 3px;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
  }
  .rm.on {
    color: var(--accent);
  }
  .rm:hover {
    background: var(--bg-input);
    color: var(--text-primary);
  }
  .ins {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 3;
    width: 3px;
    margin-left: -1.5px;
    background: var(--accent);
    pointer-events: none;
  }
</style>
