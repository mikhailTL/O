'use strict';
/**
 * Voice: the live microphone feed, on device.
 *
 * A listening session runs a small helper (macOS: main/tools/o-listen.swift, compiled once with swiftc into
 * O's data folder, SFSpeechRecognizer on device; Windows: o-listen.ps1, System.Speech offline) and reads its
 * JSON lines. Partial text streams out as it is recognized; a *clause* is emitted when the text has stood still
 * for `clauseMs` and holds at least `minWords` words. The first clause starts the task while the person is
 * still talking; later clauses in the same session are follow-ups to that task.
 *
 * Nothing is sent anywhere: the recognizers run on the machine.
 */
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SWIFT_SRC = path.join(__dirname, 'tools', 'o-listen.swift');
const PS1_SRC = path.join(__dirname, 'tools', 'o-listen.ps1');

class Voice extends EventEmitter {
  constructor({ userDataDir, clauseMs = 900, minWords = 3, now = () => Date.now(), spawnImpl = spawn, log = () => {} } = {}) {
    super();
    this.userDataDir = userDataDir;
    this.clauseMs = clauseMs;
    this.minWords = minWords;
    this.now = now;
    this._spawn = spawnImpl;
    this.log = log;
    this.child = null;
    this.text = '';         // the whole utterance so far
    this.sent = 0;          // characters already emitted as clauses
    this.lastChangeAt = 0;
    this._timer = null;
    this.level = 0;
    this.ready = null;
  }

  get listening() { return !!this.child; }

  /** The helper binary for this platform, building it on a Mac the first time (swiftc). */
  helper() {
    if (process.platform === 'darwin') {
      const bin = path.join(this.userDataDir, 'o-listen');
      let fresh = false;
      try { fresh = fs.statSync(bin).mtimeMs >= fs.statSync(SWIFT_SRC).mtimeMs; } catch (_) { fresh = false; }
      if (!fresh) {
        fs.mkdirSync(this.userDataDir, { recursive: true });
        const r = spawnSync('swiftc', ['-O', '-o', bin, SWIFT_SRC], { encoding: 'utf8', timeout: 180000 });
        if (r.status !== 0) {
          const why = r.error ? r.error.message : String(r.stderr || '').trim().split('\n').slice(-3).join(' ');
          throw new Error(`could not build O's listener (needs the Xcode command-line tools: xcode-select --install): ${why.slice(0, 300)}`);
        }
      }
      return { cmd: bin, args: [] };
    }
    if (process.platform === 'win32') return { cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1_SRC] };
    throw new Error('voice input is available on macOS and Windows');
  }

  start() {
    if (this.child) return;
    const h = this.helper();
    this.text = ''; this.sent = 0; this.lastChangeAt = 0; this.ready = null;
    const child = this._spawn(h.cmd, h.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); this._line(line); }
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { this.emit('error', e.message); this._end(); });
    child.on('close', (code) => {
      if (code && code !== 0 && !this._stopping) this.emit('error', `listener exited (${code})${err ? ': ' + err.trim().split('\n').pop() : ''}`);
      this._end();
    });
    this._timer = setInterval(() => this._tick(), 150);
    if (this._timer.unref) this._timer.unref();
    this.emit('state', { listening: true });
  }

  stop() {
    if (!this.child) return;
    this._stopping = true;
    this._flush(true);
    try { this.child.stdin.write('stop\n'); this.child.stdin.end(); } catch (_) {}
    const c = this.child;
    setTimeout(() => { try { c.kill(); } catch (_) {} }, 1500).unref?.();
    this._end();
  }

  _end() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (this.child) { this.child = null; this.emit('state', { listening: false }); }
    this._stopping = false;
  }

  _line(line) {
    let m;
    try { m = JSON.parse(line); } catch (_) { return; }
    if (m.ready) { this.ready = m; this.emit('ready', m); return; }
    if (m.error) { this.emit('error', String(m.error)); return; }
    if (typeof m.level === 'number') { this.level = m.level; this.emit('level', m.level); return; }
    if (typeof m.partial === 'string') {
      const t = m.partial.replace(/\s+/g, ' ').trim();
      if (t !== this.text) { this.text = t; this.lastChangeAt = this.now(); this.emit('partial', { text: t, pending: t.slice(this.sent).trim() }); }
      if (m.final) this._flush(true);
    }
  }

  _tick() {
    if (!this.text || this.now() - this.lastChangeAt < this.clauseMs) return;
    this._flush(false);
  }

  /** Emit the words not yet emitted as one clause (when there are enough of them, or at the end). */
  _flush(final) {
    const pending = this.text.slice(this.sent).trim();
    if (!pending) return;
    const words = pending.split(/\s+/).length;
    if (!final && words < this.minWords) return;
    this.sent = this.text.length;
    this.emit('clause', { text: pending, final: !!final, all: this.text });
  }
}

module.exports = { Voice, SWIFT_SRC, PS1_SRC };
