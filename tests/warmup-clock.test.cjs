// The timed warm-ups' clock (Dec 14, 2026): Pause truly stops it and Resume carries on from the time
// left, and the clock waits while the darts are pulled out, so a number's minutes (and the change to the
// next number) never run on during the walk to the board.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../public/training-engine.js");
const T = require("../public/practice-timer.js");

const T0 = 1_800_000_000_000;
const S = 1000, MIN = 60 * S;
const SEG = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
function at(n) { const a = ((SEG.indexOf(n) * 18 - 90) * Math.PI) / 180; return { x: Math.cos(a) * 0.4, y: Math.sin(a) * 0.4 }; }
let seq = 1;
const dart = (n) => Object.assign({ seq: ++seq, label: `S${n}` }, at(n));
const takeout = (darts) => ({ seq: ++seq, darts });
function fresh(id, settings) {
  const u = { uid: "me", undoStack: [] };
  u.activeSession = E.newSession(id, settings, T0, "k");
  return u;
}
const sess = (u) => u.activeSession;
const left = (u, now) => E.boardView(sess(u), { now }).note;
// Throwing all along: a dart every few seconds keeps the 3-quiet-minutes pause away.
function throwFor(u, n, from, to, every = 3 * S) {
  for (let t = from; t <= to; t += every) E.cameraDart(u, sess(u), dart(n), t);
}

test("the timer: hold stops it until the next throw; Pause turns a hold or a self-pause into a pause by you", () => {
  const t = T.start(T0);
  T.hold(t, T0 + 10 * S);
  assert.equal(t.pausedBy, "hold");
  assert.equal(T.elapsedMs(t, T0 + 5 * MIN), 10 * S, "held: stands still");
  T.activity(t, T0 + 6 * MIN);
  assert.equal(T.elapsedMs(t, T0 + 6 * MIN + 5 * S), 15 * S, "the next throw carries on");
  T.hold(t, T0 + 6 * MIN - 30 * S);
  assert.equal(T.elapsedMs(t, T0 + 7 * MIN), 10 * S, "a hold never goes back before the clock last started");
  T.pause(t, T0 + 7 * MIN);
  assert.equal(t.pausedBy, "you");
  const idle = T.start(T0);
  assert.equal(T.isPaused(idle, T0 + 4 * MIN), true);
  T.pause(idle, T0 + 4 * MIN);
  assert.equal(idle.pausedBy, "you", "Pause on a clock that stopped by itself pauses it (it used to start it)");
  assert.equal(T.restore(JSON.parse(JSON.stringify(t)), T0 + 8 * MIN).pausedBy, "you");
  const h = T.start(T0); T.hold(h, T0 + S);
  assert.equal(T.restore(JSON.parse(JSON.stringify(h)), T0 + 8 * MIN).pausedBy, "hold");
});

test("Warm-up: Pause freezes the countdown and the number; darts, take-outs and Undo while paused don't start it; Resume carries on from the time left", () => {
  const u = fresh("warmup", { numbers: "20 19", each: "1", visit: "12" });
  throwFor(u, 20, T0 + 1 * S, T0 + 28 * S); // 10 darts of up to 12, still in the board
  assert.equal(left(u, T0 + 30 * S), "0:30 at the 20s, then the 19s");
  assert.equal(E.pauseResume(sess(u), T0 + 30 * S, "pause"), true);
  assert.equal(E.pauseResume(sess(u), T0 + 41 * S, "pause"), false, "a second press of Pause before the first is in changes nothing");
  assert.equal(E.isPaused(sess(u), T0 + 41 * S), true);
  // Ten minutes away from the board: darts (a hand read as a dart), the take-out and Undo.
  assert.equal(E.cameraDart(u, sess(u), dart(20), T0 + 2 * MIN).effect.kind, "ignored");
  const out = E.cameraTakeout(u, sess(u), takeout(10), T0 + 3 * MIN);
  assert.ok(out.scored && out.scored.visit.darts === 10, "the handful thrown before the pause is still counted");
  E.undoStep(u, sess(u), T0 + 4 * MIN);
  for (const now of [T0 + 5 * MIN, T0 + 10 * MIN]) {
    assert.equal(E.isPaused(sess(u), now), true, "still paused");
    assert.equal(E.elapsedMs(sess(u), now), 30 * S, "the clock hasn't moved");
    assert.equal(E.target(sess(u)).big, "20", "nor has the number");
    assert.equal(left(u, now), "0:30 at the 20s, then the 19s");
  }
  assert.equal(E.manualDart(u, sess(u), "S20", T0 + 10 * MIN).error, "The drill is paused. Resume it first.");
  // Resume: 30 seconds still to go at the 20s.
  assert.equal(E.pauseResume(sess(u), T0 + 10 * MIN, "resume"), true);
  assert.equal(E.pauseResume(sess(u), T0 + 10 * MIN + S, "resume"), false, "a second Resume changes nothing");
  throwFor(u, 20, T0 + 10 * MIN + 2 * S, T0 + 10 * MIN + 10 * S);
  assert.equal(left(u, T0 + 10 * MIN + 10 * S), "0:20 at the 20s, then the 19s");
});

test("Warm-up, visits of 3: the clock waits from the last dart until the next one; at a change of number the next one waits for the take-out and a dart or Go", () => {
  const u = fresh("warmup", { numbers: "20 19", each: "1", visit: "3" });
  // Visits of 3 every 5 seconds' throwing, with a 20-second walk to pull the darts out after each.
  let now = T0, thrown = 0;
  while (E.target(sess(u)).big === "20") {
    for (let i = 0; i < 3; i += 1) { now += 2500; E.cameraDart(u, sess(u), dart(20), now); }
    thrown += 1;
    assert.equal(E.isHeld(sess(u), now + 10 * S), true, "darts all in: the clock waits");
    now += 20 * S;
    E.cameraTakeout(u, sess(u), takeout(3), now);
  }
  // Only the throwing counts: the first dart to the third, 5 s a visit (the first visit 7.5 s, from the
  // start), so the minute is up in the 12th visit. Counting the 20-second walks it would have been the 3rd.
  assert.equal(thrown, 12);
  assert.equal(sess(u).play.per["20"].darts, 36);
  // On the 19s now, and its minute hasn't started: the take-out is in, and nothing more happens until a dart or Go.
  assert.equal(E.target(sess(u)).big, "19");
  const heldAt = E.elapsedMs(sess(u), now);
  assert.equal(E.elapsedMs(sess(u), now + 5 * MIN), heldAt, "waiting at the 19s for minutes: no time goes");
  assert.equal(left(u, now + 5 * MIN), "1:00 at the 19s: the clock waits for your next dart");
  assert.equal(E.cameraVisitDarts(sess(u), now + 5 * MIN), 3, "the cameras keep reading");
  // The first dart starts the 19s' minute.
  now += 5 * MIN;
  E.cameraDart(u, sess(u), dart(19), now);
  assert.equal(E.isHeld(sess(u), now), false);
  assert.equal(left(u, now + 10 * S), "0:50 left at the 19s");
});

test("Warm-up, up to 12: the take-out winds the clock back to the last dart; Go starts the next number; by hand the clock runs as before", () => {
  const u = fresh("warmup", { numbers: "20 19", each: "1", visit: "12" });
  throwFor(u, 20, T0 + 3 * S, T0 + 33 * S); // 11 darts of up to 12
  assert.equal(E.isHeld(sess(u), T0 + 33 * S), false, "darts still going in");
  // The last dart went in at 33 s; the take-out at 60 s winds the clock back to it.
  E.cameraTakeout(u, sess(u), takeout(11), T0 + 60 * S);
  assert.equal(E.elapsedMs(sess(u), T0 + 60 * S), 33 * S);
  assert.equal(E.target(sess(u)).big, "20", "33 s of throwing: still the 20s, though a minute has gone by");
  throwFor(u, 20, T0 + 70 * S, T0 + 88 * S); // 7 darts: the first starts the clock again, 18 s of throwing
  E.cameraTakeout(u, sess(u), takeout(7), T0 + 110 * S);
  assert.equal(E.elapsedMs(sess(u), T0 + 110 * S), 51 * S);
  assert.equal(E.target(sess(u)).big, "20");
  // A last handful past the minute: at its take-out the 19s come up, and wait.
  throwFor(u, 20, T0 + 120 * S, T0 + 129 * S);
  E.cameraTakeout(u, sess(u), takeout(4), T0 + 150 * S);
  assert.equal(E.target(sess(u)).big, "19");
  assert.equal(E.isHeld(sess(u), T0 + 3 * MIN), true);
  assert.equal(left(u, T0 + 3 * MIN), "1:00 at the 19s: the clock waits for your next dart");
  // Go (the button shows Go while the clock waits).
  assert.equal(E.pauseResume(sess(u), T0 + 3 * MIN, "resume"), true);
  assert.equal(left(u, T0 + 3 * MIN + 15 * S), "0:45 left at the 19s");
  // By hand there is no take-out: visits entered by hand never hold the clock.
  const h = fresh("warmup", { numbers: "20 19", each: "1", visit: "3" });
  E.manualVisit(h, sess(h), 2, T0 + 10 * S);
  assert.equal(E.isHeld(sess(h), T0 + 20 * S), false);
  assert.equal(E.elapsedMs(sess(h), T0 + 20 * S), 20 * S);
});

test("Free throwing with a time limit: the walk to pull the darts out isn't counted either", () => {
  const u = fresh("free", { minutes: "5", visit: "12" });
  throwFor(u, 20, T0 + 3 * S, T0 + 30 * S);
  E.cameraTakeout(u, sess(u), takeout(10), T0 + 50 * S);
  assert.equal(E.elapsedMs(sess(u), T0 + 2 * MIN), 30 * S);
  assert.equal(left(u, T0 + 2 * MIN), "4:30 left: the clock waits for your next dart");
});
