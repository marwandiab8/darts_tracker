// Reading darts from cameras: the maths, with no DOM in it, so `node --test tests/board-vision.test.cjs`
// can check it and the pages load the same file with a plain <script> tag (as BoardVision).
//
// How it works, in short (docs/camera-scoring.md has the long version):
//
// 1. Calibration. For each camera you tap five known points of the board on its picture: where four
//    of the wires between numbers meet the outside of the double ring, and the centre of the bull.
//    From those a homography is worked out: a map from any pixel of that camera to the point of the
//    board (the flat face, where darts go in) that the pixel looks at. Then it is matched to the
//    board's own rings and wires in the picture, several hundred edges of them, which corrects the
//    taps and the bend of the camera's wide lens (refineCalibration).
// 2. Spotting a dart. The page keeps the picture from just before each throw. When the picture
//    changes and then holds still again, the difference between the two is the new dart.
// 3. Finding its point. Seen from a camera to one side, a dart is a streak: thin at the point and
//    barrel, wide at the flight. Mapped onto the board, that streak lies along a straight line that
//    passes exactly through the hole the dart made, whichever way the dart leans. The point is
//    where both cameras see dart on the board (the rest of the dart stands off it, so it lands in
//    different places for the two cameras), near an end of each streak. With one camera, the thin
//    end of the streak is used.
//
// Board coordinates are real ones here: fractions of the radius of the outside of the double ring
// (170 mm), centre 0,0, y growing downward. The app's drawn board has wider trebles, doubles and
// bulls than a real one, so `realToApp` turns a real position into the app position that scores the
// same, which is what the practice pages take.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BoardVision = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // --- the board ---------------------------------------------------------------------------------

  // Regulation sizes, as radii in millimetres (WDF/PDC).
  const MM = { bullIn: 6.35, bullOut: 15.9, tripleIn: 99, tripleOut: 107, doubleIn: 162, edge: 170 };
  const RING_KEYS = ["bullIn", "bullOut", "tripleIn", "tripleOut", "doubleIn", "edge"];
  const REAL = {};
  for (const key of RING_KEYS) REAL[key] = MM[key] / MM.edge;
  // The app's drawn board. Must match GEOM in practice-engine.js and drawBoard in index.html.
  const APP = { bullIn: 0.05, bullOut: 0.12, tripleIn: 0.54, tripleOut: 0.62, doubleIn: 0.9, edge: 1 };
  const SEG_ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const WEDGE = (Math.PI * 2) / 20;

  // What a dart at (x, y) scores on a board with the given ring sizes (REAL or APP).
  function classify(x, y, geom) {
    const g = geom || REAL;
    const r = Math.hypot(x, y);
    if (!(r <= g.edge)) return { target: null, ring: null, label: "MISS", points: 0 };
    if (r <= g.bullIn) return { target: "BULL", ring: "D", label: "DB", points: 50 };
    if (r <= g.bullOut) return { target: "BULL", ring: "S", label: "SB", points: 25 };
    let rel = Math.atan2(y, x) - (-Math.PI / 2 - WEDGE / 2);
    while (rel < 0) rel += Math.PI * 2;
    while (rel >= Math.PI * 2) rel -= Math.PI * 2;
    const number = SEG_ORDER[Math.floor(rel / WEDGE)] || 20;
    let ring = "S";
    if (r >= g.doubleIn) ring = "D";
    else if (r >= g.tripleIn && r <= g.tripleOut) ring = "T";
    const mult = ring === "T" ? 3 : ring === "D" ? 2 : 1;
    return { target: String(number), ring, label: ring + number, points: number * mult };
  }

  // How far (in board radii) a point is from the nearest wire: a ring or the wire between two
  // numbers. A dart that close is worth a second look.
  function wireDistance(x, y) {
    const r = Math.hypot(x, y);
    let best = Infinity;
    for (const key of RING_KEYS) best = Math.min(best, Math.abs(r - REAL[key]));
    if (r > REAL.bullOut && r <= 1) {
      let rel = Math.atan2(y, x) - (-Math.PI / 2 - WEDGE / 2);
      while (rel < 0) rel += Math.PI * 2;
      const off = rel % WEDGE;
      best = Math.min(best, r * Math.sin(Math.min(off, WEDGE - off)));
    }
    return best;
  }

  // Ring by ring, a straight stretch from one board's radii to the other's, so a point keeps its
  // number and ring. Off the board (past 1) nothing changes.
  function remapRadius(r, from, to) {
    if (!(r > 0)) return 0;
    let r0 = 0, t0 = 0;
    for (const key of RING_KEYS) {
      const r1 = from[key], t1 = to[key];
      if (r <= r1) return t0 + ((r - r0) * (t1 - t0)) / (r1 - r0);
      r0 = r1; t0 = t1;
    }
    return r;
  }

  function realToApp(p) {
    const r = Math.hypot(p.x, p.y);
    if (!r) return { x: 0, y: 0 };
    const k = remapRadius(r, REAL, APP) / r;
    return { x: p.x * k, y: p.y * k };
  }

  function appToReal(p) {
    const r = Math.hypot(p.x, p.y);
    if (!r) return { x: 0, y: 0 };
    const k = remapRadius(r, APP, REAL) / r;
    return { x: p.x * k, y: p.y * k };
  }

  // The wire between SEG_ORDER[i] and SEG_ORDER[i + 1], as an angle (0 is 3 o'clock, clockwise).
  const wireAngle = (i) => -Math.PI / 2 + WEDGE / 2 + i * WEDGE;
  const onEdge = (i) => ({ x: Math.cos(wireAngle(i)), y: Math.sin(wireAngle(i)) });

  // The points tapped on each camera's picture to calibrate it, in order. Four are on the outside
  // of the double ring a quarter of the way round from each other, so they are far apart in every
  // camera, and the bull ties down the middle (five points also show up a mistap).
  const CAL_POINTS = [
    { id: "20-1", short: "20 | 1", text: "Where the wire between 20 and 1 meets the outside of the double ring (top)", ...onEdge(0) },
    { id: "6-10", short: "6 | 10", text: "Where the wire between 6 and 10 meets the outside of the double ring (right)", ...onEdge(5) },
    { id: "3-19", short: "3 | 19", text: "Where the wire between 3 and 19 meets the outside of the double ring (bottom)", ...onEdge(10) },
    { id: "11-14", short: "11 | 14", text: "Where the wire between 11 and 14 meets the outside of the double ring (left)", ...onEdge(15) },
    { id: "bull", short: "Bull", text: "The centre of the bull", x: 0, y: 0 },
  ];

  // --- 3x3 matrices and homographies -------------------------------------------------------------
  // A matrix is a flat array of 9 numbers, row by row.

  function mul3(a, b) {
    const out = new Array(9);
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
    return out;
  }

  function inv3(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!det || !Number.isFinite(det)) return null;
    const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
    return inv.map((v) => v / det);
  }

  function applyH(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    if (!w || !Number.isFinite(w)) return null;
    return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
  }

  // Least squares, by Gaussian elimination with partial pivoting. Returns null if singular.
  function solveLinear(A, b) {
    const n = b.length, M = A.map((row, i) => row.concat([b[i]]));
    for (let col = 0; col < n; col += 1) {
      let pivot = col;
      for (let r = col + 1; r < n; r += 1) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
      if (Math.abs(M[pivot][col]) < 1e-12) return null;
      [M[col], M[pivot]] = [M[pivot], M[col]];
      for (let r = col + 1; r < n; r += 1) {
        const f = M[r][col] / M[col][col];
        if (!f) continue;
        for (let c = col; c <= n; c += 1) M[r][c] -= f * M[col][c];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r -= 1) {
      let s = M[r][n];
      for (let c = r + 1; c < n; c += 1) s -= M[r][c] * x[c];
      x[r] = s / M[r][r];
    }
    return x;
  }

  // Moves points to be centred on 0,0 with an average distance of sqrt(2), which keeps the
  // homography's equations well conditioned whatever the picture size.
  function normalizer(pts) {
    let mx = 0, my = 0;
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= pts.length; my /= pts.length;
    let d = 0;
    for (const p of pts) d += Math.hypot(p.x - mx, p.y - my);
    d /= pts.length;
    const s = d > 0 ? Math.SQRT2 / d : 1;
    return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  }

  // The homography that takes each of `src` to the matching `dst` (four or more pairs, best fit
  // when there are more). Null when the points cannot define one (three in a line, say).
  function homography(src, dst) {
    if (!src || !dst || src.length < 4 || src.length !== dst.length) return null;
    const Ts = normalizer(src), Td = normalizer(dst);
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0)), Atb = new Array(8).fill(0);
    const add = (row, rhs) => {
      for (let i = 0; i < 8; i += 1) {
        Atb[i] += row[i] * rhs;
        for (let j = 0; j < 8; j += 1) AtA[i][j] += row[i] * row[j];
      }
    };
    for (let k = 0; k < src.length; k += 1) {
      const s = applyH(Ts, src[k].x, src[k].y), d = applyH(Td, dst[k].x, dst[k].y);
      add([s.x, s.y, 1, 0, 0, 0, -d.x * s.x, -d.x * s.y], d.x);
      add([0, 0, 0, s.x, s.y, 1, -d.y * s.x, -d.y * s.y], d.y);
    }
    const h = solveLinear(AtA, Atb);
    if (!h) return null;
    const TdInv = inv3(Td);
    if (!TdInv) return null;
    const H = mul3(mul3(TdInv, h.concat([1])), Ts);
    if (!H.every(Number.isFinite) || Math.abs(H[8]) < 1e-15) return null;
    return H.map((v) => v / H[8]);
  }

  // The calibration for one camera from the pixels tapped for CAL_POINTS (in order; null for a
  // point not tapped). `error` is how far, on average, the tapped points sit from where the fit
  // puts them, in millimetres on the board. More than about 3 mm means a point was mistapped.
  function calibrate(tapped, width, height) {
    const src = [], dst = [];
    CAL_POINTS.forEach((point, i) => {
      if (tapped[i]) { src.push(tapped[i]); dst.push({ x: point.x, y: point.y }); }
    });
    const H = homography(src, dst);
    if (!H) return null;
    let sum = 0;
    src.forEach((p, i) => {
      const q = applyH(H, p.x, p.y);
      sum += q ? Math.hypot(q.x - dst[i].x, q.y - dst[i].y) ** 2 : 1;
    });
    return { H, width, height, points: tapped.map((p) => (p ? { x: p.x, y: p.y } : null)), error: Math.sqrt(sum / src.length) * MM.edge };
  }

  // --- the lens ----------------------------------------------------------------------------------
  //
  // A webcam's wide lens bends the picture: the farther from the middle of the lens, the more it
  // is squeezed in (barrel distortion). A homography alone can't follow that, so a calibration fitted
  // to points on the double ring puts the trebles and the bull a little off between them. One number
  // describes the bend well enough (the "division model"): a picture point p is where a perfect lens
  // would have put  c + (p - c) / (1 + k |p - c|² / s²),  c being the middle of the lens and s half
  // the picture's diagonal. k < 0 is the usual barrel bend; 0 is none. A calibration's `lens` is
  // { cx, cy, s, k } (or missing, for none), and its H then maps the straightened picture to the board.

  function undistort(lens, x, y) {
    if (!lens || !lens.k) return { x, y };
    const dx = (x - lens.cx) / lens.s, dy = (y - lens.cy) / lens.s;
    const f = 1 / (1 + lens.k * (dx * dx + dy * dy));
    return { x: lens.cx + (x - lens.cx) * f, y: lens.cy + (y - lens.cy) * f };
  }

  // The other way: where the lens puts the point a perfect lens would show at (x, y).
  function distort(lens, x, y) {
    if (!lens || !lens.k) return { x, y };
    const dx = (x - lens.cx) / lens.s, dy = (y - lens.cy) / lens.s, ru2 = dx * dx + dy * dy;
    // ru = rd / (1 + k rd²), solved for rd (the root that is ru when k is 0).
    const disc = 1 - 4 * lens.k * ru2;
    if (disc < 0) return null;
    const f = 2 / (1 + Math.sqrt(disc));
    return { x: lens.cx + (x - lens.cx) * f, y: lens.cy + (y - lens.cy) * f };
  }

  // Picture pixel <-> board for a calibration, through its lens and homography.
  function mapper(cal) {
    const H = cal.H, Hi = inv3(cal.H), lens = cal.lens && cal.lens.k ? cal.lens : null;
    return {
      toBoard(x, y) {
        const u = lens ? undistort(lens, x, y) : { x, y };
        return applyH(H, u.x, u.y);
      },
      toPixel(bx, by) {
        const u = Hi && applyH(Hi, bx, by);
        return u && (lens ? distort(lens, u.x, u.y) : u);
      },
    };
  }

  // --- matching the board in the picture -----------------------------------------------------------
  //
  // Five taps are only as good as the taps, and with a bent lens even perfect ones leave the rings
  // drawn between them a little off. So, starting from the taps, this looks at the picture itself:
  // near where each ring and wire should be, it finds where the colour steps (the red and green rings
  // against the black, cream and silver around them; black segments against cream ones), several
  // hundred places all round the board, and fits the homography and the lens's bend to all of them
  // at once. A dart left in the board or a glare spoils a few of those places; they are left out.

  const WIRE_HALF = 0.5 / MM.edge; // the coloured beds stop about half a wire short of its middle

  // Colour at a point of an RGBA picture (pixel i covers i to i + 1), smoothly between pixels.
  function sampler(image) {
    const { data, width, height } = image, rgb = [0, 0, 0];
    return (x, y) => {
      const fx = x - 0.5, fy = y - 0.5, ix = Math.floor(fx), iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix + 1 >= width || iy + 1 >= height) return null;
      const ax = fx - ix, ay = fy - iy, i = (iy * width + ix) * 4, j = i + width * 4;
      for (let c = 0; c < 3; c += 1) {
        rgb[c] = (data[i + c] * (1 - ax) + data[i + 4 + c] * ax) * (1 - ay) + (data[j + c] * (1 - ax) + data[j + 4 + c] * ax) * ay;
      }
      return rgb;
    };
  }

  // What tells the parts of the board apart, and how big a step in it counts.
  const SIGNALS = {
    colour: { of: (c) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]), step: 35 }, // red and green rings
    red: { of: (c) => c[0] - c[1], step: 60 }, // red against green
    light: { of: (c) => c[0] + c[1] + c[2], step: 110 }, // cream against black
  };

  // Along a path over the board (t -> board point), the place within `win` of t0 where the signal
  // steps up (dir 1) or down (-1) the most, as a picture point; null without a clear step there.
  function findStep(m, sample, signal, path, t0, win, dir) {
    const p0 = path(t0), p1 = path(t0 + win * 0.1);
    const a = m.toPixel(p0.x, p0.y), b = m.toPixel(p1.x, p1.y);
    if (!a || !b) return null;
    const pxPerT = Math.hypot(b.x - a.x, b.y - a.y) / (win * 0.1);
    if (!(pxPerT > 0)) return null;
    win = Math.max(win, 7 / pxPerT); // room for the levels either side, however small the board is
    const dt = 0.5 / pxPerT, n = Math.round((2 * win) / dt) + 1; // half a pixel apart
    if (n < 16 || n > 4000) return null;
    const vals = new Float64Array(n);
    for (let k = 0; k < n; k += 1) {
      const q = path(t0 - win + k * dt), p = m.toPixel(q.x, q.y), c = p && sample(p.x, p.y);
      if (!c) return null;
      vals[k] = signal.of(c);
    }
    const d = new Float64Array(n);
    let best = -Infinity, bk = -1;
    for (let k = 2; k < n - 2; k += 1) {
      d[k] = dir * (vals[k + 1] + vals[k + 2] - vals[k - 1] - vals[k - 2]);
      if (d[k] > best) { best = d[k]; bk = k; }
    }
    if (bk < 6 || bk > n - 7) return null; // at the end of the window: the real step may be beyond it
    // The levels either side, one to three pixels off, must differ clearly.
    let lo = 0, hi = 0;
    for (let k = 2; k <= 6; k += 1) { lo += vals[bk - k]; hi += vals[bk + k]; }
    if ((dir * (hi - lo)) / 5 < signal.step) return null;
    const den = d[bk - 1] - 2 * d[bk] + d[bk + 1];
    const off = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (d[bk - 1] - d[bk + 1])) / den)) : 0;
    const q = path(t0 - win + (bk + off) * dt);
    return m.toPixel(q.x, q.y);
  }

  // The board's edges in a picture, looked for within `win` (board radii) of where calibration
  // `cal` puts them. Each is { p (picture point), ring (its radius) } or { p, wire (its angle) }.
  function boardEdges(image, cal, win) {
    const m = mapper(cal), sample = sampler(image), out = [];
    const ray = (a) => (t) => ({ x: Math.cos(a) * t, y: Math.sin(a) * t });
    const arc = (r) => (t) => ({ x: Math.cos(t) * r, y: Math.sin(t) * r });
    const add = (p, what) => { if (p) out.push(Object.assign({ p }, what)); };
    // Rings: going outward, into and out of the treble and the double, along rays through the
    // middle and both sides of every segment (clear of the wires between segments).
    const rings = [
      { r: REAL.tripleIn + WIRE_HALF, dir: 1 },
      { r: REAL.tripleOut - WIRE_HALF, dir: -1 },
      { r: REAL.doubleIn + WIRE_HALF, dir: 1 },
      { r: 1 - WIRE_HALF, dir: -1 },
    ];
    for (let i = 0; i < 20; i += 1) {
      for (const f of [-0.3, 0, 0.3]) {
        const along = ray(-Math.PI / 2 + (i + f) * WEDGE);
        for (const ring of rings) add(findStep(m, sample, SIGNALS.colour, along, ring.r, win, ring.dir), { ring: ring.r });
      }
      // The bull: red inside green, then out into the singles.
      const along = ray(-Math.PI / 2 + i * WEDGE);
      add(findStep(m, sample, SIGNALS.red, along, REAL.bullIn, Math.min(win, REAL.bullIn * 0.7), -1), { ring: REAL.bullIn });
      add(findStep(m, sample, SIGNALS.colour, along, REAL.bullOut - WIRE_HALF, Math.min(win, 0.04), -1), { ring: REAL.bullOut - WIRE_HALF });
    }
    // The wires between segments: going round, black to cream (or back) in the singles and red to
    // green in the rings. Segment i is a black one (red rings) when i is even.
    const arcs = [0.3, 0.42, 0.52, (REAL.tripleIn + REAL.tripleOut) / 2, 0.7, 0.8, 0.89, (REAL.doubleIn + 1) / 2];
    for (let i = 0; i < 20; i += 1) {
      const w = wireAngle(i), blackFirst = i % 2 === 0;
      for (const r of arcs) {
        const inRing = r > REAL.tripleIn && r < REAL.tripleOut ? true : r > REAL.doubleIn;
        const signal = inRing ? SIGNALS.red : SIGNALS.light;
        const dir = inRing ? (blackFirst ? -1 : 1) : (blackFirst ? 1 : -1);
        // Black against a silver wire is a bigger step than silver against cream, so in the singles
        // the step sits a little to the black side of the wire's middle.
        const at = inRing ? w : w - (dir * WIRE_HALF * 0.5) / r;
        add(findStep(m, sample, signal, arc(r), at, Math.min(0.3 * WEDGE, (win * 1.5) / r), dir), { wire: at });
      }
    }
    return out;
  }

  // The homography and lens bend that best fit `edges` (and, a little, the taps), starting from
  // calibration `start`. The lens's middle and size stay as given. Gauss-Newton with damping
  // (Levenberg-Marquardt), reweighted so the few edges that don't fit (a dart, a glare) drop out.
  function fitBoard(edges, taps, start, center, s, withLens) {
    const T = [1 / s, 0, -center.x / s, 0, 1 / s, -center.y / s, 0, 0, 1];
    const Ti = [s, 0, center.x, 0, s, center.y, 0, 0, 1];
    // In lens units (picture point minus the lens's middle, over s), straightened, to the board.
    const h0 = mul3(start.H, Ti).map((v, _, all) => v / all[8]);
    const k0 = withLens && start.lens && start.lens.k ? start.lens.k : 0;
    let q = h0.slice(0, 8).concat([k0]);
    const P = withLens ? 9 : 8;
    const pts = edges.map((e) => ({ x: (e.p.x - center.x) / s, y: (e.p.y - center.y) / s, ring: e.ring, wire: e.wire }));
    const tps = taps.map((t) => ({ x: (t.p.x - center.x) / s, y: (t.p.y - center.y) / s, b: t.b }));
    const nRes = pts.length + tps.length * 2 + 1;
    const weights = new Float64Array(pts.length).fill(1);
    const TAP_W = 0.2, K_W = 0.01; // taps count for little next to hundreds of edges; k is kept modest
    const res = (qq, out, weighted) => {
      const k = withLens ? qq[8] : 0;
      const to = (x, y) => {
        const f = 1 / (1 + k * (x * x + y * y)), u = x * f, v = y * f, w = qq[6] * u + qq[7] * v + 1;
        return { x: (qq[0] * u + qq[1] * v + qq[2]) / w, y: (qq[3] * u + qq[4] * v + qq[5]) / w };
      };
      let j = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i], b = to(pt.x, pt.y), r = Math.hypot(b.x, b.y);
        let d;
        if (pt.ring !== undefined) d = r - pt.ring;
        else {
          let da = Math.atan2(b.y, b.x) - pt.wire;
          da -= Math.round(da / (Math.PI * 2)) * Math.PI * 2;
          d = r * da;
        }
        out[j++] = Number.isFinite(d) ? d * (weighted ? weights[i] : 1) : 1;
      }
      for (const t of tps) {
        const b = to(t.x, t.y);
        out[j++] = (b.x - t.b.x) * TAP_W; out[j++] = (b.y - t.b.y) * TAP_W;
      }
      out[j++] = k * K_W;
      return out;
    };
    const r0 = new Float64Array(nRes), r1 = new Float64Array(nRes);
    const sumSq = (r) => { let t = 0; for (let i = 0; i < r.length; i += 1) t += r[i] * r[i]; return t; };
    const J = Array.from({ length: P }, () => new Float64Array(nRes));
    const solve = () => {
      let lambda = 1e-3;
      for (let it = 0; it < 40; it += 1) {
        res(q, r0, true);
        const c0 = sumSq(r0);
        for (let p = 0; p < P; p += 1) {
          const qp = q.slice(), step = 1e-7 * Math.max(1, Math.abs(q[p]));
          qp[p] += step;
          res(qp, r1, true);
          for (let i = 0; i < nRes; i += 1) J[p][i] = (r1[i] - r0[i]) / step;
        }
        const A = Array.from({ length: P }, () => new Array(P).fill(0)), g = new Array(P).fill(0);
        for (let a = 0; a < P; a += 1) {
          for (let b = a; b < P; b += 1) {
            let t = 0;
            for (let i = 0; i < nRes; i += 1) t += J[a][i] * J[b][i];
            A[a][b] = A[b][a] = t;
          }
          let t = 0;
          for (let i = 0; i < nRes; i += 1) t += J[a][i] * r0[i];
          g[a] = -t;
        }
        let improved = false, tiny = false;
        for (let tries = 0; tries < 10 && !improved; tries += 1) {
          const M = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-15 : v)));
          const delta = solveLinear(M, g);
          if (!delta) { lambda *= 10; continue; }
          const qn = q.slice();
          for (let p = 0; p < P; p += 1) qn[p] += delta[p];
          if (withLens && Math.abs(qn[8]) > 0.6) qn[8] = Math.sign(qn[8]) * 0.6;
          const c1 = sumSq(res(qn, r1, true));
          if (c1 < c0) {
            tiny = c0 - c1 < 1e-10 * c0;
            q = qn; lambda = Math.max(1e-9, lambda / 3); improved = true;
          } else lambda *= 5;
        }
        if (!improved || tiny) break;
      }
    };
    let sigma = 0;
    for (let round = 0; round < 4; round += 1) {
      solve();
      res(q, r0, false);
      const abs = Array.from(r0.subarray(0, pts.length), Math.abs).sort((a, b) => a - b);
      sigma = Math.max(0.6 / MM.edge, 1.4826 * abs[abs.length >> 1]);
      for (let i = 0; i < pts.length; i += 1) {
        const a = Math.abs(r0[i]);
        weights[i] = a > 4 * sigma ? 0 : a > 1.5 * sigma ? Math.sqrt((1.5 * sigma) / a) : 1;
      }
    }
    solve();
    res(q, r0, false);
    let used = 0, sq = 0;
    for (let i = 0; i < pts.length; i += 1) if (weights[i] > 0) { used += 1; sq += r0[i] * r0[i]; }
    const h = q.slice(0, 8).concat([1]);
    const k = withLens ? q[8] : 0;
    return { H: mul3(h, T), lens: k ? { cx: center.x, cy: center.y, s, k } : null, used, rms: used ? Math.sqrt(sq / used) : Infinity };
  }

  // How far, at worst, the rings sit under calibration `after` from where `before` had them (mm):
  // how far off a set of taps was, or how far a camera has moved between two calibrations of it.
  function shiftBetween(before, after) {
    const now = mapper(after), then = mapper(before);
    let shift = 0;
    for (const r of [REAL.bullOut, (REAL.tripleIn + REAL.tripleOut) / 2, (REAL.doubleIn + 1) / 2]) {
      for (let k = 0; k < 72; k += 1) {
        const a = (k / 72) * Math.PI * 2, p = now.toPixel(Math.cos(a) * r, Math.sin(a) * r), b = p && then.toBoard(p.x, p.y);
        shift = Math.max(shift, b ? Math.hypot(b.x - Math.cos(a) * r, b.y - Math.sin(a) * r) * MM.edge : Infinity);
      }
    }
    return shift;
  }

  // A calibration matched to the board in `image` (RGBA { data, width, height }, the same size as
  // the picture `cal` was made on), starting from `cal`: one just tapped (from calibrate), or one
  // saved earlier, to check it against what the camera shows now. Null when too little of the
  // board could be made out, or the fit is not to be trusted. Otherwise the new calibration, whose
  // `refined` says how it went:
  //   edges   how many edges of the board it was fitted to
  //   rms     how far, on average, they sit from the fitted rings and wires (mm)
  //   shift   how far the rings moved from where `cal` had them, at worst (mm): for a tapped one,
  //           how far off the taps alone put them; for a saved one, how far the camera has moved
  //   offBy   for each tapped point, how far it is from where the fit puts it (mm)
  // Options: taps (false: ignore cal's tapped points, e.g. when the camera may have moved since),
  // center (the middle of the lens in the picture; default cal's lens's, else the picture's
  // middle), size (half the camera picture's diagonal; default likewise), lens (false: no bend),
  // maxShift (mm; a bigger move than this is not trusted), log (called after every round).
  function refineCalibration(cal, image, options) {
    const o = Object.assign({ taps: true, lens: true, center: null, size: null, maxShift: 25, windows: [0.05, 0.03, 0.018, 0.012], minEdges: 80 }, options);
    if (!cal || !cal.H || !inv3(cal.H) || !image || !image.data || !image.width) return null;
    const w = image.width, h = image.height;
    if (cal.width && (cal.width !== w || cal.height !== h)) return null;
    const lens0 = cal.lens && cal.lens.k ? cal.lens : null;
    const center = o.center || (lens0 ? { x: lens0.cx, y: lens0.cy } : { x: w / 2, y: h / 2 });
    const s = o.size || (lens0 ? lens0.s : Math.hypot(w, h) / 2);
    const taps = [];
    if (o.taps) {
      CAL_POINTS.forEach((pt, i) => {
        const t = cal.points && cal.points[i];
        if (t) taps.push({ p: t, b: { x: pt.x, y: pt.y } });
      });
    }
    let cur = { H: cal.H, lens: lens0 }, fit = null;
    for (const win of o.windows) {
      const edges = boardEdges(image, cur, win);
      if (edges.length < o.minEdges) return null;
      fit = fitBoard(edges, taps, cur, center, s, o.lens);
      if (o.log) o.log({ win, found: edges.length, used: fit.used, rms: fit.rms * MM.edge, k: fit.lens ? fit.lens.k : 0 });
      if (fit.used < o.minEdges || !fit.H.every(Number.isFinite) || !inv3(fit.H)) return null;
      cur = { H: fit.H, lens: fit.lens };
    }
    if (fit.rms * MM.edge > 2.5) return null;
    const refined = mapper(cur), shift = shiftBetween(cal, cur);
    // Moved this far, it has probably latched onto the wrong ring.
    if (!(shift <= o.maxShift)) return null;
    const offBy = (cal.points || []).map((t, i) => {
      if (!t) return null;
      const b = refined.toBoard(t.x, t.y);
      return b ? Math.hypot(b.x - CAL_POINTS[i].x, b.y - CAL_POINTS[i].y) * MM.edge : Infinity;
    });
    const placed = offBy.filter((d) => d !== null);
    const error = placed.length ? Math.sqrt(placed.reduce((t, d) => t + d * d, 0) / placed.length) : 0;
    return {
      H: cur.H, lens: cur.lens, width: w, height: h,
      points: (cal.points || []).map((p) => (p ? { x: p.x, y: p.y } : null)),
      error,
      refined: { edges: fit.used, rms: fit.rms * MM.edge, shift, offBy },
    };
  }

  // --- finding the board with nothing tapped -------------------------------------------------------
  //
  // Nothing else in a camera's picture is coloured like a dartboard: two rings of red and green
  // pieces, one inside the other. So the board can be found with no taps at all:
  //   1. Every pixel is called red, green or neither, against the picture's own white (so a dim
  //      picture, or one under warm light, works too).
  //   2. From a point inside the rings (the bull, which is the one red spot with green all round it;
  //      or, with a dart in the bull, the middle of everything coloured), 720 rays go outward. The
  //      last two bands of colour along each are the treble and the double ring, and where each
  //      ends is a point on the outside of that ring.
  //   3. Each ring's outside is a circle on the board, so an ellipse in the picture: one is fitted
  //      to each set of points, leaving out the stray ones (a logo on the number ring, a flight).
  //   4. The outer ellipse fixes the camera's view of the board's face, given where the board's
  //      middle shows in the picture, and that is the one spot that makes the treble's ellipse a
  //      circle about the middle as well.
  //   5. What is left is how the board is turned. The red and green pieces say that to within two
  //      numbers (the colours repeat every 36 degrees); the 20 is then the red piece nearest the
  //      top of the picture, or nearest where a calibration from before had it.
  // That is good to a couple of millimetres, which is all refineCalibration needs to take over.

  const RED = 1, GREEN = 2;

  // Each pixel of the picture as RED, GREEN or 0. `region` ({ x0, y0, x1, y1 }) limits it to part
  // of the picture (one half of OBS's two-cameras-in-one, say).
  function boardColours(image, region) {
    const { data, width: w, height: h } = image, cls = new Uint8Array(w * h);
    const x0 = region ? Math.max(0, Math.floor(region.x0)) : 0, x1 = region ? Math.min(w, Math.ceil(region.x1)) : w;
    const y0 = region ? Math.max(0, Math.floor(region.y0)) : 0, y1 = region ? Math.min(h, Math.ceil(region.y1)) : h;
    // The picture's white: what the brightest fiftieth of it reaches in each colour (the cream
    // segments, usually). Colours are judged against it.
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    let count = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0, p = (y * w + x0) * 4; x < x1; x += 2, p += 8) {
        hist[0][data[p]] += 1; hist[1][data[p + 1]] += 1; hist[2][data[p + 2]] += 1;
        count += 1;
      }
    }
    if (!count) return cls;
    const white = hist.map((bins) => {
      let left = count * 0.02, v = 255;
      while (v > 0 && (left -= bins[v]) > 0) v -= 1;
      return Math.max(v, 1);
    });
    const top = Math.max(white[0], white[1], white[2]);
    if (top < 60) return cls; // too dark to tell colours apart
    const gain = white.map((v) => Math.min(2, top / v));
    const redStep = Math.max(20, top * 0.16), greenStep = Math.max(11, top * 0.09);
    const redMin = top * 0.3, greenMin = top * 0.22;
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0, i = y * w + x0, p = i * 4; x < x1; x += 1, i += 1, p += 4) {
        const r = data[p] * gain[0], g = data[p + 1] * gain[1], b = data[p + 2] * gain[2];
        if (r - (g > b ? g : b) >= redStep && r >= redMin) cls[i] = RED;
        else if (g - (r > b ? r : b) >= greenStep && g >= greenMin) cls[i] = GREEN;
      }
    }
    return cls;
  }

  // The bull: a red blob with green all round it. { x, y } in the picture, or null.
  function findBull(cls, w, h) {
    const seen = new Uint8Array(w * h), stack = new Int32Array(w * h);
    let best = null;
    for (let start = 0; start < w * h; start += 1) {
      if (cls[start] !== RED || seen[start]) continue;
      let top = 0, n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[top++] = start; seen[start] = 1;
      while (top) {
        const i = stack[--top], x = i % w, y = (i - x) / w;
        n += 1; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && cls[i - 1] === RED && !seen[i - 1]) { seen[i - 1] = 1; stack[top++] = i - 1; }
        if (x < w - 1 && cls[i + 1] === RED && !seen[i + 1]) { seen[i + 1] = 1; stack[top++] = i + 1; }
        if (y > 0 && cls[i - w] === RED && !seen[i - w]) { seen[i - w] = 1; stack[top++] = i - w; }
        if (y < h - 1 && cls[i + w] === RED && !seen[i + w]) { seen[i + w] = 1; stack[top++] = i + w; }
      }
      if (n < 12 || n > 8000) continue;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw > 3 * bh || bh > 3 * bw || n < 0.45 * bw * bh) continue; // a disc, not a streak
      const cx = sx / n, cy = sy / n, size = Math.sqrt(n / Math.PI);
      // Outward from its middle in every direction: red, then green for a while.
      let ringed = 0;
      const DIRS = 32;
      for (let k = 0; k < DIRS; k += 1) {
        const a = (k / DIRS) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        let green = 0, gap = 0, out = false;
        for (let t = 0; t < size * 6 + 6; t += 0.5) {
          const x = Math.round(cx + dx * t), y = Math.round(cy + dy * t);
          if (x < 0 || y < 0 || x >= w || y >= h) break;
          const c = cls[y * w + x];
          if (!out) { if (c === RED) continue; out = true; }
          if (c === GREEN) green += 0.5;
          else if (green) break;
          else { gap += 0.5; if (gap > 3 + size * 0.4) break; }
        }
        if (green >= Math.max(2, size * 0.6)) ringed += 1;
      }
      const ring = ringed / DIRS;
      if (ring >= 0.75 && (!best || ring > best.ring || (ring === best.ring && n > best.n))) best = { x: cx + 0.5, y: cy + 0.5, ring, n };
    }
    return best;
  }

  // The middle of everything coloured: somewhere inside the rings when the board is most of the
  // colour in the picture.
  function colourCentre(cls, w, h) {
    let n = 0, sx = 0, sy = 0;
    for (let i = 0; i < w * h; i += 1) if (cls[i]) { n += 1; sx += i % w; sy += (i / w) | 0; }
    return n >= 400 ? { x: sx / n + 0.5, y: sy / n + 0.5 } : null;
  }

  // Outward from `c` along `rays` rays: where the last band of colour ends (the outside of the
  // double ring) and where the band before it ends (the outside of the treble). A band still going
  // at the picture's edge is cut off there, so it isn't counted.
  function ringEnds(cls, w, h, c, rays) {
    const double = [], treble = [], far = Math.hypot(w, h);
    for (let k = 0; k < rays; k += 1) {
      const a = (k / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
      const bands = [];
      let from = -1, last = -1, cut = false;
      for (let t = 0; t < far; t += 0.5) {
        const x = Math.floor(c.x + dx * t), y = Math.floor(c.y + dy * t);
        if (x < 0 || y < 0 || x >= w || y >= h) { cut = true; break; }
        if (cls[y * w + x]) { if (from < 0) from = t; last = t; }
        else if (from >= 0 && t - last > 1.5) { if (last + 0.5 - from >= 3) bands.push(last + 0.5); from = -1; }
      }
      if (from >= 0 && !cut && last + 0.5 - from >= 3) bands.push(last + 0.5);
      if (bands.length < 2) continue;
      const d = bands[bands.length - 1], t3 = bands[bands.length - 2];
      double.push({ x: c.x + dx * d, y: c.y + dy * d });
      treble.push({ x: c.x + dx * t3, y: c.y + dy * t3 });
    }
    return { double, treble };
  }

  // The conic through points near `o`, as a 3x3 matrix Q with p Q p = 0 for picture points p (as
  // x, y, 1), by least squares; null unless it is an ellipse. `use` (a list of 0/1) leaves points out.
  function fitConic(pts, o, use) {
    const s = 1 / 200; // keeps the equations well conditioned
    const N = Array.from({ length: 5 }, () => new Array(5).fill(0)), rhs = new Array(5).fill(0);
    pts.forEach((p, i) => {
      if (use && !use[i]) return;
      const x = (p.x - o.x) * s, y = (p.y - o.y) * s, row = [x * x, x * y, y * y, x, y];
      for (let a = 0; a < 5; a += 1) {
        rhs[a] += row[a];
        for (let b = 0; b < 5; b += 1) N[a][b] += row[a] * row[b];
      }
    });
    const q = solveLinear(N, rhs); // A x² + B xy + C y² + D x + E y = 1, about o
    if (!q || !(4 * q[0] * q[2] - q[1] * q[1] > 0)) return null;
    const about = [q[0] * s * s, (q[1] * s * s) / 2, (q[3] * s) / 2, (q[1] * s * s) / 2, q[2] * s * s, (q[4] * s) / 2, (q[3] * s) / 2, (q[4] * s) / 2, -1];
    // From coordinates about o to the picture's own.
    return mul3(mul3([1, 0, 0, 0, 1, 0, -o.x, -o.y, 1], about), [1, 0, -o.x, 0, 1, -o.y, 0, 0, 1]);
  }

  // About how far (pixels) a point is from a conic.
  function conicDistance(Q, p) {
    const u = Q[0] * p.x + Q[1] * p.y + Q[2], v = Q[3] * p.x + Q[4] * p.y + Q[5], t = Q[6] * p.x + Q[7] * p.y + Q[8];
    return Math.abs(p.x * u + p.y * v + t) / (2 * Math.hypot(u, v) || 1e-12);
  }

  // The ellipse most of the points lie on (within `tol` pixels): { Q, on (those points), of }.
  function fitEllipse(pts, o, tol, seed) {
    if (pts.length < 40) return null;
    const random = seeded(seed);
    let best = null, most = 0;
    for (let it = 0; it < 250; it += 1) {
      const pick = [];
      while (pick.length < 5) {
        const k = (random() * pts.length) | 0;
        if (!pick.includes(k)) pick.push(k);
      }
      const Q = fitConic(pick.map((k) => pts[k]), o);
      if (!Q) continue;
      let n = 0;
      for (const p of pts) if (conicDistance(Q, p) < tol) n += 1;
      if (n > most) { most = n; best = Q; }
    }
    if (!best) return null;
    for (let round = 0; round < 3; round += 1) {
      const next = fitConic(pts, o, pts.map((p) => (conicDistance(best, p) < tol ? 1 : 0)));
      if (!next) break;
      best = next;
    }
    return { Q: best, on: pts.filter((p) => conicDistance(best, p) < tol), of: pts.length };
  }

  // The map from the picture to the board's face that takes ellipse Q to the outside of the double
  // ring and picture point c to the middle; how the board is turned is still open. The polar of c
  // is where the board's face runs off to infinity in the picture: sent there, the ellipse is
  // centred on c, and a stretch makes it a circle.
  function conicToBoard(Q, c) {
    const Qc = mul3(mul3([1, 0, 0, 0, 1, 0, c.x, c.y, 1], Q), [1, 0, c.x, 0, 1, c.y, 0, 0, 1]); // about c
    if (!Qc[8]) return null;
    const a = Qc[2] / Qc[8], b = Qc[5] / Qc[8];
    const Q2 = mul3(mul3([1, 0, -a, 0, 1, -b, 0, 0, 1], Qc), [1, 0, 0, 0, 1, 0, -a, -b, 1]);
    const m11 = -Q2[0] / Q2[8], m12 = -Q2[1] / Q2[8], m22 = -Q2[4] / Q2[8];
    const tr = m11 + m22, det = m11 * m22 - m12 * m12;
    if (!(det > 0) || !(tr > 0)) return null;
    const root = Math.sqrt(det), t = Math.sqrt(tr + 2 * root); // the square root of a 2x2 matrix
    const stretch = [(m11 + root) / t, m12 / t, 0, m12 / t, (m22 + root) / t, 0, 0, 0, 1];
    return mul3(mul3(stretch, [1, 0, 0, 0, 1, 0, a, b, 1]), [1, 0, -c.x, 0, 1, -c.y, 0, 0, 1]);
  }

  // The middle of the circle through points (least squares).
  function circleCentre(pts) {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
    for (const p of pts) {
      const row = [p.x, p.y, 1], z = p.x * p.x + p.y * p.y;
      for (let i = 0; i < 3; i += 1) {
        b[i] += row[i] * z;
        for (let j = 0; j < 3; j += 1) A[i][j] += row[i] * row[j];
      }
    }
    const q = solveLinear(A, b);
    return q ? { x: q[0] / 2, y: q[1] / 2 } : null;
  }

  // Where the board's middle shows in the picture, from the two rings alone: with the right
  // middle, the treble's outside is a circle about it. Tried with the outer ellipse's own middle,
  // the treble's circle comes out off-centre by (1 - its radius²) times the mistake; a few goes.
  function ringsCentre(Q, treble) {
    const det = Q[0] * Q[4] - Q[1] * Q[1];
    if (!det) return null;
    let c = { x: (Q[1] * Q[5] - Q[4] * Q[2]) / det, y: (Q[1] * Q[2] - Q[0] * Q[5]) / det };
    const k = 1 - REAL.tripleOut * REAL.tripleOut;
    for (let go = 0; go < 8; go += 1) {
      const H = conicToBoard(Q, c), Hi = H && inv3(H);
      if (!Hi) return null;
      const e = circleCentre(treble.map((p) => applyH(H, p.x, p.y)).filter(Boolean));
      const next = e && applyH(Hi, e.x / k, e.y / k);
      if (!next) return null;
      c = next;
      if (Math.hypot(e.x, e.y) / k < 2e-4) break;
    }
    return c;
  }

  // How the board is turned under map H0 (which has it the right size and place): the angle, within
  // 36 degrees, that puts red where the double's and treble's red pieces are and green where the
  // green ones are. `fit` is how much of the rings then has the right colour (1 is all of it), and
  // `seen` how much of them showed any colour.
  function ringsTurn(cls, w, h, H0) {
    const Hi = inv3(H0);
    if (!Hi) return null;
    const STEPS = 1440, sig = new Float32Array(STEPS);
    const radii = [0.962, 0.972, 0.982, 0.992, 0.59, 0.6, 0.61, 0.62];
    let total = 0;
    for (let k = 0; k < STEPS; k += 1) {
      const th = (k / STEPS) * Math.PI * 2, cos = Math.cos(th), sin = Math.sin(th);
      let v = 0;
      for (const r of radii) {
        const p = applyH(Hi, cos * r, sin * r);
        if (!p) continue;
        const x = Math.floor(p.x), y = Math.floor(p.y);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const c = cls[y * w + x];
        v += c === RED ? 1 : c === GREEN ? -1 : 0;
      }
      sig[k] = v;
      total += Math.abs(v);
    }
    if (!total) return null;
    let best = -Infinity, angle = 0;
    for (let j = 0; j < 144; j += 1) { // quarter-degree steps
      const phi = (j / 144) * 2 * WEDGE;
      let sum = 0;
      for (let k = 0; k < STEPS; k += 1) sum += (Math.round(((k / STEPS) * Math.PI * 2 - phi + Math.PI / 2) / WEDGE) % 2 === 0 ? 1 : -1) * sig[k];
      if (sum > best) { best = sum; angle = phi; }
    }
    return { angle, fit: best / total, seen: total / (STEPS * radii.length) };
  }

  // The board in a picture (RGBA { data, width, height }), with nothing tapped: a rough calibration
  // (as calibrate gives, with the five points where it puts them), good to a couple of millimetres,
  // for refineCalibration to finish. Null when no board can be made out. Options: `hint` (a
  // calibration from before: the 20 is taken to be near where it was, whichever way up the camera
  // is), `region` (only this part of the picture: { x0, y0, x1, y1 }), `log` (told what it found).
  function findBoard(image, options) {
    const o = Object.assign({ hint: null, region: null, log: null }, options);
    if (!image || !image.data || !image.width || !image.height) return null;
    const w = image.width, h = image.height, say = o.log || (() => {});
    const cls = boardColours(image, o.region);
    const bull = findBull(cls, w, h), middle = colourCentre(cls, w, h);
    for (const seed of [bull, middle]) {
      if (!seed) continue;
      const ends = ringEnds(cls, w, h, seed, 720);
      const outer = fitEllipse(ends.double, seed, 2.5, 11), inner = fitEllipse(ends.treble, seed, 2.5, 13);
      if (!outer || outer.on.length < 150 || !inner || inner.on.length < 120) { say({ step: "rings", found: false, outer: outer ? outer.on.length : 0, inner: inner ? inner.on.length : 0 }); continue; }
      const c = ringsCentre(outer.Q, inner.on);
      const H0 = c && conicToBoard(outer.Q, c), Hi0 = H0 && inv3(H0);
      if (!Hi0) { say({ step: "middle", found: false }); continue; }
      const turn = ringsTurn(cls, w, h, H0);
      say({ step: "colours", outer: outer.on.length, inner: inner.on.length, fit: turn ? turn.fit : 0, seen: turn ? turn.seen : 0 });
      if (!turn || turn.fit < 0.6 || turn.seen < 0.5) continue;
      // Ten ways round fit the colours. The 20 is the one pointing from the bull the way it did
      // before (a camera turned to aim it elsewhere moves the whole board across its picture, but
      // the 20 still points the same way from the bull; where the 20 had been can then be nearer
      // another red piece: on Nov 22, 2026 the 12's, and that camera read every dart two numbers
      // round), or the one nearest the top.
      const hm = o.hint && o.hint.H ? mapper(o.hint) : null;
      const wasTip = hm && hm.toPixel(0, -1), wasBull = hm && hm.toPixel(0, 0);
      const was = wasTip && wasBull && Math.hypot(wasTip.x - wasBull.x, wasTip.y - wasBull.y) > 0 ? { x: wasTip.x - wasBull.x, y: wasTip.y - wasBull.y } : null;
      let best = -Infinity, turned = 0;
      for (let j = 0; j < 10; j += 1) {
        const a = -Math.PI / 2 + turn.angle + j * 2 * WEDGE, p = applyH(Hi0, Math.cos(a), Math.sin(a));
        if (!p) continue;
        const dx = p.x - c.x, dy = p.y - c.y, len = Math.hypot(dx, dy) || 1;
        const score = was ? (dx * was.x + dy * was.y) / (len * Math.hypot(was.x, was.y)) : -dy / len;
        if (score > best) { best = score; turned = turn.angle + j * 2 * WEDGE; }
      }
      const cos = Math.cos(turned), sin = Math.sin(turned);
      const H = mul3([cos, sin, 0, -sin, cos, 0, 0, 0, 1], H0);
      if (!H.every(Number.isFinite) || Math.abs(H[8]) < 1e-15) continue;
      const cal = { H: H.map((v) => v / H[8]), width: w, height: h, error: 0 };
      const m = mapper(cal);
      cal.points = CAL_POINTS.map((pt) => m.toPixel(pt.x, pt.y));
      return cal;
    }
    return null;
  }

  // A camera's calibration from its picture alone: the board found (findBoard) and then matched to
  // its rings and wires (refineCalibration). Null unless the match is a good one: with no taps to
  // check against, it has to be. The result is a calibration like a tapped and matched one, with
  // `auto: true`, its five points where they are on the board in the picture, and `refined`
  // { edges, rms } (shift and offBy are 0: there were no taps to be off).
  // Options: findBoard's, and `center`/`size` for the lens (see refineCalibration).
  function autoCalibrate(image, options) {
    const o = Object.assign({ minEdges: 240, maxRms: 1.6 }, options);
    const rough = findBoard(image, o);
    if (!rough) return null;
    const fit = refineCalibration(rough, image, { taps: false, maxShift: 60, windows: [0.1, 0.07, 0.05, 0.03, 0.018, 0.012], center: o.center || null, size: o.size || null, log: o.log ? (step) => o.log(Object.assign({ step: "match" }, step)) : null });
    if (!fit || fit.refined.edges < o.minEdges || fit.refined.rms > o.maxRms) return null;
    return withPoints(fit);
  }

  // A calibration made without taps (found, or followed after the camera moved), with its five
  // points put where the board has them in the picture, so every page shows them on the wires.
  function withPoints(cal) {
    const m = mapper(cal);
    const points = CAL_POINTS.map((pt) => m.toPixel(pt.x, pt.y));
    return Object.assign({}, cal, { points, error: 0, auto: true, refined: Object.assign({}, cal.refined, { shift: 0, offBy: points.map(() => 0) }) });
  }

  // --- a camera's view of the board ----------------------------------------------------------------

  // The part of one camera's picture that is worth looking at, sized for working on quickly.
  //
  // `cal` is a calibration (H maps a pixel of a picture cal.width x cal.height to the board). The
  // view crops the picture (frameW x frameH, which can be another size of the same picture) to the
  // board and a margin around it (out to `roiR` board radii), scaled so its longer side is at most
  // `maxSide` pixels (640 keeps about 1.5 pixels per millimetre of board from a 720p camera).
  // `center` is where the camera's lens points in the calibrated picture, if not its middle (a
  // calibration with a `lens` knows that itself). Frames handed to the detector are that crop:
  // { data (RGBA), width, height }. view.toBoard(ax, ay) and view.toCrop(bx, by) map between crop
  // pixels and the board.
  function makeView(cal, frameW, frameH, options) {
    const o = Object.assign({ roiR: 1.2, maxSide: 640 }, options);
    if (!cal || !cal.H || !inv3(cal.H)) return null;
    // A calibration made at another size of the same picture is scaled to this one.
    const fx = cal.width && frameW ? cal.width / frameW : 1, fy = cal.height && frameH ? cal.height / frameH : 1;
    const m = mapper(cal);
    const frameToBoard = (x, y) => m.toBoard(x * fx, y * fy);
    const boardToFrame = (bx, by) => {
      const p = m.toPixel(bx, by);
      return p && { x: p.x / fx, y: p.y / fy };
    };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < 96; k += 1) {
      const a = (k / 96) * Math.PI * 2;
      const p = boardToFrame(Math.cos(a) * o.roiR, Math.sin(a) * o.roiR);
      if (!p) continue;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(frameW, Math.ceil(x1)); y1 = Math.min(frameH, Math.ceil(y1));
    if (!(x1 - x0 >= 8 && y1 - y0 >= 8)) return null;
    const sw = x1 - x0, sh = y1 - y0;
    const scale = Math.min(1, o.maxSide / Math.max(sw, sh));
    const width = Math.max(8, Math.round(sw * scale)), height = Math.max(8, Math.round(sh * scale));
    // The middle of crop pixel (ax, ay) is picture pixel (x0 + (ax + 0.5) * sw / width, ...).
    const kx = sw / width, ky = sh / height;
    const toBoard = (ax, ay) => frameToBoard(x0 + (ax + 0.5) * kx, y0 + (ay + 0.5) * ky);
    const toCrop = (bx, by) => {
      const p = boardToFrame(bx, by);
      return p && { x: (p.x - x0) / kx - 0.5, y: (p.y - y0) / ky - 0.5 };
    };
    const n = width * height;
    const bx = new Float32Array(n), by = new Float32Array(n), roi = new Uint8Array(n);
    for (let ay = 0; ay < height; ay += 1) {
      for (let ax = 0; ax < width; ax += 1) {
        const i = ay * width + ax, p = toBoard(ax, ay);
        if (!p) continue;
        bx[i] = p.x; by[i] = p.y;
        if (Math.hypot(p.x, p.y) <= o.roiR) roi[i] = 1;
      }
    }
    // Crop pixels per board radius, around the middle of the board.
    const c = toCrop(0, 0), ex = toCrop(0.2, 0), ey = toCrop(0, 0.2);
    const pxPerR = c && ex && ey ? (Math.hypot(ex.x - c.x, ex.y - c.y) + Math.hypot(ey.x - c.x, ey.y - c.y)) / 0.4 : Math.min(width, height) / 2;
    const lensCenter = cal.lens && cal.lens.k ? { x: cal.lens.cx, y: cal.lens.cy } : null;
    const pose = cameraPose(cal.H, cal.width || frameW, cal.height || frameH, lensCenter || o.center);
    const view = { crop: { sx: x0, sy: y0, sw, sh }, width, height, toBoard, toCrop, bx, by, roi, pxPerR, roiR: o.roiR, frameW, frameH, pose };
    finishRoi(view);
    return view;
  }

  function finishRoi(view) {
    let count = 0;
    for (let i = 0; i < view.roi.length; i += 1) count += view.roi[i];
    const idx = new Int32Array(count);
    for (let i = 0, k = 0; i < view.roi.length; i += 1) if (view.roi[i]) idx[k++] = i;
    view.roiIdx = idx;
    view.roiCount = count;
  }

  // For a picture holding two cameras side by side (OBS): the middle of the half this calibration's
  // board is in, which is where that camera's lens points.
  function halfCenter(cal) {
    const c = cal && cal.H ? mapper(cal).toPixel(0, 0) : null;
    const w = cal.width, h = cal.height;
    if (!c || !w || !h) return null;
    return { x: c.x < w / 2 ? w / 4 : (w * 3) / 4, y: h / 2 };
  }

  // Two views cut from the same picture (OBS showing both cameras side by side, say) must not both
  // watch the same pixels: each keeps only the pixels nearer (in board radii) to its own board.
  function separateViews(a, b) {
    const toFrame = (view, i) => {
      const ax = i % view.width, ay = (i / view.width) | 0;
      return { x: view.crop.sx + ((ax + 0.5) * view.crop.sw) / view.width, y: view.crop.sy + ((ay + 0.5) * view.crop.sh) / view.height };
    };
    const radiusIn = (view, p) => {
      const ax = ((p.x - view.crop.sx) * view.width) / view.crop.sw - 0.5, ay = ((p.y - view.crop.sy) * view.height) / view.crop.sh - 0.5;
      const q = view.toBoard(ax, ay);
      return q ? Math.hypot(q.x, q.y) : Infinity;
    };
    for (const [mine, other] of [[a, b], [b, a]]) {
      for (const i of mine.roiIdx) {
        const p = toFrame(mine, i);
        const rOther = radiusIn(other, p);
        if (rOther < Math.hypot(mine.bx[i], mine.by[i])) mine.roi[i] = 0;
      }
    }
    finishRoi(a);
    finishRoi(b);
  }

  // --- what changed between two frames -------------------------------------------------------------

  const DEFAULTS = {
    threshold: 30, // a pixel has changed when a colour channel moves by more than this (0-255)
    motionThreshold: 26, // the same, between one frame and the next, to tell when things hold still
    // Ignore pixels that only got darker, keeping their colour (a dart's shadow). Off by default:
    // under soft or ring lighting darts cast no shadow worth the name, and the test also erases a
    // grey or silver barrel over a white segment (darker, same colour). On the real board (Nov 7,
    // 27 darts the player called) it read 22 right with it and 26 without. Turn it on for a board
    // lit by a single lamp, where hard shadows land beside every dart.
    shadow: false,
    shadowLo: 0.5,
    shadowHi: 0.92,
    shadowChroma: 0.07,
    stillFrames: 3, // frames in a row with nothing moving before a change is read
    minSettleMs: 250,
    refreshMs: 4000, // with nothing going on, the "before" picture is refreshed this often (light drifts)
    // Sizes as fractions of (crop pixels per board radius) squared, so they suit any camera distance.
    changeArea: 0.003, // this much change starts a look
    motionArea: 0.0012, // less movement than this between frames counts as still
    blobArea: 0.0006, // smaller specks of change are ignored
    dartArea: 0.004, // a new dart changes at least this much
    joinGap: 0.15, // pieces of change this close together (board radii, in crop pixels) are one dart
    thickR: 0.03, // parts of a dart thicker than this (board radii) are flight, not point or barrel
    runGapR: 0.35, // a gap this long along the dart's line splits it (board radii)
    // A share of everything watched: more change than this is a hand or a body, not a dart.
    bigShare: 0.09,
    earlyShare: 0.03, // a dart read from the picture before a hand came in changes no more than this share of it
    emptyArea: 0.006, // the board counts as clear when it differs from the empty board by less
    removedShare: 0.7, // a change that looks like the empty board again over this share of it is darts pulled out
    // A visit is three darts. Something read after the third, before the darts are out, is a hand at
    // the board pulling them out, not a fourth dart. If they never seem to come out, after this long
    // the next dart is the next visit's.
    visitDarts: 3,
    handMs: 45000,
    // Just after they are out, something read is the hand going away, or the next dart: with two
    // players the other one throws as soon as the board is clear (on Nov 17, 2026, eight darts in 14
    // minutes landed 1.2 to 2.5 s after the take-out, and all eight were thrown away as hands). It
    // waits to show which: a dart stays where it is. It is counted when the next dart lands somewhere
    // else with it still there, or once it has sat untouched this long (that night's lone darts, busts,
    // sat 2.5 to 4.3 s before the thrower came for them); a hand moves, and goes away.
    afterOutMs: 3000,
    soonStillMs: 2000,
    // With no darts in the board and nothing going on, the empty board is looked at again this often,
    // so it follows the light (dusk through a window, a lamp switched on).
    emptyRefreshMs: 15000,
  };

  // log2 of a pixel's brightness (its three channels added up, 0 to 765), looked up rather than
  // worked out: gainOf takes it for thousands of pixels per camera, several times every tick.
  const LOG2_SUM = new Float64Array(766);
  for (let v = 1; v < LOG2_SUM.length; v += 1) LOG2_SUM[v] = Math.log2(v);
  const log2Sum = (v) => (v === (v | 0) && v >= 0 && v < 766 ? LOG2_SUM[v] : Math.log2(v));

  // Brightness drift between two frames (the camera adjusting its exposure, a cloud): the middle
  // value of new/old brightness over a sample of the board, so a hand over part of it barely counts.
  function gainOf(ref, cur, view) {
    const hist = new Uint32Array(97);
    let n = 0;
    const idx = view.roiIdx;
    for (let k = 0; k < idx.length; k += 5) {
      const i = idx[k] << 2;
      const a = ref[i] + ref[i + 1] + ref[i + 2], b = cur[i] + cur[i + 1] + cur[i + 2];
      if (a < 45 || b < 45) continue;
      const bin = Math.round((log2Sum(b) - log2Sum(a) + 1.5) * 32);
      hist[Math.max(0, Math.min(96, bin))] += 1;
      n += 1;
    }
    if (n < 40) return 1;
    let seen = 0;
    for (let bin = 0; bin < hist.length; bin += 1) {
      seen += hist[bin];
      if (seen * 2 >= n) return Math.pow(2, bin / 32 - 1.5);
    }
    return 1;
  }

  // How many pixels changed (a sample of every `step`th one, scaled back up). A pixel counts only
  // when the pixels to its right and below it changed too: a real camera's noise flickers single
  // pixels (about 1 in 100 of them every frame with the NexiGo webcams), which counted one by one
  // looks like something always moving; anything real, a dart or a hand, is a patch.
  function countChanged(a, b, view, threshold, step, gain) {
    let n = 0;
    const idx = view.roiIdx, g = gain || 1, row = view.width * 4, len = Math.min(a.length, b.length);
    const changed = (i) => i + 2 < len
      && Math.max(Math.abs(b[i] - a[i] * g), Math.abs(b[i + 1] - a[i + 1] * g), Math.abs(b[i + 2] - a[i + 2] * g)) > threshold;
    for (let k = 0; k < idx.length; k += step) {
      const i = idx[k] << 2;
      if (changed(i) && changed(i + 4) && changed(i + row)) n += 1;
    }
    return n * step;
  }

  // The changed pixels, as a mask the size of the crop (1 = changed), with lone specks removed.
  function diffMask(ref, cur, view, options) {
    const o = Object.assign({}, DEFAULTS, options);
    const g = gainOf(ref, cur, view);
    const n = view.width * view.height, raw = new Uint8Array(n);
    const idx = view.roiIdx, T = o.threshold;
    for (let k = 0; k < idx.length; k += 1) {
      const p = idx[k], i = p << 2;
      const r0 = ref[i] * g, g0 = ref[i + 1] * g, b0 = ref[i + 2] * g;
      const r1 = cur[i], g1 = cur[i + 1], b1 = cur[i + 2];
      if (Math.max(Math.abs(r1 - r0), Math.abs(g1 - g0), Math.abs(b1 - b0)) <= T) continue;
      if (o.shadow) {
        const s0 = r0 + g0 + b0, s1 = r1 + g1 + b1;
        if (s0 > 120 && s1 > s0 * o.shadowLo && s1 < s0 * o.shadowHi) {
          const chroma = Math.abs(r1 / s1 - r0 / s0) + Math.abs(g1 / s1 - g0 / s0) + Math.abs(b1 / s1 - b0 / s0);
          if (chroma < o.shadowChroma) continue;
        }
      }
      raw[p] = 1;
    }
    // Keep a pixel only if at least two of its eight neighbours changed too. Thin lines (a barrel
    // seen from far off) survive; camera noise, which comes in single pixels, does not.
    const w = view.width, h = view.height, mask = new Uint8Array(n);
    let count = 0;
    for (let y = 1; y < h - 1; y += 1) {
      for (let x = 1; x < w - 1; x += 1) {
        const i = y * w + x;
        if (!raw[i]) continue;
        const s = raw[i - w - 1] + raw[i - w] + raw[i - w + 1] + raw[i - 1] + raw[i + 1] + raw[i + w - 1] + raw[i + w] + raw[i + w + 1];
        if (s >= 2) { mask[i] = 1; count += 1; }
      }
    }
    return { mask, count, gain: g };
  }

  // Of the pixels in `mask`, the share where `cur` looks like the `empty` board again (within the
  // change threshold, after the brightness drift between the two).
  function backToEmpty(empty, cur, mask, view, options) {
    const o = Object.assign({}, DEFAULTS, options);
    if (!empty) return 0;
    const g = gainOf(empty, cur, view);
    let total = 0, same = 0;
    for (let p = 0; p < mask.length; p += 1) {
      if (!mask[p]) continue;
      total += 1;
      const i = p << 2;
      if (Math.max(Math.abs(cur[i] - empty[i] * g), Math.abs(cur[i + 1] - empty[i + 1] * g), Math.abs(cur[i + 2] - empty[i + 2] * g)) <= o.threshold) same += 1;
    }
    return total ? same / total : 0;
  }

  // The same, over a list of pixels (indices into the crop) rather than a mask.
  function backToEmptyAt(empty, cur, pixels, view, options) {
    return backToAnyAt([empty], cur, pixels, view, options);
  }

  // Of these pixels (a list of indices into the crop), the share where `cur` looks like any of the
  // earlier pictures `refs` (each after its brightness drift): something has gone, and the board
  // behind it shows again - a dart pulled out, a hand moving away.
  function backToAnyAt(refs, cur, pixels, view, options) {
    const o = Object.assign({}, DEFAULTS, options);
    const used = refs.filter(Boolean);
    if (!used.length || !pixels || !pixels.length) return 1;
    const gains = used.map((ref) => gainOf(ref, cur, view)), T = o.threshold;
    let same = 0;
    for (const p of pixels) {
      const i = p << 2;
      for (let k = 0; k < used.length; k += 1) {
        const ref = used[k], g = gains[k];
        if (Math.abs(cur[i] - ref[i] * g) <= T && Math.abs(cur[i + 1] - ref[i + 1] * g) <= T && Math.abs(cur[i + 2] - ref[i + 2] * g) <= T) { same += 1; break; }
      }
    }
    return same / pixels.length;
  }
  // The pixels set in a mask, as a list.
  function maskPixels(mask) {
    const out = [];
    for (let p = 0; p < mask.length; p += 1) if (mask[p]) out.push(p);
    return out;
  }

  // Connected pieces of a mask (8-connected), biggest first, each { pixels, area, x0, y0, x1, y1 }.
  function components(mask, w, h, minArea) {
    const seen = new Uint8Array(mask.length), stack = new Int32Array(mask.length), out = [];
    for (let start = 0; start < mask.length; start += 1) {
      if (!mask[start] || seen[start]) continue;
      let top = 0, size = 0;
      stack[top++] = start; seen[start] = 1;
      const pixels = [];
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      while (top) {
        const i = stack[--top];
        pixels.push(i); size += 1;
        const x = i % w, y = (i / w) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy += 1) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (mask[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
          }
        }
      }
      if (size >= minArea) out.push({ pixels, area: size, x0, y0, x1, y1 });
    }
    return out.sort((a, b) => b.area - a.area);
  }

  // The biggest piece and every piece near it: one dart often shows as a few (the point, the
  // barrel, the flight) where parts of it match the board behind.
  function dartCluster(parts, gap) {
    if (!parts.length) return null;
    const box = { x0: parts[0].x0, y0: parts[0].y0, x1: parts[0].x1, y1: parts[0].y1 };
    const used = new Set([0]);
    let grew = true;
    while (grew) {
      grew = false;
      parts.forEach((part, i) => {
        if (used.has(i)) return;
        const dx = Math.max(0, box.x0 - part.x1, part.x0 - box.x1), dy = Math.max(0, box.y0 - part.y1, part.y0 - box.y1);
        if (Math.hypot(dx, dy) > gap) return;
        used.add(i); grew = true;
        box.x0 = Math.min(box.x0, part.x0); box.y0 = Math.min(box.y0, part.y0);
        box.x1 = Math.max(box.x1, part.x1); box.y1 = Math.max(box.y1, part.y1);
      });
    }
    const pixels = [];
    used.forEach((i) => { for (const p of parts[i].pixels) pixels.push(p); });
    return { pixels, area: pixels.length, box, pieces: used.size };
  }

  // --- one dart, as one camera sees it --------------------------------------------------------------

  // Distance (in pixels, chamfer 3-4) from each set pixel of m (w x h) to the nearest unset one.
  // With `outsideUnset`, everything beyond the edges counts as unset too.
  function insideDistance(m, w, h, outsideUnset) {
    const d = new Float32Array(w * h), BIG = 1e9;
    for (let i = 0; i < d.length; i += 1) d[i] = m[i] ? BIG : 0;
    const edge = outsideUnset ? 3 : BIG;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (!d[i]) continue;
        let v = d[i];
        v = Math.min(v, x > 0 ? d[i - 1] + 3 : edge);
        if (y > 0) {
          v = Math.min(v, d[i - w] + 3);
          if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
          if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
        } else v = Math.min(v, edge);
        d[i] = v;
      }
    }
    for (let y = h - 1; y >= 0; y -= 1) {
      for (let x = w - 1; x >= 0; x -= 1) {
        const i = y * w + x;
        if (!d[i]) continue;
        let v = d[i];
        v = Math.min(v, x < w - 1 ? d[i + 1] + 3 : edge);
        if (y < h - 1) {
          v = Math.min(v, d[i + w] + 3);
          if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
          if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
        } else v = Math.min(v, edge);
        d[i] = v;
      }
    }
    for (let i = 0; i < d.length; i += 1) d[i] /= 3;
    return d;
  }

  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Best-fit line (through the mean, along the main direction) of the points listed in `idx`.
  function pcaLine(xs, ys, idx) {
    let mx = 0, my = 0;
    for (const i of idx) { mx += xs[i]; my += ys[i]; }
    mx /= idx.length; my /= idx.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const i of idx) {
      const dx = xs[i] - mx, dy = ys[i] - my;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { x: mx, y: my, ux: Math.cos(theta), uy: Math.sin(theta) };
  }

  // The dart's line and both of its ends, in crop pixels, from its pixels.
  //
  // A dart from the side is thin parts (point, barrel, shaft) and a flight, whose wings can be
  // anything from a broad shape (seen face-on) to a thin line (seen edge-on, which lies exactly on
  // the dart's line). A broad wing can be bigger than the rest and skew any fit of the whole shape,
  // so the line is fitted to the thin parts only: everything left after taking away what is
  // thicker than `thick` pixels, with a robust (RANSAC) fit so stray bits don't pull it.
  //
  // Which end is the point is decided later (by the other camera, or by where this camera sits);
  // `preferStart` is the guess from the shape alone: the point is the end farther from the thick
  // part (the barrel and shaft are longer than a flight sticks out past its widest part).
  function fitStreak(pixels, w, options) {
    const o = Object.assign({ thick: 4, gap: 60, tol: 1.6 }, options);
    const n = pixels.length;
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const p of pixels) {
      const x = p % w, y = (p / w) | 0;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
    const bw = bx1 - bx0 + 3, bh = by1 - by0 + 3;
    const m = new Uint8Array(bw * bh);
    for (const p of pixels) m[((((p / w) | 0) - by0 + 1) * bw) + (p % w) - bx0 + 1] = 1;
    const dIn = insideDistance(m, bw, bh, true);
    const notCore = new Uint8Array(bw * bh);
    let cores = 0;
    for (let i = 0; i < m.length; i += 1) {
      if (m[i] && dIn[i] > o.thick) cores += 1;
      else notCore[i] = 1;
    }
    const dCore = cores ? insideDistance(notCore, bw, bh, false) : null;
    const xs = [], ys = [], thin = [];
    for (let i = 0; i < m.length; i += 1) {
      if (!m[i]) continue;
      const k = xs.length;
      xs.push((i % bw) + bx0 - 1); ys.push(((i / bw) | 0) + by0 - 1);
      // Not the fringe the opening leaves along the edge of a thick part, either.
      if (!dCore || (dIn[i] <= o.thick && dCore[i] > o.thick + 2.5)) thin.push(k);
    }
    const all = xs.map((_, i) => i);
    const blob = { length: 0, ok: false, thinCount: thin.length, cores };
    const whole = pcaLine(xs, ys, all);
    blob.tip = { x: whole.x, y: whole.y };
    blob.dir = { x: whole.ux, y: whole.uy };
    if (n < 6) return blob;

    // RANSAC for the dart's line. Point, barrel, shaft and flight all sit on it, so of the lines
    // through two of the dart's pixels it is the one along which those pixels run furthest without
    // a gap; the edge or the diagonal of a flight is much shorter. Pairs with a thin pixel in them
    // (the barrel) are tried more often.
    const every = Math.max(1, Math.ceil(all.length / 1200));
    const pick = every > 1 ? all.filter((_, i) => i % every === 0) : all;
    const band = Math.max(o.tol, o.thick * 0.6);
    const reach = (line, gap) => {
      const ss = [];
      for (const k of pick) {
        const dx = xs[k] - line.x, dy = ys[k] - line.y;
        if (Math.abs(-dx * line.uy + dy * line.ux) <= band) ss.push(dx * line.ux + dy * line.uy);
      }
      const out = { len: 0, a: 0, b: 0, count: ss.length };
      if (ss.length < 3) return out;
      ss.sort((p, q) => p - q);
      let start = 0;
      for (let i = 1; i <= ss.length; i += 1) {
        if (i === ss.length || ss[i] - ss[i - 1] > gap) {
          const len = ss[i - 1] - ss[start];
          if (len > out.len) { out.len = len; out.a = ss[start]; out.b = ss[i - 1]; }
          start = i;
        }
      }
      return out;
    };
    const rand = seeded(n * 7919 + thin.length);
    const scoreGap = Math.max(4, o.gap * 0.35);
    let line = whole, best = reach(whole, scoreGap), bestScore = best.len + 0.02 * best.count;
    for (let it = 0; it < 220; it += 1) {
      const i = thin.length >= 6 && it % 2 ? thin[(rand() * thin.length) | 0] : all[(rand() * all.length) | 0];
      const j = all[(rand() * all.length) | 0];
      const dx = xs[j] - xs[i], dy = ys[j] - ys[i], len = Math.hypot(dx, dy);
      if (len < 4) continue;
      const cand = { x: xs[i], y: ys[i], ux: dx / len, uy: dy / len };
      const r = reach(cand, scoreGap), score = r.len + 0.02 * r.count;
      if (score > bestScore) { bestScore = score; best = r; line = cand; }
    }
    // Straighten it through the middle of the pixels along it.
    for (let round = 0; round < 2; round += 1) {
      const inl = [];
      for (const k of all) {
        const dx = xs[k] - line.x, dy = ys[k] - line.y, sk = dx * line.ux + dy * line.uy;
        if (Math.abs(-dx * line.uy + dy * line.ux) <= band && sk >= best.a - 1 && sk <= best.b + 1) inl.push(k);
      }
      if (inl.length < 3) break;
      const fit = pcaLine(xs, ys, inl);
      if (fit.ux * line.ux + fit.uy * line.uy < 0) { fit.ux = -fit.ux; fit.uy = -fit.uy; }
      line = fit;
      best = reach(line, scoreGap);
    }
    // The pixels on the line, along it; the longest stretch without a long gap is the dart.
    const on = all.filter((k) => Math.abs(-(xs[k] - line.x) * line.uy + (ys[k] - line.y) * line.ux) <= band);
    const along = on.map((k) => (xs[k] - line.x) * line.ux + (ys[k] - line.y) * line.uy).sort((p, q) => p - q);
    if (along.length < 3) return blob;
    let runStart = 0, bestRun = [0, 0];
    for (let i = 1; i <= along.length; i += 1) {
      if (i === along.length || along[i] - along[i - 1] > scoreGap) {
        if (along[i - 1] - along[runStart] > (along[bestRun[1] - 1] || 0) - (along[bestRun[0]] || 0) || bestRun[1] === 0) bestRun = [runStart, i];
        runStart = i;
      }
    }
    const run = along.slice(bestRun[0], bestRun[1]);
    const inset = Math.min(2, Math.floor((run.length - 1) / 2));
    const sA = run[inset], sB = run[run.length - 1 - inset];
    const A = { x: line.x + line.ux * sA, y: line.y + line.uy * sA }, B = { x: line.x + line.ux * sB, y: line.y + line.uy * sB };
    blob.length = sB - sA;
    blob.runPixels = run.length;
    if (blob.length < 4) return blob;
    // Shape-only guess at the point: the end farther from the thick part.
    let preferStart = true;
    if (dCore) {
      const coreDist = (p) => {
        const i = (Math.round(p.y) - by0 + 1) * bw + Math.round(p.x) - bx0 + 1;
        return i >= 0 && i < dCore.length && notCore[i] ? dCore[i] : 0;
      };
      preferStart = coreDist(A) >= coreDist(B);
    }
    if (o.debug) blob.debug = { thin: thin.map((k) => [xs[k], ys[k]]), on: on.map((k) => [xs[k], ys[k]]), line };
    const endA = { tip: A, dir: { x: line.ux, y: line.uy }, thin: run.length };
    const endB = { tip: B, dir: { x: -line.ux, y: -line.uy }, thin: run.length };
    const main = preferStart ? endA : endB, other = preferStart ? endB : endA;
    blob.tip = main.tip;
    blob.dir = main.dir;
    blob.thin = run.length;
    blob.other = other;
    blob.ok = true;
    return blob;
  }

  // Everything one camera can say about a new dart, from the "before" and "after" frames.
  function readView(view, mask, options) {
    const o = Object.assign({}, DEFAULTS, options);
    const R2 = view.pxPerR * view.pxPerR;
    const parts = components(mask, view.width, view.height, Math.max(4, o.blobArea * R2));
    const cluster = dartCluster(parts, o.joinGap * view.pxPerR);
    const out = { ok: false, area: cluster ? cluster.area : 0, pieces: cluster ? cluster.pieces : 0, cluster };
    if (!cluster || cluster.area < o.dartArea * R2) return Object.assign(out, { reason: "nothing new" });
    const streak = fitStreak(cluster.pixels, view.width, { thick: Math.max(2, o.thickR * view.pxPerR), gap: o.runGapR * view.pxPerR });
    const lengthR = streak.length / view.pxPerR;
    // One end of the streak taken as the point, on the board: where it is, and which way the
    // dart's line runs from there toward the flight.
    const onBoard = (end) => {
      const tip = view.toBoard(end.tip.x, end.tip.y);
      if (!tip) return null;
      const step = Math.max(6, streak.length * 0.25);
      const along = view.toBoard(end.tip.x + end.dir.x * step, end.tip.y + end.dir.y * step);
      let dir = null;
      if (along) {
        const len = Math.hypot(along.x - tip.x, along.y - tip.y);
        if (len > 1e-9) dir = { x: (along.x - tip.x) / len, y: (along.y - tip.y) / len };
      }
      return { tip, dir, lineOk: streak.ok && !!dir && end.thin >= 4 && lengthR >= 0.05, tipPx: end.tip, dirPx: end.dir };
    };
    let main = onBoard(streak);
    if (!main) return Object.assign(out, { reason: "off the picture" });
    let other = streak.ok && streak.other ? onBoard(streak.other) : null;
    // Which end is the point, from where the camera is: anything standing off the board lands
    // farther from the camera's spot on the board (straight below it) than the point does, so the
    // streak runs away from that spot, starting at the point. `endSure` is how clear that is.
    let endSure = 0.3;
    if (view.pose && other && main.dir && other.dir) {
      const away = (end) => {
        const fx = end.tip.x - view.pose.x, fy = end.tip.y - view.pose.y, len = Math.hypot(fx, fy) || 1;
        return (end.dir.x * fx + end.dir.y * fy) / len;
      };
      const a = away(main), b = away(other);
      if (b > a) [main, other] = [other, main];
      endSure = Math.min(1, Math.abs(a - b) / 1.2);
    }
    // How sure: a long, straight line of thin pixels, and a clear point end.
    const quality = Math.max(0.05, Math.min(1, (main.lineOk ? 0.45 : 0.1) + 0.35 * endSure + Math.min(0.2, lengthR * 0.4)));
    // The dart's pixels on the board (at most ~1500 of them), for `fuse` to find where cameras agree.
    const every = Math.max(1, Math.ceil(cluster.pixels.length / 1500));
    const board = new Float32Array(Math.ceil(cluster.pixels.length / every) * 2);
    for (let k = 0, j = 0; k < cluster.pixels.length; k += every, j += 2) {
      board[j] = view.bx[cluster.pixels[k]]; board[j + 1] = view.by[cluster.pixels[k]];
    }
    return Object.assign(out, main, {
      board,
      ok: true,
      other,
      quality,
      endSure,
      lengthR,
      lengthPx: streak.length,
      thinCount: streak.thinCount,
    });
  }

  // Where the camera is, from its calibration (H maps pixels of a picture width x height to the
  // board), assuming square pixels and the lens centred on the picture, as webcams have (or on
  // `center`, for a camera that is only part of the picture, like one half of OBS's). Returns
  // { x, y } (the spot on the board straight below the camera), `height` (how far out from the
  // board it is) in board radii, and `f`, the focal length in pixels. Null when the camera faces
  // the board too squarely to tell (then it does not matter much which way streaks run).
  function cameraPose(H, width, height, center) {
    const G = inv3(H); // board to picture
    if (!G) return null;
    const cx = center ? center.x : width / 2, cy = center ? center.y : height / 2;
    const col = (j) => ({ u: G[j] - cx * G[6 + j], v: G[3 + j] - cy * G[6 + j], w: G[6 + j] });
    const c1 = col(0), c2 = col(1), c3 = col(2);
    // The board's x and y axes, seen by the camera, must be at right angles and the same length:
    // two ways to get the focal length. Use whichever the camera's angle makes better defined.
    const scale = Math.max(Math.abs(c1.w), Math.abs(c2.w), 1e-12) ** 2;
    const den1 = c1.w * c2.w, den2 = c2.w * c2.w - c1.w * c1.w;
    let f2 = NaN;
    if (Math.abs(den1) >= Math.abs(den2) && Math.abs(den1) > scale * 1e-3) f2 = -(c1.u * c2.u + c1.v * c2.v) / den1;
    else if (Math.abs(den2) > scale * 1e-3) f2 = (c1.u * c1.u + c1.v * c1.v - c2.u * c2.u - c2.v * c2.v) / den2;
    if (!(f2 > 0)) return null;
    const f = Math.sqrt(f2);
    if (f < width * 0.2 || f > width * 6) return null;
    const k1 = [c1.u / f, c1.v / f, c1.w], k2 = [c2.u / f, c2.v / f, c2.w], k3 = [c3.u / f, c3.v / f, c3.w];
    const len = (v) => Math.hypot(v[0], v[1], v[2]);
    let lam = 2 / (len(k1) + len(k2));
    if (k3[2] * lam < 0) lam = -lam; // the board is in front of the camera
    const r1 = k1.map((v) => v * lam), r2 = k2.map((v) => v * lam), t = k3.map((v) => v * lam);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const dotT = (r) => r[0] * t[0] + r[1] * t[1] + r[2] * t[2];
    const C = [-dotT(r1), -dotT(r2), -dotT(r3)];
    // Board z (x right cross y down) points into the board, so a camera in front has negative z.
    if (!(C[2] < 0)) return null;
    return { x: C[0], y: C[1], height: -C[2], f };
  }

  // --- both cameras together ---------------------------------------------------------------------------

  const SIN_MIN_ANGLE = Math.sin((12 * Math.PI) / 180);

  // How far q is from the nearest of a camera's dart pixels on the board (at most `cap`).
  function nearestOn(board, q, cap) {
    let best = cap * cap;
    for (let j = 0; j < board.length; j += 2) {
      const dx = board[j] - q.x, dy = board[j + 1] - q.y, d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  // Where both cameras' darts cover the same bit of board, as the middles of those patches,
  // biggest first (or, with `cellsOnly`, every grid cell of them). That is where the point is:
  // everything that stands off the board lands in different places for two cameras in different places.
  function overlaps(a, b, cell, cellsOnly) {
    const half = 1.3, size = Math.ceil((half * 2) / cell);
    const grid = new Uint8Array(size * size);
    const mark = (board, bit) => {
      for (let j = 0; j < board.length; j += 2) {
        const gx = Math.floor((board[j] + half) / cell), gy = Math.floor((board[j + 1] + half) / cell);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const x = gx + dx, y = gy + dy;
            if (x >= 0 && y >= 0 && x < size && y < size) grid[y * size + x] |= bit;
          }
        }
      }
    };
    mark(a, 1);
    mark(b, 2);
    if (cellsOnly) {
      const cells = [];
      for (let i = 0; i < grid.length; i += 1) if (grid[i] === 3) cells.push({ x: ((i % size) + 0.5) * cell - half, y: (((i / size) | 0) + 0.5) * cell - half });
      return cells;
    }
    const seen = new Uint8Array(size * size), out = [], stack = [];
    for (let start = 0; start < grid.length; start += 1) {
      if (grid[start] !== 3 || seen[start]) continue;
      let sx = 0, sy = 0, cells = 0;
      stack.push(start); seen[start] = 1;
      while (stack.length) {
        const i = stack.pop(), x = i % size, y = (i / size) | 0;
        sx += x; sy += y; cells += 1;
        for (const j of [i - 1, i + 1, i - size, i + size]) {
          if (j < 0 || j >= grid.length || seen[j] || grid[j] !== 3) continue;
          if (Math.abs((j % size) - x) > 1) continue;
          seen[j] = 1; stack.push(j);
        }
      }
      out.push({ x: ((sx / cells) + 0.5) * cell - half, y: ((sy / cells) + 0.5) * cell - half, cells });
    }
    return out.sort((p, q) => q.cells - p.cells);
  }

  const lineGap = (r, q) => Math.abs(-(q.x - r.tip.x) * r.dir.y + (q.y - r.tip.y) * r.dir.x);

  // Where two lines (a point and a direction each) cross, or null if they are too near parallel.
  function crossing(a, b) {
    if (!a.dir || !b.dir) return null;
    const cross = a.dir.x * b.dir.y - a.dir.y * b.dir.x;
    if (Math.abs(cross) < SIN_MIN_ANGLE) return null;
    const dx = b.tip.x - a.tip.x, dy = b.tip.y - a.tip.y;
    const s = (dx * b.dir.y - dy * b.dir.x) / cross, t = (dx * a.dir.y - dy * a.dir.x) / cross;
    return { x: a.tip.x + s * a.dir.x, y: a.tip.y + s * a.dir.y, s, t, angle: Math.asin(Math.min(1, Math.abs(cross))) };
  }

  // One position from what each camera read (one, two or three cameras; see fuseMany for three).
  //
  // With two cameras, the point is the one place on the board where both see dart: the point goes
  // into the board, and the rest of the dart stands off it, so it lands in different places for
  // cameras in different places. The candidates are each camera's two line ends, where the two
  // lines cross, and every bit of board where the two darts overlap; the winner is the one closest
  // to dart in both cameras and to an end of each streak.
  //
  // `snap` (off by default) would then move it onto the crossing of the two lines when both run
  // near it. That used to be on, but a camera's line is the least exact part of a reading: a
  // flight wing seen almost edge-on looks like part of the dart and tilts it. In the test rig,
  // leaving the point where both cameras see dart reads more darts right (290 of 320 against 280)
  // and halves the typical error.
  function fuse(readings, options) {
    const o = Object.assign({ cell: 0.006, endPenalty: 0.02, snap: 0, unsure: 0.05, everyCell: true, thirdCap: 0.06 }, options);
    const good = readings.map((r, i) => (r && r.ok ? Object.assign({ camera: i }, r) : null)).filter(Boolean).sort((x, y) => y.quality - x.quality);
    if (!good.length) return null;
    const result = (point, method, extra) => {
      const real = { x: point.x, y: point.y };
      const hit = classify(real.x, real.y, REAL);
      const near = wireDistance(real.x, real.y) < 0.012; // within 2 mm of a wire
      return Object.assign({ real, app: realToApp(real), label: hit.label, target: hit.target, ring: hit.ring, points: hit.points, method, cameras: good.length, nearWire: near }, extra);
    };
    if (good.length === 1) {
      const r = good[0];
      return result(r.tip, "one camera", { uncertain: r.quality < 0.6, confidence: r.quality * 0.8, labels: [classify(r.tip.x, r.tip.y, REAL).label] });
    }
    if (good.length === 2) return fusePair(good[0], good[1], o, result);
    return fuseMany(good, o, result);
  }

  const endsOf = (r) => [{ tip: r.tip, flipped: 0 }].concat(r.other ? [{ tip: r.other.tip, flipped: 1 }] : []);
  const FUSE_CAP = 0.25;
  const toEnd = (E, q) => Math.min(FUSE_CAP, ...E.map((e) => Math.hypot(e.tip.x - q.x, e.tip.y - q.y)));

  // Where to look for the point with two cameras a and b: each one's two ends, where their lines
  // cross, and every bit of board both see dart on (not just the middle of each such patch: the
  // middle of a patch that runs along the dart is not where its point is).
  function pairCandidates(a, b, o) {
    const cands = [];
    for (const e of endsOf(a).concat(endsOf(b))) cands.push({ p: e.tip, from: "end", penalty: o.endPenalty * e.flipped });
    const cr = a.lineOk && b.lineOk ? crossing(a, b) : null;
    if (cr) cands.push({ p: cr, from: "crossing", penalty: 0 });
    const patches = o.everyCell ? overlaps(a.board, b.board, o.cell, true) : overlaps(a.board, b.board, o.cell).slice(0, 4);
    for (const patch of patches) cands.push({ p: patch, from: "overlap", penalty: 0 });
    return { cands, cr };
  }

  // Which of a camera's streak ends is nearer the point, as a score: what that camera read.
  const labelOf = (r, point) => {
    const ends = endsOf(r).sort((e, f) => Math.hypot(e.tip.x - point.x, e.tip.y - point.y) - Math.hypot(f.tip.x - point.x, f.tip.y - point.y));
    return classify(ends[0].tip.x, ends[0].tip.y, REAL).label;
  };

  // Two cameras: exactly as it has always been read (the rig's numbers and the learned settings
  // were all made with this).
  function fusePair(a, b, o, result) {
    const EA = endsOf(a), EB = endsOf(b);
    const { cands, cr } = pairCandidates(a, b, o);
    let best = null;
    for (const c of cands) {
      const cost = nearestOn(a.board, c.p, FUSE_CAP) + nearestOn(b.board, c.p, FUSE_CAP) + 0.25 * (toEnd(EA, c.p) + toEnd(EB, c.p)) + c.penalty;
      if (!best || cost < best.cost) best = Object.assign({ cost }, c);
    }
    let point = best.p, method = best.from;
    // Pin it down with the crossing of the two lines, if both run through it (when `snap` is on).
    if (o.snap > 0 && cr && best.from !== "crossing" && lineGap(a, point) < o.snap && lineGap(b, point) < o.snap && Math.hypot(cr.x - point.x, cr.y - point.y) < o.snap * 1.5) {
      point = cr; method = "crossing";
    }
    const uncertain = best.cost > o.unsure;
    return result(point, method, {
      uncertain,
      confidence: Math.max(0.05, Math.min(1, 1 - best.cost * 6)),
      cost: best.cost,
      labels: [a, b].map((r) => labelOf(r, point)),
      agreeing: 2,
      flipped: best.from === "end" && best.penalty > 0,
    });
  }

  // Three cameras or more. Each camera's part in a candidate's cost is what it was with two (how
  // far the candidate is from that camera's dart, and a quarter of how far from an end of its
  // streak). The candidate is scored by the two cameras that agree with it best, plus half of
  // the rest (each capped at `third`): a camera whose view of the dart is hidden behind an earlier
  // dart, or which read a flight, costs every candidate about the same and so can't drag the point
  // off where the other two agree, while a camera that agrees settles a close call between two
  // spots. The candidates are every pair's (see pairCandidates), so with one camera's reading
  // spoiled, the other two still find the point as they would on their own.
  function fuseMany(good, o, result) {
    const third = o.thirdCap;
    const E = good.map(endsOf);
    const cands = [];
    for (let i = 0; i < good.length; i += 1) {
      for (let j = i + 1; j < good.length; j += 1) {
        const pc = pairCandidates(good[i], good[j], o);
        for (const c of pc.cands) cands.push(c);
      }
    }
    let best = null;
    const parts = new Array(good.length);
    for (const c of cands) {
      for (let k = 0; k < good.length; k += 1) parts[k] = nearestOn(good[k].board, c.p, FUSE_CAP) + 0.25 * toEnd(E[k], c.p);
      const sorted = parts.slice().sort((x, y) => x - y);
      const pairCost = sorted[0] + sorted[1] + c.penalty;
      let rest = 0;
      for (let k = 2; k < sorted.length; k += 1) rest += Math.min(third, sorted[k]);
      const cost = pairCost + 0.5 * rest;
      if (!best || cost < best.cost) best = Object.assign({ cost, pairCost, parts: parts.slice() }, c);
    }
    const point = best.p;
    // Cameras that see dart at the point (their part no more than a two-camera reading's whole
    // cost may be and still be sure of).
    const agreeing = best.parts.filter((x) => x <= o.unsure / 2).length;
    // Sure when the best two agree as two cameras on their own would have to; a third camera that
    // agrees too makes it surer.
    const uncertain = best.pairCost > o.unsure || agreeing < 2;
    const base = Math.max(0.05, Math.min(1, 1 - best.pairCost * 6));
    const confidence = uncertain ? base : Math.min(1, base + 0.1 * Math.max(0, agreeing - 2));
    return result(point, best.from, {
      uncertain,
      confidence,
      cost: best.pairCost,
      labels: good.map((r) => labelOf(r, point)),
      agreeing,
      flipped: best.from === "end" && best.penalty > 0,
    });
  }

  // --- watching for darts ----------------------------------------------------------------------------

  // Feed it a frame from every view, over and over (about 10 a second is plenty). It answers with
  // events:
  //   { type: "ready" }                       first frames in; the board as it is now is the start
  //   { type: "moving" }                      something changed; waiting for it to hold still
  //   { type: "dart", real, app, label, ... } a new dart, with what each camera read in `readings`
  //   { type: "unreadable", readings }        something dart-sized changed but no camera could read it
  //   { type: "takeout", darts }              the darts were pulled out: the board is clear again
  //   { type: "removed" }                     a dart was pulled out, but others are still in
  //   { type: "blocked" }                     a big change (a hand, a person) that left no new dart
  //   { type: "hand", ... }                   something read after a visit's third dart, before they are
  //                                           out: a hand at the board, not a dart (what was read is kept)
  //   { type: "quiet" }                       a change too small to be a dart (it may have bounced out)
  function createDetector(views, options) {
    const o = Object.assign({}, DEFAULTS, options);
    // `noise`: how much each camera's picture flickers from frame to frame with nothing going on
    // (changed pixels, a slowly fading maximum). Twice that counts as movement, if it is more than
    // motionArea: cameras differ, and so does the light.
    const cams = views.map((view) => ({ view, ref: null, prev: null, empty: null, R2: view.pxPerR * view.pxPerR, noise: 0 }));
    let state = "start", still = 0, movedAt = 0, refreshedAt = 0, darts = 0;
    let last = null; // what the last read was made from, for saving test pictures
    // The darts in the board since it was last clear, each as a sample of its pixels in each camera
    // and the picture from just before it landed. A dart is out when its spot looks like that picture
    // (or the empty board) again: only there, and against a picture from moments before it landed,
    // so it still works when the light has changed since the empty board was seen.
    // visitCount/lastDartAt: this visit's darts, for telling a hand from a fourth dart.
    // history: the last few settled pictures, for telling something going away from something new.
    let inBoard = [], visitCount = 0, lastDartAt = -Infinity, emptyAt = 0, checkedAt = 0, history = [], outAt = -Infinity;
    // The picture as it last held still (for two frames at least) since something began to change,
    // when what came next never let it settle: a hand already going for the darts as the last one
    // landed. That dart is then read from this picture, so it isn't lost (see `earlierDart`).
    // `first` is the first picture after the change began that held still at all (or the third
    // picture, if none did): what there is to go on when it never held still for two.
    // `onset` is the picture in which the change was first seen, and `stirred` how many pictures
    // since then showed something moving.
    let calm = null, first = null, ticks = 0, onset = null, stirred = 0;
    // The dart in such a picture, while it waits to be counted: { frames, at, before (the picture
    // before it), onset, seen (what was read from it, once looked at) }. See `earlierDart`.
    let pending = null;
    const WAIT = {};
    // A dart read just after the darts came out, waiting to show it is one (see afterOutMs):
    // { px, before, at, readings, fused, from, untouched (nothing has moved or been looked at since) }.
    let soon = null;
    // Looks that found no dart though nothing had moved, one after another: the cameras' own noise
    // is setting the detector off (too fine a threshold for this light; on Nov 16, 2026 a learned
    // threshold of 22 did that all evening, and darts were read twice or not at all). It then asks
    // for a bigger change (`coarser`, added to the threshold) until the threshold itself is changed.
    // Only that sets it off: something that shows as movement (a person, a shadow passing) doesn't
    // count, so the threshold isn't raised for good by what goes on around the board.
    let idle = [], coarser = 0, coarseFor = o.threshold;

    // The options in use: as given (they can be changed while it runs: what the station learned),
    // with the threshold raised by `coarser`.
    const opt = () => {
      if (o.threshold !== coarseFor) { coarseFor = o.threshold; coarser = 0; idle = []; }
      return coarser ? Object.assign({}, o, { threshold: o.threshold + coarser }) : o;
    };
    const take = (frames) => frames.map((f) => f.data);
    const sample = (pixels) => {
      if (!pixels || !pixels.length) return null;
      const step = Math.max(1, Math.ceil(pixels.length / 300)), out = [];
      for (let k = 0; k < pixels.length; k += step) out.push(pixels[k]);
      return out;
    };
    const pulledOut = (dart, cur) => cams.every((c, i) => {
      const px = dart.px[i];
      return !px || px.length < 12 || backToAnyAt([dart.before[i], c.empty], cur[i], px, c.view, opt()) >= o.removedShare;
    });
    // Whether every dart known to be in the board is out now (and forgets the ones that are).
    function allOut(cur) {
      if (!inBoard.length) return false;
      inBoard = inBoard.filter((dart) => !pulledOut(dart, cur));
      return !inBoard.length;
    }
    const clearBoard = (cur) => cams.every((c, i) => diffMask(c.empty, cur[i], c.view, opt()).count < o.emptyArea * c.R2);
    // The darts are out. With `asEmpty`, this picture is the empty board from now on (only when the
    // whole board matches it, so a hand or a person still in the picture is never taken for it).
    function takeout(events, cur, now, asEmpty) {
      const n = darts;
      darts = 0; inBoard = []; visitCount = 0; pending = null; soon = null;
      cams.forEach((c, i) => { c.ref = cur[i]; if (asEmpty) c.empty = cur[i]; });
      // A hand may still be at the board: the empty board is looked at again only after a quiet while,
      // and the pictures from this visit are done with (the next visit's darts are new, wherever they land).
      emptyAt = now; outAt = now; history = [];
      events.push({ type: "takeout", darts: n });
    }
    // After a visit's third dart, until they are out (or a while has passed): a hand at the board.
    const handTime = (now) => visitCount >= o.visitDarts && now - lastDartAt < o.handMs;
    const justOut = (now) => now - outAt < o.afterOutMs;
    // The dart that waited (see `soon`), counted now: its event, or null if it has gone again (a hand).
    function countSoon(cur) {
      const s = soon;
      soon = null;
      if (!s || (cur && pulledOut(s, cur))) return null;
      darts += 1; visitCount += 1; lastDartAt = s.at;
      inBoard.push({ px: s.px, before: s.before });
      last = s.from;
      return Object.assign({ type: "dart", index: darts, readings: s.readings, soon: true, from: s.from }, s.fused);
    }
    // Whether a change (its masks) leaves the waiting dart's spot alone: a dart landing elsewhere does;
    // a hand that shifts changes the spot itself.
    const apart = (s, masks) => cams.every((c, i) => {
      const px = s.px[i];
      if (!px || !px.length) return true;
      let hit = 0;
      for (const k of px) if (masks[i].mask[k]) hit += 1;
      return hit <= 0.2 * px.length;
    });

    // The dart in a picture that held still for a moment before something else moved in (see
    // `calm`): `c` is that picture and the one before it (`pending`), `cur` the picture now.
    // It is counted only once it has gone again, pulled out with the darts before it: the case
    // this is for (the thrower at the board as his last dart lands). While it is still in the
    // board it waits (WAIT): if it can be seen, the look now reads it as any dart is read, at rest
    // (in the earlier picture it may have been swaying, and what differs between the two pictures
    // would look like another dart); if a hand is over it, it is counted when the darts come out.
    // Null, and forgotten, unless it is plainly a dart and nothing else:
    //   - no bigger than a dart (an arm coming in is several times that), and not something going away;
    //   - there at once: most of it already showed in the picture the change was first seen in (a
    //     hand comes in bit by bit; a dart is simply there);
    //   - seen by both cameras at one spot on the board, without doubt (fingers and arms stand off
    //     the board, so the two cameras don't agree where they are);
    //   - gone together with the darts before it. Gone while they are still in the board, it was a
    //     hand; gone from an otherwise empty board, there is nothing to tell a dart from a hand by.
    function earlierDart(c, cur) {
      const p = opt(), why = (reason, extra) => { if (o.trace) o.trace("early", reason, extra); return null; };
      const before = c.before, frames = c.frames;
      if (!c.seen) {
        if (visitCount >= o.visitDarts || now0(c.at)) return why("not a dart's turn");
        const masks = cams.map((cam, i) => diffMask(before[i], frames[i], cam.view, p));
        if (cams.some((cam, i) => masks[i].count > o.earlyShare * cam.view.roiCount)) return why("big", masks.map((m) => m.count));
        const sized = cams.map((cam, i) => masks[i].count >= o.dartArea * cam.R2);
        if (!sized.some(Boolean)) return why("small", masks.map((m) => m.count));
        const old = (i) => [cams[i].empty].concat(history.map((h) => h.frames[i]));
        if (cams.every((cam, i) => !sized[i] || backToAnyAt(old(i), frames[i], maskPixels(masks[i].mask), cam.view, p) >= o.removedShare)) return why("going away");
        const readings = cams.map((cam, i) => readView(cam.view, masks[i].mask, p));
        if (!readings.some((r, i) => r.area >= o.dartArea * cams[i].R2)) return why("no dart", readings.map((r) => r.area));
        const fused = fuse(readings, p);
        if (!fused || fused.uncertain || fused.method === "one camera") return why(fused ? "not sure" : "unreadable");
        if (c.onset && c.onset !== frames) {
          for (let i = 0; i < cams.length; i += 1) {
            if (!sized[i]) continue;
            const then = diffMask(before[i], c.onset[i], cams[i].view, p).mask, mine = masks[i].mask;
            let both = 0;
            for (let k = 0; k < mine.length; k += 1) if (mine[k] && then[k]) both += 1;
            if (both < 0.5 * masks[i].count) return why("came in bit by bit", [both, masks[i].count]);
          }
        }
        c.seen = { masks, readings, fused, px: readings.map((r) => sample(r && r.cluster && r.cluster.pixels)) };
      }
      const { masks, readings, fused, px } = c.seen;
      if (!cur || !pulledOut({ px, before }, cur)) {
        if (!c.waited) { c.waited = true; why("still there"); }
        return WAIT;
      }
      if (!inBoard.length || inBoard.some((dart) => !pulledOut(dart, cur))) return why("went away again");
      history = history.filter((h) => c.at - h.at < 90000).concat([{ frames: before, at: c.at }]).slice(-6);
      cams.forEach((cam, i) => { cam.ref = frames[i]; });
      // `from`: the pictures it was read from (the look goes on to the take-out, and `last` with it).
      const from = { before, after: frames, masks: masks.map((m) => m.mask) };
      last = from;
      darts += 1; visitCount += 1; lastDartAt = c.at;
      inBoard.push({ px, before });
      return Object.assign({ type: "dart", index: darts, readings, early: true, from }, fused);
    }
    // Looks at the dart that is waiting, if there is one: its event when it is to be counted now,
    // else null. It goes on waiting only while it is still in the board, and not for long.
    function settlePending(cur, now) {
      if (!pending) return null;
      if (now - pending.at > o.handMs) { pending = null; return null; }
      const got = earlierDart(pending, cur);
      if (got !== WAIT) pending = null;
      return got && got !== WAIT ? got : null;
    }
    const now0 = (at) => at - outAt < o.afterOutMs; // just after the darts came out: a hand going away

    function read(cur, now) {
      const events = [], took = Math.round(now - movedAt);
      const done = (list) => { list.forEach((e) => { if (e.ms === undefined) e.ms = took; }); return list; };
      // A look that found no dart, with nothing having moved since the change was seen: the
      // picture only "differs". Four in ten seconds, with no dart or take-out between, is the
      // cameras' noise: ask for a bigger change from now on.
      const quietLook = stirred === 0;
      const nothing = () => {
        if (!quietLook) { idle = []; return; }
        idle = idle.filter((t) => now - t < 10000).concat([now]);
        if (idle.length >= 4 && o.threshold + coarser < 46) { coarser += 4; idle = []; events.push({ type: "coarser", threshold: o.threshold + coarser }); }
      };
      state = "watching"; refreshedAt = now;
      if (soon) soon.untouched = false;
      // What held still for a moment before something else moved in is looked at first (unless a
      // dart from before is still waiting: that one was seen against the board as it really was).
      const held = calm && calm.cut ? calm : first && first.cut ? first : null;
      calm = null; first = null;
      if (held && !pending) pending = { frames: held.frames, at: held.at, before: cams.map((c) => c.ref), onset };
      const early = settlePending(cur, now);
      if (early) { idle = []; events.push(early); }
      const p = opt();
      const masks = cams.map((c, i) => diffMask(c.ref, cur[i], c.view, p));
      const big = cams.some((c, i) => masks[i].count > o.bigShare * c.view.roiCount);
      const before = cams.map((c) => c.ref);
      last = { before, after: cur, masks: masks.map((m) => m.mask) };
      // The picture before this change joins the recent ones (at most six, from the last 90 s).
      history = history.filter((h) => now - h.at < 90000).concat([{ frames: before, at: now }]).slice(-6);
      const earlier = (i) => [cams[i].empty].concat(history.map((h) => h.frames[i]));
      if (big) {
        const clear = clearBoard(cur);
        if ((clear && darts > 0) || allOut(cur)) { idle = []; takeout(events, cur, now, clear); return done(events); }
        cams.forEach((c, i) => { c.ref = cur[i]; });
        if (!early) nothing();
        events.push({ type: "blocked" });
        return done(events);
      }
      // Darts pulled out (one at a time, or with a hand too small to count as in the way) change
      // the picture as much as darts going in, in the same places. But where it changed, it now
      // looks like the empty board again: that is not a new dart.
      const sized = cams.map((c, i) => masks[i].count >= o.dartArea * c.R2);
      // Where it changed, it looks like an earlier picture again (the empty board, or the board before
      // a dart or a hand arrived): something went away. Not a dart.
      const back = cams.map((c, i) => (sized[i] ? backToAnyAt(earlier(i), cur[i], maskPixels(masks[i].mask), c.view, p) : 1));
      if (sized.some(Boolean) && back.every((share) => share >= o.removedShare)) {
        const clear = clearBoard(cur);
        if ((clear && darts > 0) || allOut(cur)) { idle = []; takeout(events, cur, now, clear); return done(events); }
        cams.forEach((c, i) => { c.ref = cur[i]; });
        darts = inBoard.length || Math.max(0, darts - 1);
        if (soon && pulledOut(soon, cur)) soon = null; // what went away was the thing that waited: a hand
        if (!early) nothing();
        events.push({ type: "removed" });
        return done(events);
      }
      const readings = cams.map((c, i) => readView(c.view, masks[i].mask, p));
      cams.forEach((c, i) => { c.ref = cur[i]; });
      if (!readings.some((r, i) => r.area >= o.dartArea * cams[i].R2)) {
        // Nothing dart-sized. (Not counted against the cameras' noise when a dart was just read
        // from the picture before: that look found something.)
        if (!early) nothing();
        events.push({ type: "quiet", readings });
        return done(events);
      }
      const fused = fuse(readings, p);
      // A visit's three darts are in and it hasn't been long: fingers round the darts, not a dart.
      // The same when a dart was just read from the earlier picture: it has gone again, with the
      // ones before it, so what shows now is the hand that took them.
      if (handTime(now) || early) {
        idle = [];
        events.push(Object.assign({ type: "hand", readings }, fused || {}));
        return done(events);
      }
      // Just after the darts came out: the hand going away, or the next dart. A dart both cameras see
      // at one spot waits to show which (see afterOutMs); anything else is the hand. Another one
      // elsewhere, with the first still there and untouched, is two darts.
      const another = !!soon && !pulledOut(soon, cur) && apart(soon, masks);
      if (justOut(now) && !another) {
        idle = [];
        if (fused && !fused.uncertain && fused.method !== "one camera") {
          soon = { px: readings.map((r) => sample(r && r.cluster && r.cluster.pixels)), before, at: now, readings, fused, from: last, untouched: true };
          events.push(Object.assign({ type: "soon", readings }, fused));
        } else events.push(Object.assign({ type: "hand", readings }, fused || {}));
        return done(events);
      }
      if (!fused) {
        nothing();
        events.push({ type: "unreadable", readings });
        return done(events);
      }
      // A dart, read the usual way: if one was waiting, this is it. One read just after the darts came
      // out and still there goes in first.
      idle = []; pending = null;
      if (soon) { if (another) { const s = countSoon(cur); if (s) events.push(s); } else soon = null; }
      // Long after a visit's third dart, with its take-out never seen: this is the next visit (darts out first).
      if (visitCount >= o.visitDarts) {
        events.push({ type: "takeout", darts, late: true });
        darts = 0; inBoard = []; visitCount = 0;
      }
      darts += 1; visitCount += 1; lastDartAt = now;
      inBoard.push({ px: readings.map((r) => sample(r && r.cluster && r.cluster.pixels)), before });
      events.push(Object.assign({ type: "dart", index: darts, readings }, fused));
      return done(events);
    }

    return {
      get state() { return state; },
      get darts() { return darts; },
      get last() { return last; },
      views,
      options: o,
      // Starts over from the board as these frames show it. With `empty`, it is also the clear board
      // that tells when darts have been pulled out.
      reset(frames, empty) {
        const cur = take(frames);
        cams.forEach((c, i) => { c.ref = cur[i]; c.prev = cur[i]; if (empty || !c.empty) c.empty = cur[i]; });
        state = "watching"; still = 0; darts = 0; inBoard = []; visitCount = 0; history = []; calm = null; first = null; pending = null; soon = null; idle = [];
      },
      markEmpty(frames) {
        const cur = take(frames);
        cams.forEach((c, i) => { c.empty = cur[i]; c.ref = cur[i]; c.prev = cur[i]; });
        darts = 0; inBoard = []; visitCount = 0; history = []; state = "watching"; calm = null; first = null; pending = null; soon = null; idle = [];
      },
      push(frames, now) {
        if (!frames || frames.length !== cams.length || frames.some((f) => !f)) return [];
        const cur = take(frames);
        if (state === "start") {
          cams.forEach((c, i) => { c.ref = cur[i]; c.prev = cur[i]; c.empty = cur[i]; });
          state = "watching"; refreshedAt = now; emptyAt = now;
          return [{ type: "ready" }];
        }
        let moving = false, changed = false;
        const threshold = opt().threshold;
        const motion = cams.map((c, i) => countChanged(c.prev, cur[i], c.view, o.motionThreshold, 3, gainOf(c.prev, cur[i], c.view)));
        const differs = cams.map((c, i) => (state === "watching" ? countChanged(c.ref, cur[i], c.view, threshold, 3, gainOf(c.ref, cur[i], c.view)) : 0));
        cams.forEach((c, i) => {
          if (motion[i] > Math.max(o.motionArea * c.R2, 2 * c.noise)) moving = true;
          if (differs[i] > o.changeArea * c.R2) changed = true;
          c.prev = cur[i];
        });
        // Learn the flicker while nothing is going on (never from a dart or a hand).
        if (state === "watching" && !changed) cams.forEach((c, i) => { c.noise = Math.min(Math.max(c.noise * 0.98, motion[i]), o.changeArea * c.R2); });
        if (soon && (moving || changed)) soon.untouched = false;
        if (state === "watching") {
          if (!changed) {
            // The dart read just after the darts came out has sat there untouched: a dart.
            if (soon && soon.untouched && now - soon.at >= o.soonStillMs) { const waited = Math.round(now - soon.at), e = countSoon(cur); return e ? [Object.assign(e, { ms: waited })] : []; }
            if (!moving && now - refreshedAt > o.refreshMs) { cams.forEach((c, i) => { c.ref = cur[i]; }); refreshedAt = now; }
            // Darts in the board and nothing moving: are they all out? (The end of a pull can be a
            // change too small to read, or read as a hand.) Looked at once a second.
            if (!moving && inBoard.length && now - checkedAt > 1000) {
              checkedAt = now;
              // (A dart waiting to be counted goes with them: see `earlierDart`.)
              const events = [], early = settlePending(cur, now);
              if (early) events.push(early);
              if (allOut(cur)) { takeout(events, cur, now, false); return events; }
              if (events.length) return events;
            }
            // No darts in the board and nothing going on: the empty board as the light shows it now.
            if (!moving && !darts && !inBoard.length && now - emptyAt > o.emptyRefreshMs) { cams.forEach((c, i) => { c.empty = cur[i]; }); emptyAt = now; }
            return [];
          }
          state = "settling"; movedAt = now; still = 0; calm = null; first = null; ticks = 0; onset = cur; stirred = 0;
          return [{ type: "moving" }];
        }
        // settling
        ticks += 1;
        if (moving) {
          // It had held still for two frames, and now something else is moving: that picture is
          // kept, and read once things settle (see `earlierDart`). So is the first one that held
          // still at all, for when it never got to two.
          if (calm && !calm.cut && still >= 2) calm.cut = true;
          else if (calm && !calm.cut) calm = null;
          if (first) first.cut = true;
          still = 0; stirred += 1;
        } else {
          still += 1;
          if (!(calm && calm.cut)) calm = { frames: cur, at: now, cut: false };
        }
        if (!first && (!moving || ticks >= 3)) first = { frames: cur, at: now, cut: false };
        if (still < o.stillFrames || now - movedAt < o.minSettleMs) return [];
        return read(cur, now);
      },
    };
  }

  return {
    MM,
    REAL,
    APP,
    SEG_ORDER,
    CAL_POINTS,
    DEFAULTS,
    classify,
    wireDistance,
    realToApp,
    appToReal,
    mul3,
    inv3,
    applyH,
    homography,
    calibrate,
    undistort,
    distort,
    mapper,
    boardEdges,
    refineCalibration,
    shiftBetween,
    findBoard,
    autoCalibrate,
    withPoints,
    makeView,
    separateViews,
    halfCenter,
    gainOf,
    countChanged,
    diffMask,
    backToEmpty,
    backToEmptyAt,
    components,
    fitStreak,
    cameraPose,
    readView,
    fuse,
    createDetector,
  };
});
