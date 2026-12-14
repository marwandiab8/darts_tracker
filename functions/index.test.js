const assert = require("node:assert/strict");
const test = require("node:test");
const { _test } = require("./index");

test("maps a saved session to a Time Left darts record", () => {
  const item = _test.mapSessionToTimeLeft({
    uid: "user1",
    timestamp: "2028-07-25 19:30",
    mode: "standard",
    total: 12,
    entry: {
      "20": ["T", "D", "S"],
      "19": ["-", "S", "-"],
      BULL: ["B", "-", "-"],
    },
  }, "session1");

  assert.equal(item.dateId, "2028-07-25");
  assert.equal(item.sourceApp, "DartstRacker2026");
  assert.equal(item.category, "dartsRecord");
  assert.equal(item.sourceDocumentPath, "sessions/session1");
  assert.equal(item.sourceProjectId, "1:151826966768:web:a409ac8d409bf0f796ba35");
  assert.equal(item.metadata.total, 12);
  assert.equal(item.metadata.targetSummaries.find((row) => row.target === "20").score, 6);
});

test("a timed session goes to Time Left with its time; an untimed one stays untimed", () => {
  const timed = _test.mapSessionToTimeLeft({ timestamp: "2026-10-12 19:30", total: 30, entry: {}, durationSec: 1265 }, "s-timed");
  assert.equal(timed.durationSeconds, 1265);
  assert.equal(timed.metadata.durationSec, 1265);
  assert.equal(timed.capturedAt, "2026-10-12 19:30", "timed from when the session started");
  const untimed = _test.mapSessionToTimeLeft({ timestamp: "2026-10-12 19:30", total: 30, entry: {} }, "s-untimed");
  assert.equal(untimed.durationSeconds, undefined);
  assert.equal(_test.mapSessionToTimeLeft({ timestamp: "2026-10-12 19:30", total: 3, entry: {}, durationSec: 999999 }, "s").durationSeconds, 86400, "clamped");
});

test("omits dateId when the saved session has no reliable date", () => {
  const item = _test.mapSessionToTimeLeft({ total: 4, entry: {} }, "session2");
  assert.equal(item.dateId, undefined);
});

// --- who a session may be forwarded for ---------------------------------------------------

test("only the configured owner's sessions are forwarded", () => {
  assert.equal(_test.isOwnerSession({ uid: "owner-1", total: 3 }, "owner-1"), true);
  assert.equal(_test.isOwnerSession({ uid: "someone-else" }, "owner-1"), false);
  assert.equal(_test.isOwnerSession({}, "owner-1"), false);
  assert.equal(_test.isOwnerSession(null, "owner-1"), false);
});

test("nothing is forwarded when no owner is configured (fails closed)", () => {
  assert.equal(_test.isOwnerSession({ uid: "owner-1" }, ""), false);
  assert.equal(_test.isOwnerSession({ uid: "" }, ""), false);
  assert.equal(_test.isOwnerSession({ uid: undefined }, undefined), false);
});

// --- the backfill endpoint's login --------------------------------------------------------

function verifier(map) {
  const calls = [];
  const verifyIdToken = async (token) => {
    calls.push(token);
    if (!(token in map)) throw new Error("bad token");
    return map[token];
  };
  return { verifyIdToken, calls };
}

test("backfill refuses to run when no owner is configured", async () => {
  const { verifyIdToken, calls } = verifier({});
  const result = await _test.authorizeBackfill({ authorization: "Bearer x", verifyIdToken, ownerUid: "" });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(calls.length, 0);
});

test("backfill needs a bearer token, and does not verify anything without one", async () => {
  const { verifyIdToken, calls } = verifier({});
  for (const authorization of [undefined, "", "Basic abc", "Bearer", "Bearer   "]) {
    const result = await _test.authorizeBackfill({ authorization, verifyIdToken, ownerUid: "owner-1" });
    assert.equal(result.ok, false, String(authorization));
    assert.equal(result.status, 401);
  }
  assert.equal(calls.length, 0);
});

test("backfill rejects a token that is not a valid sign-in for this project", async () => {
  const { verifyIdToken } = verifier({});
  const result = await _test.authorizeBackfill({ authorization: "Bearer not-a-real-token", verifyIdToken, ownerUid: "owner-1" });
  assert.deepEqual([result.ok, result.status], [false, 401]);
});

test("backfill rejects a signed-in user who is not the owner", async () => {
  const { verifyIdToken } = verifier({ stranger: { uid: "stranger-1" } });
  const result = await _test.authorizeBackfill({ authorization: "Bearer stranger", verifyIdToken, ownerUid: "owner-1" });
  assert.deepEqual([result.ok, result.status], [false, 403]);
});

test("backfill accepts the owner's sign-in, whatever the case of 'Bearer'", async () => {
  const { verifyIdToken } = verifier({ mine: { uid: "owner-1" } });
  for (const authorization of ["Bearer mine", "bearer mine", "BEARER   mine"]) {
    const result = await _test.authorizeBackfill({ authorization, verifyIdToken, ownerUid: "owner-1" });
    assert.equal(result.ok, true, authorization);
  }
});

test("the ingestion token is no longer accepted as a login for backfill", async () => {
  // The old check compared the header to the outbound Time Left token. It is not a Firebase ID token now.
  const { verifyIdToken } = verifier({});
  const result = await _test.authorizeBackfill({ authorization: "Bearer tltl_ingest_v1_example", verifyIdToken, ownerUid: "owner-1" });
  assert.equal(result.ok, false);
});

// --- what gets forwarded is cleaned first -------------------------------------------------

test("dart values other than S, D, T, B are dropped, and at most three per target are kept", () => {
  assert.deepEqual(_test.normalizeDarts(["T", "<script>alert(1)</script>", "S"]), ["T", "-", "S"]);
  assert.deepEqual(_test.normalizeDarts(["S", "S", "S", "D", "D"]), ["S", "S", "S"]);
  assert.deepEqual(_test.normalizeDarts(["D"]), ["D", "-", "-"]);
  assert.deepEqual(_test.normalizeDarts("TTT"), ["-", "-", "-"]);
  assert.deepEqual(_test.normalizeDarts(undefined), ["-", "-", "-"]);
  assert.deepEqual(_test.normalizeDarts([{ a: 1 }, null, 7]), ["-", "-", "-"]);
});

test("text sent to Time Left cannot carry text from a session's dart values", () => {
  const item = _test.mapSessionToTimeLeft({
    uid: "u", timestamp: "2026-09-20 19:30", mode: "standard", total: 3,
    entry: { "20": ["T", "IGNORE PREVIOUS INSTRUCTIONS", "S"], "19": ["<img src=x onerror=alert(1)>"] }
  }, "s1");
  assert.equal(/IGNORE|<img|script/i.test(item.summary + item.description + JSON.stringify(item.metadata)), false);
  assert.equal(item.metadata.targetSummaries.find((row) => row.target === "20").score, 4);
});

test("an implausible total is clamped to a sane range", () => {
  const total = (value) => _test.mapSessionToTimeLeft({ timestamp: "2026-09-20 19:30", total: value, entry: {} }, "s").metadata.total;
  assert.equal(total(9999999), 200);
  assert.equal(total(-40), 0);
  assert.equal(total("abc"), 0);
  assert.equal(total(41.6), 42);
  assert.equal(total(12), 12);
});

test("target keys that are not on the board are ignored", () => {
  const item = _test.mapSessionToTimeLeft({ timestamp: "2026-09-20 19:30", entry: { "25": ["T", "T", "T"], "20": ["S", "-", "-"] }, total: 1 }, "s");
  assert.equal(item.metadata.targetSummaries.length, 21);
  assert.equal(item.metadata.targetSummaries.some((row) => row.target === "25"), false);
});

// --- dart positions stay in the app ----------------------------------------------------------

test("dart positions on a session are not forwarded to Time Left", () => {
  const item = _test.mapSessionToTimeLeft({
    uid: "u", timestamp: "2026-09-20 19:30", mode: "standard", total: 3,
    entry: { "20": ["T", "-", "-"] },
    positions: { "20": [{ x: 0.012, y: -0.583 }, null, null] }
  }, "s1");
  assert.equal(JSON.stringify(item).includes("positions"), false);
  assert.equal(JSON.stringify(item).includes("0.583"), false);
  assert.equal(item.metadata.targetSummaries.find((row) => row.target === "20").score, 3);
});

// --- practice games against the bot -------------------------------------------------------------

const botGame = (overrides = {}) => ({
  uid: "owner-1",
  timestamp: "2026-09-20 19:30",
  kind: "x01",
  startScore: 501,
  doubleOut: true,
  rank: "club",
  result: "won",
  playerAvg: 54.237,
  botAvg: 47.9,
  playerScore: 0,
  botScore: 120,
  rounds: 15,
  durationSec: 612,
  playerDarts: Array.from({ length: 45 }, () => ({ x: 0, y: -0.58, s: "T20" })),
  botDarts: Array.from({ length: 42 }, () => ({ x: 0.1, y: 0.2, s: "S5" })),
  ...overrides,
});

test("a bot game against the real-board bot, in a match, says so in its summary (the title stays)", () => {
  const item = _test.mapBotGameToTimeLeft(botGame({ botModel: 2, botTarget: 58, botStyle: "grinder", ladder: true, leg: 2, legsToWin: 3, matchId: "m1" }), "game9");
  assert.equal(item.title, "Bot practice: 501 vs Club (won)");
  assert.match(item.summary, /45 darts thrown\. The bot plays at about 58, a steady grinder \(the ladder\)\. Leg 2 of a first-to-3 match\.$/);
  assert.equal(item.metadata.botTarget, 58);
  assert.equal(item.metadata.leg, 2);
  const plain = _test.mapBotGameToTimeLeft(botGame({ botStyle: "<b>", leg: 99 }), "game10");
  assert.match(plain.summary, /45 darts thrown\.$/, "nothing made up from bad fields");
});

test("an Invisible Man leg says so: its dart limit in the title and summary, no bot", () => {
  const leg = (o) => { const g = botGame({ dartLimit: 27, limitAuto: true, botDarts: [], botAvg: 0, botScore: 501, playerDarts: Array.from({ length: 24 }, () => ({ s: "T20" })), ...o }); delete g.rank; return g; };
  const item = _test.mapBotGameToTimeLeft(leg(), "im1");
  assert.equal(item.title, "Invisible Man: 501 in 27 darts (won)");
  assert.match(item.summary, /^Won 501 against the Invisible Man: check out within 27 darts \(the limit moves with you\)\. Your three-dart average 54\.24\. 24 darts thrown\.$/);
  assert.equal(item.metadata.practiceType, "invisibleMan");
  assert.equal(item.metadata.dartLimit, 27);
  assert.equal(item.metadata.limitAuto, true);
  assert.equal(item.metadata.rank, null);
  assert.equal(item.sourceCollection, "botGames");
  const fixed = _test.mapBotGameToTimeLeft(leg({ limitAuto: undefined, result: "lost", leg: 2, legsToWin: 3 }), "im2");
  assert.equal(fixed.title, "Invisible Man: 501 in 27 darts (lost)");
  assert.match(fixed.summary, /^Lost 501 against the Invisible Man: check out within 27 darts\. .*Leg 2 of a first-to-3 match\.$/);
  const odd = _test.mapBotGameToTimeLeft(leg({ dartLimit: 500 }), "im3");
  assert.equal(odd.title, "Bot practice: 501 vs Club (won)", "a limit out of range is ignored");
});

test("maps a bot game to a Time Left darts record, without the dart positions", () => {
  const item = _test.mapBotGameToTimeLeft(botGame(), "game1");
  assert.equal(item.dateId, "2026-09-20");
  assert.equal(item.sourceApp, "DartstRacker2026");
  assert.equal(item.category, "dartsRecord");
  assert.equal(item.sourceCollection, "botGames");
  assert.equal(item.sourceDocumentPath, "botGames/game1");
  assert.equal(item.sourceProjectId, "1:151826966768:web:a409ac8d409bf0f796ba35");
  assert.equal(item.visibility, "ownerOnly");
  assert.equal(item.title, "Bot practice: 501 vs Club (won)");
  assert.match(item.summary, /^Won 501 against the Club bot\. Your three-dart average 54\.24 against 47\.9\. 45 darts thrown\.$/);
  assert.equal(item.metadata.practiceType, "bot");
  assert.equal(item.metadata.playerAvg, 54.24);
  assert.equal(item.metadata.playerDarts, 45);
  assert.equal(item.metadata.botDarts, 42);
  assert.equal(JSON.stringify(item).includes('"y":-0.58'), false, "positions are not forwarded");
});

test("describes cricket and unfinished games, and a straight-out x01 game", () => {
  const cricket = _test.mapBotGameToTimeLeft(botGame({ kind: "cricket", startScore: undefined, doubleOut: undefined, rank: "pro", result: "lost", playerAvg: 2.1, botAvg: 3.4 }), "g2");
  assert.equal(cricket.title, "Bot practice: Cricket vs Pro (lost)");
  assert.match(cricket.summary, /^Lost Cricket against the Pro bot\. Your marks per round 2\.1 against 3\.4/);
  assert.equal(cricket.metadata.startScore, null);
  const unfinished = _test.mapBotGameToTimeLeft(botGame({ result: "abandoned", startScore: 301, doubleOut: false, playerDarts: [] }), "g3");
  assert.equal(unfinished.title, "Bot practice: 301 straight out vs Club (abandoned)");
  assert.match(unfinished.summary, /^Unfinished 301 straight out against the Club bot\.$/);
});

test("a bot game's contents are treated as untrusted", () => {
  const item = _test.mapBotGameToTimeLeft(
    botGame({ rank: "<script>", result: "cheated", kind: "poker", startScore: 99999, playerAvg: "a lot", botAvg: 1e9, playerDarts: "many", durationSec: -5, timestamp: "2026-09-20 19:30" }),
    "g4"
  );
  assert.equal(item.metadata.rank, "club");
  assert.equal(item.metadata.result, "abandoned");
  assert.equal(item.metadata.kind, "x01");
  assert.equal(item.metadata.startScore, null);
  assert.equal(item.metadata.playerAvg, null);
  assert.equal(item.metadata.botAvg, 300);
  assert.equal(item.metadata.playerDarts, 0);
  assert.equal(item.metadata.durationSec, 0);
  assert.equal(item.title.includes("<"), false);
});

// --- JDC Challenge rounds -----------------------------------------------------------------------

const challengeGame = (overrides = {}) => ({
  uid: "owner-1", timestamp: "2026-10-05 20:00", total: 1441, part1: 552, part2: 350, part3: 539,
  trebles: 9, shanghais: 3, doublesHit: 7, darts: Array(57).fill(1), durationSec: 640, ...overrides,
});

test("a JDC Challenge round becomes a timed Darts practice item with its score", () => {
  const item = _test.mapChallengeGameToTimeLeft(challengeGame(), "c1");
  assert.equal(item.dateId, "2026-10-05");
  assert.equal(item.sourceCollection, "challengeGames");
  assert.equal(item.sourceDocumentPath, "challengeGames/c1");
  assert.equal(item.title, "JDC Challenge: 1441 / 3330");
  assert.equal(item.summary, "Scored 1441 of 3330 in the JDC Challenge: Shanghai 10-15 552, doubles 350 (7 of 21 hit), Shanghai 15-20 539. 3 Shanghais, 9 trebles. 57 darts thrown.");
  assert.deepEqual([item.eventType, item.activityFamily, item.durationSeconds], ["darts_practice", "darts", 640]);
  assert.deepEqual(item.metrics, { darts: 57, score: 1441, doublesHit: 7, trebles: 9, shanghais: 3 });
  assert.equal(item.metadata.practiceType, "jdcChallenge");
  assert.equal(JSON.stringify(item).includes("[1,1,1"), false, "the darts themselves are not forwarded");
});

test("a challenge round's contents are treated as untrusted", () => {
  const item = _test.mapChallengeGameToTimeLeft(challengeGame({ total: 1e9, part2: -4, doublesHit: "lots", trebles: 99, darts: "many", durationSec: -1 }), "c2");
  assert.equal(item.metadata.total, 3330);
  assert.equal(item.metadata.part2, 0);
  assert.equal(item.metadata.doublesHit, null);
  assert.equal(item.metadata.trebles, 36);
  assert.equal(item.metadata.darts, 0);
  assert.equal(item.durationSeconds, undefined);
});

test("the owner's challenge round is sent once; someone else's isn't", async () => {
  const sent = await runForward(challengeGame(), { collectionName: "challengeGames", mapItem: _test.mapChallengeGameToTimeLeft });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.item ? sent[0].body.item.sourceCollection : sent[0].body.sourceCollection, "challengeGames");
  assert.equal((await runForward(challengeGame({ uid: "someone" }), { collectionName: "challengeGames", mapItem: _test.mapChallengeGameToTimeLeft })).length, 0);
});

// --- what the triggers send ---------------------------------------------------------------------

async function runForward(document, { ownerUid = "owner-1", deleted = false, collectionName = "botGames", mapItem = _test.mapBotGameToTimeLeft } = {}) {
  const env = { DARTS_OWNER_UID: ownerUid, TIME_LEFT_SINGLE_INGEST_ENDPOINT: "https://example.test/ingest", TIME_LEFT_CALENDAR_ID: "cal", TIME_LEFT_CONNECTION_ID: "conn", TIME_LEFT_INGESTION_TOKEN: "test-token", DARTS_ALLOWED_SOURCE_PROJECT_IDS: "" };
  const saved = {};
  for (const key of Object.keys(env)) { saved[key] = process.env[key]; process.env[key] = env[key]; }
  const realFetch = global.fetch;
  const sent = [];
  global.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body), authorization: init.headers.Authorization }); return { ok: true, text: async () => "{}" }; };
  try {
    const snap = (data) => ({ exists: data !== null, data: () => data });
    await _test.forwardOwnerDocument({
      event: { params: { gameId: "g1", sessionId: "g1" }, data: { before: snap(deleted ? document : null), after: snap(deleted ? null : document) } },
      collectionName,
      idParam: collectionName === "botGames" ? "gameId" : "sessionId",
      mapItem,
    });
  } finally {
    global.fetch = realFetch;
    for (const key of Object.keys(env)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
  return sent;
}

test("the owner's bot game is sent to Time Left once, with the token", async () => {
  const sent = await runForward(botGame());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.item.sourceDocumentPath, "botGames/g1");
  assert.equal(sent[0].body.item.syncStatus, "active");
  assert.equal(sent[0].authorization, "Bearer test-token");
});

test("someone else's bot game is never sent", async () => {
  assert.equal((await runForward(botGame({ uid: "someone-else" }))).length, 0);
  assert.equal((await runForward(botGame(), { ownerUid: "" })).length, 0);
});

test("deleting a bot game tells Time Left it is gone", async () => {
  const sent = await runForward(botGame(), { deleted: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.item.syncStatus, "deletedFromSource");
});

test("saved sessions still go through the same path", async () => {
  const sent = await runForward({ uid: "owner-1", timestamp: "2026-09-20 19:30", mode: "standard", total: 9, entry: {} }, { collectionName: "sessions", mapItem: _test.mapSessionToTimeLeft });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.item.sourceDocumentPath, "sessions/g1");
});

// --- emailing the result of a game between two players ----------------------------------------------

const versusGame = (overrides = {}) => ({
  uid: "owner-1", timestamp: "2026-09-20 19:30", kind: "x01", startScore: 501, doubleOut: true, first: "player", result: "won",
  durationSec: 905, rounds: 14, playerName: "Alex", playerEmail: "alex@example.com", opponentName: "Sam", opponentEmail: "sam@example.org",
  playerAvg: 55.55, opponentAvg: 48.1, playerScore: 0, opponentScore: 96,
  playerDarts: new Array(40).fill({ x: 0, y: 0, s: "T20" }), opponentDarts: new Array(39).fill({ x: 0, y: 0, s: "S5" }),
  log: [{ w: "p", t: "60" }, { w: "o", t: "45" }, { w: "p", t: "180" }, { w: "o", t: "Bust" }], ...overrides,
});

function fakeTransport(failOn) {
  const sent = [];
  return { sent, sendMail: async (message) => { if (failOn && message.to === failOn) throw new Error("550 mailbox unavailable hunter2"); sent.push(message); return {}; } };
}
const mailConfig = { user: "me@gmail.com", pass: "hunter2", from: "Darts <me@gmail.com>" };

test("the result email names the winner, the game and each player's numbers", () => {
  const mail = _test.buildVersusEmail(versusGame(), "https://dartstracker2026.web.app");
  assert.equal(mail.subject, "Darts: Alex beat Sam at 501");
  assert.match(mail.text, /^Alex won!/);
  assert.match(mail.text, /501, 2026-09-20 19:30 · 14 rounds · 15 min/);
  assert.match(mail.text, /Alex: 3-dart average 55\.6, 40 darts, left 0, best visit 180/);
  assert.match(mail.text, /Sam: 3-dart average 48\.1, 39 darts, left 96, best visit 45/);
  assert.match(mail.text, /1\. Alex 60 · Sam 45/);
  assert.match(mail.text, /2\. Alex 180 · Sam Bust/);
  assert.match(mail.text, /Play again: https:\/\/dartstracker2026\.web\.app\/practice\.html/);
  assert.match(mail.html, /<h2[^>]*>Alex won!<\/h2>/);
});

test("bug 7: when the other player threw first, each visit still goes under its own player's name", () => {
  const mail = _test.buildVersusEmail(versusGame({ first: "bot", log: [{ w: "o", t: "45" }, { w: "p", t: "60" }, { w: "o", t: "100" }, { w: "p", t: "180" }, { w: "o", t: "26" }] }));
  assert.match(mail.text, /1\. Alex 60 · Sam 45/);
  assert.match(mail.text, /2\. Alex 180 · Sam 100/);
  assert.match(mail.text, /3\. Alex - · Sam 26/);
  // Each visit's cell has the score and, in grey, what was left after it.
  assert.match(mail.html, /<td[^>]*>1<\/td><td[^>]*>60<span[^>]*> 441<\/span><\/td><td[^>]*>45<span[^>]*> 456<\/span><\/td>/);
});

// Game 1 of the Nov 26, 2026 match, dart for dart: Marwan has five darts on a double finish (two on 40,
// one on 18, S18 busting on 8, then D4); Ashley busts on 16 (T20 T20 S16) and finishes on 28 with two darts at it.
const realGame = (overrides = {}) => versusGame({
  startScore: 301, first: "player", result: "won", rounds: 9, durationSec: 235, playerName: "Marwan", opponentName: "Ashley",
  playerAvg: 36.12, opponentAvg: 34.13, playerScore: 0, opponentScore: 28, timestamp: "2026-11-26 20:29",
  playerDarts: "S3 S19 S19 S19 S19 S19 S19 S19 S19 S7 S19 S19 S17 S5 S19 S20 MISS S5 S17 S9 S1 S18 D4".split(" ").map((s) => ({ x: 0, y: 0, s })),
  opponentDarts: "S20 S12 S1 T18 S1 S19 S18 S20 S20 T20 T20 S16 S11 S20 MISS T9 T1 S3 S16 S7 S14 S7 MISS MISS".split(" ").map((s) => ({ x: 0, y: 0, s })),
  log: "p41 o33 p57 o74 p57 o58 p45 oBust p41 o31 p25 o33 p27 o37 pBust o7 p8".split(" ").map((e) => ({ w: e[0], t: e.slice(1) })),
  ...overrides,
});

test("the darts replay into the logged visits: checkout, darts at a double, first 9 and busts", () => {
  const { gameDartStats } = require("./versusStats");
  const stats = gameDartStats(realGame());
  assert.ok(stats, "the replay matches the log");
  const [marwan, ashley] = stats;
  assert.deepEqual(marwan.checkout, { score: 8, dart: "D4", darts: 23 });
  assert.equal(marwan.dartsAtDouble, 5);
  assert.equal(marwan.doublesHit, 1);
  assert.equal(marwan.first9Points, 155);
  assert.equal(marwan.busts, 1);
  assert.equal(ashley.checkout, null);
  assert.equal(ashley.dartsAtDouble, 3, "S16 on 16, then two darts on 28");
  assert.equal(ashley.over60, 1);
  assert.equal(ashley.busts, 1);
  // Darts that don't add up to the log are not trusted.
  assert.equal(gameDartStats(realGame({ log: [{ w: "p", t: "60" }] })), null);
  assert.equal(gameDartStats(versusGame()), null, "the made-up darts of the other tests");
});

test("a Double In game replays with its rule: darts before a player's first double score nothing", () => {
  const { replayX01, gameDartStats } = require("./versusStats");
  const darts = "T20 T20 S20 S5 D10 T20 T20 T20 T20".split(" ").map((s) => ({ s }));
  const r = replayX01(darts, 301, true, true);
  assert.deepEqual(r.visits.map((v) => v.score), [0, 80, 180]);
  assert.equal(r.left, 41);
  assert.deepEqual(replayX01(darts, 301, true, false).visits.slice(0, 2).map((v) => v.score), [140, 85], "the same darts without Double In");
  const game = versusGame({
    startScore: 301, doubleIn: true, first: "player", result: "abandoned", playerName: "Marwan", opponentName: "Ashley",
    playerDarts: "S20 D20 T20".split(" ").map((s) => ({ x: 0, y: 0, s })),
    opponentDarts: "T20 T20 T20".split(" ").map((s) => ({ x: 0, y: 0, s })),
    log: "p100 o0".split(" ").map((e) => ({ w: e[0], t: e.slice(1) })),
  });
  assert.ok(gameDartStats(game), "the replay with Double In matches the log");
  assert.equal(gameDartStats(Object.assign({}, game, { doubleIn: false })), null, "without it, it doesn't");
  assert.match(_test.versusSummary ? _test.versusSummary(game).gameName : "301 double in", /^301 double in$/);
});

test("the email shows the replayed numbers: first 9, checkout %, highest checkout and highlights", () => {
  const games = [realGame({ matchId: "m9", leg: 1, legsToWin: 1 })];
  const mail = _test.buildMatchEmail(games, "https://dartstracker2026.web.app");
  assert.equal(mail.subject, "Darts: Marwan beat Ashley 1-0 (first to 1, 301)");
  assert.match(mail.text, /Marwan: 1 won, 3-dart average 36\.1, 23 darts, best visit 57\n {2}first 9 average 51\.7, checkout 20% \(1 of 5 darts at a double\), highest checkout 8 \(D4\), 60\+ visits 0, busts 1/);
  assert.match(mail.text, /Highlights:\n- Highest checkout: Marwan 8 on D4/);
  assert.match(mail.text, /Marwan: 3-dart average 36\.1, 23 darts, left 0, best visit 57, checkout 8 \(D4\)/);
  assert.match(mail.html, /First 9 average/);
  assert.match(mail.html, /Checkout %/);
  assert.match(mail.html, /Thu, Nov 26, 2026 · 8:29 PM/);
  assert.match(mail.html, /✓ D4/, "the checkout visit is marked with its double");
  assert.match(mail.html, /See your stats/);
  // Made-up darts: the saved numbers only, no replayed rows.
  assert.doesNotMatch(_test.buildMatchEmail(firstTo3).html, /First 9 average/);
});

test("the result email works for a lost game, a straight-out game and cricket", () => {
  assert.equal(_test.buildVersusEmail(versusGame({ result: "lost" })).subject, "Darts: Sam beat Alex at 501");
  assert.equal(_test.buildVersusEmail(versusGame({ doubleOut: false, startScore: 301 })).subject, "Darts: Alex beat Sam at 301 straight out");
  const cricket = _test.buildVersusEmail(versusGame({ kind: "cricket", startScore: undefined, doubleOut: undefined, playerAvg: 2.4, opponentAvg: 1.9, log: [{ w: "p", t: "3 marks" }] }));
  assert.equal(cricket.subject, "Darts: Alex beat Sam at Cricket");
  assert.match(cricket.text, /marks per round 2\.4/);
  assert.doesNotMatch(cricket.text, /best visit/);
});

test("names and scores in the email are escaped, so a name cannot inject markup", () => {
  const mail = _test.buildVersusEmail(versusGame({ opponentName: '<img src=x onerror="alert(1)">', log: [{ w: "p", t: "<b>1</b>" }] }));
  assert.equal(mail.html.includes("<img"), false);
  assert.equal(mail.html.includes("<b>1</b>"), false);
  assert.match(mail.html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.equal(_test.escapeHtml("a&b<c>\"'"), "a&amp;b&lt;c&gt;&quot;&#39;");
});

test("both players get their own email, once, and only real addresses are used", () => {
  assert.deepEqual(_test.versusRecipients(versusGame()).map((p) => p.email), ["alex@example.com", "sam@example.org"]);
  assert.deepEqual(_test.versusRecipients(versusGame({ opponentEmail: "ALEX@example.com" })).map((p) => p.email), ["alex@example.com"], "the same person twice");
  assert.deepEqual(_test.versusRecipients(versusGame({ opponentEmail: "not an email" })).map((p) => p.email), ["alex@example.com"]);
  assert.deepEqual(_test.versusRecipients(versusGame({ opponentEmail: "a@b.co\r\nBcc: victim@x.com" })).map((p) => p.email), ["alex@example.com"], "no header injection");
  assert.deepEqual(_test.versusRecipients(versusGame({ opponentEmail: "a@b.co, c@d.co" })).map((p) => p.email), ["alex@example.com"], "one address only");
});

test("a finished game is emailed to each player separately, from the configured account", async () => {
  const transport = fakeTransport();
  const result = await _test.sendVersusResults({ game: versusGame(), config: mailConfig, transport, appUrl: "https://dartstracker2026.web.app" });
  assert.equal(result.status, "sent");
  assert.deepEqual(transport.sent.map((m) => m.to), ["alex@example.com", "sam@example.org"]);
  assert.equal(transport.sent[0].from, "Darts <me@gmail.com>");
  assert.equal(transport.sent[0].subject, "Darts: Alex beat Sam at 501");
  assert.ok(transport.sent.every((m) => typeof m.to === "string" && !m.to.includes(",")), "each message goes to one address");
});

test("nothing is sent for an unfinished game, or when email is not configured", async () => {
  const transport = fakeTransport();
  assert.equal((await _test.sendVersusResults({ game: versusGame({ result: "abandoned" }), config: mailConfig, transport })).status, "unfinished");
  assert.equal((await _test.sendVersusResults({ game: versusGame(), config: { user: "", pass: "" }, transport })).status, "not-configured");
  assert.equal((await _test.sendVersusResults({ game: versusGame(), config: { user: "me@gmail.com", pass: "" }, transport })).status, "not-configured");
  assert.equal((await _test.sendVersusResults({ game: versusGame({ playerEmail: "x", opponentEmail: "y" }), config: mailConfig, transport })).status, "failed");
  assert.equal(transport.sent.length, 0);
});

test("a send failure is reported without leaking the password", async () => {
  const transport = fakeTransport("sam@example.org");
  const result = await _test.sendVersusResults({ game: versusGame(), config: mailConfig, transport });
  assert.equal(result.status, "failed");
  assert.deepEqual(result.sent, ["alex@example.com"], "the first player's email had already gone");
  assert.match(result.error, /550 mailbox unavailable/);
  assert.equal(result.error.includes("hunter2"), false);
});

// --- what happens when a two-player game is saved -----------------------------------------------------

function fakeRef() {
  const updates = [];
  return { path: "versusGames/g1", updates, update: async (fields) => { updates.push(fields); } };
}
const okSend = async () => ({ status: "sent", sent: ["alex@example.com", "sam@example.org"] });

test("the owner's finished game is emailed and marked sent", async () => {
  const ref = fakeRef();
  let sends = 0;
  const status = await _test.processVersusGame({ game: versusGame(), ref, ownerUid: "owner-1", countRecent: async () => 0, send: async () => { sends += 1; return okSend(); } });
  assert.equal(status, "sent");
  assert.equal(sends, 1);
  assert.equal(ref.updates[0].emailStatus, "sent");
  assert.ok("emailedAt" in ref.updates[0]);
});

test("someone else's game is never emailed, so the app cannot be used to send mail to strangers", async () => {
  const ref = fakeRef();
  let sends = 0;
  const send = async () => { sends += 1; return okSend(); };
  assert.equal(await _test.processVersusGame({ game: versusGame({ uid: "stranger" }), ref, ownerUid: "owner-1", countRecent: async () => 0, send }), "not-allowed");
  assert.equal(await _test.processVersusGame({ game: versusGame(), ref: fakeRef(), ownerUid: "", countRecent: async () => 0, send }), "not-allowed", "no owner configured: fail closed");
  assert.equal(sends, 0);
  assert.deepEqual(ref.updates, [{ emailStatus: "not-allowed" }]);
});

test("unfinished games are not emailed, and a game is only ever processed once", async () => {
  let sends = 0;
  const send = async () => { sends += 1; return okSend(); };
  assert.equal(await _test.processVersusGame({ game: versusGame({ result: "abandoned" }), ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 0, send }), "unfinished");
  const ref = fakeRef();
  assert.equal(await _test.processVersusGame({ game: versusGame({ emailStatus: "sent" }), ref, ownerUid: "owner-1", countRecent: async () => 0, send }), "already-done");
  assert.equal(sends, 0);
  assert.equal(ref.updates.length, 0);
});

test("no more than 20 games a day are emailed", async () => {
  let sends = 0;
  const send = async () => { sends += 1; return okSend(); };
  const ref = fakeRef();
  assert.equal(await _test.processVersusGame({ game: versusGame(), ref, ownerUid: "owner-1", countRecent: async () => 20, send }), "rate-limited");
  assert.equal(sends, 0);
  assert.equal(await _test.processVersusGame({ game: versusGame(), ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 19, send }), "sent");
  assert.equal(await _test.processVersusGame({ game: versusGame(), ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => { throw new Error("index"); }, send }), "sent", "a failed count does not block the email");
});

test("a failed send is recorded on the game with the reason", async () => {
  const ref = fakeRef();
  const status = await _test.processVersusGame({ game: versusGame(), ref, ownerUid: "owner-1", countRecent: async () => 0, send: async () => ({ status: "failed", sent: [], error: "535 bad login" }) });
  assert.equal(status, "failed");
  assert.deepEqual(ref.updates[0], { emailStatus: "failed", emailError: "535 bad login" });
});

test("a bot game is sent as a timed Darts session with its numbers and a readable note", () => {
  const item = _test.mapBotGameToTimeLeft(botGame(), "game1");
  assert.equal(item.eventType, "darts_practice");
  assert.equal(item.activityFamily, "darts");
  assert.equal(item.durationSeconds, 612);
  assert.deepEqual(item.metrics, { darts: 45, average: 54.24, botAverage: 47.9, rounds: 15 });
  assert.equal(item.metadata.note, item.summary);
  const instant = _test.mapBotGameToTimeLeft(botGame({ durationSec: 0 }), "g0");
  assert.equal(instant.durationSeconds, undefined, "no length, no time on the wheel");
  const unplayed = _test.mapBotGameToTimeLeft(botGame({ result: "abandoned", playerDarts: [], botDarts: [] }), "g4");
  assert.deepEqual(unplayed.metrics, { rounds: 15 }, "no averages for a side that threw nothing");
});

test("stored dates are sent as ISO-8601 text, whatever form they were saved in", () => {
  const stamp = { toDate: () => new Date("2026-08-09T13:05:00Z") };
  const item = _test.mapSessionToTimeLeft({ timestamp: "2026-08-09 09:05", total: 3, entry: {}, createdAt: stamp, updatedAt: { seconds: 1786280700 } }, "s2");
  assert.equal(item.originalCreatedAt, "2026-08-09T13:05:00.000Z");
  assert.equal(item.originalUpdatedAt, new Date(1786280700 * 1000).toISOString());
  const noTime = _test.mapSessionToTimeLeft({ total: 3, entry: {}, createdAt: stamp }, "s3");
  assert.equal(noTime.capturedAt, "2026-08-09T13:05:00.000Z");
  const game = _test.mapBotGameToTimeLeft(botGame({ createdAt: stamp, updatedAt: "not a date" }), "g5");
  assert.equal(game.originalCreatedAt, "2026-08-09T13:05:00.000Z");
  assert.equal(game.originalUpdatedAt, null);
});

test("a tracker practice is filed under Darts with its score and note, but no time", () => {
  const item = _test.mapSessionToTimeLeft({ timestamp: "2026-09-20 19:30", total: 12, entry: {} }, "s1");
  assert.equal(item.eventType, "darts_practice");
  assert.equal(item.activityFamily, "darts");
  assert.deepEqual(item.metrics, { score: 12 });
  assert.equal(item.metadata.note, item.summary);
  assert.equal(item.durationSeconds, undefined);
});

// --- Doubles rounds -------------------------------------------------------------------------------

const doublesSession = (overrides = {}) => {
  const perDouble = {};
  for (let i = 1; i <= 20; i += 1) perDouble[`D${i}`] = { attempts: 1, completed: true, hitDart: 2, completedAt: 1 };
  perDouble.DBULL = { attempts: 1, completed: true, hitDart: 1, completedAt: 1 };
  perDouble.D7 = { attempts: 4, completed: true, hitDart: 3, completedAt: 1, extraDarts: 2 };
  return { uid: "owner-1", startedAtMs: Date.UTC(2026, 10, 12, 9, 0), localDate: "2026-11-12", endedAtMs: Date.UTC(2026, 10, 12, 9, 20), activeMs: 872000, totalDarts: 52, extraDarts: 2, perDouble, createdAt: 1, ...overrides };
};

test("a Doubles round becomes a timed Darts practice item", () => {
  const item = _test.mapDoublesSessionToTimeLeft(doublesSession(), "d1");
  assert.equal(item.dateId, "2026-11-12");
  assert.equal(item.title, "Doubles: all 21 in 14:32");
  assert.equal(item.summary, "Finished every double, D1 to the bull, in 14:32 of active time with 52 darts (2 extra, staying on a double). 20 went in on the first try; D7 took 4 tries.");
  assert.equal(item.sourceDocumentPath, "doublesSessions/d1");
  assert.deepEqual([item.eventType, item.activityFamily, item.durationSeconds], ["darts_practice", "darts", 872]);
  assert.deepEqual(item.metrics, { darts: 52, doublesHit: 21, firstTryHits: 20, extraDarts: 2 });
  assert.equal(item.metadata.hardestDouble, "D7");
});

test("a Doubles round's contents are treated as untrusted", () => {
  const item = _test.mapDoublesSessionToTimeLeft(doublesSession({ activeMs: -5, totalDarts: "lots", perDouble: "x", localDate: "soon" }), "d2");
  assert.equal(item.durationSeconds, undefined);
  assert.equal(item.metadata.darts, null);
  assert.equal(item.metadata.doublesDone, 0);
  assert.equal(item.dateId, "2026-11-12", "falls back to the start time in Toronto");
});

test("the owner's new Doubles round is sent once; rounds carried over from the old app are not sent again", async () => {
  const env = { DARTS_OWNER_UID: "owner-1", TIME_LEFT_SINGLE_INGEST_ENDPOINT: "https://example.test/ingest", TIME_LEFT_CALENDAR_ID: "cal", TIME_LEFT_CONNECTION_ID: "conn", TIME_LEFT_INGESTION_TOKEN: "test-token", DARTS_ALLOWED_SOURCE_PROJECT_IDS: "" };
  const saved = {};
  for (const key of Object.keys(env)) { saved[key] = process.env[key]; process.env[key] = env[key]; }
  const realFetch = global.fetch;
  const sent = [];
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, text: async () => "{}" }; };
  const snap = (data) => ({ exists: data !== null, data: () => data });
  const event = (doc) => ({ params: { sessionId: "d1" }, data: { before: snap(null), after: snap(doc) } });
  try {
    await _test.forwardDoublesSession(event(doublesSession()));
    assert.equal(sent.length, 1);
    assert.equal((sent[0].item || sent[0]).sourceCollection, "doublesSessions");
    await _test.forwardDoublesSession(event(doublesSession({ importedFrom: "mydoublesprogress" })));
    await _test.forwardDoublesSession(event(doublesSession({ uid: "someone" })));
    assert.equal(sent.length, 1);
  } finally {
    global.fetch = realFetch;
    for (const key of Object.keys(env)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
});

// --- a first-to-N match: one email for all its games ----------------------------------------------------

const matchGame = (leg, result, overrides = {}) => versusGame({ matchId: "m1", leg, legsToWin: 3, result, timestamp: "2026-11-15 20:0" + leg, durationSec: 300, ...overrides });
const firstTo3 = [
  matchGame(1, "won", { playerAvg: 60 }),
  matchGame(2, "lost", { playerAvg: 45, log: [{ w: "p", t: "26" }, { w: "o", t: "140" }] }),
  matchGame(3, "won", { playerAvg: 54 }),
  matchGame(4, "won", { playerAvg: 53 }),
];

test("a match's email has the match score, each player over the whole match, and every game", () => {
  const mail = _test.buildMatchEmail(firstTo3, "https://dartstracker2026.web.app");
  assert.equal(mail.subject, "Darts: Alex beat Sam 3-1 (first to 3, 501)");
  assert.match(mail.text, /^Alex won the match 3-1!/);
  assert.match(mail.text, /First to 3 · 4 games · 501 · 2026-11-15 20:01 · 20 min/);
  assert.match(mail.text, /Alex: 3 won, 3-dart average 53\.0, 160 darts, best visit 180/);
  assert.match(mail.text, /Sam: 1 won, 3-dart average 48\.1, 156 darts, best visit 140/);
  assert.match(mail.text, /Game 1: Alex won \(14 rounds, 5 min\)/);
  assert.match(mail.text, /Game 2: Sam won/);
  assert.match(mail.text, /Game 4: Alex won/);
  assert.match(mail.text, /Visit by visit:\n {2}1\. Alex 26 · Sam 140/);
  assert.equal((mail.html.match(/<h3/g) || []).length, 4, "a section for each game");
  assert.match(mail.html, /Games won/);
});

test("in a match, only the game that decides it sends, once, with every game in order", async () => {
  let sentWith = null;
  const send = async (games) => { sentWith = games; return okSend(); };
  for (let i = 0; i < 3; i += 1) {
    const ref = fakeRef();
    const status = await _test.processVersusGame({ game: firstTo3[i], ref, ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => firstTo3.slice(0, i + 1) });
    assert.equal(status, "in-match", "game " + (i + 1));
    assert.equal(ref.updates[0].emailStatus, "in-match");
  }
  assert.equal(sentWith, null, "nothing is sent before the match is decided");
  // Game 3's email decision only counts games up to game 3, even when game 4 is already saved.
  assert.equal(await _test.processVersusGame({ game: firstTo3[2], ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => firstTo3 }), "in-match");
  const ref = fakeRef();
  assert.equal(await _test.processVersusGame({ game: firstTo3[3], ref, ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => firstTo3.slice().reverse() }), "sent");
  assert.deepEqual(sentWith.map((g) => g.leg), [1, 2, 3, 4]);
  assert.equal(ref.updates[0].emailStatus, "sent");
});

test("a match stopped partway sends the games played; one stopped in its first game sends nothing", async () => {
  const stopped = [matchGame(1, "won"), matchGame(2, "abandoned")];
  let sentWith = null;
  const send = async (games) => { sentWith = games; return okSend(); };
  assert.equal(await _test.processVersusGame({ game: stopped[1], ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => stopped }), "sent");
  assert.equal(sentWith.length, 2);
  const mail = _test.buildMatchEmail(stopped);
  assert.equal(mail.subject, "Darts: Alex 1-0 Sam, match not finished");
  assert.match(mail.text, /^Match not finished: Alex 1-0 Sam!/);
  assert.match(mail.text, /One game was stopped before the end; it is not counted\./);
  const none = [matchGame(1, "abandoned")];
  assert.equal(await _test.processVersusGame({ game: none[0], ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => none }), "unfinished");
  const ref = fakeRef();
  assert.equal(await _test.processVersusGame({ game: firstTo3[3], ref, ownerUid: "owner-1", countRecent: async () => 0, send, loadMatch: async () => { throw new Error("offline"); } }), "failed");
  assert.equal(ref.updates[0].emailStatus, "failed");
});

test("a match goes to each player as one email; a single game still sends on its own", async () => {
  const transport = fakeTransport();
  const result = await _test.sendVersusResults({ game: firstTo3[3], games: firstTo3, config: mailConfig, transport });
  assert.equal(result.status, "sent");
  assert.deepEqual(transport.sent.map((m) => m.to), ["alex@example.com", "sam@example.org"]);
  assert.ok(transport.sent.every((m) => m.subject === "Darts: Alex beat Sam 3-1 (first to 3, 501)"));
  let sends = 0;
  assert.equal(await _test.processVersusGame({ game: versusGame(), ref: fakeRef(), ownerUid: "owner-1", countRecent: async () => 0, send: async (games) => { sends += 1; assert.equal(games, null); return okSend(); }, loadMatch: async () => { throw new Error("not called for a single game"); } }), "sent");
  assert.equal(sends, 1);
});

// --- a game between two players goes to Time Left -----------------------------------------------------

test("a game between two players becomes a timed darts match in Time Left, without emails or dart positions", () => {
  const item = _test.mapVersusGameToTimeLeft(versusGame({ log: [{ w: "p", t: "60" }, { w: "o", t: "140" }, { w: "p", t: "100" }, { w: "o", t: "Bust" }] }), "v1");
  assert.equal(item.dateId, "2026-09-20");
  assert.equal(item.sourceApp, "DartstRacker2026");
  assert.equal(item.category, "dartsRecord");
  assert.equal(item.sourceCollection, "versusGames");
  assert.equal(item.sourceDocumentPath, "versusGames/v1");
  assert.equal(item.sourceProjectId, "1:151826966768:web:a409ac8d409bf0f796ba35");
  assert.equal(item.visibility, "ownerOnly");
  assert.equal(item.title, "Won 501 vs Sam (avg 55.55)");
  assert.equal(item.summary, "Won 501 against Sam. Your three-dart average 55.55 against 48.1. 40 darts thrown, best visit 100. Sam had 96 left.");
  assert.deepEqual([item.eventType, item.activityFamily, item.durationSeconds, item.capturedAt], ["completed_darts_match", "darts", 905, "2026-09-20 19:30"]);
  assert.deepEqual(item.metrics, { won: 1, darts: 40, average: 55.55, opponentAverage: 48.1, bestVisit: 100, rounds: 14 });
  assert.equal(item.metadata.practiceType, "versus");
  assert.equal(item.metadata.opponent, "Sam");
  assert.equal(item.metadata.opponentDarts, 39);
  const sent = JSON.stringify(item);
  assert.equal(sent.includes("@"), false, "no email address leaves Darts Tracker");
  assert.equal(sent.includes('"s":"T20"'), false, "nor the darts themselves");
});

test("a lost game, cricket, an unfinished game and a game of a match are each described", () => {
  const lost = _test.mapVersusGameToTimeLeft(versusGame({ result: "lost", playerScore: 40, opponentScore: 0, leg: 3, legsToWin: 2, matchId: "m1abc" }), "v2");
  assert.equal(lost.title, "Lost 501 vs Sam (avg 55.55)");
  assert.match(lost.summary, /^Lost 501 against Sam\. .* You had 40 left\. Game 3 of a first-to-2 match\.$/);
  assert.equal(lost.metrics.won, 0);
  assert.deepEqual([lost.metadata.leg, lost.metadata.legsToWin, lost.metadata.matchId], [3, 2, "m1abc"]);
  const cricket = _test.mapVersusGameToTimeLeft(versusGame({ kind: "cricket", startScore: undefined, doubleOut: undefined, playerAvg: 2.1, opponentAvg: 1.8, playerScore: 120, opponentScore: 85 }), "v3");
  assert.equal(cricket.title, "Won Cricket vs Sam (2.1 marks a round)");
  assert.equal(cricket.summary, "Won Cricket against Sam. Your marks per round 2.1 against 1.8. 40 darts thrown. Points 120 to 85.");
  assert.equal(cricket.metrics.bestVisit, undefined);
  const unfinished = _test.mapVersusGameToTimeLeft(versusGame({ result: "abandoned", startScore: 301, doubleOut: false, playerDarts: [], opponentDarts: [], durationSec: 0 }), "v4");
  assert.equal(unfinished.title, "Unfinished 301 straight out vs Sam");
  assert.equal(unfinished.summary, "Unfinished 301 straight out against Sam.");
  assert.equal(unfinished.metrics.won, undefined, "neither won nor lost");
  assert.equal(unfinished.durationSeconds, undefined, "untimed when no time was kept");
});

test("a two-player game's contents are treated as untrusted", () => {
  const item = _test.mapVersusGameToTimeLeft(
    versusGame({ opponentName: "  <b>Sam</b>   the    Great and Terrible of the Long Long Name  ", result: "cheated", kind: "poker", startScore: 99999, playerAvg: "a lot", opponentAvg: 1e9, playerDarts: "many", durationSec: -5, leg: 99, legsToWin: "two", matchId: "../../x", log: "none" }),
    "v5"
  );
  assert.equal(item.title.includes("<"), false);
  assert.ok(item.metadata.opponent.length <= 40 && !/\s{2}/.test(item.metadata.opponent), item.metadata.opponent);
  assert.equal(item.metadata.result, "abandoned");
  assert.equal(item.metadata.kind, "x01");
  assert.equal(item.metadata.startScore, null);
  assert.equal(item.metadata.playerAvg, null);
  assert.equal(item.metadata.opponentAvg, 300);
  assert.equal(item.metadata.playerDarts, 0);
  assert.equal(item.metadata.durationSec, 0);
  assert.deepEqual([item.metadata.leg, item.metadata.legsToWin, item.metadata.matchId, item.metadata.bestVisit], [null, null, null, null]);
  assert.equal(_test.mapVersusGameToTimeLeft(versusGame({ opponentName: "" }), "v6").title, "Won 501 vs another player (avg 55.55)", "no name: said plainly");
});

test("the owner's two-player game is sent once; someone else's isn't; deleting it tells Time Left", async () => {
  const options = { collectionName: "versusGames", mapItem: _test.mapVersusGameToTimeLeft };
  const sent = await runForward(versusGame(), options);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.item.sourceDocumentPath, "versusGames/g1");
  assert.equal(sent[0].body.item.syncStatus, "active");
  assert.equal((await runForward(versusGame({ uid: "someone-else" }), options)).length, 0);
  const gone = await runForward(versusGame(), { ...options, deleted: true });
  assert.equal(gone.length, 1);
  assert.equal(gone[0].body.item.syncStatus, "deletedFromSource");
  // The trigger is there, on the two-player games.
  assert.equal(typeof require("./index").syncVersusGameToTimeLeft, "function");
});

test("a very long match leaves out the visit tables instead of being cut off by Gmail", () => {
  const longLog = [];
  for (let i = 0; i < 200; i += 1) longLog.push({ w: i % 2 ? "o" : "p", t: "1" });
  const games = [1, 2, 3, 4, 5, 6].map((leg) => matchGame(leg, leg % 2 ? "won" : "lost", { legsToWin: 6, log: longLog }));
  const mail = _test.buildMatchEmail(games);
  assert.ok(mail.html.length <= 90000, `html is ${mail.html.length} characters`);
  assert.match(mail.html, /visit-by-visit scores are left out/);
  assert.match(mail.text, /Visit by visit:/, "the text version keeps them");
});
