'use strict';
/**
 * The live screen feed.
 *
 * While a task runs (or whenever a caller holds the stream open) O keeps grabbing the display a few times a
 * second, compares each grab with the last kept frame on a coarse grid, and keeps the ones that changed in a
 * short ring. Claude cannot watch video, but it gets the next best thing: `latest()` answers a see_screen
 * instantly from the ring instead of waiting for a fresh capture, `since(seq)` says what changed on screen since
 * the agent last looked (how many frames, which regions), and `waitForChange()` turns "act, then see what
 * happened" into one call that returns the moment the screen moves, instead of a sleep and a screenshot.
 *
 * Nothing here needs the user's focus or input; the feed only reads the display. O's own windows stay out of
 * the picture (the capture function hides them).
 */
const { EventEmitter } = require('events');

const GRID_W = 16;
const GRID_H = 9;
const SAMPLE_W = 64;
const SAMPLE_H = 36;
const CELL_DIFF = 18;     // mean absolute difference (0..255) above which a grid cell counts as changed
const MIN_CELLS = 1;      // changed cells for a grab to become a kept frame
const DEFAULT_FPS = 4;
const DEFAULT_KEEP = 8;
const GRACE_MS = 10000;   // the feed keeps running this long after the last holder lets go

class ScreenStream extends EventEmitter {
  /**
   * @param {object} o
   * @param {() => Promise<{image:any, width:number, height:number, displayIndex:number}>} o.grab  one capture: a nativeImage
   * @param {number} [o.fps]
   * @param {number} [o.keep]
   */
  constructor({ grab, fps = DEFAULT_FPS, keep = DEFAULT_KEEP, now = () => Date.now() } = {}) {
    super();
    this.grab = grab;
    this.fps = fps;
    this.keep = keep;
    this.now = now;
    this.frames = [];        // kept frames, oldest first: {seq, ts, jpeg, width, height, cells:number[], changed:number[]}
    this.seq = 0;
    this.holders = new Set();
    this._timer = null;
    this._grace = null;
    this._busy = false;
    this._last = null;       // grid of the last kept frame
    this.grabs = 0;
    this.lastError = null;
  }

  get running() { return !!this._timer; }

  /** Keep the feed open on behalf of `who` (a task id, 'glance', ...). */
  hold(who) {
    this.holders.add(String(who));
    if (this._grace) { clearTimeout(this._grace); this._grace = null; }
    if (!this._timer) this._start();
  }

  release(who) {
    this.holders.delete(String(who));
    if (this.holders.size || !this._timer || this._grace) return;
    this._grace = setTimeout(() => { this._grace = null; if (!this.holders.size) this._stop(); }, GRACE_MS);
    if (this._grace.unref) this._grace.unref();
  }

  _start() {
    this._timer = setInterval(() => { this._tick().catch(() => {}); }, Math.round(1000 / this.fps));
    if (this._timer.unref) this._timer.unref();
    this.emit('start');
    this._tick().catch(() => {});
  }

  _stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.emit('stop');
  }

  dispose() {
    this.holders.clear();
    if (this._grace) clearTimeout(this._grace);
    this._grace = null;
    this._stop();
    this.frames = [];
  }

  async _tick() {
    if (this._busy || !this.grab) return;
    this._busy = true;
    try {
      const g = await this.grab();
      this.grabs++;
      const cells = gridOf(g.image);
      const changed = this._last ? changedCells(this._last, cells) : cells.map((_, i) => i);
      if (this._last && changed.length < MIN_CELLS) return;
      const size = g.image.getSize();
      const frame = {
        seq: ++this.seq, ts: this.now(), width: size.width, height: size.height, displayIndex: g.displayIndex || 0,
        jpeg: g.image.toJPEG(70).toString('base64'), cells, changed, regions: regionsOf(changed),
      };
      this._last = cells;
      this.frames.push(frame);
      while (this.frames.length > this.keep) this.frames.shift();
      this.emit('frame', frame);
    } catch (e) {
      this.lastError = e && e.message || String(e);
    } finally {
      this._busy = false;
    }
  }

  /** The newest kept frame, or null. */
  latest() { return this.frames.length ? this.frames[this.frames.length - 1] : null; }

  /** What changed since frame `seq` (the agent's last look): a count and the union of changed regions. */
  since(seq) {
    const after = this.frames.filter((f) => f.seq > (seq || 0));
    const union = new Set();
    for (const f of after) for (const c of f.changed) union.add(c);
    return { frames: after.length, changed: after.length > 0, regions: regionsOf([...union]), latest: this.latest() };
  }

  /** Resolve with the first frame newer than `seq` within `timeoutMs`, else null. */
  waitForChange(seq, timeoutMs = 5000) {
    const have = this.frames.find((f) => f.seq > (seq || 0));
    if (have) return Promise.resolve(have);
    return new Promise((resolve) => {
      const done = (f) => { clearTimeout(t); this.off('frame', done); resolve(f); };
      const t = setTimeout(() => { this.off('frame', done); resolve(null); }, timeoutMs);
      this.on('frame', done);
    });
  }
}

/** Mean luminance per grid cell of a nativeImage, from a 64×36 resample (cheap, stable). */
function gridOf(image) {
  const small = image.resize({ width: SAMPLE_W, height: SAMPLE_H, quality: 'good' });
  const bmp = small.toBitmap(); // BGRA
  const sz = small.getSize();
  const w = sz.width, h = sz.height;
  const cells = new Array(GRID_W * GRID_H).fill(0);
  const counts = new Array(GRID_W * GRID_H).fill(0);
  for (let y = 0; y < h; y++) {
    const cy = Math.min(GRID_H - 1, Math.floor(y * GRID_H / h));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const lum = 0.114 * bmp[i] + 0.587 * bmp[i + 1] + 0.299 * bmp[i + 2];
      const cx = Math.min(GRID_W - 1, Math.floor(x * GRID_W / w));
      cells[cy * GRID_W + cx] += lum;
      counts[cy * GRID_W + cx]++;
    }
  }
  return cells.map((v, i) => (counts[i] ? v / counts[i] : 0));
}

function changedCells(a, b) {
  const out = [];
  for (let i = 0; i < b.length; i++) if (Math.abs((a[i] || 0) - b[i]) >= CELL_DIFF) out.push(i);
  return out;
}

/** Changed cells → a few normalized rectangles (0..1), merged by row runs, for "where did it change". */
function regionsOf(changed) {
  if (!changed.length) return [];
  const set = new Set(changed);
  const rects = [];
  for (let y = 0; y < GRID_H; y++) {
    let x = 0;
    while (x < GRID_W) {
      if (!set.has(y * GRID_W + x)) { x++; continue; }
      let x2 = x;
      while (x2 + 1 < GRID_W && set.has(y * GRID_W + x2 + 1)) x2++;
      rects.push({ x: x / GRID_W, y: y / GRID_H, w: (x2 - x + 1) / GRID_W, h: 1 / GRID_H });
      x = x2 + 1;
    }
  }
  // merge vertically adjacent runs with the same span
  const merged = [];
  for (const r of rects) {
    const m = merged.find((q) => q.x === r.x && q.w === r.w && Math.abs(q.y + q.h - r.y) < 1e-9);
    if (m) m.h += r.h; else merged.push({ ...r });
  }
  const whole = merged.length === 1 && Math.abs(merged[0].w - 1) < 1e-9 && Math.abs(merged[0].h - 1) < 1e-9;
  return whole ? [{ x: 0, y: 0, w: 1, h: 1, whole: true }] : merged.slice(0, 12);
}

/** One line for the agent: "3 frames changed since your last look: top-left, centre". */
function describeChanges(s) {
  if (!s || !s.changed) return 'Nothing on screen changed since your last look.';
  const names = s.regions.map(regionName);
  const whole = s.regions.some((r) => r.whole);
  return `${s.frames} change${s.frames === 1 ? '' : 's'} on screen since your last look` + (whole ? ' (most of the screen).' : names.length ? `: ${[...new Set(names)].join(', ')}.` : '.');
}

function regionName(r) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const v = cy < 1 / 3 ? 'top' : cy > 2 / 3 ? 'bottom' : 'middle';
  const h = cx < 1 / 3 ? 'left' : cx > 2 / 3 ? 'right' : 'centre';
  return v === 'middle' && h === 'centre' ? 'centre' : `${v}-${h}`;
}

module.exports = { ScreenStream, gridOf, changedCells, regionsOf, describeChanges, GRID_W, GRID_H, GRACE_MS };
