// Double In and Double Out (Dec 14, 2026) in every 01 game: against the bot, against another player (the
// same engine, the second player's side is "bot"), and against the Invisible Man.
"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const E = require("../public/practice-engine.js");

const at = (label) => {
  if (label === "DB") return { x: 0, y: 0 };
  if (label === "SB") return { x: 0.08, y: 0 };
  if (label === "MISS") return { x: 1.2, y: 0 };
  return E.aimPoint(label.slice(1), label[0]);
};
const dart = (game, label) => E.throwDart(game, at(label));
function visit(game, labels) {
  const results = labels.map((label) => dart(game, label));
  return { results, done: game.visitDone ? E.endVisit(game) : null };
}

test("the options: off by default; Double In is kept by a game and comes back when it is played again", () => {
  const plain = E.createGame({ kind: "x01", startScore: 501 });
  assert.equal(plain.doubleIn, undefined);
  assert.equal(plain.doubleOut, true);
  assert.equal(E.isOpen(plain, "player"), true);
  const g = E.createGame({ kind: "x01", startScore: 301, doubleIn: true, doubleOut: false });
  assert.deepEqual([g.doubleIn, g.doubleOut, g.opened], [true, false, { player: false, bot: false }]);
  assert.deepEqual(E.gameOptions(g), { kind: "x01", startScore: 301, doubleOut: false, first: "player", doubleIn: true });
  assert.equal(E.createGame({ kind: "cricket", doubleIn: true }).doubleIn, undefined, "not for cricket");
});

test("Double In: nothing scores until a double; that double and every dart after it score; each side opens on its own", () => {
  const g = E.createGame({ kind: "x01", startScore: 501, doubleIn: true });
  let v = visit(g, ["T20", "T20", "S20"]);
  assert.deepEqual([v.done.scored, g.remaining.player], [0, 501], "no double: no score");
  // The other side (the bot, or the second player) is in the same boat.
  v = visit(g, ["D20", "T20", "S1"]);
  assert.equal(v.results[0].doubledIn, true);
  assert.deepEqual([v.done.scored, g.remaining.bot], [101, 400], "the double counts, and the darts after it");
  v = visit(g, ["S5", "D3", "T20"]);
  assert.deepEqual([v.done.scored, g.remaining.player], [66, 435], "the dart before the double doesn't count");
  v = visit(g, ["T20", "S20", "S1"]);
  assert.equal(v.done.scored, 81, "once in, everything counts");
  // The bull is a double.
  const b = E.createGame({ kind: "x01", startScore: 301, doubleIn: true });
  assert.equal(dart(b, "SB").hit.points, 25);
  assert.equal(b.remaining.player, 301, "the outer bull isn't a double");
  assert.equal(dart(b, "DB").doubledIn, true);
  assert.equal(b.remaining.player, 251);
});

test("Double In: taking a dart back takes the opening back with it", () => {
  const g = E.createGame({ kind: "x01", startScore: 501, doubleIn: true });
  dart(g, "D16");
  assert.equal(E.isOpen(g, "player"), true);
  E.undoDart(g);
  assert.equal(E.isOpen(g, "player"), false);
  assert.equal(g.remaining.player, 501);
  dart(g, "T20");
  assert.equal(g.remaining.player, 501);
});

test("Double Out: the finish must be a double; 1 or below 0 is a bust, back to the start of the visit", () => {
  const set = (left) => { const g = E.createGame({ kind: "x01", startScore: 501, doubleIn: true }); g.opened.player = true; g.remaining.player = left; g.visitStart = left; return g; };
  let g = set(40);
  assert.equal(dart(g, "S20").event, "ok");
  assert.equal(dart(g, "S20").event, "bust", "0 without a double");
  assert.equal(g.remaining.player, 40);
  g = set(41);
  assert.equal(dart(g, "S20").event, "ok");
  assert.equal(dart(g, "S20").event, "bust", "leaving 1");
  assert.equal(g.remaining.player, 41);
  g = set(30);
  assert.equal(dart(g, "T20").event, "bust", "below 0");
  g = set(36);
  assert.equal(dart(g, "D18").event, "win");
  g = set(50);
  assert.equal(dart(g, "DB").event, "win", "the bull finishes");
  // Double Out off: any dart finishes, and 1 is fine.
  const s = E.createGame({ kind: "x01", startScore: 501, doubleOut: false });
  s.remaining.player = 21; s.visitStart = 21;
  assert.equal(dart(s, "S20").event, "ok");
  assert.equal(dart(s, "S1").event, "win");
});

test("Double In on the keypad: a total is what scored from the double on; dart by dart, darts before the double are 0", () => {
  const g = E.createGame({ kind: "x01", startScore: 501, doubleIn: true });
  let r = E.enterVisit(g, 0);
  assert.deepEqual([r.event, E.isOpen(g, "player")], ["ok", false]);
  E.endVisit(g);
  assert.equal(E.canScoreVisit(171), true);
  assert.throws(() => E.enterVisit(g, 171), /Double In/, "three darts make 171, but not starting with a double (170 at most)");
  r = E.enterVisit(g, 100);
  assert.deepEqual([r.doubledIn, E.isOpen(g, "bot"), g.remaining.bot], [true, true, 401]);
  E.endVisit(g);
  assert.match(E.evaluateDarts(501, true, [5, 40, 60], true).error, /Double In/);
  assert.equal(E.evaluateDarts(501, true, [5, 40, 60], false).event, "ok", "once in, any dart");
  assert.throws(() => E.enterDarts(g, [57, 0, 0]), /Double In/);
  r = E.enterDarts(g, [0, 40, 60]);
  assert.deepEqual([r.score, g.remaining.player, E.isOpen(g, "player")], [100, 401, true]);
  // Against the Invisible Man, with one dart left: only a double can open.
  const lim = E.createGame({ kind: "x01", startScore: 501, doubleIn: true, limit: 1 });
  assert.throws(() => E.enterVisit(lim, 20 + 1), /Double In|cannot/);
  assert.equal(E.enterVisit(lim, 40).doubledIn, true);
});

test("the bot follows the options: it goes for a double first with Double In, and checks out on a double", () => {
  const g = E.createGame({ kind: "x01", startScore: 301, first: "bot", doubleIn: true, bot: { level: "pro" } });
  assert.deepEqual(E.botAim(g), { target: "20", ring: "D" }, "not open: the double first");
  g.opened.bot = true;
  assert.deepEqual(E.botAim(g), { target: "20", ring: "T" }, "open: scoring");
  // Whole games: the bot's first scoring dart is always a double, and every win ends on a double.
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const game = E.createGame({ kind: "x01", startScore: 301, first: "bot", doubleIn: true, bot: { level: "club" } });
    const rng = E.mulberry32(seed);
    let firstScoring = null, lastDart = null, guard = 0;
    while (!game.winner && guard++ < 2000) {
      if (game.turn === "bot") {
        const before = game.remaining.bot;
        const r = E.throwDart(game, E.botDart(game, "club", rng));
        lastDart = r.hit;
        if (!firstScoring && game.remaining.bot !== before) firstScoring = r.hit;
      } else dart(game, "MISS");
      if (game.visitDone && !game.winner) E.endVisit(game);
    }
    assert.equal(game.winner, "bot", "seed " + seed);
    assert.equal(firstScoring.ring, "D", "seed " + seed + ": opened on a double");
    assert.equal(lastDart.ring, "D", "seed " + seed + ": finished on a double");
  }
});

test("two players: each player needs their own double in; a correction replays with the same rules", () => {
  const g = E.createGame({ kind: "x01", startScore: 501, doubleIn: true });
  visit(g, ["D20", "T20", "T20"]);   // player 1 in: 160
  visit(g, ["T20", "T20", "T20"]);   // player 2: 180 thrown, not in, nothing
  assert.deepEqual(g.remaining, { player: 341, bot: 501 });
  const replay = E.replayVisits(E.gameOptions(g), g.visits);
  assert.equal(replay.dropped, 0);
  assert.deepEqual(replay.game.remaining, g.remaining);
  assert.deepEqual(replay.game.opened, { player: true, bot: false });
});
