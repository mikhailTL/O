#!/usr/bin/env node
'use strict';
// Voice (main/voice.js) with a fake listener process: partials, clause detection, follow-ups, stop.
const { EventEmitter } = require('events');
const { Voice } = require('../voice');

let failures = 0, passed = 0;
const ok = (c, l) => { if (c) { passed++; console.log('ok   ' + l); } else { failures++; console.log('FAIL ' + l); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeProc() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.stdin = { written: '', write(s) { this.written += s; }, end() { p.ended = true; } };
  p.kill = () => { p.killed = true; };
  p.say = (obj) => p.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
  return p;
}

(async () => {
  let proc;
  const v = new Voice({ userDataDir: '/tmp', clauseMs: 120, minWords: 3, spawnImpl: () => { proc = fakeProc(); return proc; } });
  v.helper = () => ({ cmd: 'fake', args: [] });
  const states = [], partials = [], clauses = [];
  v.on('state', (s) => states.push(s.listening));
  v.on('partial', (p) => partials.push(p.pending));
  v.on('clause', (c) => clauses.push(c.text));
  v.start();
  ok(v.listening && states[0] === true, 'start spawns the listener and reports listening');
  proc.say({ ready: true, onDevice: true, locale: 'en-US' });
  proc.say({ partial: 'rename the' });
  proc.say({ partial: 'rename the lab photos' });
  await sleep(60);
  ok(clauses.length === 0, 'no clause while the text is still moving');
  await sleep(200);
  ok(clauses.length === 1 && clauses[0] === 'rename the lab photos', 'a pause after ≥3 words emits the first clause');
  proc.say({ partial: 'rename the lab photos by date' });
  await sleep(250);
  ok(clauses.length === 1 && partials.includes('by date'), 'a two-word tail waits (partials carry only the unsent part)');
  proc.say({ partial: 'rename the lab photos by date and month' });
  await sleep(250);
  ok(clauses.length === 2 && clauses[1] === 'by date and month', 'later words come as a follow-up clause, not the whole text again (' + JSON.stringify(clauses) + ')');
  proc.say({ partial: 'rename the lab photos by date and month ok' });
  await sleep(250);
  ok(clauses.length === 2, 'a one-word tail is not a clause yet');
  v.stop();
  ok(clauses.length === 3 && clauses[2] === 'ok' && !v.listening && states[states.length - 1] === false && proc.stdin.written.includes('stop'), 'stop flushes the tail, tells the helper, reports off');
  const errs = [];
  const v2 = new Voice({ userDataDir: '/tmp', spawnImpl: () => { proc = fakeProc(); return proc; } });
  v2.helper = () => ({ cmd: 'fake', args: [] });
  v2.on('error', (m) => errs.push(m));
  v2.start();
  proc.say({ error: 'Microphone access is not allowed' });
  ok(errs.length === 1 && /Microphone/.test(errs[0]), 'helper errors surface as error events');
  v2.stop();
  console.log(failures ? `\nselftest-voice: ${failures} FAILED, ${passed} passed` : `\nselftest-voice: all ${passed} checks passed`);
  process.exit(failures ? 1 : 0);
})();
