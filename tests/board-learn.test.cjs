// board-learn.js: reading the darts kept from play again with other settings, and choosing the
// settings that read the most of them right. The darts here come from the pretend camera rig
// (board-sim.cjs), so every dart's true score is known.
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../public/board-vision.js");
const S = require("./board-sim.cjs");
const L = require("../public/board-learn.js");

// Small cameras (640 x 360) keep it quick; ten darts, each with its pictures before and after.
let made = null;
function darts() {
  if (made) return made;
  const random = S.rng(11);
  const cams = [{ x: -170, y: -60, z: 420 }, { x: 170, y: -60, z: 420 }].map((pos) => S.camera({ pos, width: 640, height: 360, hfov: 78 }));
  const views = cams.map((cam) => V.makeView(S.tapCalibration(cam, 0.5, random), 640, 360));
  const renders = cams.map((cam, i) => S.renderer(cam, views[i], { noise: 3, seed: 12 + i, shadow: 0.95 }));
  const empty = renders.map((r) => r([]));
  const r2 = S.rng(5);
  made = [];
  for (let k = 0; k < 10; k += 1) {
    let x, y;
    do { x = (r2() * 2 - 1) * 150; y = (r2() * 2 - 1) * 150; } while (Math.hypot(x, y) > 150);
    const dart = { at: { x, y }, lean: { x: (r2() * 2 - 1) * 0.15, y: -0.1 - r2() * 0.3 }, spin: r2() * 3 };
    const after = renders.map((r) => r([dart]));
    made.push({ seq: k + 1, truth: V.classify(x / S.R, y / S.R, V.REAL).label, views, frames: views.map((v, i) => [empty[i].data, after[i].data]) });
  }
  return made;
}

test("the settings it tries are each one changed on its own, starting with the ones in use", () => {
  const base = Object.assign({}, L.BASE);
  const sets = L.variations(base);
  assert.deepEqual(sets[0], base);
  const tries = L.SEARCH.reduce((n, p) => n + p.values.filter((v) => v !== base[p.key]).length, 0);
  assert.equal(sets.length, 1 + tries);
  for (const o of sets.slice(1)) assert.equal(L.KEYS.filter((k) => o[k] !== base[k]).length, 1, "one setting at a time");
  assert.ok(L.variations(base, ["threshold"]).every((o) => o.threshold === base.threshold), "a setting can be left alone");
});

test("what was learned is only ever settings it would try", () => {
  assert.deepEqual(L.cleanLearned({ threshold: 26, cell: 0.004, endPenalty: 7, shadow: true, script: "x" }), { threshold: 26, cell: 0.004 });
  assert.deepEqual(L.cleanLearned(null), {});
});

test("a change is used only with enough darts, when it reads clearly more of them right", () => {
  assert.equal(L.better({ n: 9, right: 9, was: 4 }), false, "too few darts");
  assert.equal(L.better({ n: 40, right: 33, was: 33 }), false, "no better");
  assert.equal(L.better({ n: 40, right: 34, was: 33 }), true, "one more right of 40");
  assert.equal(L.better({ n: 200, right: 163, was: 160 }), false, "three more of 200 is not enough");
  assert.equal(L.better({ n: 200, right: 164, was: 160 }), true, "four more of 200");
  assert.equal(L.better(null), false);
});

// The kept darts' records, as the store holds them (the pictures left out).
const records = (n, outcome, from, step = 1000) => Array.from({ length: n }, (_, k) => ({ seq: from + k, at: from + k * step, outcome }));

test("the store keeps room for darts read right: the newest of them up to half, the newest corrected darts in the rest", () => {
  // As on Nov 22, 2026: 160 corrected darts already in, and darts read right coming in.
  const fixed = records(160, "corrected", 1000), kept = records(30, "kept", 900000);
  let plan = L.trimPlan(fixed.concat(kept));
  assert.equal(plan.kept, 30, "every dart read right stays");
  assert.equal(plan.corrected, 130, "the oldest corrected darts make room");
  assert.ok(plan.drop.every((r) => r.outcome === "corrected" && r.at < fixed[30].at), "only the oldest corrected darts go");
  // Plenty of both: half each, the newest of each.
  plan = L.trimPlan(records(200, "corrected", 1000).concat(records(200, "kept", 900000)));
  assert.equal(plan.kept, 80);
  assert.equal(plan.corrected, 80);
  assert.equal(plan.samples, 160);
  assert.ok(plan.drop.filter((r) => r.outcome === "kept").every((r) => r.at < 900000 + 120 * 1000), "the oldest darts read right go");
  // Few corrected darts: the darts read right still stop at half, the rest is room to spare.
  plan = L.trimPlan(records(10, "corrected", 1000).concat(records(200, "kept", 900000)));
  assert.equal(plan.kept, 80);
  assert.equal(plan.corrected, 10);
  // Under the limit, nothing goes.
  assert.equal(L.trimPlan(records(20, "corrected", 1).concat(records(20, "kept", 500))).drop.length, 0);
});

test("learning runs on darts noted since the last run, though the store is full and its size no longer grows", () => {
  const lastRunStarted = 400000; // 39 darts read right noted after it
  // A full store (80 corrected, 80 read right), where only the newest are new since the last run.
  const store = records(80, "corrected", 1000, 5000).concat(records(80, "kept", 200000, 5000));
  const fresh = L.newSince(store, lastRunStarted);
  assert.equal(fresh.samples, store.filter((r) => r.at > lastRunStarted).length);
  assert.equal(fresh.kept, 80);
  assert.equal(L.worthLearning(fresh), true, "thirty or more darts since the last run");
  assert.equal(L.worthLearning(L.newSince(store, 10 ** 9)), false, "nothing new since");
  // Three corrected darts since the last run are enough on their own.
  const three = records(80, "kept", 1000).concat(records(3, "corrected", 2000000));
  assert.equal(L.worthLearning(L.newSince(three, 1500000)), true);
  assert.equal(L.worthLearning(L.newSince(three.slice(0, 82), 1500000)), false, "two are not");
  // Never with fewer than 30 darts read right to check new settings against (Nov 22: none at all).
  const onlyFixed = records(160, "corrected", 1000);
  assert.equal(L.worthLearning(L.newSince(onlyFixed, 0)), false);
  assert.equal(L.worthLearning(L.newSince(records(80, "corrected", 1000).concat(records(29, "kept", 900000)), 0)), false, "29 are not enough");
  assert.equal(L.worthLearning(L.newSince(records(80, "corrected", 1000).concat(records(30, "kept", 900000)), 0)), true);
  // A run from before Nov 30, 2026 saved no start: its end does.
  assert.equal(L.newSince(store, undefined).samples, 160);
});

test("reading the darts again: each option set's score", async () => {
  const samples = darts();
  const { right, n, wrong } = await L.scoreSets([Object.assign({}, L.BASE), Object.assign({}, L.BASE, { threshold: 120 })], samples);
  assert.equal(n, samples.length);
  assert.ok(right[0] >= 8, `the default settings read ${right[0]} of ${n} right`);
  assert.ok(right[1] < right[0], `a far too high change threshold reads fewer (${right[1]})`);
  assert.equal(wrong[0].length, n - right[0]);
});

test("from bad settings it learns better ones, from the darts it has kept", async () => {
  const samples = darts();
  const result = await L.learn({ threshold: 120 }, () => samples);
  assert.equal(result.n, samples.length);
  assert.ok(result.right > result.was, `reads ${result.right} right, ${result.was} before`);
  assert.ok(result.changed.includes("threshold"), "the change threshold is what changed: " + result.changed.join(", "));
  assert.ok(L.SEARCH[0].values.includes(result.options.threshold), "to a value it tries: " + result.options.threshold);
  assert.ok(L.better(result), "and it is worth using");
  // Already reading as well as it can: nothing to change.
  const again = await L.learn(result.options, () => samples);
  assert.equal(again.was, result.right);
  assert.ok(again.right >= again.was);
});

test("the cameras' noise sets a floor for the change threshold: nothing below it is tried or kept", async () => {
  // Nov 16, 2026: the kept darts read a little better at 22, and it was used; but on the live board
  // an empty picture differed from itself by more than a dart at 22, so the detector was set off
  // all the time and darts were read twice or not at all. The kept darts can't show that.
  assert.ok(!L.SEARCH[0].values.includes(22), "22 is no longer one of the values");
  assert.deepEqual(L.cleanLearned({ threshold: 22, cell: 0.009 }), { cell: 0.009 }, "an account that still has it loses it");
  // With a floor of 34 only 34 and 38 are tried, whatever the kept darts would like.
  const tried = L.variations(Object.assign({}, L.BASE, { threshold: 38 }), [], 34).map((o) => o.threshold);
  assert.ok(tried.every((t) => t >= 34), "nothing below the floor: " + [...new Set(tried)].join(", "));
  assert.equal(L.thresholdFrom(31), 34);
  assert.equal(L.thresholdFrom(0), L.SEARCH[0].values[0]);
  assert.equal(L.thresholdFrom(99), 38, "above them all: the highest");
  const samples = darts();
  const free = await L.learn({ threshold: 38 }, () => samples, { minThreshold: 34 });
  assert.ok(free.options.threshold === undefined || free.options.threshold >= 34, "learned with the floor: " + free.options.threshold);
  assert.equal(free.forced, false);
  // The threshold in use is below the floor: the result starts from the floor and is to be used,
  // even if it reads no more of the kept darts right.
  const forced = await L.learn({ threshold: 26 }, () => samples, { minThreshold: 34 });
  assert.equal(forced.forced, true);
  assert.ok(forced.options.threshold >= 34, "moved up to the floor: " + forced.options.threshold);
  assert.ok(forced.changed.includes("threshold"));
  assert.ok(L.better(forced), "used whatever it reads");
  assert.ok(L.better({ forced: true, n: 3, right: 1, was: 2 }));
  assert.ok(!L.better({ forced: false, n: 50, right: 30, was: 30 }));
});
