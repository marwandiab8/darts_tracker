# The tracker

Three darts at each number, 20 down to 1 and then the bull. Only the number thrown at counts; a miss uses up one of its three darts.

- **The page:** `public/index.html`. **The rules:** `public/tracker-engine.js` (tested in `tests/tracker-engine.test.cjs`). **Board mode:** the shared kit `public/board-mode.js` + `public/board-mode.css`, also used by Doubles.
- **Scoring:** standard counts S/D/T as 1/2/3 marks, the outer bull 1 and the bullseye 2. Singles counts hits.

## Board mode

A full-screen scoreboard to read from the oche. Turn it on with **Board mode** under Save. It stays on for that device, also after a reload, until **Exit**. Turning it on the first time also turns the **Voice** on.

- **The number to throw at**, huge, with "Dart 2 of 3" and the next three numbers. The board lights that number's triple and double, and the bull's two rings at the bull.
- **Pace**, under the dart count: after each number, your score so far against the average of your saved sessions at the same point and against your best session's ("After 17: 23 · avg 21.4 · PB pace 26"). Green when you're on PB pace, red when you're below your average. Partial sessions and the other game mode don't count.
- **Three dart boxes** say what each dart counted as: "T20 · Triple: 3 marks", "S1 · Next door, in the 1", "Miss · Off the board", "Not seen · Counted as a miss" (filled in at a pull-out), "Not read · Tap the board where it landed" (a dart the cameras saw but couldn't read). The board shows this visit's darts as numbered dots.
- **After a number's third dart** the screen says "Pull your darts out, then 19" and keeps that visit's darts showing until the pull-out (cameras) or the next dart.
- **Fixing a dart:** tap its box or its dot. The choices are Triple/Double/Single of that number (Bullseye/Outer bull at the bull), "A miss", and "Not a dart: remove it" (for a camera dart that wasn't one; the number gets that dart back). The number is scored again from its darts. A fixed camera dart is a note the cameras learn from (`board-learn.js`), with the dart moved into the bed you chose.
- **Fixing an earlier number (2026-12-27, Marwan: "when I am playing 12 darts it would be too late to undo until I get to 8 to correct"):** the strip of the 21 numbers under the board is tappable. A number with darts opens a sheet with its darts, a row each: what the dart is now, and Triple / Double / Single / Miss (Bullseye / Outer bull / Miss at the bull). One tap changes a dart; the sheet stays open and follows, also when another device changes that number. Only that number is scored again: the numbers thrown at since, and the one being thrown at, stay as they are. Each change is one Undo step and a fix like the one above (the voice says "Fixed: double.", a camera dart is a note the cameras learn from). "‹ 19" and "17 ›" step to the numbers either side that have darts, since the cells are narrow on a phone. The sheet has no "Not a dart: remove it": taking a dart out of an earlier number would send the next dart back to it. In the code: `cells[].edit` and `dartsView()` in `tracker-engine.js`, `cellSheet` / `cellFix` in `board-mode.js` (off for the other games, which don't give a `cellSheet`), `trackerCellSheet` in `index.html`.
- **Big buttons:** Single, Double, Triple, Miss (at the bull: Outer bull, Bullseye, Miss) enter a dart at the number being thrown at. A tap on the board enters a dart where you tapped. **Undo (n)** goes back one change at a time, from any device.
- **The voice** says each dart ("Triple.", "Miss.") and, at a number's third dart, the number, the visit and what is next: "20. Triple, single, miss. Next, 19." Three alike are said as one ("20. Three misses. Next, 19."), and the last number ends with "That's the session. Total, 23." It is said a little slower than the voice's own pace (`VOICE_RATE` 0.9 in `index.html`) and a sentence at a time with a 350 ms stop between (`VOICE_GAP_MS`, `speakParts`), so it doesn't run together. The running total is not said any more (it was, as "4 in all", until Nov 17, 2026): the owner hears this line after every visit and asked for it shorter and slower. **The app says and shows "triple", never "treble"** (his choice, the same day: it is what players say), on every page. Every device with Voice on says each line once; lines from before the page opened are skipped. The line is part of the shared session (`say: { id, text }`).
- **The recap** when all 21 numbers are done: the total against your average and best (or "A new best!"), darts hit, triples and doubles, the numbers that went better than usual, and the three to practise next (the lowest hit rate over this session and your last 10). **Save the session** saves it.
- **The screen stays on** (wake lock) while a session runs in Board mode.

## What a session keeps

The session being entered is shared between devices in `liveSessions/{uid}` (see `live-sync.js` and the comments at the top of `tracker-engine.js`). Besides the entry, the dots and the darts thrown at each number, it keeps every dart in order, misses included (`darts`), whether the darts were pulled out since the last one (`pulled`), and the latest voice line (`say`). Pages from before these were shared ignore them, and `dartsOf()` rebuilds a number's darts from its entry when the list doesn't match.

A saved session (`sessions/{id}`) also has, since Nov 13, 2026:
- `throws`: every dart in order, `{ t, r, l, x?, y?, seq?, src, f? }`: the number thrown at, what it counted as (`S`/`D`/`T`, `-` a miss), what it landed in (`T20`, `S1`, `SB`, `DB`, `MISS`, or empty when not known), where (fractions of the board's radius, misses included), the cameras' count, where it came from (`cam`, `tap`, `btn`, `typed`, `unseen`), and `f: 1` when fixed by hand. Loading a saved session brings its darts back.
- `startedAtMs`: when its first dart went in.

## The cameras

See [camera-scoring.md](camera-scoring.md): a visit belongs to the number at its first dart; a pull-out fills that number's unseen darts as misses; a dart after its number has three isn't counted; a 4th dart without a pull-out starts the next visit.

## A handful of darts

**A handful of darts (2026-11-28, Marwan: "I like to practice with the 12 darts"):** "Pull out after" 3, 6, 9 or 12 (beside the Camera switch; this device's choice, `localStorage dt_handful`, shared with the other pages). With more than 3, every 3 darts at the board are a visit, exactly as if the darts had been pulled out after each 3, and pulling them out ends the handful. The camera station is asked for visits of that many while this page is in view and a session is under way (`watcher.expect`, see `docs/camera-scoring.md`), since it otherwise reads anything after a visit's third dart as a hand. In the tracker that is the rule a 4th dart without a pull-out always followed: darts 4 to 6 go to the next number, and so on. The take-out fills the number in progress with misses for the darts the cameras didn't see. Board mode shows the next number at once instead of "Pull your darts out" while there is room for more in the board (`shownNumber(s, handful)`, the shared session's `inBoard`).

## Tests

- `node --test tests/tracker-engine.test.cjs`: the rules, every dart kept, the buttons, fixing and removing a dart, fixing a dart of an earlier number, the Board view, pace, the recap, the voice lines, throws.
- `E2E=tracker npm run test:e2e`: `tracker.e2e.cjs` (two devices, the cameras' visits, typed rows, taps at the same moment, Save, Load) and `tracker-board.e2e.cjs` (Board mode on an iPad with the cameras and a computer following: each dart's box, a dart that couldn't be read tapped on the board, a fix, Undo from the computer, the buttons, a number opened from the strip and one of its darts fixed after the next number was thrown at, the bull's buttons, the voice on the iPad only, pace, the recap, Save with throws, a reload keeping Board mode, the cameras and the voice, the wake lock).
