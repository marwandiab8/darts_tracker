// node --test tests/cricket-board.test.cjs
// The Cricket scoreboard (Dec 19, 2026): darts entered by their name (the number, its D, its T, the
// bull, MISS) instead of where they landed. They score and are replayed like any dart, have no landing
// point, wait for ENTER, and ENTER's misses come off together when a turn is taken back.
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../public/practice-engine.js");

const tap = (game, label) => E.throwDart(game, E.labelPoint(label));
// ENTER, as the page does it: the darts not tapped are misses (marked as fill), then the turn passes.
function enter(game) {
  while (!game.visitDone && !game.winner) E.throwDart(game, E.labelPoint("MISS", true));
  return E.endVisit(game);
}
const turn = (game, labels) => { for (const l of labels) tap(game, l); return enter(game); };

test("every dart's name gives a point that scores as that dart", () => {
  const labels = ["MISS", "SB", "DB"];
  for (let n = 1; n <= 20; n += 1) for (const ring of "SDT") labels.push(ring + n);
  for (const label of labels) {
    const p = E.labelPoint(label);
    assert.equal(E.classify(p.x, p.y).label, label);
    assert.equal(p.k, 1);
    assert.equal(p.f, undefined);
  }
  assert.equal(E.labelPoint("MISS", true).f, 1);
  assert.equal(E.classify(E.labelPoint("nonsense").x, E.labelPoint("nonsense").y).label, "MISS");
});

test("a tapped dart scores like any other, and is kept without a landing point", () => {
  const game = E.createGame({ kind: "cricket" });
  const r = tap(game, "T20");
  assert.equal(r.hit.label, "T20");
  assert.equal(game.marks.player[20], 3);
  assert.deepEqual(game.darts.player, [{ s: "T20" }]);
  assert.deepEqual(game.visitDarts, ["T20"]);
  assert.equal(game.visitInput.pts[0].k, 1);
  // A dart tapped on the dartboard (or from the cameras) keeps its place.
  E.throwDart(game, E.aimPoint("19", "S"));
  assert.ok(Number.isFinite(game.darts.player[1].x) && Number.isFinite(game.darts.player[1].y));
  assert.equal(game.visitInput.pts[1].k, undefined);
});

test("only a visit whose last dart was tapped on the scoreboard waits for ENTER", () => {
  const game = E.createGame({ kind: "cricket" });
  assert.equal(E.keyedLast(game), false);
  tap(game, "S20");
  assert.equal(E.keyedLast(game), true);
  E.throwDart(game, E.aimPoint("20", "S"));
  assert.equal(E.keyedLast(game), false, "a dart from the dartboard or the cameras passes by itself");
  tap(game, "S20");
  assert.equal(game.visitDone, true);
  assert.equal(E.keyedLast(game), true);
  E.endVisit(game);
  assert.equal(E.keyedLast(game), false);
  assert.equal(E.keyedLast(E.createGame({ kind: "x01" })), false);
});

test("the game plays again from what was entered: marks, points and no landing points", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["T20", "S19"]);
  turn(game, ["D20"]);
  turn(game, ["S20", "S20", "S20"]);
  turn(game, []);
  const again = E.replayVisits(E.gameOptions(game), game.visits);
  assert.equal(again.error, undefined);
  assert.deepEqual(again.game.marks, game.marks);
  assert.deepEqual(again.game.points, { player: 60, bot: 0 });
  assert.deepEqual(again.game.darts, game.darts);
  assert.ok(again.game.darts.player.every((d) => d.x === undefined));
  assert.deepEqual(again.game.visits.map((v) => v.darts.join(" ")), ["T20 S19 MISS", "D20 MISS MISS", "S20 S20 S20", "MISS MISS MISS"]);
});

test("Undo after ENTER opens the turn again as it was before ENTER", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["T20", "S19"]); // one miss filled in
  let r = E.stepBack(game, ["player", "bot"]);
  assert.deepEqual(r, { kind: "visit", removed: 0 });
  assert.equal(game.turn, "player");
  assert.deepEqual(game.visitDarts, ["T20", "S19"], "the two darts that were tapped, without ENTER's miss");
  assert.equal(game.visitDone, false);
  r = E.stepBack(game, ["player", "bot"]);
  assert.equal(r.kind, "dart");
  assert.deepEqual(game.visitDarts, ["T20"]);
});

test("Undo after ENTER with nothing tapped takes the whole empty turn back", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["S20"]);
  turn(game, []);
  E.stepBack(game, ["player", "bot"]);
  assert.equal(game.turn, "bot");
  assert.deepEqual(game.visitDarts, []);
  assert.equal(game.visits.length, 1);
});

test("Undo after ENTER on three tapped darts: all three, waiting for ENTER again", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["S20", "S20", "S20"]);
  E.stepBack(game, ["player", "bot"]);
  assert.deepEqual(game.visitDarts, ["S20", "S20", "S20"]);
  assert.equal(game.visitDone, true);
  assert.equal(E.keyedLast(game), true);
  assert.equal(game.marks.player[20], 3);
});

test("Undo across a turn of darts that landed on the dartboard still takes its last dart off", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  for (const l of ["20", "20", "19"]) E.throwDart(game, E.aimPoint(l, "S"));
  E.endVisit(game);
  E.stepBack(game, ["player", "bot"]);
  assert.deepEqual(game.visitDarts, ["S20", "S20"]);
});

test("a tapped dart that is fixed still has no landing point", () => {
  const game = E.createGame({ kind: "cricket" });
  tap(game, "T18"); tap(game, "S17");
  const r = E.fixVisitDart(game, 0, { x: E.aimPoint("18", "S").x, y: E.aimPoint("18", "S").y });
  assert.equal(r.error, undefined);
  assert.deepEqual(game.visitDarts, ["S18", "S17"]);
  assert.equal(game.marks.player[18], 1);
  assert.deepEqual(game.darts.player, [{ s: "S18" }, { s: "S17" }]);
  // A dart with a landing point keeps one.
  const g2 = E.createGame({ kind: "cricket" });
  E.throwDart(g2, E.aimPoint("18", "T"));
  E.fixVisitDart(g2, 0, E.aimPoint("18", "S"));
  assert.ok(Number.isFinite(g2.darts.player[0].x));
});

test("tapped darts are not drawn on the board in Board mode", () => {
  const game = E.createGame({ kind: "cricket" });
  tap(game, "T20"); E.throwDart(game, E.aimPoint("19", "S"));
  let v = E.visitView(game);
  assert.equal(v.darts[0].x, undefined);
  assert.ok(Number.isFinite(v.darts[1].x));
  assert.equal(v.darts[0].sub, "3 marks, closed");
  tap(game, "MISS");
  const visit = E.endVisit(game);
  v = E.visitView(game, visit);
  assert.equal(v.darts[0].x, undefined, "nor once the turn is over");
  assert.ok(Number.isFinite(v.darts[1].x));
  assert.equal(v.darts[2].x, undefined);
});

test("the scoreboard's rows: marks, dead numbers, and who scores on what", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["T20", "S19"]);
  turn(game, ["T20", "D18"]);
  const rows = E.cricketBoard(game);
  assert.deepEqual(rows.map((r) => r.name), ["20", "19", "18", "17", "16", "15", "Bull"]);
  const by = Object.fromEntries(rows.map((r) => [r.n, r]));
  assert.deepEqual([by[20].player, by[20].bot, by[20].dead, by[20].scorer], [3, 3, true, null]);
  assert.deepEqual([by[19].player, by[19].bot, by[19].dead, by[19].scorer], [1, 0, false, null]);
  assert.deepEqual([by[18].player, by[18].bot, by[18].dead, by[18].scorer], [0, 2, false, null]);
  turn(game, ["D19"]);
  assert.equal(E.cricketBoard(game).find((r) => r.n === 19).scorer, "player");
  turn(game, ["S18", "DB", "SB"]);
  const after = Object.fromEntries(E.cricketBoard(game).map((r) => [r.n, r]));
  assert.equal(after[18].scorer, "bot");
  assert.deepEqual([after[25].bot, after[25].scorer], [3, "bot"]);
});

test("a whole game on the scoreboard: closed out and ahead on points wins on the last tap", () => {
  const game = E.createGame({ kind: "cricket", first: "player" });
  turn(game, ["T20", "T19", "T18"]);
  turn(game, []);
  turn(game, ["T17", "T16", "T15"]);
  turn(game, []);
  tap(game, "DB");
  assert.equal(game.winner, null);
  const r = tap(game, "SB");
  assert.equal(r.event, "win");
  assert.equal(game.winner, "player");
  const s = E.summarize(game);
  assert.equal(s.player.marks, 21);
  assert.equal(s.player.darts, 8);
});
