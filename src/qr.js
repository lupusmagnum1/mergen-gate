'use strict';
// Minimal QR code encoder (byte mode, error correction L, versions 1-9, so up to 230 bytes). Zero dependencies.
// Used to pair a phone: the terminal prints a QR for the LAN approval URL.

// [total codewords, ec codewords per block, blocks]
const VERS = [null, [26, 7, 1], [44, 10, 1], [70, 15, 1], [100, 20, 1], [134, 26, 1], [172, 18, 2], [196, 20, 2], [242, 24, 2], [292, 30, 2]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

const EXP = new Array(512), LOG = new Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsGen(n) { let g = [1]; for (let i = 0; i < n; i++) { const next = new Array(g.length + 1).fill(0); g.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); }); g = next; } return g; }
function rsRem(data, n) { const g = rsGen(n); const r = new Array(n).fill(0); for (const d of data) { const f = d ^ r.shift(); r.push(0); if (f) for (let i = 0; i < n; i++) r[i] ^= mul(g[i + 1], f); } return r; }

function bch(value, poly, bits) { let v = value << bits; const top = poly.toString(2).length; for (let i = v.toString(2).length; i >= top; i--) if ((v >> (i - 1)) & 1) v ^= poly << (i - top); return (value << bits) | v; }

function encode(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  let ver = 0;
  for (let v = 1; v <= 9; v++) { const [total, ec, blocks] = VERS[v]; if (bytes.length <= total - ec * blocks - 2) { ver = v; break; } }
  if (!ver) throw new Error('text too long for this QR encoder (max 230 bytes)');
  const [total, ecLen, nBlocks] = VERS[ver]; const dataCw = total - ecLen * nBlocks;
  // bit stream: mode 0100, 8-bit count, data, terminator, pad
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8));
  put(0, Math.min(4, dataCw * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0; cw.length < dataCw; pad++) cw.push(pad % 2 ? 0x11 : 0xec);
  // split into blocks (all equal size for v1-9 with L: v10+ would need uneven blocks)
  const per = dataCw / nBlocks; const blocks = [], ecs = [];
  for (let b = 0; b < nBlocks; b++) { const d = cw.slice(b * per, (b + 1) * per); blocks.push(d); ecs.push(rsRem(d, ecLen)); }
  const final = []; for (let i = 0; i < per; i++) blocks.forEach(b => final.push(b[i])); for (let i = 0; i < ecLen; i++) ecs.forEach(e => final.push(e[i]));
  const stream = []; final.forEach(c => put2(stream, c)); function put2(a, c) { for (let i = 7; i >= 0; i--) a.push((c >> i) & 1); }

  const n = 17 + 4 * ver; const M = Array.from({ length: n }, () => new Array(n).fill(null)); const F = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) { M[r][c] = v; F[r][c] = true; } };
  const finder = (r, c) => { for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) { const on = i >= 0 && i <= 6 && j >= 0 && j <= 6 && (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4)); set(r + i, c + j, on); } };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const al = ALIGN[ver];
  for (const r of al) for (const c of al) { if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (c === 6 && r === al[al.length - 1])) continue; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) set(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1); }
  set(n - 8, 8, true);                                                    // dark module
  const reserve = []; for (let i = 0; i < 9; i++) { reserve.push([8, i], [i, 8]); } for (let i = 0; i < 8; i++) { reserve.push([8, n - 1 - i], [n - 1 - i, 8]); }
  reserve.forEach(([r, c]) => { if (!F[r][c]) { M[r][c] = false; F[r][c] = true; } });
  if (ver >= 7) { const v = bch(ver, 0x1f25, 12); for (let i = 0; i < 18; i++) { const bit = !!((v >> i) & 1); const a = Math.floor(i / 3), b = n - 11 + (i % 3); set(a, b, bit); set(b, a, bit); } }

  // place data (zigzag from the bottom-right, skipping column 6)
  const cells = []; let up = true;
  for (let c = n - 1; c > 0; c -= 2) { if (c === 6) c--; for (let k = 0; k < n; k++) { const r = up ? n - 1 - k : k; for (const cc of [c, c - 1]) if (!F[r][cc]) cells.push([r, cc]); } up = !up; }
  const masks = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
  const build = mask => {
    const G = M.map(row => row.slice());
    cells.forEach(([r, c], i) => { const bit = i < stream.length ? stream[i] === 1 : false; G[r][c] = bit !== masks[mask](r, c); });
    const fmt = bch((1 << 3) | mask, 0x537, 10) ^ 0x5412;                 // ECC level L = 01
    for (let i = 0; i < 15; i++) {
      const bit = !!((fmt >> i) & 1);
      if (i < 6) G[i][8] = bit; else if (i < 8) G[i + 1][8] = bit; else G[n - 15 + i][8] = bit;
      if (i < 8) G[8][n - 1 - i] = bit; else if (i < 9) G[8][15 - i] = bit; else G[8][14 - i] = bit;
    }
    return G;
  };
  const penalty = G => {
    let p = 0;
    for (let pass = 0; pass < 2; pass++) for (let a = 0; a < n; a++) { let run = 1; for (let b = 1; b < n; b++) { const cur = pass ? G[b][a] : G[a][b], prev = pass ? G[b - 1][a] : G[a][b - 1]; if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; } }
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (G[r][c] === G[r + 1][c] && G[r][c] === G[r][c + 1] && G[r][c] === G[r + 1][c + 1]) p += 3;
    const pat = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], rev = pat.slice().reverse();
    const hit = (get) => { for (let i = 0; i + 11 <= n; i++) { let a = true, b = true; for (let k = 0; k < 11; k++) { const v = get(i + k) ? 1 : 0; if (v !== pat[k]) a = false; if (v !== rev[k]) b = false; } if (a || b) return 1; } return 0; };
    for (let a = 0; a < n; a++) { p += 40 * hit(i => G[a][i]); p += 40 * hit(i => G[i][a]); }
    let dark = 0; G.forEach(row => row.forEach(v => { if (v) dark++; })); p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return p;
  };
  let best = null, bestP = Infinity; for (let m = 0; m < 8; m++) { const G = build(m); const p = penalty(G); if (p < bestP) { bestP = p; best = G; } }
  return best;
}

// Terminal rendering with half-block characters (2 rows per line), with a 2-module quiet zone.
// Light modules are the filled blocks, so it scans correctly on the usual dark terminal theme.
function toTerminal(text) {
  const G = encode(text), q = 2, n = G.length + 2 * q;
  const at = (r, c) => { r -= q; c -= q; return r >= 0 && c >= 0 && r < G.length && c < G.length ? G[r][c] : false; };
  const lines = [];
  for (let r = 0; r < n; r += 2) { let s = ''; for (let c = 0; c < n; c++) { const t = !at(r, c), b = !at(r + 1, c); s += t && b ? '█' : t ? '▀' : b ? '▄' : ' '; } lines.push(s); }
  return lines.join('\n');
}

module.exports = { encode, toTerminal };
