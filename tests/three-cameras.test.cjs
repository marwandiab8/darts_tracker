// Checks for reading darts with three cameras round the board (board-vision.js `fuse`, the detector,
// and the camera station's setup in board-camera.js), using the pretend camera rig in board-sim.cjs.
// Two of the cameras are where the NexiGo cams are (left and right, a little above the middle); the
// third is below the board, about a third of the way round from each, as on a light ring. Every
// two-camera behaviour must stay exactly as it was, so several checks compare three cameras with
// the same two on their own. Run with `node --test tests/three-cameras.test.cjs` (part of `npm test`).
const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../public/board-vision.js");
const S = require("./board-sim.cjs");
const { DartCamera: C } = require("../public/board-camera.js");

const POSITIONS = [{ x: -170, y: -60, z: 420 }, { x: 170, y: -60, z: 420 }, { x: 0, y: 190, z: 420 }];
// The cameras and their views are made once; the renderers (whose noise follows from the frames
// drawn before) afresh for each test, so no test's result depends on which ran before it.
let shared = null, current = null;
function base() {
  if (!shared) {
    const random = S.rng(11);
    const cams = POSITIONS.map((pos) => S.camera({ pos, width: 1280, height: 720, hfov: 78 }));
    const views = cams.map((cam) => V.makeView(S.tapCalibration(cam, 1, random), 1280, 720));
    shared = { cams, views };
  }
  return shared;
}
const rig3 = () => current || fresh();
function fresh() {
  base();
  current = { cams: shared.cams, views: shared.views, renders: shared.cams.map((cam, i) => S.renderer(cam, shared.views[i], { noise: 3, seed: 12 + i, shadow: 0.95 })) };
  return current;
}
test.beforeEach(() => { fresh(); });
const truthOf = (dart) => ({ x: dart.at.x / S.R, y: dart.at.y / S.R });
const labelOf = (dart) => { const t = truthOf(dart); return V.classify(t.x, t.y).label; };
const mmOff = (f, dart) => (f ? Math.hypot(f.real.x - truthOf(dart).x, f.real.y - truthOf(dart).y) * S.R : 999);
function dartNear(random, cx, cy, spread) {
  let x, y;
  do { x = cx + (random() * 2 - 1) * spread; y = cy + (random() * 2 - 1) * spread; } while (Math.hypot(x, y) > 168);
  return { at: { x, y }, lean: { x: (random() * 2 - 1) * 0.15, y: -0.1 - random() * 0.3 }, spin: random() * 3 };
}
// What each camera reads of the newest dart in `darts`, against the board with the ones before it.
function readingsFor(darts) {
  const { views, renders } = rig3();
  const before = renders.map((r) => r(darts.slice(0, -1))), after = renders.map((r) => r(darts));
  return views.map((view, i) => V.readView(view, V.diffMask(before[i].data, after[i].data, view).mask));
}
// Darts thrown in groups (each read against the board with the group's earlier darts in it).
function groups(seed, count, size, spread, centre) {
  const random = S.rng(seed), out = [];
  for (let g = 0; g < count; g += 1) {
    const c = centre || { x: (random() * 2 - 1) * 100, y: (random() * 2 - 1) * 100 };
    const darts = [];
    for (let d = 0; d < size; d += 1) {
      darts.push(dartNear(random, c.x, c.y, spread));
      out.push({ dart: darts[darts.length - 1], readings: readingsFor(darts.slice()) });
    }
  }
  return out;
}
const score = (samples, pick) => {
  let right = 0;
  const errors = [];
  for (const s of samples) {
    const f = V.fuse(pick(s.readings));
    if (f && f.label === labelOf(s.dart)) right += 1;
    errors.push(mmOff(f, s.dart));
  }
  errors.sort((a, b) => a - b);
  return { right, median: errors[errors.length >> 1] };
};

// --- fusing three cameras' readings ------------------------------------------------------------------

test("three cameras read single darts at least as well as two, and closer", () => {
  const samples = groups(101, 30, 1, 0);
  const two = score(samples, (r) => [r[0], r[1]]), three = score(samples, (r) => r);
  assert.ok(three.right >= two.right, `three ${three.right}, two ${two.right} of ${samples.length}`);
  assert.ok(three.right / samples.length >= 0.85, `${three.right} of ${samples.length} right`);
  assert.ok(three.median < 2.5, `median ${three.median.toFixed(1)} mm`);
});

test("three cameras read darts landing among earlier darts clearly better than two", () => {
  // Groups of 3 and of 6 darts, loose and tight: where one camera's view is blocked by an earlier
  // dart the other two still agree.
  const loose = groups(102, 10, 3, 12), tight = groups(103, 6, 6, 12);
  for (const [name, samples] of [["groups of 3", loose], ["groups of 6", tight]]) {
    const two = score(samples, (r) => [r[0], r[1]]), three = score(samples, (r) => r);
    assert.ok(three.right > two.right, `${name}: three ${three.right}, two ${two.right} of ${samples.length}`);
    assert.ok(three.right / samples.length >= 0.7, `${name}: ${three.right} of ${samples.length} right with three`);
  }
});

test("a tight treble 20 group of nine: three cameras read more of them right than the two beside the board", () => {
  // The hardest case there is: nine darts within 10 mm of the treble 20, each read with the ones
  // before it in the board. Some are lost whatever the cameras (hidden in every view); three must
  // still beat the two NexiGo positions, and be about as good as the best of any two.
  const samples = [104, 99, 5, 6].flatMap((seed) => groups(seed, 3, 9, 10, { x: 0, y: -103 }));
  const three = score(samples, (r) => r).right;
  const pairs = [[0, 1], [0, 2], [1, 2]].map((pair) => score(samples, (r) => pair.map((i) => r[i])).right);
  assert.ok(three > pairs[0], `all three ${three}, the two beside the board ${pairs[0]}, of ${samples.length}`);
  assert.ok(three >= Math.max(...pairs) - 2, `all three ${three}, the best two ${Math.max(...pairs)}, of ${samples.length}`);
});

test("one camera's reading spoiled (a flight, or an earlier dart, read instead) doesn't drag the point off", () => {
  const random = S.rng(105);
  let checked = 0;
  for (let k = 0; k < 14; k += 1) {
    const dart = dartNear(random, (random() * 2 - 1) * 110, (random() * 2 - 1) * 110, 0);
    const elsewhere = dartNear(random, -dart.at.x * 0.8, -dart.at.y * 0.8, 20); // across the board
    const good = readingsFor([dart]), wrong = readingsFor([elsewhere]);
    if (!good.every((r) => r.ok) || !wrong.every((r) => r.ok)) continue;
    const pairOnly = V.fuse([good[0], good[1]]);
    if (!pairOnly || pairOnly.label !== labelOf(dart)) continue; // only darts the two read right on their own
    for (const bad of [0, 1, 2]) {
      const readings = good.slice();
      readings[bad] = wrong[bad];
      const f = V.fuse(readings);
      const others = [0, 1, 2].filter((i) => i !== bad).map((i) => good[i]);
      const theTwo = V.fuse(others);
      if (!theTwo || theTwo.label !== labelOf(dart)) continue;
      assert.equal(f.label, labelOf(dart), `camera ${bad + 1} spoiled: read ${f.label}, the other two read ${theTwo.label}`);
      assert.ok(mmOff(f, dart) < 4, `camera ${bad + 1} spoiled: ${mmOff(f, dart).toFixed(1)} mm off`);
      assert.ok(f.agreeing <= 2, "the spoiled camera doesn't count as agreeing");
      checked += 1;
    }
  }
  assert.ok(checked >= 20, `only ${checked} cases checked`);
});

test("with one of three cameras not reading, it is exactly the other two's reading", () => {
  const samples = groups(106, 12, 1, 0);
  for (const { readings } of samples) {
    for (const off of [0, 1, 2]) {
      const two = [0, 1, 2].filter((i) => i !== off).map((i) => readings[i]);
      for (const missing of [null, Object.assign({}, readings[off], { ok: false })]) {
        const three = readings.slice();
        three[off] = missing;
        assert.deepEqual(V.fuse(three), V.fuse(two), `camera ${off + 1} ${missing ? "unsure" : "missing"}`);
      }
    }
  }
});

test("with two of three not reading, it is the one camera's reading", () => {
  const [{ readings, dart }] = groups(107, 1, 1, 0);
  for (const keep of [0, 1, 2]) {
    const only = [null, null, null];
    only[keep] = readings[keep];
    const f = V.fuse(only);
    assert.equal(f.method, "one camera");
    assert.equal(f.cameras, 1);
    assert.deepEqual(f, V.fuse([readings[keep]]), "as that camera on its own");
    assert.ok(Number.isFinite(mmOff(f, dart)), "somewhere on the board (one camera alone can be well off: that is why there are more)");
  }
  assert.equal(V.fuse([null, null, null]), null, "none: nothing");
  assert.equal(V.fuse([]), null);
});

test("the order the cameras come in doesn't change where the dart is", () => {
  const orders = C.orders(3);
  for (const { readings } of groups(108, 10, 1, 0)) {
    const first = V.fuse(readings);
    for (const order of orders) {
      const f = V.fuse(order.map((i) => readings[i]));
      assert.equal(f.label, first.label, `order ${order}`);
      assert.ok(Math.hypot(f.real.x - first.real.x, f.real.y - first.real.y) * S.R < 0.5, `order ${order}`);
      assert.equal(f.uncertain, first.uncertain);
    }
  }
});

test("three cameras that agree are surer than two, and each says what it read", () => {
  let surer = 0, n = 0;
  for (const { readings, dart } of groups(109, 16, 1, 0)) {
    if (!readings.every((r) => r.ok)) continue;
    const two = V.fuse([readings[0], readings[1]]), three = V.fuse(readings);
    assert.equal(three.cameras, 3);
    assert.equal(three.labels.length, 3, "a label for each camera");
    assert.ok(three.agreeing >= 0 && three.agreeing <= 3);
    assert.ok(three.confidence > 0 && three.confidence <= 1);
    assert.equal(two.agreeing, 2, "two cameras: agreeing is 2, as a pair always was");
    if (three.label === labelOf(dart)) n += 1;
    if (three.agreeing === 3 && !three.uncertain && three.confidence >= two.confidence) surer += 1;
  }
  assert.ok(n >= 13, `${n} right`);
  assert.ok(surer >= 10, `three cameras agreeing and surer on ${surer}`);
});

test("four or more readings are fused too (two OBS halves plus cameras): nothing breaks", () => {
  const [{ readings, dart }] = groups(110, 1, 1, 0);
  const f = V.fuse(readings.concat([readings[0]]));
  assert.equal(f.cameras, 4);
  assert.equal(f.label, labelOf(dart));
});

test("the fusing options learned with two cameras still apply with three", () => {
  const samples = groups(111, 8, 1, 0);
  for (const o of [{ snap: 0.02 }, { everyCell: false }, { endPenalty: 0.05, cell: 0.008 }, { unsure: 0.02 }]) {
    for (const { readings } of samples) {
      const f = V.fuse(readings, o);
      assert.ok(f && Number.isFinite(f.real.x) && Number.isFinite(f.real.y), JSON.stringify(o));
    }
  }
});

// --- watching with three cameras ------------------------------------------------------------------------

function watch(views, { make } = {}) {
  const detector = V.createDetector(views);
  let now = 0;
  const feed = (frames, times = 1) => {
    const out = [];
    for (let i = 0; i < times; i += 1) { now += 100; out.push(...detector.push(typeof frames === "function" ? frames() : frames, now)); }
    return out;
  };
  return { detector, feed, wait: (ms) => { now += ms; }, make };
}
function withHand(frame) {
  const data = Uint8ClampedArray.from(frame.data);
  for (let y = Math.floor(frame.height * 0.2); y < frame.height * 0.75; y += 1) {
    for (let x = Math.floor(frame.width * 0.25); x < frame.width * 0.8; x += 1) {
      const i = (y * frame.width + x) * 4;
      data[i] = 214; data[i + 1] = 160; data[i + 2] = 130;
    }
  }
  return { data, width: frame.width, height: frame.height };
}
const black = (frame) => ({ data: new Uint8ClampedArray(frame.data.length).fill(0).map((v, i) => (i % 4 === 3 ? 255 : 0)), width: frame.width, height: frame.height });
const visit = [
  { at: { x: -60, y: 40 }, lean: { x: 0, y: -0.2 }, spin: 0.3 },
  { at: { x: 95, y: -30 }, lean: { x: -0.05, y: -0.3 }, spin: 1.7 },
  { at: { x: 10, y: 120 }, lean: { x: 0.1, y: -0.15 }, spin: 2.5 },
];

test("watching with three cameras: three darts each read once, the hand is no dart, and the take-out says three", () => {
  const { views, renders } = rig3();
  const { detector, feed, wait } = watch(views);
  assert.deepEqual(feed(renders.map((r) => r([]))).map((e) => e.type), ["ready"]);
  assert.deepEqual(feed(renders.map((r) => r([])), 5), [], "noise alone is nothing");
  const read = [];
  visit.forEach((_, k) => {
    for (const e of feed(renders.map((r) => r(visit.slice(0, k + 1))), 6)) if (e.type === "dart") read.push(e);
    wait(1500);
  });
  assert.deepEqual(read.map((e) => e.label), visit.map(labelOf));
  read.forEach((e) => assert.equal(e.readings.length, 3, "each dart carries all three cameras' readings"));
  assert.equal(detector.darts, 3);
  const during = feed(renders.map((r) => withHand(r(visit))), 5);
  assert.equal(during.filter((e) => e.type === "dart").length, 0, during.map((e) => e.type).join(","));
  const after = feed(renders.map((r) => r([])), 8);
  const out = after.find((e) => e.type === "takeout");
  assert.ok(out, after.map((e) => e.type).join(","));
  assert.equal(out.darts, 3);
});

test("a third camera that goes black (covered, or unplugged mid-game) doesn't stop the other two reading", () => {
  const { views, renders } = rig3();
  const { feed, wait } = watch(views);
  // The third camera is covered from the start: its picture never changes.
  const frames = (darts) => renders.map((r, i) => (i === 2 ? black(r([])) : r(darts)));
  feed(frames([]), 3);
  const read = [];
  visit.forEach((_, k) => {
    for (const e of feed(frames(visit.slice(0, k + 1)), 6)) if (e.type === "dart") read.push(e.label);
    wait(1500);
  });
  assert.deepEqual(read, visit.map(labelOf), "the two that see read every dart");
});

test("one of three cameras flickering badly (a cheap module in poor light) doesn't make darts out of nothing", () => {
  const { views, renders } = rig3();
  const { feed } = watch(views);
  let seed = 1;
  const noisy = (frame) => {
    const data = Uint8ClampedArray.from(frame.data), random = S.rng(seed++);
    for (let i = 0; i < data.length; i += 4) if (random() < 1 / 40) data[i + ((random() * 3) | 0)] += (random() * 2 - 1) * 60;
    return { data, width: frame.width, height: frame.height };
  };
  const frames = (darts) => () => renders.map((r, i) => (i === 2 ? noisy(r(darts)) : r(darts)));
  feed(frames([]), 1);
  const idle = feed(frames([]), 40);
  assert.equal(idle.filter((e) => e.type === "dart").length, 0, "no darts from flicker: " + idle.map((e) => e.type).join(","));
  const dart = visit[1];
  const got = feed(frames([dart]), 10).filter((e) => e.type === "dart");
  assert.equal(got.length, 1);
  assert.equal(got[0].label, labelOf(dart));
});

test("the third camera's picture finds its own board with no taps, the 20 the right way up", () => {
  const cam = S.camera({ pos: POSITIONS[2], width: 1280, height: 720, hfov: 78 });
  const full = { crop: { sx: 0, sy: 0, sw: cam.width, sh: cam.height }, width: cam.width, height: cam.height };
  const still = S.renderer(cam, full, { noise: 3, seed: 5, smooth: 3 })([]);
  const cal = V.autoCalibrate(still);
  assert.ok(cal && cal.auto, "calibrated");
  const m = V.mapper(cal);
  for (const [x, y] of [[0, -103], [0, 0], [103, 0], [-60, 60]]) {
    const p = cam.project({ x, y, z: 0 }), b = m.toBoard(p.x, p.y);
    assert.ok(Math.hypot(b.x * S.R - x, b.y * S.R - y) < 1.5, `(${x}, ${y}) maps to (${(b.x * S.R).toFixed(1)}, ${(b.y * S.R).toFixed(1)})`);
  }
});

// --- the camera station with three cameras ---------------------------------------------------------------

test("up to three cameras: MAX_CAMERAS, and every order of three tried for the swap check", () => {
  assert.equal(C.MAX_CAMERAS, 3);
  const all = C.orders(3);
  assert.equal(all.length, 6);
  assert.deepEqual(all[0], [0, 1, 2], "the order as saved first");
  assert.equal(new Set(all.map(String)).size, 6, "no order twice");
  assert.deepEqual(C.orders(2), [[0, 1], [1, 0]]);
  assert.deepEqual(C.orders(1), [[0]]);
});

test("three cameras of one model come back in any order: each calibration finds its own camera", () => {
  const at = (shift) => ({ refined: { shift } });
  // Calibration i fits camera j only when j is where it really is now.
  const plugged = (now) => (i, j) => (now[i] === j ? at(0.3 + i * 0.1) : null);
  for (const now of C.orders(3)) {
    const calls = [];
    const fitAt = (i, j) => { calls.push([i, j]); return plugged(now)(i, j); };
    const best = C.bestOrder(3, fitAt);
    assert.deepEqual(best.order, now, `plugged in as ${now}`);
    assert.equal(best.swapped, now.join() !== "0,1,2");
    assert.ok(best.fits.every(Boolean), "all fit the way chosen");
    assert.ok(calls.length <= 9, "each calibration tried on each camera once at most");
    assert.equal(new Set(calls.map(String)).size, calls.length, "never the same match twice");
  }
});

test("three cameras: left as saved unless another order fits clearly better", () => {
  const at = (shift) => ({ refined: { shift } });
  // All three fit as saved.
  let best = C.bestOrder(3, (i, j) => (i === j ? at(0.4) : at(0.5)));
  assert.equal(best.swapped, false);
  // One blocked (someone in front of it), the other two as saved: leave them.
  best = C.bestOrder(3, (i, j) => (i === j ? (i === 2 ? null : at(0.3)) : null));
  assert.equal(best.swapped, false);
  // One knocked (followed, 9 mm), the others no better any other way: leave them.
  best = C.bestOrder(3, (i, j) => (i === j ? at(i === 0 ? 9 : 0.2) : i === 0 ? at(14) : null));
  assert.equal(best.swapped, false);
  // Nothing fits any way: leave them.
  best = C.bestOrder(3, () => null);
  assert.equal(best.swapped, false);
  // Two swapped, the third where it was.
  best = C.bestOrder(3, (i, j) => ([[0, 1], [1, 0], [2, 2]].some(([a, b]) => a === i && b === j) ? at(0.2) : null));
  assert.deepEqual(best.order, [1, 0, 2]);
  // Close together, they seem to fit each other's far off; their own fit near.
  best = C.bestOrder(3, (i, j) => (j === (i + 1) % 3 ? at(0.2) : at(17)));
  assert.deepEqual(best.order, [1, 2, 0]);
});

test("two cameras: the order check says exactly what otherWayFits always said", () => {
  const at = (shift) => ({ refined: { shift } });
  const cases = [
    [[null, null], [at(0.2), at(0.4)]], [[null, null], [at(0.2), null]], [[at(18), at(16)], [at(0.1), at(0.2)]],
    [[at(0.3), null], [null, null]], [[at(0.3), null], [null, at(0.6)]], [[at(9), at(0.2)], [at(17), at(14)]],
    [[at(9), at(0.2)], [null, null]], [[null, null], [null, null]],
  ];
  for (const [fits, tried] of cases) {
    const best = C.bestOrder(2, (i, j) => (i === j ? fits[i] : tried[i]));
    assert.equal(best.swapped, C.otherWayFits(fits, tried), JSON.stringify([fits, tried]));
    if (best.swapped) assert.deepEqual(best.order, [1, 0]);
  }
});

test("three saved cameras are found among those plugged in, never one camera for two", () => {
  const ov = "USB2.0 Camera: OV9732";
  const saved = [{ deviceId: "a", label: ov }, { deviceId: "b", label: ov }, { deviceId: "c", label: ov }];
  const ids = (list) => list.map((d) => (d ? d.deviceId : null));
  assert.deepEqual(ids(C.matchCameras(saved, [{ deviceId: "c", label: ov }, { deviceId: "a", label: ov }, { deviceId: "b", label: ov }])), ["a", "b", "c"]);
  assert.deepEqual(ids(C.matchCameras(saved, [{ deviceId: "x", label: ov }, { deviceId: "y", label: ov }, { deviceId: "z", label: ov }])), ["x", "y", "z"], "all new ids");
  assert.deepEqual(ids(C.matchCameras(saved, [{ deviceId: "b", label: ov }, { deviceId: "y", label: ov }])), ["y", "b", null], "one missing");
  assert.deepEqual(ids(C.matchCameras(saved, [{ deviceId: "i", label: "Integrated Camera" }])), [null, null, null]);
  // Two NexiGo and one OV9732: each by its own name.
  const mixed = [{ deviceId: "a", label: "NexiGo" }, { deviceId: "b", label: "NexiGo" }, { deviceId: "c", label: ov }];
  assert.deepEqual(ids(C.matchCameras(mixed, [{ deviceId: "q", label: ov }, { deviceId: "r", label: "NexiGo" }, { deviceId: "s", label: "NexiGo" }])), ["r", "s", "q"]);
});

test("three cameras missing: the message says how many of which", () => {
  const ov = "OV9732";
  const saved = [{ deviceId: "a", label: ov }, { deviceId: "b", label: ov }, { deviceId: "c", label: ov }];
  assert.match(C.missingError(saved, [null, null, null]).message, /aren't plugged in/);
  assert.match(C.missingError(saved, [{}, null, {}]).message, /1 of the 3 "OV9732" cameras isn't plugged in/);
  assert.match(C.missingError(saved, [{}, null, null]).message, /2 of the 3 "OV9732" cameras aren't plugged in/);
  // Two of one model, as before.
  assert.match(C.missingError(saved.slice(0, 2), [{}, null]).message, /Only one of the two "OV9732" cameras/);
  assert.equal(C.missingError(saved, [{}, null, {}]).missing, true);
});

// A Firestore stand-in with what board-camera.js uses (as in board-camera.test.cjs).
function fakeDb() {
  const docs = new Map();
  const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
  const merge = (a, b) => {
    const out = isMap(a) ? { ...a } : {};
    for (const [k, v] of Object.entries(b)) out[k] = isMap(v) && isMap(out[k]) ? merge(out[k], v) : v;
    return out;
  };
  const snap = (path) => ({ exists: docs.has(path), data: () => (docs.has(path) ? JSON.parse(JSON.stringify(docs.get(path))) : undefined) });
  const ref = (path) => ({
    get: async () => snap(path),
    set: async (data, opt) => { docs.set(path, opt && opt.merge ? merge(docs.get(path), data) : data); },
    onSnapshot(cb) { cb(snap(path)); return () => {}; },
    collection: (name) => ({ doc: (id) => ref(`${path}/${name}/${id}`) }),
  });
  return { collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }), docs, write: (p, d) => docs.set(p, d) };
}
const calN = (n) => ({ H: [n, 0, 0, 0, n, 0, 0, 0, 1], width: 1280, height: 720 });

test("choosing three cameras for the station keeps each one's calibration, and never more than three", async () => {
  const db = fakeDb();
  const ov = "OV9732";
  db.write("cameraStations/me", { uid: "me", setup: { version: 1, cameras: [1, 2, 3].map((n, i) => ({ deviceId: "abc"[i], label: ov, cal: calN(n) })) } });
  const st = C.createStation({ db, uid: "me", name: "Linux computer" });
  await st.choose([{ deviceId: "a", label: ov }, { deviceId: "b", label: ov }, { deviceId: "c", label: ov }]);
  let cams = db.docs.get("cameraStations/me").setup.cameras;
  assert.deepEqual(cams.map((c) => [c.deviceId, c.cal && c.cal.H[0]]), [["a", 1], ["b", 2], ["c", 3]], "all three kept");
  // A fourth is ignored.
  await st.choose([{ deviceId: "a", label: ov }, { deviceId: "b", label: ov }, { deviceId: "c", label: ov }, { deviceId: "d", label: ov }]);
  cams = db.docs.get("cameraStations/me").setup.cameras;
  assert.equal(cams.length, 3);
  // Camera 2 set to None: Camera 3 moves up, with its own calibration (found by its id).
  await st.choose([{ deviceId: "a", label: ov }, null, { deviceId: "c", label: ov }]);
  cams = db.docs.get("cameraStations/me").setup.cameras;
  assert.deepEqual(cams.map((c) => [c.deviceId, c.cal && c.cal.H[0]]), [["a", 1], ["c", 3]]);
  // Back to three with a camera of another model in third place: it starts with no calibration.
  await st.choose([{ deviceId: "a", label: ov }, { deviceId: "c", label: ov }, { deviceId: "w", label: "Integrated Camera" }]);
  cams = db.docs.get("cameraStations/me").setup.cameras;
  assert.deepEqual(cams.map((c) => [c.deviceId, c.cal ? c.cal.H[0] : null]), [["a", 1], ["c", 3], ["w", null]]);
});

test("two cameras chosen as before: the station's setup is exactly what it was", async () => {
  const db = fakeDb();
  db.write("cameraStations/me", { uid: "me", setup: { version: 1, cameras: [{ deviceId: "a", label: "NexiGo", cal: calN(1) }, { deviceId: "b", label: "NexiGo", cal: calN(2) }] } });
  const st = C.createStation({ db, uid: "me", name: "Linux computer" });
  await st.choose([{ deviceId: "a", label: "NexiGo" }, { deviceId: "b", label: "NexiGo" }, null]);
  const cams = db.docs.get("cameraStations/me").setup.cameras;
  assert.deepEqual(cams, [{ deviceId: "a", label: "NexiGo", cal: calN(1) }, { deviceId: "b", label: "NexiGo", cal: calN(2) }], "Camera 3 left at None changes nothing");
  // Plugged in again under new ids (the two of one model), as before: calibrations stay in place.
  await st.choose([{ deviceId: "x", label: "NexiGo" }, { deviceId: "y", label: "NexiGo" }]);
  assert.deepEqual(db.docs.get("cameraStations/me").setup.cameras.map((c) => [c.deviceId, c.cal.H[0]]), [["x", 1], ["y", 2]]);
});

// --- learning from games with three cameras --------------------------------------------------------------

test("learning reads kept darts again with all three cameras' pictures, and learns from bad settings", async () => {
  const L = require("../public/board-learn.js");
  const random = S.rng(11);
  const cams = POSITIONS.map((pos) => S.camera({ pos, width: 640, height: 360, hfov: 78 }));
  const views = cams.map((cam) => V.makeView(S.tapCalibration(cam, 0.5, random), 640, 360));
  const renders = cams.map((cam, i) => S.renderer(cam, views[i], { noise: 3, seed: 12 + i, shadow: 0.95 }));
  const empty = renders.map((r) => r([]));
  const r2 = S.rng(5), samples = [];
  for (let k = 0; k < 10; k += 1) {
    const dart = dartNear(r2, (r2() * 2 - 1) * 110, (r2() * 2 - 1) * 110, 0);
    const after = renders.map((r) => r([dart]));
    samples.push({ seq: k + 1, truth: labelOf(dart), views, frames: views.map((v, i) => [empty[i].data, after[i].data]) });
  }
  const { right, n } = await L.scoreSets([Object.assign({}, L.BASE)], samples);
  assert.equal(n, 10);
  assert.ok(right[0] >= 8, `the default settings read ${right[0]} of ${n} right with three cameras`);
  const result = await L.learn({ threshold: 120 }, () => samples);
  assert.ok(result.right > result.was, `reads ${result.right} right, ${result.was} before`);
  // A kept dart from before the third camera (two cameras' pictures) still reads.
  const two = samples.map((s) => Object.assign({}, s, { views: s.views.slice(0, 2), frames: s.frames.slice(0, 2) }));
  assert.ok((await L.scoreSets([Object.assign({}, L.BASE)], two)).right[0] >= 7, "two-camera darts kept from before");
});

test("the views a kept dart's three cameras had are rebuilt from what was kept", () => {
  const L = require("../public/board-learn.js");
  const { views } = rig3();
  const kept = views.map((v, i) => ({ deviceId: "dev" + i, cal: base().cams && S.tapCalibration(base().cams[i], 0, S.rng(1)), frame: [1280, 720], shared: false }));
  const rebuilt = L.viewsFor(kept);
  assert.equal(rebuilt.length, 3);
  rebuilt.forEach((v, i) => { assert.ok(v, `camera ${i + 1}`); assert.ok(v.width > 0 && v.height > 0); });
});
