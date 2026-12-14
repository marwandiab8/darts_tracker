// Double In and Double Out at setup (Dec 14, 2026): the two toggles, a 301 double-in game against the bot
// (nothing counts until a double; the bot opens on a double too), and against another player.
const H = require("./harness.cjs");
const { check, failed } = H.checker();

(async () => {
  const server = await H.startServer();
  const browser = await H.launch();
  let station = null;
  try {
    const base = { kind: "x01", startScore: 301, doubleOut: true, rank: "club", first: "player", entry: "keypad", confirm: false, camera: false, mute: true, opponent: "bot" };
    const page = await H.device(browser, "computer", { viewport: { width: 1280, height: 1000 }, storage: { dt_practice_settings: JSON.stringify(base) } });
    page.on("dialog", (d) => d.accept());
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const url = `http://127.0.0.1:${H.PORT}/practice.html`;
    await page.goto(url);
    const uid = await H.signIn(page);
    station = await H.makeStation(uid);
    await station.clear();
    const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await H.sleep(150); } return v; };
    const live = async () => { const d = await station.read("liveGames", uid); return d ? JSON.parse(d.state) : null; };
    const hint = () => page.$eval("#kpHint", (e) => e.textContent);
    const type = async (score) => { await page.keyboard.type(String(score)); await H.sleep(150); await page.keyboard.press("Enter"); await H.sleep(600); };

    // ---- the setup: two toggles ---------------------------------------------------------------------------
    await page.waitForSelector("#startBtn", { state: "visible", timeout: 15000 });
    check(await page.$eval("#outBox", (e) => !e.classList.contains("hidden")), "the rules show for an 01 game");
    check(await page.$eval("#doubleOut", (e) => e.checked) && !(await page.$eval("#doubleIn", (e) => e.checked)), "Double Out on, Double In off, by default");
    await page.click("label:has(#doubleIn)");
    await H.sleep(200);
    check(JSON.parse(await page.evaluate(() => localStorage.getItem("dt_practice_settings"))).doubleIn === true, "the choice is kept");
    await page.click("label:has(input[name=kind][value=cricket])");
    await H.sleep(200);
    check(await page.$eval("#outBox", (e) => e.classList.contains("hidden")), "not for cricket");
    await page.click("label:has(input[name=kind][value=x01])");
    await page.click("label:has(input[name=opp][value=limit])");
    await H.sleep(200);
    check(await page.$eval("#outBox", (e) => !e.classList.contains("hidden")), "and for the Invisible Man too");
    await page.click("label:has(input[name=opp][value=bot])");
    await H.sleep(200);

    // ---- against the bot ------------------------------------------------------------------------------------
    await page.click("#startBtn");
    let st = await until(async () => { const g = await live(); return g && g.game && g.game.turn === "player" ? g : null; }, 10000);
    check(st && st.game.doubleIn === true && st.game.doubleOut === true, "the game is 301 double in, double out");
    check(/Double In: type what scored from the double on/.test(await hint()), "the keypad says how to enter: " + await hint());
    await type(0);
    st = await until(async () => { const g = await live(); return g && g.game.visits.length >= 2 && g.game.turn === "player" && !g.game.visitDarts.length ? g : null; }, 20000);
    check(st && st.game.remaining.player === 301, "no double: still 301");
    const botVisit = st && st.game.visits.find((v) => v.who === "bot");
    const firstScoring = st ? (st.game.darts.bot.find((d) => /^D/.test(d.s)) || {}).s : null;
    check(st && (st.game.remaining.bot === 301 ? !st.game.opened.bot : st.game.opened.bot && /^D/.test(firstScoring)), "the bot needs a double too: " + JSON.stringify({ left: st && st.game.remaining.bot, darts: st && st.game.darts.bot.map((d) => d.s), visit: botVisit && botVisit.scored }));
    await page.keyboard.type("171"); await H.sleep(200);
    await page.keyboard.press("Enter"); await H.sleep(600);
    st = await live();
    check(st.game.remaining.player === 301, "171 can't open with a double: refused, still 301");
    await page.keyboard.press("Escape").catch(() => {});
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("Backspace");
    await type(100);
    st = await until(async () => { const g = await live(); return g && g.game.opened && g.game.opened.player ? g : null; }, 6000);
    check(st && st.game.remaining.player === 201, "in with the double: 100 counts, 201 left");
    await page.click("#quitBtn").catch(() => {});
    await H.sleep(1500);

    // ---- against another player ---------------------------------------------------------------------------
    const vs = Object.assign({}, base, { doubleIn: true, opponent: "human", oppName: "Ashley", oppEmail: "ash@example.com" });
    await station.clear();
    await page.evaluate((s) => localStorage.setItem("dt_practice_settings", s), JSON.stringify(vs));
    await page.goto(url);
    await page.waitForSelector("#startBtn", { state: "visible", timeout: 15000 });
    check(await page.$eval("#doubleIn", (e) => e.checked), "Double In stays on for the next game");
    await page.click("label:has(input[name=opp][value=human])");
    await H.sleep(300);
    if (await page.$eval("#oppEmail", (e) => e.offsetParent !== null)) { await page.fill("#oppName", "Ashley"); await page.fill("#oppEmail", "ash@example.com"); }
    await page.click("#startBtn");
    st = await until(async () => { const g = await live(); return g && g.game && g.match && g.match.human ? g : null; }, 10000);
    check(st && st.game.doubleIn === true, "two players: double in");
    await type(0);       // you: no double
    await type(100);     // Ashley: in
    st = await until(async () => { const g = await live(); return g && g.game.visits.length >= 2 ? g : null; }, 6000);
    check(st && st.game.remaining.player === 301 && st.game.remaining.bot === 201 && st.game.opened.bot && !st.game.opened.player, "each player opens on their own: " + JSON.stringify(st && { left: st.game.remaining, opened: st.game.opened }));
    check(!errors.length, "no page errors: " + errors.join("; "));
  } catch (e) {
    check(false, "threw: " + (e && e.stack || e));
  } finally {
    if (station) await station.env.clearFirestore().catch(() => {});
    if (station) await station.stop().catch(() => {});
    await browser.close().catch(() => {});
    server.kill();
    console.log(failed() ? `${failed()} check(s) failed` : "all checks passed");
    process.exit(failed() ? 1 : 0);
  }
})();
