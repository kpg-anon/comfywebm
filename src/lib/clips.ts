// A timeline of several files, one after another: where each file lies in
// timeline time, and what happens to times when files are added, moved or
// removed. The engine does the same split at the joins (clips.rs).
import type { Crop, MediaInfo, Segment } from "./types";

export type TimelineClip = {
  id: number;
  path: string;
  info: MediaInfo;
  /** what the player loads: the file, or its preview copy */
  src: string;
  /** "" = the file itself; "copy" = its streams in an MP4; "480p" = a small transcode */
  proxy: "" | "copy" | "480p";
};

/** a file on the timeline, as far as times go */
export type Len = { id: number; dur: number };

/** a piece shorter than this is an edge that fell a hair over a join (clips.rs SLIVER) */
const SLIVER = 0.01;

export const lens = (clips: TimelineClip[]): Len[] => clips.map((c) => ({ id: c.id, dur: c.info.duration }));

/** Where each file starts on the timeline. */
export function startsOf(list: Len[]): number[] {
  let at = 0;
  return list.map((c) => {
    const s = at;
    at += c.dur;
    return s;
  });
}

/** The file at timeline time t; a join belongs to the file that starts there. */
export function indexAt(list: Len[], t: number): number {
  const starts = startsOf(list);
  // a rounding error before a join is the join
  for (let i = starts.length - 1; i > 0; i--) if (t >= starts[i] - 1e-6) return i;
  return 0;
}

/** Time t after the files changed from `from` to `to`: it stays with its file; null when that is gone. */
export function remapTime(t: number, from: Len[], to: Len[]): number | null {
  const i = indexAt(from, t);
  const k = to.findIndex((c) => c.id === from[i]?.id);
  return k < 0 ? null : startsOf(to)[k] + (t - startsOf(from)[i]);
}

/** Keyframes and other points in timeline time, moved with their files. */
export function remapPoints<T extends { t: number }>(pts: T[], from: Len[], to: Len[]): T[] {
  return pts
    .map((p) => ({ p, t: remapTime(p.t, from, to) }))
    .filter((x) => x.t !== null)
    .map(({ p, t }) => ({ ...p, t: t as number }))
    .sort((a, b) => a.t - b.t);
}

/**
 * Ranges moved with their files. A range over a join is split where its files
 * part; the first part keeps its id, the others have none yet.
 */
export function remapSegments(segs: Segment[], from: Len[], to: Len[]): Segment[] {
  const fs = startsOf(from);
  const ts = startsOf(to);
  const out: { of: number; start: number; end: number }[] = [];
  segs.forEach((s, of) => {
    from.forEach((c, i) => {
      const k = to.findIndex((x) => x.id === c.id);
      const [a, b] = [Math.max(s.start, fs[i]), Math.min(s.end, fs[i] + c.dur)];
      if (k >= 0 && b - a >= SLIVER) out.push({ of, start: ts[k] + a - fs[i], end: ts[k] + b - fs[i] });
    });
  });
  out.sort((a, b) => a.start - b.start);
  const joined: typeof out = [];
  for (const p of out) {
    const last = joined.at(-1);
    if (last && last.of === p.of && Math.abs(last.end - p.start) < 1e-6) last.end = p.end;
    else joined.push({ ...p });
  }
  const seen = new Set<number>();
  return joined.map((p) => {
    const id = seen.has(p.of) ? undefined : segs[p.of].id;
    seen.add(p.of);
    return { ...segs[p.of], start: p.start, end: p.end, id };
  });
}

/**
 * The order of the files (ids) that puts these ranges, in output order, in timeline order; null
 * when moving files cannot: a file with several ranges, or a range over a join. A file without a
 * range stays behind the one before it.
 */
export function orderFor(out: Segment[], list: Len[]): number[] | null {
  const starts = startsOf(list);
  const used: number[] = [];
  for (const s of out) {
    const i = indexAt(list, s.start);
    if (used.includes(i) || s.end > starts[i] + list[i].dur + SLIVER) return null;
    used.push(i);
  }
  const order = [...used];
  list.forEach((_, i) => {
    if (!used.includes(i)) order.splice(i === 0 ? 0 : order.indexOf(i - 1) + 1, 0, i);
  });
  return order.map((i) => list[i].id);
}

/** The files as one source: the first one's picture and rate, all their length, and sound when any has some. */
export function joinedInfo(clips: TimelineClip[]): MediaInfo {
  const first = clips[0].info;
  return {
    ...first,
    fileName: `${first.fileName} + ${clips.length - 1} more`,
    duration: clips.reduce((n, c) => n + c.info.duration, 0),
    sizeBytes: clips.reduce((n, c) => n + c.info.sizeBytes, 0),
    audio: (first.audio.length ? first : (clips.find((c) => c.info.audio.length)?.info ?? first)).audio,
  };
}

/** Where a w x h picture lies when it is fitted whole into a W x H frame, or (fill) zoomed until
 *  it covers the frame; it then reaches past two of its edges. */
export function fitIn(w: number, h: number, W: number, H: number, fill = false): Crop {
  if (!(w > 0 && h > 0)) return { x: 0, y: 0, w: W, h: H };
  const k = fill ? Math.max(W / w, H / h) : Math.min(W / w, H / h);
  return { x: (W - w * k) / 2, y: (H - h * k) / 2, w: w * k, h: h * k };
}
