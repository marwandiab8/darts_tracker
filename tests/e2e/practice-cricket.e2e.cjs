// Cricket's scoreboard (practice.html, Dec 19, 2026): laid out like a scorer's tablet - the numbers down
// the middle, each flanked by D and T, a player's marks on each side, MISS / UNDO / ENTER underneath.
// Two players on a phone: one tap a dart, ENTER ends the turn (the darts not tapped are misses), three
// taps wait for ENTER, UNDO goes back a dart and back through the turns, a number both have closed is
// dead, and the saved game keeps what each dart was. Then Board mode shows the same board.
//
//   npm run test:e2e -- cricket
//   SHOTS=/some/folder npm run test:e2e -- cricket      (also saves screenshots there)
const path = require("path");
const fs = require("fs");
const H = require("./harness.cjs");
const { check, failed } = H.checker();

(async () => {
  const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : "";
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const server = await H.startServer();
  const browser = await H.launch();
  let station = null;
  try {
    const settings = { kind: "cricket", rank: "club", first: "player", entry: "board", confirm: false, camera: false, mute: true, opponent: "human", oppName: "Shawn", oppEmail: "shawn@example.com", seriesTarget: 1 };
    const page = await H.device(browser, "phone", { viewport: { width: 390, height: 844 }, storage: { dt_practice_settings: JSON.stringify(settings) } });
    page.on("dialog", (d) => d.accept());
    await page.goto(`http://127.0.0.1:${H.PORT}/practice.html`);
    const uid = await H.signIn(page);
    station = await H.makeStation(uid);
    await station.clear();
    const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await H.sleep(150); } return v; };
    const live = async () => { const d = await station.read("liveGames", uid); return d && d.state ? JSON.parse(d.state) : null; };
    const gameWhen = (fn, ms) => until(async () => { const s = await live(); return s && s.game && fn(s.game) ? s.game : null; }, ms);
    const shot = async (name, opts) => { if (shots) await page.screenshot(Object.assign({ path: path.join(shots, name + ".png") }, opts || {})); };
    const tap = async (label) => { await page.click(`#ckPage [data-ck="${label}"]`); await H.sleep(120); };
    const act = async (a) => { await page.click(`#ckPage [data-ck-act="${a}"]`); await H.sleep(150); };
    const turn = async (labels) => { for (const l of labels) await tap(l); await act("enter"); };

    await page.waitForSelector("#startBtn", { state: "visible", timeout: 15000 });
    await H.sleep(600);
    await page.click("#startBtn");
    await page.waitForSelector("#ckPage:not(.hidden) .ck-rows", { timeout: 8000 });
    check(await page.$$eval("#ckPage .ck-row", (r) => r.length) === 7, "the scoreboard has the seven rows, 20 to 15 and the bull");
    check(await page.$eval("#ckPage .ck-row", (r) => [...r.children].map((c) => c.textContent.trim()).join("|")) === "|D|20|T|", "a row: marks, D, the number, T, marks");
    check(await page.$eval("#boardWrap", (e) => e.classList.contains("hidden")) && await page.$eval("#status", (e) => e.classList.contains("hidden")), "no dartboard to tap and no status box: the scoreboard is the way in");
    check(await page.$eval("#ckPage .ck-pl.you", (e) => e.classList.contains("on")) && /To throw/i.test(await page.$eval("#ckPage .ck-pl.you .ck-tag", (e) => e.textContent)), "Tester is to throw");

    // ---- one tap a dart, ENTER ends the turn ------------------------------------------------------------
    await tap("T20"); await tap("S19");
    check(await page.$$eval('#ckPage .ck-row[data-n="20"] .ck-m.you svg > *', (n) => n.length) === 3, "T20: a circled X on Tester's side of the 20");
    check(await page.$eval('#ckPage .ck-row[data-n="20"] .ck-m.you', (e) => e.classList.contains("shut")), "the 20 shows as closed for Tester");
    check(await page.$$eval('#ckPage .ck-row[data-n="19"] .ck-m.you svg > *', (n) => n.length) === 1, "S19: one stroke on the 19");
    check((await page.$$eval("#ckPage .ck-dart", (n) => n.map((e) => e.textContent))).join(",") === "T20,19,3", "this turn's darts: T20, 19 and one to come");
    await shot("phone-turn");
    await act("enter");
    let g = await gameWhen((x) => x.turn === "bot" && x.visits.length === 1);
    check(g && g.visits[0].darts.join(",") === "T20,S19,MISS" && g.visits[0].marks === 4, "ENTER: the dart not tapped is a miss, 4 marks: " + JSON.stringify(g && g.visits[0].darts));
    check(g && g.darts.player.every((d) => d.x === undefined && d.y === undefined), "the tapped darts have no landing point");
    check(await page.$eval("#ckPage .ck-pl.bot", (e) => e.classList.contains("on")), "now Shawn is to throw");

    await turn(["D20"]);
    g = await gameWhen((x) => x.turn === "player" && x.visits.length === 2);
    check(g && g.marks.bot[20] === 2, "Shawn's D20: two marks on his side");
    check(await page.$$eval('#ckPage .ck-row[data-n="20"] .ck-m.bot svg > *', (n) => n.length) === 2, "an X on Shawn's side of the 20");
    check(await page.$eval('#ckPage [data-ck="S20"] small', (e) => e.textContent) === "+20", "the 20 says it scores for Tester: +20");

    // ---- three taps wait for ENTER -----------------------------------------------------------------------
    await tap("S20"); await tap("S20"); await tap("S20");
    await H.sleep(2600);
    g = (await live()).game;
    check(g.turn === "player" && g.visitDone && g.visits.length === 2 && g.points.player === 60, "three taps: 60 points, and the turn waits for ENTER: " + JSON.stringify({ turn: g.turn, done: g.visitDone, pts: g.points.player }));
    check(/Press Enter/i.test(await page.$eval("#ckPage .ck-pl.you .ck-tag", (e) => e.textContent)), "the panel says Press Enter");
    check(await page.$eval('#ckPage [data-ck="S19"]', (e) => e.disabled), "a fourth dart can't be tapped");
    await act("enter");
    g = await gameWhen((x) => x.turn === "bot" && x.visits.length === 3);
    check(!!g, "ENTER passes the turn");

    // ---- a finger that slides as it lands ---------------------------------------------------------------
    // The tap still counts (once), a slide to another button is nothing, and the screen does not move
    // under a finger on the numbers; the players' panels on top still scroll the page.
    const cdp = await page.context().newCDPSession(page);
    const centre = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const drag = async (from, to, steps = 6) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
      for (let i = 1; i <= steps; i += 1) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, id: 1 }] });
        await H.sleep(16);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await H.sleep(250);
    };
    check(await page.$eval("#ckPage .ck-rows", (e) => getComputedStyle(e).touchAction) === "none" && await page.$eval("#ckPage .ck-foot", (e) => getComputedStyle(e).touchAction) === "none", "the numbers and the buttons don't hand a moving finger to the page");
    const y0 = await page.evaluate(() => { window.scrollTo(0, 0); return window.scrollY; });
    let c = await centre('#ckPage [data-ck="S19"]');
    await drag({ x: c.x - 8, y: c.y - 7 }, { x: c.x + 8, y: c.y + 7 });
    g = await gameWhen((x) => x.turn === "bot" && x.darts.bot.length === 4);
    check(g && g.marks.bot[19] === 1 && g.darts.bot[3].s === "S19", "a finger that slides across the 19 still counts, once: " + JSON.stringify(g && { m: g.marks.bot[19], n: g.darts.bot.length }));
    const c18 = await centre('#ckPage [data-ck="S18"]'), c16 = await centre('#ckPage [data-ck="S16"]');
    await drag(c18, c16, 10);
    g = (await live()).game;
    check(g.darts.bot.length === 4 && !g.marks.bot[18] && !g.marks.bot[16], "a finger dragged from the 18 down to the 16 throws nothing");
    check(await page.evaluate(() => window.scrollY) === y0, "and the page did not move under it");
    const head = await centre("#ckPage .ck-pl.you");
    await drag(head, { x: head.x, y: head.y - 120 }, 10);
    check(await page.evaluate(() => window.scrollY) > y0, "a finger on a player's panel still scrolls the page");
    await page.evaluate(() => window.scrollTo(0, 0));
    await act("undo");
    g = await gameWhen((x) => x.turn === "bot" && x.darts.bot.length === 3);
    check(g && !g.marks.bot[19], "UNDO takes the slid dart back");

    // ---- UNDO: back through the turns ---------------------------------------------------------------------
    await act("undo");
    g = await gameWhen((x) => x.turn === "player" && x.visits.length === 2 && x.visitDarts.length === 3);
    check(g && g.visitDone && g.points.player === 60, "UNDO takes ENTER back: Tester's three darts, waiting for ENTER again");
    await act("undo");
    g = await gameWhen((x) => x.visitDarts.length === 2);
    check(g && g.points.player === 40 && !g.visitDone, "UNDO again takes a dart back: 40 points");
    await act("enter");
    g = await gameWhen((x) => x.turn === "bot" && x.visits.length === 3);
    check(g && g.visits[2].darts.join(",") === "S20,S20,MISS" && g.points.player === 40, "ENTER with two darts: the third is a miss");
    await act("enter"); // Shawn: nothing
    g = await gameWhen((x) => x.turn === "player" && x.visits.length === 4);
    check(g && g.visits[3].marks === 0 && g.visits[3].darts.join(",") === "MISS,MISS,MISS", "ENTER with no darts: no marks");
    await act("undo");
    g = await gameWhen((x) => x.turn === "bot" && x.visits.length === 3 && x.visitDarts.length === 0);
    check(!!g, "UNDO takes that ENTER back whole: Shawn to throw, nothing entered");

    // ---- a number both have closed is dead -----------------------------------------------------------------
    await turn(["S20", "T19"]);
    g = await gameWhen((x) => x.turn === "player" && x.visits.length === 4);
    check(g && g.marks.bot[20] === 3 && g.marks.bot[19] === 3, "Shawn closes the 20 and the 19");
    check(await page.$eval('#ckPage .ck-row[data-n="20"]', (e) => e.classList.contains("dead")) && await page.$eval('#ckPage [data-ck="T20"]', (e) => e.disabled), "the 20 is dead: faded, and its buttons are off");
    check(await page.$eval('#ckPage [data-ck="S19"] small', (e) => e.textContent).catch(() => "") === "", "the 19 scores for Shawn, not for Tester");
    await shot("phone-mid");
    await page.setViewportSize({ width: 820, height: 1180 }); await H.sleep(300);
    await shot("ipad-page", { fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 }); await H.sleep(300);

    // ---- Board mode: the same board, full screen ------------------------------------------------------------
    await page.click("#boardBtn");
    await page.waitForSelector("#boardMode.ckb .ck.full .ck-rows", { timeout: 8000 });
    check(await page.$eval("#boardMode .bm-hero", (e) => getComputedStyle(e).display) === "none" && await page.$eval("#boardMode .bm-board", (e) => getComputedStyle(e).display) === "none", "Board mode: the scoreboard in place of the target and the board");
    await page.click('#boardMode .ck [data-ck="T18"]'); await H.sleep(200);
    g = await gameWhen((x) => x.visitDarts.length === 1 && x.marks.player[18] === 3);
    check(!!g, "a tap in Board mode goes in: T18");
    await shot("board-phone");
    for (const [name, width, height] of [["board-ipad", 820, 1180], ["board-landscape", 1180, 820]]) {
      await page.setViewportSize({ width, height }); await H.sleep(500);
      const fits = await page.evaluate(() => { const r = document.querySelector("#boardMode .ck").getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1; });
      check(fits, name + ": the whole scoreboard is on the screen");
      const rowH = await page.$eval("#boardMode .ck-row", (e) => e.getBoundingClientRect().height);
      check(rowH >= 44, name + ": the rows are tall enough to tap (" + Math.round(rowH) + " px)");
      await shot(name);
    }
    // A dart of this turn can be fixed by tapping it.
    await page.click('#boardMode .ck [data-ck-dart="0"]');
    await page.waitForSelector("#boardMode .bm-backdrop:not([hidden]) [data-fix]", { timeout: 4000 });
    await page.click('#boardMode [data-fix="S18"]');
    g = await gameWhen((x) => x.visitDarts.length === 1 && x.visitDarts[0] === "S18" && x.marks.player[18] === 1);
    check(g && g.darts.player[g.darts.player.length - 1].x === undefined, "tapping the dart fixes it (T18 to S18), still without a landing point");
    await page.click('#boardMode [data-act="exit"]'); await H.sleep(300);
    await page.setViewportSize({ width: 390, height: 844 }); await H.sleep(300);
    await act("undo");
    g = await gameWhen((x) => x.visitDarts.length === 0 && x.marks.player[18] === 0);
    check(!!g, "back on the game screen, UNDO takes it off");

    // ---- to the end: all closed and ahead on points ---------------------------------------------------------
    // Tester: 20 closed, 19 one mark, 40 points. Shawn: 20 and 19 closed, no points.
    await turn(["D19", "T18", "T17"]);
    await act("enter"); // Shawn: nothing
    await turn(["T16", "T15", "DB"]);
    await act("enter");
    await tap("SB");
    g = await gameWhen((x) => x.winner === "player");
    check(!!g, "the last bull closes everything: Tester wins");
    check(/FINISH GAME/.test(await page.$eval('#ckPage [data-ck-act="enter"]', (e) => e.textContent)) && /Winner/i.test(await page.$eval("#ckPage .ck-pl.you .ck-tag", (e) => e.textContent)), "ENTER is now FINISH GAME, and the panel says Winner");
    await shot("phone-won");
    await act("enter");
    await page.waitForSelector("#overCard:not([hidden])", { timeout: 8000 });
    const rec = await until(async () => (await station.list("versusGames")).find((x) => x.uid === uid), 10000);
    check(rec && rec.kind === "cricket" && rec.result === "won" && rec.opponentName === "Shawn", "the game is saved: " + JSON.stringify(rec && { kind: rec.kind, result: rec.result }));
    check(rec && rec.playerDarts.length === g.darts.player.length && rec.playerDarts[0].s === "T20" && rec.playerDarts.every((d) => d.x === undefined), "with what each dart was, and no landing points: " + JSON.stringify(rec && rec.playerDarts.slice(0, 3)));
    check(await page.$$eval("#ckPage .ck-act", (n) => n.length) === 0 && await page.$$eval("#ckPage .ck-row", (n) => n.length) === 7, "the final board stays on the screen, without its buttons");
    await shot("phone-over", { fullPage: true });

    // ---- against the bot: its marks go on as it throws, and the buttons wait for your turn ------------------
    await page.click("#changeBtn");
    await page.waitForSelector("#startBtn", { state: "visible", timeout: 8000 });
    await page.click("label:has(input[name=opp][value=bot])");
    await page.click("#startBtn");
    await page.waitForSelector("#ckPage:not(.hidden) .ck-rows", { timeout: 8000 });
    await page.evaluate(() => scrollTo(0, 0)); await H.sleep(300);
    const box = await page.$eval("#ckPage", (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    check(box.top >= 0 && box.bottom <= 844, "on a phone the whole scoreboard is on the first screen, without scrolling: " + JSON.stringify(box));
    await shot("phone-start");
    await tap("T20"); await act("enter");
    g = await gameWhen((x) => x.turn === "bot" && x.visits.length === 1);
    check(!!g, "your turn is entered, and the bot is up");
    check(await page.$eval('#ckPage [data-ck="S19"]', (e) => e.disabled) && await page.$eval('#ckPage [data-ck-act="miss"]', (e) => e.disabled) && await page.$eval('#ckPage [data-ck-act="enter"]', (e) => e.disabled), "while the bot throws, the buttons are off");
    check(/Throwing/i.test(await page.$eval("#ckPage .ck-pl.bot .ck-tag", (e) => e.textContent)), "its panel says Throwing");
    g = await gameWhen((x) => x.turn === "player" && x.visits.length === 2 && !x.visitDarts.length, 20000);
    check(g && g.darts.bot.length === 3 && g.darts.bot.every((d) => Number.isFinite(d.x)), "the bot threw its three darts (they have landing points)");
    await until(async () => !(await page.$eval('#ckPage [data-ck="S19"]', (e) => e.disabled)), 6000);
    const botMarks = Object.values(g.marks.bot).reduce((a, b) => a + b, 0);
    const drawn = await page.$$eval("#ckPage .ck-m.bot svg > *", (n) => n.length);
    check(drawn === botMarks, "and its marks are on its side of the board: " + drawn + " strokes for " + botMarks + " marks");
    check((await page.$$eval("#ckPage .ck-dart.was", (n) => n.length)) === 3, "its last turn's three darts stay under the board until you throw");
    // The dartboard under the scoreboard, for a dart tapped where it landed.
    check(await page.$eval("#boardWrap", (e) => e.classList.contains("hidden")), "the dartboard is off to start with");
    await page.click("#ckBoardToggle");
    await page.waitForSelector("#boardWrap:not(.hidden)", { timeout: 4000 });
    const cv = await page.$eval("#board", (e) => { e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.click(cv.x, cv.y);
    g = await gameWhen((x) => x.visitDarts.length === 1 && x.visitDarts[0] === "DB");
    check(g && g.marks.player[25] === 2 && Number.isFinite(g.darts.player[g.darts.player.length - 1].x), "Dartboard on: a tap on the bullseye is 2 marks on the bull, with its landing point");
    check(await page.$$eval('#ckPage .ck-row[data-n="25"] .ck-m.you svg > *', (n) => n.length) === 2, "and it is on the scoreboard");
    await page.click("#ckBoardToggle"); await H.sleep(200);
    check(page.errors.length === 0, "no page errors: " + page.errors.join(" | "));
  } catch (error) {
    check(false, "the test ran to the end: " + (error && error.stack ? error.stack : error));
  } finally {
    if (station) await station.stop();
    await browser.close();
    server.kill();
  }
  process.exit(failed() ? 1 : 0);
})();
