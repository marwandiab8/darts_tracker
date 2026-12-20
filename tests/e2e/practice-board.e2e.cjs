// The bot game's Board mode (practice.html + board-mode.js): the scoreboard read from the oche, on an
// iPad with the cameras. Each dart's box says what it scored; tapping a dart fixes it (the visit is
// thrown again); the bot's visit stays on the board until your first dart; Undo goes back across
// visits (the bot's visit comes off); a 180 fills the screen; "You require 81" is played (the recorded clip); pulling your
// darts out after the winning double finishes the game (no tap); the game is saved with its visits;
// the match report shows; a reload keeps Board mode.
const H = require("./harness.cjs");
const E = require("../../public/practice-engine.js");
const { doc, setDoc } = require("firebase/firestore");
const { check, failed } = H.checker();

(async () => {
  const server = await H.startServer();
  const browser = await H.launch();
  let station = null;
  try {
    const settings = JSON.stringify({ kind: "x01", startScore: 201, doubleOut: true, rank: "club", first: "player", entry: "board", confirm: false, camera: true, mute: false, opponent: "bot" });
    const ipad = await H.device(browser, "ipad", { viewport: { width: 820, height: 1180 }, storage: { dt_practice_settings: settings, dt_practiceBoard: "1" } });
    let promptAnswer = ""; // what a prompt (the other player's name) is answered with
    ipad.on("dialog", (d) => (d.type() === "prompt" ? d.accept(promptAnswer) : d.accept()));
    await ipad.goto(`http://127.0.0.1:${H.PORT}/practice.html`);
    const uid = await H.signIn(ipad);
    station = await H.makeStation(uid);
    const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await H.sleep(150); } return v; };
    const liveGame = async () => { const d = await station.read("liveGames", uid); return d ? JSON.parse(d.state) : null; };
    const at = (label) => (label === "MISS" ? { x: 0, y: -1.1 } : E.aimPoint(label.slice(1), label[0]));
    const camDart = async (label) => { const p = at(label); await station.send(H.dart(label, p.x, p.y)); await H.sleep(900); };
    const said = () => ipad.evaluate(() => window.__said.slice());
    const fetched = []; // the recorded "You require N" clips the page asked for
    ipad.on("request", (r) => { const m = r.url().match(/audio\/calls\/(require-\d+)\.wav/); if (m) fetched.push(m[1]); });
    const bm = () => ipad.evaluate(() => {
      const b = document.getElementById("boardMode");
      const q = (sel) => b.querySelector(sel);
      return {
        shown: !b.hidden, label: q("[data-ref=label]").textContent, target: q(".bm-target").textContent,
        count: q("[data-ref=count]").textContent, info: q("[data-ref=info]").textContent, opp: q("[data-ref=opp]").textContent,
        next: q("[data-ref=next]").textContent,
        targetClass: q(".bm-target").className.replace("bm-target", "").trim(), nextCo: q("[data-ref=next]").classList.contains("co"),
        targetColor: getComputedStyle(q(".bm-target")).color, chipPx: (() => { const c = q("[data-ref=next] span"); return c ? parseFloat(getComputedStyle(c).fontSize) : 0; })(),
        slots: [...b.querySelectorAll(".bm-slot")].map((s) => s.querySelector(".r").textContent + "|" + s.querySelector(".s").textContent),
        cells: [...b.querySelectorAll(".bm-cell")].map((c) => c.textContent),
        moment: q("[data-ref=moment]").hidden ? "" : q("[data-ref=moment]").textContent,
        done: q("[data-ref=done]").hidden ? "" : q("[data-ref=done]").textContent.replace(/\s+/g, " ").trim(),
        undo: q("[data-act=undo]").disabled ? "off" : "on",
      };
    });
    let n = 0;
    const inject = async (game, over, matchOver, seriesState) => {
      const gameId = "e2eboard" + (n += 1) + Date.now().toString(36);
      const state = { v: 1, gameId, game, editing: null, startedAt: Date.now() - 60000, settings: Object.assign(JSON.parse(settings), over || {}), match: matchOver || { human: false, names: { player: "You", bot: "Club bot" }, opponentEmail: "" },
        series: seriesState || null, timer: null, camSeq: 0, camDarts: [], msg: "", over: null };
      await station.env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "liveGames", uid), { uid, vid: "inj" + Date.now().toString(36) + n, parent: "", by: "e2e-injector", at: Date.now(), phase: "play", rev: 1, state: JSON.stringify(state) }));
      await until(async () => (await liveGame()) && (await ipad.evaluate((id) => document.getElementById("boardMode").textContent.length > 0, gameId)), 10000);
      await H.sleep(1500);
      return gameId;
    };

    // ---- Board mode before a game, then a game started from it --------------------------------
    await ipad.waitForSelector("#boardMode:not([hidden])", { timeout: 15000 });
    check(/A game against the bot/.test(await ipad.$eval("#boardMode", (e) => e.textContent)), "Board mode before a game: start one from here");
    await ipad.click("#boardMode [data-act=start]");
    let b = await until(async () => { const x = await bm(); return x.target === "201" ? x : null; }, 10000) || await bm();
    check(b.target === "201" && /Your throw/i.test(b.label) && /Dart 1/.test(b.count), "the game on the board: 201, your throw, dart 1: " + b.label + " " + b.target);
    check(b.count === "Dart 1 of 3", "a single game: the count alone, no legs score: " + b.count);
    check(/Club bot\s*201/.test(b.opp), "the bot's score beside it: " + b.opp);
    check(b.targetClass === "you" && b.targetColor === "rgb(34, 197, 94)", "your throw: the big number is green: " + b.targetClass + " " + b.targetColor);
    await until(async () => /watching the board/i.test(await ipad.$eval("#camStatus", (e) => e.textContent)), 15000);

    // ---- camera darts: what each scored, the visit's total and what it leaves ------------------------
    await camDart("T20");
    b = await bm();
    check(b.slots[0] === "T20|60" && b.target === "141", "T20: 60, leaves 141: " + b.slots[0] + " / " + b.target);
    check(/60\s*this visit · leaves\s*141/.test(b.info), "the visit's line: " + b.info);
    // ---- fixing a dart by tapping it ----------------------------------------------------------
    await ipad.click("#boardMode .bm-slot[data-i='0']");
    await ipad.waitForSelector("#boardMode [data-ref=sheet]:not([hidden])", { timeout: 5000 });
    const options = await ipad.$$eval("#boardMode [data-fix]", (els) => els.map((e) => e.textContent));
    check(options.join(" / ") === "Triple 20: 60 (what it is now) / Double 20: 40 / Single 20: 20 / Missed the board / Another number", "the fix sheet: " + options.join(" / "));
    await ipad.click("#boardMode [data-fix='other']");
    await ipad.click("#boardMode [data-num='19']");
    await ipad.click("#boardMode [data-fix='T19']");
    b = await until(async () => { const x = await bm(); return /T19/.test(x.slots[0]) ? x : null; }) || await bm();
    check(b.slots[0] === "T19|57" && b.target === "144", "fixed through Another number: T19, 144 left: " + b.slots[0] + " / " + b.target);
    let st = await until(async () => { const g = await liveGame(); return g && g.game.visitDarts.join(" ") === "T19" ? g : null; }) || await liveGame();
    check(st.game.visitDarts.join(" ") === "T19" && st.game.remaining.player === 144, "the shared game has the fix");

    // ---- the bot's visit stays on the board; Undo goes back across it --------------------------
    await camDart("S20"); await camDart("S20");
    b = await until(async () => { const x = await bm(); return /Your throw/i.test(x.label) && x.slots[0] && !/T19|S20/.test(x.slots[0]) && x.slots.some((s) => !/^–|^Throw/.test(s)) ? x : null; }, 15000) || await bm();
    st = await liveGame();
    const botVisit = st.game.visits[1];
    check(botVisit && botVisit.who === "bot" && new RegExp("Club bot (scored|bust)").test(b.info), "your turn again: the bot's visit is on the board: " + b.info + " | " + b.slots.join(" / "));
    check(b.cells.length === 2, "the strip has both visits: " + b.cells.join(" / "));
    // A tap right on one of the bot's darts (still on the board) is a tap on the board: your dart goes
    // in there. (Before Nov 14, 2026 those markers were buttons with nothing to do, and ate the tap.)
    const botSpot = await ipad.evaluate(() => {
      const svg = document.querySelector("#boardMode .bm-board svg"), c = svg.querySelector(".bm-dart circle:last-of-type");
      const r = svg.getBoundingClientRect(), size = Math.min(r.width, r.height);
      const x = Number(c.getAttribute("cx")), y = Number(c.getAttribute("cy"));
      return { fixable: !!svg.querySelector(".bm-dart[data-i]"), px: r.left + (r.width - size) / 2 + ((x + 1.25) / 2.5) * size, py: r.top + (r.height - size) / 2 + ((y + 1.25) / 2.5) * size };
    });
    check(!botSpot.fixable, "the bot's darts on the board are plain markers, not buttons");
    await ipad.mouse.click(botSpot.px, botSpot.py);
    st = await until(async () => { const g = await liveGame(); return g && g.game.visitDarts.length === 1 ? g : null; }) || await liveGame();
    check(st.game.visitDarts.length === 1 && st.game.turn === "player", "a tap on one of the bot's dart markers enters your dart there: " + st.game.visitDarts.join(" "));
    await ipad.click("#boardMode [data-act=undo]");
    st = await until(async () => { const g = await liveGame(); return g && g.game.visitDarts.length === 0 && g.game.visits.length === 2 ? g : null; }) || await liveGame();
    check(st.game.visitDarts.length === 0 && st.game.visits.length === 2, "Undo takes that dart back");
    await ipad.click("#boardMode [data-act=undo]");
    st = await until(async () => { const g = await liveGame(); return g && g.game.visits.length === 0 && g.game.visitDarts.length === 2 ? g : null; }) || await liveGame();
    check(st.game.visits.length === 0 && st.game.visitDarts.join(" ") === "T19 S20" && st.game.remaining.bot === 201, "Undo: the bot's visit comes off, yours is open again without its last dart (" + st.game.visitDarts.join(" ") + ")");
    b = await bm();
    check(b.target === "124" && /Dart 3/.test(b.count), "back to dart 3 on 124: " + b.target + " " + b.count);

    // ---- a 180 fills the screen ----------------------------------------------------------------
    const g180 = E.createGame({ kind: "x01", startScore: 201, first: "player" });
    await inject(g180);
    await until(async () => /watching the board/i.test(await ipad.$eval("#camStatus", (e) => e.textContent)), 15000);
    await camDart("T20"); await camDart("T20"); await camDart("T20");
    b = await until(async () => { const x = await bm(); return x.moment ? x : null; }, 6000) || await bm();
    check(/180/.test(b.moment), "a 180 fills the screen: " + b.moment);
    check(/^180/.test((await bm()).cells[0] || ""), "and the strip has it: " + (await bm()).cells.join(" / "));

    // ---- "You require 81" after the bot's visit ----------------------------------------------------
    const greq = E.createGame({ kind: "x01", startScore: 201, first: "bot" });
    greq.remaining.player = 81;
    await inject(greq);
    // The recorded clip: fetched, and then not said by the browser's voice (which only speaks the line
    // when the clip can't play).
    check(await until(async () => fetched.includes("require-81"), 12000), "after the bot's visit: the recorded \"You require 81\" is fetched (" + fetched.join(", ") + ")");
    await H.sleep(2500);
    check(!(await said()).includes("You require 81."), "and played, not said by the browser's voice (" + (await said()).slice(-2).join(" | ") + ")");
    b = await bm();
    check(/You require 81/.test(b.next) && /T19\s*D12/.test(b.next), "and the route on the board: " + b.next);
    check(b.nextCo && b.chipPx >= 34, "the route is the big green kind (" + b.chipPx + "px chips)");
    check(b.targetClass === "you", "and the 81 is green, your throw: " + b.targetClass);

    // ---- cricket: the scoreboard takes the screen (who closed what), with the cameras' darts on it -----------
    const gck = E.createGame({ kind: "cricket", first: "player" });
    for (const v of [["T20", "S20", "S19"], ["T20", "S19", "MISS"]]) { for (const l of v) E.throwDart(gck, at(l)); E.endVisit(gck); }
    await inject(gck, { kind: "cricket" });
    await until(async () => /watching the board/i.test(await ipad.$eval("#camStatus", (e) => e.textContent)), 15000);
    const ck = () => ipad.evaluate(() => {
      const b = document.getElementById("boardMode"), q = (sel) => b.querySelector(sel), strokes = (sel) => (q(sel) ? q(sel).children.length : 0);
      const row = (n) => ({ you: strokes(`.ck-row[data-n="${n}"] .ck-m.you svg`), bot: strokes(`.ck-row[data-n="${n}"] .ck-m.bot svg`), dead: q(`.ck-row[data-n="${n}"]`).classList.contains("dead") });
      return { on: b.classList.contains("ckb"), hero: getComputedStyle(q(".bm-hero")).display, r20: row(20), r19: row(19), you: q(".ck-pl.you .ck-pts").textContent, bot: q(".ck-pl.bot .ck-pts").textContent,
        youOn: q(".ck-pl.you").classList.contains("on"), darts: [...b.querySelectorAll(".ck-dart")].map((d) => d.textContent + (d.classList.contains("was") ? "*" : "")).join(" "), sum: q(".ck-sum").textContent, msg: q(".ck-msg").textContent };
    });
    let c = await until(async () => { const x = await ck(); return x.on ? x : null; }) || await ck();
    check(c.on && c.hero === "none", "cricket: the scoreboard in place of the target and the board");
    check(c.r20.you === 3 && c.r20.bot === 3 && c.r20.dead && c.r19.you === 1 && c.r19.bot === 1 && !c.r19.dead, "both closed the 20s (dead, faded), one mark each on 19: " + JSON.stringify([c.r20, c.r19]));
    check(c.you === "20" && c.bot === "0" && c.youOn, "your 20 points, and you're to throw: " + c.you + " v " + c.bot);
    check(c.darts === "T20* 19* Miss*" && /Club bot:\s*4\s*marks/.test(c.sum), "the bot's last turn stays on the board: " + c.darts + " | " + c.sum);
    await camDart("T19");
    c = await ck();
    check(c.r19.you === 3 && c.you === "39+19" && c.darts.startsWith("T19 ") && /3\s*marks\s*\+19/.test(c.sum), "the cameras' T19 closes 19 (2 marks) and scores 19 on the bot's open 19: " + JSON.stringify([c.r19, c.you, c.darts, c.sum]));
    check(/Triple 19/.test(c.msg), "and the line under the buttons says what the cameras read: " + c.msg);

    // ---- two players: the other player's name, added during the game -------------------------------
    const gvs = E.createGame({ kind: "x01", startScore: 201, first: "player" });
    await inject(gvs, { opponent: "human", oppEmail: "p2@example.com" }, { human: true, names: { player: "Marwan", bot: "P2" }, opponentEmail: "p2@example.com" });
    b = await bm();
    check(/P2/.test(b.opp) && (await ipad.$("#boardMode [data-act=rename]")) !== null, "two players: Edit name by the other player's score: " + b.opp);
    promptAnswer = "Ashtrower";
    await ipad.click("#boardMode [data-act=rename]");
    st = await until(async () => { const g = await liveGame(); return g && g.match.names.bot === "Ashtrower" ? g : null; }) || await liveGame();
    check(st.match.names.bot === "Ashtrower", "named from Board mode, in the shared game: " + st.match.names.bot);
    b = await until(async () => { const x = await bm(); return /Ashtrower/.test(x.opp) ? x : null; }) || await bm();
    check(/Ashtrower/.test(b.opp), "and on the board: " + b.opp);
    promptAnswer = "Marwan"; // the same as yours: told apart
    await ipad.evaluate(() => document.querySelector("#scoreboard .side.bot .name-btn, .side.bot .name-btn").click());
    st = await until(async () => { const g = await liveGame(); return g && g.match.names.bot === "Marwan 2" ? g : null; }) || await liveGame();
    check(st.match.names.bot === "Marwan 2", "renamed from the scoreboard; your own name gets a 2: " + st.match.names.bot);
    const kept = await ipad.evaluate(() => JSON.parse(localStorage.getItem("dt_practice_settings")).oppName);
    check(kept === "Marwan 2", "and kept for the next game: " + kept);

    // ---- the winning double, then the pull-out finishes the game ------------------------------------
    const gwin = E.createGame({ kind: "x01", startScore: 201, first: "player" });
    gwin.remaining.player = 40; gwin.visitStart = 40;
    const winId = await inject(gwin);
    await until(async () => /watching the board/i.test(await ipad.$eval("#camStatus", (e) => e.textContent)), 15000);
    await camDart("D20");
    b = await bm();
    check(/won/i.test(b.label) && b.slots[0] === "D20|Game shot", "D20 on 40: game shot: " + b.label + " / " + b.slots[0]);
    await station.send({ type: "takeout", darts: 1 }); await H.sleep(1500);
    const rec = await until(() => station.read("botGames", winId), 10000);
    check(rec && rec.result === "won", "pulling the darts out finished the game: " + (rec && rec.result));
    check(rec && Array.isArray(rec.visits) && rec.visits.length === 1 && rec.visits[0].d[0] === "D20" && rec.visits[0].s === 40, "saved with its visits: " + JSON.stringify(rec && rec.visits));
    b = await until(async () => { const x = await bm(); return x.done ? x : null; }, 6000) || await bm();
    check(/You won/.test(b.done) && /3-dart average/.test(b.done) && /Checkout\s*100% \(1\/1\)/.test(b.done), "the match report: " + b.done.slice(0, 200));

    // ---- two players, game 3 of a first-to-3 match: saved with the match (one email per match) -------
    const gm = E.createGame({ kind: "x01", startScore: 201, first: "player" });
    gm.remaining.player = 40; gm.visitStart = 40;
    const mGame = await inject(gm, { opponent: "human", oppEmail: "p2@example.com", seriesTarget: 3 }, { human: true, names: { player: "Marwan", bot: "Ash" }, opponentEmail: "p2@example.com" },
      { target: 3, wins: { player: 1, bot: 1 }, gamesPlayed: 2, nextFirst: "player", id: "mtest12345" });
    // In a match the legs score is big beside the dart count (it was only in the small line under the strip).
    const legs = await ipad.evaluate(() => {
      const b = document.getElementById("boardMode"), l = b.querySelector("[data-ref=count] .bm-legs"), side = b.querySelector(".bm-side").getBoundingClientRect();
      if (!l) return null;
      const r = l.getBoundingClientRect(), nums = [...l.querySelectorAll("b")];
      return { text: l.textContent, label: l.getAttribute("aria-label"), px: parseFloat(getComputedStyle(nums[0]).fontSize), colors: nums.map((x) => getComputedStyle(x).color),
        inside: r.left >= side.left - 1 && r.right <= side.right + 1, count: b.querySelector("[data-ref=count]").textContent };
    });
    check(legs && legs.text === "Marwan1–1Ash" && /Dart 1 of 3/.test(legs.count), "a match: the legs score beside the dart count: " + JSON.stringify(legs && [legs.text, legs.count]));
    check(legs && legs.px >= 40 && legs.colors[0] === "rgb(34, 197, 94)" && legs.colors[1] === "rgb(125, 211, 252)" && legs.inside, "big, green and blue like the big number, and inside its column: " + JSON.stringify(legs && [legs.px, legs.colors, legs.inside]));
    check(legs && /Marwan 1, Ash 1\. First to 3\./.test(legs.label), "and it is read out as the match score: " + (legs && legs.label));
    await until(async () => /watching the board/i.test(await ipad.$eval("#camStatus", (e) => e.textContent)), 15000);
    await camDart("D20");
    await station.send({ type: "takeout", darts: 1 }); await H.sleep(1500);
    const vrec = await until(() => station.read("versusGames", mGame), 10000);
    check(vrec && vrec.result === "won" && vrec.matchId === "mtest12345" && vrec.leg === 3 && vrec.legsToWin === 3,
      "a match game is saved (the rules take it) with the match's id, its number and the target: " + JSON.stringify(vrec && { result: vrec.result, matchId: vrec.matchId, leg: vrec.leg, legsToWin: vrec.legsToWin }));

    // ---- a reload keeps Board mode ----------------------------------------------------------------
    await ipad.reload();
    await ipad.waitForFunction(() => window.firebase && window.__emulated, null, { timeout: 15000 });
    check(await ipad.waitForSelector("#boardMode:not([hidden])", { timeout: 15000 }).then(() => true, () => false), "after a reload the iPad is still in Board mode");
    await ipad.click("#boardMode [data-act=exit]");
    check(await ipad.evaluate(() => document.getElementById("boardMode").hidden), "Exit leaves Board mode");
    check(ipad.errors.length === 0, "no page errors: " + ipad.errors.join(" | "));
  } catch (error) {
    check(false, "the test ran to the end: " + (error && error.stack || error));
  } finally {
    if (station) await station.env.clearFirestore().catch(() => {});
    if (station) await station.stop().catch(() => {});
    await browser.close().catch(() => {});
    server.kill();
    console.log(failed() ? `${failed()} check(s) failed` : "all checks passed");
    process.exit(failed() ? 1 : 0);
  }
})();
