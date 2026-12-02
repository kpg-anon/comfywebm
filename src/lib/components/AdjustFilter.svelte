<script lang="ts">
  // The color adjustments as an SVG filter, close to ffmpeg's colorchannelmixer (white
  // balance), eq, hue and curves (not exact: eq works on YUV, this on RGB). Sample shows the
  // real result. Used by the editor's picture and the Splits preview, each with its own id:
  // a filter inside a hidden view (display: none) does not apply.
  import { app } from "$lib/state.svelte";
  import { sample } from "$lib/curve";
  import { wbGains } from "$lib/color";

  let { id }: { id: string } = $props();

  const adj = $derived(app.adjust);
  const wb = $derived(adj.temperature || adj.tint ? wbGains(adj.temperature ?? 0, adj.tint ?? 0) : null);
  const table = $derived(adj.curve.length ? sample(adj.curve, 33).map((v) => v.toFixed(4)).join(" ") : "");
</script>

<svg class="fx" aria-hidden="true">
  <filter {id} color-interpolation-filters="sRGB">
    {#if wb}
      <!-- white balance first, as in the encode (colorchannelmixer before eq) -->
      <feColorMatrix type="matrix" values="{wb[0]} 0 0 0 0  0 {wb[1]} 0 0 0  0 0 {wb[2]} 0 0  0 0 0 1 0" />
    {/if}
    <feComponentTransfer>
      <feFuncR type="linear" slope={adj.contrast} intercept={0.5 - 0.5 * adj.contrast + adj.brightness} />
      <feFuncG type="linear" slope={adj.contrast} intercept={0.5 - 0.5 * adj.contrast + adj.brightness} />
      <feFuncB type="linear" slope={adj.contrast} intercept={0.5 - 0.5 * adj.contrast + adj.brightness} />
    </feComponentTransfer>
    <feComponentTransfer>
      <feFuncR type="gamma" amplitude="1" exponent={1 / adj.gamma} offset="0" />
      <feFuncG type="gamma" amplitude="1" exponent={1 / adj.gamma} offset="0" />
      <feFuncB type="gamma" amplitude="1" exponent={1 / adj.gamma} offset="0" />
    </feComponentTransfer>
    <feColorMatrix type="saturate" values={String(adj.saturation)} />
    <feColorMatrix type="hueRotate" values={String(adj.hue)} />
    {#if table}
      <feComponentTransfer>
        <feFuncR type="table" tableValues={table} />
        <feFuncG type="table" tableValues={table} />
        <feFuncB type="table" tableValues={table} />
      </feComponentTransfer>
    {/if}
  </filter>
</svg>

<style>
  .fx {
    position: absolute;
    width: 0;
    height: 0;
  }
</style>
