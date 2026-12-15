#!/usr/bin/env node
'use strict';
// The live screen feed (main/stream.js) with a fake capture: kept frames, change detection, since(), wait.
const { ScreenStream, gridOf, regionsOf, describeChanges, GRID_W, GRID_H } = require('../stream');

let failures = 0, passed = 0;
const ok = (c, l) => { if (c) { passed++; console.log('ok   ' + l); } else { failures++; console.log('FAIL ' + l); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake nativeImage: a 64x36 BGRA bitmap with one luminance, optionally a bright block. */
function fakeImage(lum, block) {
  const w = 64, h = 36;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inBlock = block && x >= block.x && x < block.x + block.w && y >= block.y && y < block.y + block.h;
    const v = inBlock ? 255 : lum;
    const i = (y * w + x) * 4; buf[i] = v; buf[i + 1] = v; buf[i + 2] = v; buf[i + 3] = 255;
  }
  const img = { getSize: () => ({ width: 1280, height: 720 }), toJPEG: () => Buffer.from('jpeg-' + lum + '-' + (block ? block.x : 'n')), toBitmap: () => buf, resize: () => ({ toBitmap: () => buf, getSize: () => ({ width: w, height: h }) }) };
  return img;
}

(async () => {
  {
    const g = gridOf(fakeImage(40));
    ok(g.length === GRID_W * GRID_H && g.every((v) => Math.abs(v - 40) < 1), 'gridOf: one luminance everywhere');
    const r = regionsOf([0, 1, 2]);
    ok(r.length === 1 && r[0].x === 0 && Math.abs(r[0].w - 3 / GRID_W) < 1e-9, 'regionsOf: a row run becomes one rect');
    ok(regionsOf(Array.from({ length: GRID_W * GRID_H }, (_, i) => i))[0].whole === true, 'regionsOf: everything changed → whole');
    ok(/Nothing on screen changed/.test(describeChanges({ changed: false })), 'describeChanges: nothing');
    ok(/2 changes.*top-left/.test(describeChanges({ changed: true, frames: 2, regions: [{ x: 0, y: 0, w: 0.2, h: 0.2 }] })), 'describeChanges: names the region');
  }
  {
    let shot = fakeImage(40);
    let grabs = 0;
    const st = new ScreenStream({ grab: async () => { grabs++; return { image: shot, displayIndex: 0 }; }, fps: 50, keep: 4 });
    st.hold('t1');
    await sleep(120);
    ok(st.running && st.frames.length === 1 && st.latest().seq === 1, 'a steady screen keeps exactly one frame (' + st.frames.length + ')');
    const seen = st.latest().seq;
    shot = fakeImage(40, { x: 0, y: 0, w: 16, h: 12 });
    const f = await st.waitForChange(seen, 1000);
    ok(f && f.seq === 2 && f.changed.length > 0, 'waitForChange resolves on the next kept frame');
    const s = st.since(seen);
    ok(s.changed && s.frames === 1 && s.regions.length >= 1 && s.regions[0].y === 0 && s.regions[0].x === 0, 'since(): one change, top-left');
    ok(/top-left/.test(describeChanges(s)), 'describeChanges from since(): ' + describeChanges(s));
    shot = fakeImage(200);
    await sleep(60);
    shot = fakeImage(40);
    await sleep(60);
    shot = fakeImage(200);
    await sleep(60);
    ok(st.frames.length <= 4, 'ring keeps at most `keep` frames (' + st.frames.length + ')');
    const none = await st.waitForChange(st.latest().seq, 80);
    ok(none === null, 'waitForChange times out to null when nothing changes');
    st.release('t1');
    ok(st.running, 'release keeps the feed running through the grace period');
    st.dispose();
    ok(!st.running && grabs > 3, 'dispose stops it (' + grabs + ' grabs)');
  }
  console.log(failures ? `\nselftest-stream: ${failures} FAILED, ${passed} passed` : `\nselftest-stream: all ${passed} checks passed`);
  process.exit(failures ? 1 : 0);
})();
