// @ts-nocheck
import { test } from "node:test";
import assert from "node:assert/strict";
import { startsOf, indexAt, remapTime, remapPoints, remapSegments, orderFor, joinedInfo, fitIn } from "../../src/lib/clips.ts";

const A = { id: 1, dur: 4 };
const B = { id: 2, dur: 3 };
const C = { id: 3, dur: 5 };

test("each file starts where the one before it ends", () => {
  assert.deepEqual(startsOf([A, B, C]), [0, 4, 7]);
  assert.equal(indexAt([A, B, C], 3.99), 0);
  assert.equal(indexAt([A, B, C], 4), 1);
  assert.equal(indexAt([A, B, C], 12), 2);
});

test("times stay with their file", () => {
  assert.equal(remapTime(5, [A, B, C], [B, A, C]), 1);
  assert.equal(remapTime(5, [A, B, C], [A, C]), null);
  assert.deepEqual(remapPoints([{ t: 1, v: "a" }, { t: 5, v: "b" }], [A, B], [B, A]), [{ t: 1, v: "b" }, { t: 4, v: "a" }]);
});

test("ranges move with their files", () => {
  const segs = [{ id: 7, start: 1, end: 4 }, { id: 8, start: 4, end: 6 }];
  assert.deepEqual(remapSegments(segs, [A, B], [B, A]), [{ id: 8, start: 0, end: 2 }, { id: 7, start: 4, end: 7 }]);
  // added at the end: nothing changes
  assert.deepEqual(remapSegments(segs, [A, B], [A, B, C]), segs);
  // a removed file takes its ranges with it
  assert.deepEqual(remapSegments(segs, [A, B], [B]), [{ id: 8, start: 0, end: 2 }]);
});

test("a range over a join is split when its files part", () => {
  const segs = [{ id: 7, start: 3, end: 6 }];
  assert.deepEqual(remapSegments(segs, [A, B, C], [A, C, B]), [{ id: 7, start: 3, end: 4 }, { id: undefined, start: 9, end: 11 }]);
  // still side by side: one range
  assert.deepEqual(remapSegments(segs, [A, B, C], [C, A, B]), [{ id: 7, start: 8, end: 11 }]);
});

test("an output order of whole files is an order of the files", () => {
  const [a, b, c] = [{ start: 0, end: 4 }, { start: 4.5, end: 7 }, { start: 7, end: 12 }];
  assert.deepEqual(orderFor([b, a, c], [A, B, C]), [2, 1, 3]);
  assert.deepEqual(orderFor([c, a, b], [A, B, C]), [3, 1, 2]);
  // B has no range: it stays behind A
  assert.deepEqual(orderFor([c, a], [A, B, C]), [3, 1, 2]);
  // two parts of one file, or a range over a join: only the ranges can be ordered
  assert.equal(orderFor([{ start: 2, end: 3 }, { start: 0, end: 1 }, b], [A, B, C]), null);
  assert.equal(orderFor([{ start: 3, end: 5 }, c], [A, B, C]), null);
});

test("the joined source has the first picture, all the length and any sound", () => {
  const mk = (id, duration, audio) => ({ id, path: `${id}`, src: "", proxy: "", info: { fileName: `${id}.mp4`, duration, sizeBytes: 10, audio, video: { width: id } } });
  const j = joinedInfo([mk(1, 4, []), mk(2, 3, [{ track: 0 }])]);
  assert.equal(j.duration, 7);
  assert.equal(j.sizeBytes, 20);
  assert.equal(j.video.width, 1);
  assert.equal(j.audio.length, 1);
  assert.equal(j.fileName, "1.mp4 + 1 more");
});

test("a picture of another shape is fitted whole", () => {
  assert.deepEqual(fitIn(720, 1280, 1280, 720), { x: 437.5, y: 0, w: 405, h: 720 });
  assert.deepEqual(fitIn(640, 360, 1280, 720), { x: 0, y: 0, w: 1280, h: 720 });
  // zoomed to fill: past the frame on two sides
  assert.deepEqual(fitIn(640, 480, 1280, 720, true), { x: 0, y: -120, w: 1280, h: 960 });
});
