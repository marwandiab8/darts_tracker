// A handful of darts before pulling them out (2026-11-28), on the real pages with a pretend camera
// station: with "Pull out after 12", every 3 darts are a visit as if pulled out. The tracker puts darts
// 4 to 6 at the 19 and 7 at the 18, and the take-out fills the 18's other two as misses; Doubles takes a
// hit on dart 1, the rest of that visit as not counted, and dart 4 at the next double; the bot game
// keeps your 4th dart for your next visit (the bot throws in between); Bob's 27 goes on to D2 at the 4th
// dart with no "pull your darts out". Each page asks the station for
// visits of 12 while it plays (ask.visit), and the tracker goes back to 3 when the choice does.
const H = require("./harness.cjs");
const E = require("../../public/practice-engine.js");
const { doc, setDoc } = require("firebase/firestore");
const { check, failed } = H.checker();

(async () => {
  const server = await H.startServer();
  const browser = await H.launch();
  let station = null;
  try {
    const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await H.sleep(200); } return v; };
    const send = async (label, n, ring, wait = 900) => { const s = n === null ? { x: 0, y: -1.2 } : H.spot(n, ring); await station.send(H.dart(label, s.x, s.y)); await H.sleep(wait); };
    const asked = async (uid, want) => until(async () => { const d = await station.read("cameraStations", uid); const got = d && d.ask && d.ask.visit ? d.ask.visit.darts : 3; return got === want; }, 9000);

    // ---- The tracker -------------------------------------------------------------------------------
    const tracker = await H.device(browser, "computer", { viewport: { width: 1280, height: 1000 }, storage: { dt_handful: "12" } });
    tracker.on("dialog", (d) => d.accept());
    await tracker.goto(`http://127.0.0.1:${H.PORT}/index.html`);
    const uid = await H.signIn(tracker);
    station = await H.makeStation(uid);
    await station.clear();
    await tracker.waitForFunction(() => /Connected/.test(document.getElementById("syncText").textContent) && document.getElementById("nextTargetValue").textContent !== "—", null, { timeout: 20000 });
    await tracker.evaluate(() => { const c = document.getElementById("cameraToggle"); c.checked = true; c.dispatchEvent(new Event("change")); });
    const camOk = await tracker.waitForFunction(() => /watching/i.test(document.getElementById("camNote").textContent), null, { timeout: 15000 }).then(() => true, () => false);
    check(camOk, "the tracker's cameras are on: " + (await tracker.$eval("#camNote", (e) => e.textContent)));
    check((await tracker.$eval("#handfulPick", (e) => e.value)) === "12", "the tracker shows this device's choice: pull out after 12");
    check(await asked(uid, 12), "the tracker asks the station for visits of 12");
    const live = async () => { const d = await station.read("liveSessions", uid); return d ? JSON.parse(d.state) : null; };
    const rowOf = (st, t) => (st.entry[t] || []).join("");
    await send("S20", 20, "S"); await send("T20", 20, "T"); await send("S1", 1, "S");
    await send("S19", 19, "S"); await send("S7", 7, "S"); await send("D19", 19, "D");
    await send("S18", 18, "S", 1500);
    let st = await live();
    check(rowOf(st, "20") === "ST-" && rowOf(st, "19") === "SD-" && rowOf(st, "18") === "S--" && st.inBoard === 7, `darts 4 to 6 at the 19, the 7th at the 18, no pull-out: 20 ${rowOf(st, "20")}, 19 ${rowOf(st, "19")}, 18 ${rowOf(st, "18")}, ${st.inBoard} in the board`);
    check((await tracker.$eval("#nextTargetValue", (e) => e.textContent)) === "18", "the tracker is at the 18");
    await station.send({ type: "takeout", darts: 7 }); await H.sleep(1500);
    st = await live();
    check(st.thrown["18"] === 3 && st.inBoard === 0 && (await tracker.$eval("#nextTargetValue", (e) => e.textContent)) === "17", "the take-out fills the 18's other two as misses: on to the 17");
    await tracker.selectOption("#handfulPick", "3"); await H.sleep(800);
    check(await asked(uid, 3), "back to 3: the station is told");
    check(tracker.errors.length === 0, "no page errors on tracker" + (tracker.errors.length ? ": " + tracker.errors.slice(0, 3).join(" | ") : ""));
    await tracker.close();

    // ---- Doubles -------------------------------------------------------------------------------------
    const dbl = await H.device(browser, "doubles", { viewport: { width: 1280, height: 1000 }, storage: { dt_handful: "12" } });
    await dbl.goto(`http://127.0.0.1:${H.PORT}/doubles.html`);
    await H.signIn(dbl);
    await dbl.waitForSelector("#startBtn", { state: "visible", timeout: 15000 });
    await dbl.click("#startBtn"); await H.sleep(1500);
    await dbl.check("#camToggle");
    await dbl.waitForFunction(() => /watching the board/i.test(document.getElementById("camNote").textContent), null, { timeout: 15000 });
    check(await asked(uid, 12), "Doubles asks the station for visits of 12");
    const dstate = async () => (await station.read("doublesState", uid)).activeSession;
    await send("D1", 1, "D"); await send("S2", 2, "S"); await send("S2", 2, "S");
    await send("D2", 2, "D", 1500);
    let ds = await dstate();
    check(ds.doubles.D1.completed && ds.doubles.D1.hitDart === 1 && ds.doubles.D2.completed && ds.doubles.D2.hitDart === 1, "D1 on dart 1, the rest of that visit not counted, D2 on dart 4");
    await dbl.uncheck("#camToggle"); await H.sleep(800);
    check(await asked(uid, 3), "Doubles' cameras off: the station is back to 3");
    check(dbl.errors.length === 0, "no page errors on dbl" + (dbl.errors.length ? ": " + dbl.errors.slice(0, 3).join(" | ") : ""));
    await dbl.close();

    // ---- A training drill: Bob's 27, up to 12 -----------------------------------------------------------
    const TE = require("../../public/training-engine.js");
    const tr = await H.device(browser, "training", { viewport: { width: 1280, height: 1000 } });
    await tr.goto(`http://127.0.0.1:${H.PORT}/training.html?drill=bobs27`);
    await H.signIn(tr);
    await tr.waitForSelector("#startBtn", { state: "visible", timeout: 15000 });
    await tr.selectOption("#set_visit", "12"); await H.sleep(300);
    await tr.click("#startBtn"); await H.sleep(1500);
    await tr.check("#camToggle");
    await tr.waitForFunction(() => /watching the board/i.test(document.getElementById("camNote").textContent), null, { timeout: 15000 });
    check(await asked(uid, 12), "Bob's 27 with up to 12 asks the station for visits of 12");
    await send("D1", 1, "D"); await send("S1", 1, "S"); await send("S1", 1, "S");
    check((await tr.$eval("#target", (e) => e.textContent)) === "D2" && !/Pull your darts out/.test(await tr.$eval("#heroLabel", (e) => e.textContent)), "after D1's 3 darts: D2 straight away, no pulling out");
    await send("D2", 2, "D", 1500);
    const ts = (await station.read("trainingState", uid)).activeSession;
    check(TE.target(TE.ensureSession(ts, Date.now())).key === "D2" && ts.cam.visit.darts.length === 1 && ts.cam.inBoard === 4, "dart 4 is D2's first: " + ts.cam.visit.darts.map((x) => x.l).join(" "));
    check(tr.errors.length === 0, "no page errors on training" + (tr.errors.length ? ": " + tr.errors.slice(0, 3).join(" | ") : ""));
    await tr.close();

    // ---- The bot game ----------------------------------------------------------------------------------
    const settings = JSON.stringify({ kind: "x01", startScore: 501, doubleOut: true, rank: "club", first: "player", entry: "board", confirm: false, camera: true, mute: true, opponent: "bot" });
    const bot = await H.device(browser, "bot", { viewport: { width: 820, height: 1180 }, storage: { dt_practice_settings: settings, dt_handful: "12" } });
    bot.on("dialog", (d) => d.accept());
    await bot.goto(`http://127.0.0.1:${H.PORT}/practice.html`);
    await H.signIn(bot);
    const liveGame = async () => { const d = await station.read("liveGames", uid); return d ? JSON.parse(d.state) : null; };
    const g = E.createGame({ kind: "x01", startScore: 501, first: "player" });
    const gameId = "e2ehandful" + Date.now().toString(36);
    const state = { v: 1, gameId, game: g, editing: null, startedAt: Date.now() - 60000, settings: JSON.parse(settings), match: { human: false, names: { player: "You", bot: "Club bot" }, opponentEmail: "" },
      series: null, timer: null, camSeq: 0, camDarts: [], camHold: { handful: 12 }, msg: "", over: null };
    await station.env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "liveGames", uid), { uid, vid: "inj" + Date.now().toString(36), parent: "", by: "e2e-injector", at: Date.now(), phase: "play", rev: 1, state: JSON.stringify(state) }));
    await until(async () => (await bot.evaluate(() => !document.getElementById("gameCard").classList.contains("hidden"))), 10000);
    await bot.waitForFunction(() => /watching/i.test(document.getElementById("camStatus").textContent), null, { timeout: 15000 });
    check(!(await bot.$eval("#handfulWrap", (e) => e.classList.contains("hidden"))) && (await bot.$eval("#handfulPick", (e) => e.value)) === "12", "the bot game shows the game's choice: pull out after 12");
    check(await asked(uid, 12), "the bot game asks the station for visits of 12");
    const at = (label) => E.aimPoint(label.slice(1), label[0]);
    const camDart = async (label, wait = 500) => { const p = at(label); await station.send(H.dart(label, p.x, p.y)); await H.sleep(wait); };
    await camDart("T20"); await camDart("T20"); await camDart("S1", 300);
    await camDart("S20", 300); // dart 4, before the turn has passed
    const after = await until(async () => { const s = await liveGame(); return s && s.game.visits.length >= 2 && s.game.turn === "player" && s.game.visitDarts.length === 1 ? s : null; }, 20000);
    check(!!after && after.game.visits[0].who === "player" && after.game.visits[0].scored === 121 && after.game.visitDarts[0] === "S20",
      "dart 4 is your next visit's, after the bot's: " + (after ? `${after.game.visits.map((v) => v.who + ":" + v.scored).join(" ")}, now ${after.game.visitDarts.join(" ")}` : JSON.stringify(((await liveGame()) || {}).game && (await liveGame()).game.visitDarts)));
    check(bot.errors.length === 0, "no page errors on bot" + (bot.errors.length ? ": " + bot.errors.slice(0, 3).join(" | ") : ""));
    await bot.close();
  } catch (error) {
    check(false, String(error.stack || error));
  } finally {
    if (station) await station.stop();
    await browser.close();
    server.kill();
    console.log(failed() ? `${failed()} FAILED` : "ALL PASSED");
    process.exit(failed() ? 1 : 0);
  }
})();
