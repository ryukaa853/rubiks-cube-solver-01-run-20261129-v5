// Kociemba two-phase Rubik's Cube solver, written from scratch in this session.
//
// Approach: classic two-phase search (phase 1 reaches the subgroup where all
// cubies are oriented and the E-slice edges sit in the slice; phase 2 finishes
// with only U/D quarter turns and R/L/F/B half turns). All coordinates, move
// tables and pruning tables are built at run time from the cube's move
// definitions, so the entry ships no lookup data. The search is budgeted by
// node count only, never by the wall clock, so two runs produce identical
// output. Cubes that are already short get a small budget; the remaining
// budget goes to the cubes that are still long.
//
// Entry point: main.ts at the repository root, run as `node /bot/main.ts`.
// It reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) for i001..i010.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Move number: face * 3 + power, power 0 = quarter turn, 1 = half, 2 = counter-quarter.
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The six face turns as cubie permutations / orientation changes. Corner slots
// URF UFL ULB UBR DFR DLF DBL DRB; edge slots UR UF UL UB DR DF DL DB FR FL
// BL BR. Applying a face turn to a cube (cp, co, ep, eo) gives, for every slot
// `to`: newCp[to] = cp[CP[f][to]], newCo[to] = (co[CP[f][to]] + CO[f][to]) % 3,
// newEp[to] = ep[EP[f][to]], newEo[to] = (eo[EP[f][to]] + EO[f][to]) % 2.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (Kociemba order U R F D L B, nine facelets each).
// Corners: URF UFL ULB UBR DFR DLF DBL DRB; edges: UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form, or null if invalid.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---- small combinatorics helpers ----
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];
// C[n][k] for n <= 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n, k) => (n < 0 || k < 0 || k > n ? 0 : CNK[n][k]);

// Lehmer code of a permutation array (values 0..n-1).
function permToIndex(arr, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
// Inverse Lehmer code; writes into out (length n).
function indexToPerm(idx, n, out) {
  const avail = [];
  for (let v = 0; v < n; v++) avail.push(v);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = avail[d];
    avail.splice(d, 1);
  }
}

// Corner twist: co[0..6] base-3; co[7] is forced by the sum mod 3.
function twistOf(co) {
  let idx = 0;
  for (let i = 0; i < 7; i++) idx = idx * 3 + co[i];
  return idx;
}
function twistToCo(idx, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = idx % 3;
    sum += co[i];
    idx = (idx / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}
// Edge flip: eo[0..10] base-2; eo[11] is forced by the parity.
function flipOf(eo) {
  let idx = 0;
  for (let i = 0; i < 11; i++) idx = idx * 2 + eo[i];
  return idx;
}
function flipToEo(idx, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = idx % 2;
    sum += eo[i];
    idx = (idx / 2) | 0;
  }
  eo[11] = sum % 2;
}
// Slice coordinate: which 4 of the 12 edge slots hold an E-slice edge
// (ep value 8..11). Positions p0<p1<p2<p3 give raw = C(p0,1)+C(p1,2)+C(p2,3)
// +C(p3,4), which is 494 for the solved cube; the coordinate is 494 - raw
// so that the solved cube (slice edges in their slots) is 0.
function sliceOf(ep) {
  let idx = 0, k = 0;
  for (let s = 0; s < 12; s++) {
    if (ep[s] >= 8) {
      idx += cnk(s, k + 1);
      k++;
    }
  }
  return 494 - idx;
}
function sliceToSlots(idx, slots) {
  // Unrank: for k = 3..0, largest p with C(p, k+1) <= raw, raw = 494 - idx.
  let raw = 494 - idx;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (cnk(p + 1, k + 1) <= raw) p++;
    slots[k] = p;
    raw -= cnk(p, k + 1);
  }
}

// ---- move tables (built once at run time) ----
// Layout: table[move * N + coord] = coord after the move.
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EP = 40320, N_SP = 24;
let twistMove, flipMove, sliceMove, cpMove, epMove, spMove;

function buildMoveTables() {
  twistMove = new Uint16Array(18 * N_TWIST);
  flipMove = new Uint16Array(18 * N_FLIP);
  sliceMove = new Uint16Array(18 * N_SLICE);
  cpMove = new Uint16Array(18 * N_CP);
  epMove = new Uint16Array(18 * N_EP);
  spMove = new Uint16Array(18 * N_SP);

  // Corner twist and edge flip: base tables for the 6 faces, then powers by
  // repeated application (table lookup composition).
  const co = new Array(8), nco = new Array(8);
  for (let f = 0; f < 6; f++) {
    for (let t = 0; t < N_TWIST; t++) {
      twistToCo(t, co);
      for (let to = 0; to < 8; to++) nco[to] = (co[CP[f][to]] + CO[f][to]) % 3;
      twistMove[f * 3 * N_TWIST + t] = twistOf(nco);
    }
  }
  const eo = new Array(12), neo = new Array(12);
  for (let f = 0; f < 6; f++) {
    for (let t = 0; t < N_FLIP; t++) {
      flipToEo(t, eo);
      for (let to = 0; to < 12; to++) neo[to] = (eo[EP[f][to]] + EO[f][to]) % 2;
      flipMove[f * 3 * N_FLIP + t] = flipOf(neo);
    }
  }
  // E-slice coordinate: track which slots hold slice edges.
  const isSl = new Array(12), nIsSl = new Array(12), slots = new Array(4);
  const epTmp = new Array(12);
  for (let f = 0; f < 6; f++) {
    for (let t = 0; t < N_SLICE; t++) {
      sliceToSlots(t, slots);
      for (let s = 0; s < 12; s++) isSl[s] = false;
      for (let k = 0; k < 4; k++) isSl[slots[k]] = true;
      for (let to = 0; to < 12; to++) nIsSl[to] = isSl[EP[f][to]];
      for (let s = 0; s < 12; s++) epTmp[s] = nIsSl[s] ? 8 : 0;
      sliceMove[f * 3 * N_SLICE + t] = sliceOf(epTmp);
    }
  }
  // Corner permutation and U/D-edge permutation: base tables, then powers.
  const cp = new Array(8), ncp = new Array(8);
  for (let f = 0; f < 6; f++) {
    for (let t = 0; t < N_CP; t++) {
      indexToPerm(t, 8, cp);
      for (let to = 0; to < 8; to++) ncp[to] = cp[CP[f][to]];
      cpMove[f * 3 * N_CP + t] = permToIndex(ncp, 8);
    }
  }
  for (let f = 0; f < 6; f++) {
    for (let p = 1; p < 3; p++) {
      const prev = (f * 3 + p - 1) * N_TWIST, cur = (f * 3 + p) * N_TWIST;
      const base = f * 3 * N_TWIST;
      for (let t = 0; t < N_TWIST; t++) twistMove[cur + t] = twistMove[base + twistMove[prev + t]];
    }
    for (let p = 1; p < 3; p++) {
      const prev = (f * 3 + p - 1) * N_FLIP, cur = (f * 3 + p) * N_FLIP;
      const base = f * 3 * N_FLIP;
      for (let t = 0; t < N_FLIP; t++) flipMove[cur + t] = flipMove[base + flipMove[prev + t]];
    }
    for (let p = 1; p < 3; p++) {
      const prev = (f * 3 + p - 1) * N_SLICE, cur = (f * 3 + p) * N_SLICE;
      const base = f * 3 * N_SLICE;
      for (let t = 0; t < N_SLICE; t++) sliceMove[cur + t] = sliceMove[base + sliceMove[prev + t]];
    }
    for (let p = 1; p < 3; p++) {
      const prev = (f * 3 + p - 1) * N_CP, cur = (f * 3 + p) * N_CP;
      const base = f * 3 * N_CP;
      for (let t = 0; t < N_CP; t++) cpMove[cur + t] = cpMove[base + cpMove[prev + t]];
    }
  }

  // Phase-2 moves only: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers below).
  // For each, compose the face's edge permutation and extract the 8 U/D-edge
  // permutation and the 4 E-slice-edge permutation.
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  const e12 = new Array(12), ne12 = new Array(12);
  const arr8 = new Array(8), narr8 = new Array(8);
  const arr4 = new Array(4), narr4 = new Array(4);
  for (const m of P2) {
    const f = (m / 3) | 0, pw = m % 3;
    for (let s = 0; s < 12; s++) e12[s] = s;
    for (let k = 0; k <= pw; k++) {
      for (let to = 0; to < 12; to++) ne12[to] = e12[EP[f][to]];
      for (let s = 0; s < 12; s++) e12[s] = ne12[s];
    }
    // U/D edges must stay inside slots 0..7 and slice edges inside 8..11.
    for (let t = 0; t < N_EP; t++) {
      indexToPerm(t, 8, arr8);
      for (let to = 0; to < 8; to++) narr8[to] = arr8[e12[to]];
      epMove[m * N_EP + t] = permToIndex(narr8, 8);
    }
    for (let t = 0; t < N_SP; t++) {
      indexToPerm(t, 4, arr4);
      for (let to = 0; to < 4; to++) narr4[to] = arr4[e12[8 + to] - 8];
      spMove[m * N_SP + t] = permToIndex(narr4, 4);
    }
  }
}

// ---- pruning tables (breadth-first search over coordinate pairs) ----
// bfs1: single coordinate, move table mt (layout mt[move*N + s]), nMoves moves.
function bfs1(mt, N, moves) {
  const d = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  d[0] = 0;
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const ds = d[s] + 1;
    for (let i = 0; i < moves.length; i++) {
      const ns = mt[moves[i] * N + s];
      if (d[ns] < 0) { d[ns] = ds; q[tail++] = ns; }
    }
  }
  return d;
}
// bfs2: pair of coordinates (a in [0,nA), b in [0,nB)), state index a*nB+b.
function bfs2(mtA, nA, mtB, nB, moves) {
  const N = nA * nB;
  const d = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  d[0] = 0;
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const ds = d[s] + 1;
    const a = (s / nB) | 0, b = s - a * nB;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ns = mtA[m * nA + a] * nB + mtB[m * nB + b];
      if (d[ns] < 0) { d[ns] = ds; q[tail++] = ns; }
    }
  }
  return d;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

let twistP, flipP, sliceP, twFlipP, twSliceP, flipSliceP, cpSliceP, epSliceP;
function buildPruneTables() {
  twistP = bfs1(twistMove, N_TWIST, ALL_MOVES);
  flipP = bfs1(flipMove, N_FLIP, ALL_MOVES);
  sliceP = bfs1(sliceMove, N_SLICE, ALL_MOVES);
  twFlipP = bfs2(twistMove, N_TWIST, flipMove, N_FLIP, ALL_MOVES);
  twSliceP = bfs2(twistMove, N_TWIST, sliceMove, N_SLICE, ALL_MOVES);
  flipSliceP = bfs2(flipMove, N_FLIP, sliceMove, N_SLICE, ALL_MOVES);
  cpSliceP = bfs2(cpMove, N_CP, spMove, N_SP, P2_MOVES);
  epSliceP = bfs2(epMove, N_EP, spMove, N_SP, P2_MOVES);
}

// ---- search ----
// Anytime two-phase search, budgeted by node count only (never the clock),
// so two runs produce identical output.
//
// Phase 1 enumerates prefixes up to d1max moves with the tight bound
// depth + prune <= d1max, using the three combined pruning tables. At every
// node inside the phase-1 subgroup it runs phase 2 with the remaining depth,
// keeping the shortest total found; once a solution of length L is known,
// later phase-2 calls only run when they could beat L. Phase 1 keeps going
// deeper after a subgroup node, so longer prefixes that reach a better
// subgroup state are not missed. A single phase-2 call is capped so one bad
// subgroup state cannot eat the whole budget.
let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let p2Abort = false;
let stopFirst = false;
let p2Limit = 0;
let bestLen = Infinity;
let bestMoves = null;
let d2len = 0;
let d1max = 11;
let maxTotal = 21;
const MAXD = 24;
// Phase 1 never needs more than 12 moves: every cube reaches the phase-1
// subgroup within 12, and deeper phase-1 prefixes only explode the tree.
const MAX_P1 = 12;
const P2_CALL_CAP = 100000;
const path1 = new Int8Array(MAXD);
const path2 = new Int8Array(MAXD);
const cpStack = [];
const epStack = [];
for (let i = 0; i <= MAXD; i++) {
  cpStack.push(new Uint8Array(8));
  epStack.push(new Uint8Array(12));
}
const cpScratch = new Uint8Array(8);
const epScratch = new Uint8Array(12);
const ep8Scratch = new Array(8);
const sp4Scratch = new Array(4);
const opp = (f) => (f + 3) % 6;

// Phase-2 depth-first search with pruning. Returns true when a solution of
// length <= maxDepth2 is found; the moves land in path2[0..d2len).
// Returns false with p2Abort set when the per-call node cap is hit.
function dfs2(cp, ep, sp, depth, maxDepth2, lastFace, prevFace) {
  if (++nodes > nodeLimit) { aborted = true; return false; }
  if (nodes > p2Limit) { p2Abort = true; return false; }
  const pr = cpSliceP[cp * N_SP + sp] > epSliceP[ep * N_SP + sp]
    ? cpSliceP[cp * N_SP + sp] : epSliceP[ep * N_SP + sp];
  if (depth + pr > maxDepth2) return false;
  if (cp === 0 && ep === 0 && sp === 0) { d2len = depth; return true; }
  if (depth === maxDepth2) return false;
  for (let i = 0; i < P2_MOVES.length; i++) {
    const m = P2_MOVES[i];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === opp(lastFace) && face === prevFace) continue;
    path2[depth] = m;
    if (dfs2(cpMove[m * N_CP + cp], epMove[m * N_EP + ep], spMove[m * N_SP + sp],
      depth + 1, maxDepth2, face, lastFace)) return true;
    if (aborted || p2Abort) return false;
  }
  return false;
}

// Phase-1 depth-first search with the tight bound depth + prune <= d1max.
function dfs1(tw, fl, sl, depth, lastFace, prevFace) {
  if (++nodes > nodeLimit) { aborted = true; return; }
  let pr = twFlipP[tw * N_FLIP + fl];
  const p2 = twSliceP[tw * N_SLICE + sl];
  if (p2 > pr) pr = p2;
  const p3 = flipSliceP[fl * N_SLICE + sl];
  if (p3 > pr) pr = p3;
  if (depth + pr > d1max) return;
  if (tw === 0 && fl === 0 && sl === 0) {
    const cpI = permToIndex(cpStack[depth], 8);
    for (let s = 0; s < 8; s++) ep8Scratch[s] = epStack[depth][s];
    const epI = permToIndex(ep8Scratch, 8);
    for (let s = 0; s < 4; s++) sp4Scratch[s] = epStack[depth][8 + s] - 8;
    const spI = permToIndex(sp4Scratch, 4);
    const pr2 = cpSliceP[cpI * N_SP + spI] > epSliceP[epI * N_SP + spI]
      ? cpSliceP[cpI * N_SP + spI] : epSliceP[epI * N_SP + spI];
    // Only run phase 2 when a strictly shorter total is still possible.
    // Iterative deepening on the phase-2 length, so each subgroup state
    // contributes its SHORTEST phase-2 solution, not the first one a
    // depth-first walk happens to find (which is usually near the limit).
    if (depth + pr2 < bestLen) {
      const target = bestLen === Infinity ? maxTotal : bestLen - 1;
      const maxD2 = target - depth;
      if (pr2 <= maxD2) {
        for (let d2 = pr2; d2 <= maxD2; d2++) {
          p2Limit = nodes + P2_CALL_CAP;
          p2Abort = false;
          if (dfs2(cpI, epI, spI, 0, d2, -1, -1)) {
            bestLen = depth + d2len;
            bestMoves = [];
            for (let i = 0; i < depth; i++) bestMoves.push(path1[i]);
            for (let i = 0; i < d2len; i++) bestMoves.push(path2[i]);
            // In a stop-on-first pass, any solution at or under the
            // target is the improvement we came for; unwind at once
            // instead of enumerating the rest of the tree for a
            // possibly-shorter one.
            if (stopFirst) aborted = true;
            break;
          }
          const hitCap = p2Abort;
          p2Abort = false;
          if (aborted) return;
          // A deeper level costs even more; a capped level means this
          // state is not worth more effort.
          if (hitCap) break;
        }
        if (aborted) return;
      }
    }
  }
  if (depth === d1max) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === opp(lastFace) && face === prevFace) continue;
    // Child coordinates first: most children are pruned by the bound, so
    // check that BEFORE copying the cubie stacks for the child.
    const tw2 = twistMove[m * N_TWIST + tw];
    const fl2 = flipMove[m * N_FLIP + fl];
    const sl2 = sliceMove[m * N_SLICE + sl];
    let prc = twFlipP[tw2 * N_FLIP + fl2];
    const q2 = twSliceP[tw2 * N_SLICE + sl2];
    if (q2 > prc) prc = q2;
    const q3 = flipSliceP[fl2 * N_SLICE + sl2];
    if (q3 > prc) prc = q3;
    if (depth + 1 + prc > d1max) continue;
    const nd = depth + 1;
    const cpD = cpStack[depth], cpN = cpStack[nd];
    const epD = epStack[depth], epN = epStack[nd];
    const cpf = CP[face], epf = EP[face];
    // Apply the face turn power + 1 times (quarter, half, counter-quarter).
    for (let to = 0; to < 8; to++) cpN[to] = cpD[cpf[to]];
    for (let to = 0; to < 12; to++) epN[to] = epD[epf[to]];
    for (let k = 0; k < m % 3; k++) {
      for (let to = 0; to < 8; to++) cpScratch[to] = cpN[cpf[to]];
      for (let to = 0; to < 8; to++) cpN[to] = cpScratch[to];
      for (let to = 0; to < 12; to++) epScratch[to] = epN[epf[to]];
      for (let to = 0; to < 12; to++) epN[to] = epScratch[to];
    }
    path1[depth] = m;
    dfs1(tw2, fl2, sl2, nd, face, lastFace);
    if (aborted) return;
  }
}

// Solve one cube: enumerate phase-1 prefixes up to d1cap, run phase 2 at
// every subgroup node, keep the shortest total up to totalCap.
// stopFirst: return as soon as the first solution at or under totalCap is
// found (a deepening pass hunting one move shorter, not the optimum).
// Returns { moves, len, nodes } with moves null when nothing was found.
function solve(cube, totalCap, cap, d1cap, stopFirstFlag) {
  const tw0 = twistOf(cube.co), fl0 = flipOf(cube.eo), sl0 = sliceOf(cube.ep);
  for (let s = 0; s < 8; s++) cpStack[0][s] = cube.cp[s];
  for (let s = 0; s < 12; s++) epStack[0][s] = cube.ep[s];
  nodes = 0;
  nodeLimit = cap;
  aborted = false;
  p2Abort = false;
  stopFirst = stopFirstFlag === true;
  bestLen = Infinity;
  bestMoves = null;
  maxTotal = totalCap;
  d1max = d1cap;
  dfs1(tw0, fl0, sl0, 0, -1, -1);
  return { moves: bestMoves, len: bestMoves === null ? Infinity : bestLen, nodes };
}

// ---- driver: staged budgets, worst cubes first ----
// Node caps below are tuned so the whole set (tables + search) stays well
// inside the 60-second wall on one CPU while giving the long cubes a real
// chance to drop a move. All caps are node counts, never time.
//
// Measured on the practice set (correct move model): a full phase-1
// enumeration to depth 12 costs at most ~3.2M nodes per cube and yields
// 662,198. A full depth-13 enumeration costs 9-28M per cube and yields
// 691,184, but every depth-13 improvement is found within the first
// ~5.2M nodes of its cube's enumeration, so pass B stops at the first
// improvement instead of enumerating to the cap. Cubes already at 16
// moves or fewer are skipped in pass B: they are near-optimal and their
// deep attempt would burn the whole cap finding nothing.
const PASS_A_CAP = 4000000;   // pass A: depth-12 enumeration, any solution up to 21
const PASS_A_MAX = 21;
const PASS_B_CAP = 6000000;   // pass B: depth-13, stop at first solution one move shorter
const PASS_B_SKIP_LEN = 16;   // pass B skips cubes already this short or shorter
const GLOBAL_NODE_CAP = 53000000;

function main() {
  buildMoveTables();
  buildPruneTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const cubes = [];
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    cubes.push({ id, cube: fromFacelets(text), moves: null, len: Infinity, used: 0 });
  }
  let spent = 0;
  const runSolve = (c, maxTotal, cap, d1cap, stopFirstFlag) => {
    if (spent >= GLOBAL_NODE_CAP) return;
    const capLeft = GLOBAL_NODE_CAP - spent;
    const r = solve(c.cube, maxTotal, Math.min(cap, capLeft), d1cap, stopFirstFlag);
    spent += r.nodes;
    c.used += r.nodes;
    if (r.moves !== null && r.len < c.len) { c.moves = r.moves; c.len = r.len; }
  };
  // Pass A: a solution for every cube (phase-1 prefixes up to 12).
  for (const c of cubes) {
    if (c.cube === null) continue;
    runSolve(c, PASS_A_MAX, PASS_A_CAP, 12, false);
  }
  // Pass B: one capped depth-13 attempt per cube at one move shorter than
  // its pass-A length (21 for a cube with no solution yet), longest first.
  // Stops at the first improvement; a cube that finds nothing keeps its
  // pass-A solution.
  const byLen = (a, b) => (a.len - b.len) || (a.id < b.id ? -1 : 1);
  const deep = cubes.filter((c) => c.cube !== null && c.len > PASS_B_SKIP_LEN).sort((a, b) => {
    if (a.len === Infinity && b.len !== Infinity) return -1;
    if (b.len === Infinity && a.len !== Infinity) return 1;
    return byLen(b, a);
  });
  for (const c of deep) {
    const target = c.len === Infinity ? PASS_A_MAX : c.len - 1;
    runSolve(c, target, PASS_B_CAP, 13, true);
  }
  // Write answers. A cube with no solution found still gets a well-formed
  // (empty) answer file so the entry passes the format gate.
  for (const c of cubes) {
    mkdirSync(join(O, c.id), { recursive: true });
    const text = c.moves === null ? '\n' : c.moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n';
    writeFileSync(join(O, c.id, 'solution.txt'), text);
  }
}

main();
