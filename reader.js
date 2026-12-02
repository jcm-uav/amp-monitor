/*
 * reader.js — lector del medidor de potencia "150A" (LCD 16x2, matriz de puntos 5x8).
 *
 * Pipeline:
 *   1. findLcd(): localiza el rectángulo azul de la LCD (da igual cómo esté girada).
 *   2. rectify(): lo endereza a una imagen "plana" de intensidad (puntos encendidos = valores altos).
 *   3. readGrid(): muestrea los 95x17 puntos, los agrupa en 16x2 caracteres de 5x8 y los
 *      compara contra la fuente de la LCD.
 *   4. parse(): extrae A, V, W y el campo rotativo (Ah / Wh / Ap / Wp / Vm).
 *
 * Funciona en navegador y en Node (sin dependencias). Una "imagen" es {data(RGBA), width, height}.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MeterReader = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- localizar la LCD
  // Fondo de la LCD: azul muy puro (R≈0, G≈20-50, B≈240). El bisel azul claro tiene G/B≈0.4-0.5.
  function isLcdBlue(r, g, b) {
    return b > 110 && r < 0.3 * b && g < 0.37 * b;
  }

  function findLcd(img, opts) {
    opts = opts || {};
    const target = opts.targetWidth || 480;
    const step = Math.max(1, Math.round(img.width / target));
    const w = Math.floor(img.width / step), h = Math.floor(img.height / step);
    const mask = new Uint8Array(w * h);
    const d = img.data;
    // "azul puro" = B - G. La LCD es mucho más pura que el bisel azul claro; el umbral se adapta a la exposición.
    const sv = new Int16Array(w * h), hist = new Uint32Array(256);
    let cnt = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = ((y * step) * img.width + x * step) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (b > g + 30 && b > r + 40 && r < 0.4 * b) { const v = b - g; sv[y * w + x] = v; hist[v]++; cnt++; }
      }
    }
    if (cnt < 100) return null;
    let acc = 0, p99 = 255; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= cnt * 0.01) { p99 = v; break; } }
    const thrS = Math.max(60, 0.66 * p99);
    for (let k = 0; k < w * h; k++) if (sv[k] >= thrS) mask[k] = 1;
    // dilatación (5x5 separable) solo para conectar los huecos claros entre celdas
    const dil = new Uint8Array(w * h), tmp = new Uint8Array(w * h), R_ = 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0; for (let d = -R_; d <= R_ && !v; d++) { const xx = x + d; if (xx >= 0 && xx < w && mask[y * w + xx]) v = 1; } tmp[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0; for (let d = -R_; d <= R_ && !v; d++) { const yy = y + d; if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1; } dil[y * w + x] = v;
    }
    // componente conexa más grande (4-vecinos) sobre la máscara dilatada; estadísticas sobre la original
    const label = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    let best = null, nl = 0;
    for (let s = 0; s < w * h; s++) {
      if (!dil[s] || label[s]) continue;
      nl++;
      let sp = 0, count = 0;
      stack[sp++] = s; label[s] = nl;
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      const members = [];
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        if (mask[p]) { count++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; members.push(p); }
        if (x > 0 && dil[p - 1] && !label[p - 1]) { label[p - 1] = nl; stack[sp++] = p - 1; }
        if (x < w - 1 && dil[p + 1] && !label[p + 1]) { label[p + 1] = nl; stack[sp++] = p + 1; }
        if (y > 0 && dil[p - w] && !label[p - w]) { label[p - w] = nl; stack[sp++] = p - w; }
        if (y < h - 1 && dil[p + w] && !label[p + w]) { label[p + w] = nl; stack[sp++] = p + w; }
      }
      if (!best || count > best.count) best = { count, sx, sy, sxx, syy, sxy, members };
    }
    if (!best || best.count < 120) return null;

    const n = best.count;
    const mx = best.sx / n, my = best.sy / n;
    const cxx = best.sxx / n - mx * mx, cyy = best.syy / n - my * my, cxy = best.sxy / n - mx * my;
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy); // eje mayor
    const ux = Math.cos(theta), uy = Math.sin(theta);
    const vx = -uy, vy = ux; // rotación pura (sin espejo)
    let umin = 1e9, umax = -1e9, vmin = 1e9, vmax = -1e9;
    // para ser inmune a ruido usamos percentiles 0.3 / 99.7 con histograma
    const us = new Float32Array(n), vs = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const p = best.members[k];
      const dx = (p % w) - mx, dy = ((p / w) | 0) - my;
      us[k] = dx * ux + dy * uy; vs[k] = dx * vx + dy * vy;
    }
    const pct = (arr, q) => { const c = Float32Array.from(arr).sort(); return c[Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))))]; };
    umin = pct(us, 0.003); umax = pct(us, 0.997); vmin = pct(vs, 0.003); vmax = pct(vs, 0.997);
    const Lw = (umax - umin + 1) * step, Lh = (vmax - vmin + 1) * step;
    if (Lw < Lh) return null;
    // origen (esquina "superior-izquierda" en el marco u,v) en píxeles de la imagen original
    const ox = (mx + umin * ux + vmin * vx + 0.5) * step, oy = (my + umin * uy + vmin * vy + 0.5) * step;
    return {
      origin: [ox, oy], u: [ux, uy], v: [vx, vy], width: Lw, height: Lh, area: n * step * step,
      quad: [
        [ox, oy],
        [ox + ux * Lw, oy + uy * Lw],
        [ox + ux * Lw + vx * Lh, oy + uy * Lw + vy * Lh],
        [ox + vx * Lh, oy + vy * Lh],
      ],
    };
  }

  // ---------------------------------------------------------------- enderezar
  /** Devuelve {w,h,px:Float32Array} con intensidad "encendido" = R+G (0..510), tras girar `rot180`. */
  function rectify(img, lcd, outW, rot180) {
    const outH = Math.max(8, Math.round(outW * lcd.height / lcd.width));
    const px = new Float32Array(outW * outH);
    const d = img.data, W = img.width, H = img.height;
    const [ox, oy] = lcd.origin, [ux, uy] = lcd.u, [vx, vy] = lcd.v;
    const sx = lcd.width / outW, sy = lcd.height / outH;
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let fx = (x + 0.5) * sx, fy = (y + 0.5) * sy;
        if (rot180) { fx = lcd.width - fx; fy = lcd.height - fy; }
        const X = ox + ux * fx + vx * fy - 0.5, Y = oy + uy * fx + vy * fy - 0.5;
        const x0 = Math.floor(X), y0 = Math.floor(Y);
        if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) continue;
        const ax = X - x0, ay = Y - y0;
        const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
        const f = (i) => d[i] + d[i + 1];
        px[y * outW + x] = (f(i00) * (1 - ax) + f(i10) * ax) * (1 - ay) + (f(i01) * (1 - ax) + f(i11) * ax) * ay;
      }
    }
    return { w: outW, h: outH, px };
  }


  // ---------------------------------------------------------------- cuadrícula 16x2 de caracteres 5x8
  // Geometría de esta LCD medida sobre imagen enderezada de ancho W:
  //   paso de carácter = 5.75 puntos (5 puntos + hueco de 0.75), alto de carácter = 8 puntos.
  const COLS = 16, LINES = 2, DOT_PER_CELL = 5.75;

  function percentile(arr, q) { const c = Array.prototype.slice.call(arr).sort((a, b) => a - b); return c[Math.min(c.length - 1, Math.floor(q * c.length))]; }

  /** Ajusta (g0, pitch) de las columnas con un "peine": los huecos entre celdas son franjas claras verticales. */
  function fitGrid(r) {
    const W = r.w, H = r.h;
    const ya = Math.round(H * 0.15), yb = Math.round(H * 0.85);
    const prof = new Float32Array(W), col = new Float32Array(yb - ya);
    for (let x = 0; x < W; x++) {
      for (let y = ya; y < yb; y++) col[y - ya] = r.px[y * W + x];
      prof[x] = percentile(col, 0.2);
    }
    let best = null;
    const sym = (W - 16 * 0.0547 * W) / 2;
    for (let pitch = W * 0.050; pitch <= W * 0.060; pitch += W * 0.0004) {
      const lo = Math.max(2, (W - (16 * pitch)) / 2 - W * 0.04), hi = (W - 16 * pitch) / 2 + W * 0.04;
      for (let g0 = lo; g0 <= hi; g0 += 0.5) {
        let gs = 0, cs = 0, ng = 0, nc = 0;
        for (let k = 0; k <= COLS; k++) {
          const gx = g0 + k * pitch;
          for (let d = -2; d <= 2; d++) { const xx = Math.round(gx + d); if (xx >= 0 && xx < W) { gs += prof[xx]; ng++; } }
          if (k < COLS) { const cx = gx + pitch / 2; for (let d = -8; d <= 8; d += 2) { const xx = Math.round(cx + d); if (xx >= 0 && xx < W) { cs += prof[xx]; nc++; } } }
        }
        if (ng < 40 || nc < 80) continue;
        const sc = gs / ng - cs / nc - 0.02 * Math.abs(g0 - sym);
        if (!best || sc > best.score) best = { score: sc, pitch, g0 };
      }
    }
    if (!best) return null;
    // filas: banda oscura entre las dos líneas (mínimo del perfil medio en el tercio central)
    const rowMean = new Float32Array(H);
    for (let y = 0; y < H; y++) { let s = 0; for (let x = Math.round(best.g0); x < Math.round(best.g0 + COLS * best.pitch); x++) s += r.px[y * W + x]; rowMean[y] = s; }
    const sm = new Float32Array(H);
    const kw = Math.max(1, Math.round(best.pitch * 0.12));
    for (let y = 0; y < H; y++) { let s = 0, n = 0; for (let d = -kw; d <= kw; d++) { const yy = y + d; if (yy >= 0 && yy < H) { s += rowMean[yy]; n++; } } sm[y] = s / n; }
    let gy = Math.round(H * 0.5), gv = 1e18;
    for (let y = Math.round(H * 0.35); y < Math.round(H * 0.65); y++) if (sm[y] < gv) { gv = sm[y]; gy = y; }
    // el mínimo puede ser una meseta: centrar en la meseta
    let a = gy, b = gy; const thr = gv + (percentile(sm, 0.5) - gv) * 0.15;
    while (a > 0 && sm[a - 1] <= thr) a--; while (b < H - 1 && sm[b + 1] <= thr) b++;
    best.gapY = (a + b) / 2;
    best.dot = best.pitch / DOT_PER_CELL;
    return best;
  }

  /** Muestrea 5x8 puntos de cada una de las 2x16 celdas → bits[line][col] = array de 8 filas (5 bits). */
  function sampleChars(r, g, thrOverride) {
    const W = r.w, H = r.h, dp = g.dot;
    const lineGap = 1.25 * dp, cellH = 8 * dp;
    const baseTops = [g.gapY - lineGap / 2 - cellH + dp, g.gapY + lineGap / 2 + dp];
    const rad = Math.max(1, dp * 0.2);
    const val = (x, y) => {
      let s = 0, n = 0;
      for (let yy = Math.round(y - rad); yy <= Math.round(y + rad); yy++)
        for (let xx = Math.round(x - rad); xx <= Math.round(x + rad); xx++)
          if (xx >= 0 && xx < W && yy >= 0 && yy < H) { s += r.px[yy * W + xx]; n++; }
      return n ? s / n : 0;
    };
    // valores crudos de una línea con desplazamiento (dx, dy) en unidades de punto
    const sampleLine = (l, dx, dy, ds) => {
      const out = new Float32Array(COLS * 40), k = 1 + (ds || 0);
      let q = 0;
      for (let c = 0; c < COLS; c++) {
        const cx0 = g.g0 + c * g.pitch * k + (g.pitch * k - 5 * dp * k) / 2 + dx * dp;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 5; i++) out[q++] = val(cx0 + (i + 0.5) * dp * k, baseTops[l] + dy * dp + (j + 0.5) * dp);
      }
      return out;
    };
    // umbral inicial con la posición nominal
    let all0 = [];
    for (let l = 0; l < LINES; l++) all0 = all0.concat(Array.from(sampleLine(l, 0, 0)));
    let thr = thrOverride != null ? thrOverride : otsu(all0);
    const decisive = (arr) => { let s = 0; for (let k = 0; k < arr.length; k++) s += Math.abs(arr[k] - thr); return s / arr.length; };
    const raw = [], offsets = [];
    for (let l = 0; l < LINES; l++) {
      let dx = 0, dy = 0, ds = 0, best = decisive(sampleLine(l, dx, dy, ds));
      for (let pass = 0; pass < 3; pass++) {
        for (let t = -0.9; t <= 0.91; t += 0.15) { const sc = decisive(sampleLine(l, dx, t, ds)); if (sc > best + 1e-6) { best = sc; dy = t; } }
        for (let t = -0.9; t <= 0.91; t += 0.15) { const sc = decisive(sampleLine(l, t, dy, ds)); if (sc > best + 1e-6) { best = sc; dx = t; } }
        for (let t = -0.03; t <= 0.0301; t += 0.005) { const sc = decisive(sampleLine(l, dx, dy, t)); if (sc > best + 1e-6) { best = sc; ds = t; } }
      }
      raw.push(sampleLine(l, dx, dy, ds)); offsets.push([dx, dy, ds]);
    }
    const all = Array.from(raw[0]).concat(Array.from(raw[1]));
    if (thrOverride == null) thr = otsu(all);
    const contrast = percentile(all, 0.97) - percentile(all, 0.05);
    const bits = raw.map(line => {
      const cells = [];
      for (let c = 0; c < COLS; c++) {
        const cell = [];
        for (let j = 0; j < 8; j++) { let m = 0; for (let i = 0; i < 5; i++) m |= (line[c * 40 + j * 5 + i] > thr ? 1 : 0) << (4 - i); cell.push(m); }
        cells.push(cell);
      }
      return cells;
    });
    return { bits, thr, contrast, offsets };
  }

  function otsu(values) {
    const mn = Math.min.apply(null, values), mx = Math.max.apply(null, values);
    if (mx - mn < 1) return mx;
    const NB = 64, hist = new Float64Array(NB);
    for (const v of values) hist[Math.min(NB - 1, Math.floor((v - mn) / (mx - mn) * NB))]++;
    const total = values.length; let sumAll = 0; for (let i = 0; i < NB; i++) sumAll += i * hist[i];
    let wB = 0, sumB = 0, bestV = -1, bestT = 0;
    for (let t = 0; t < NB; t++) {
      wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break;
      sumB += t * hist[t]; const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF); if (v > bestV) { bestV = v; bestT = t; }
    }
    return mn + (bestT + 1) / NB * (mx - mn);
  }

  function dumpBits(cell) {
    return cell.map(r => [4, 3, 2, 1, 0].map(i => ((r >> i) & 1) ? '#' : '.').join('')).join('\n');
  }


  // ---------------------------------------------------------------- fuente de la LCD
  // Plantillas medidas sobre fotos reales de este medidor (7 filas + fila 8 en blanco).
  // 6, 7 y 9 no aparecían en las fotos: se usan formas estándar HD44780 (con variantes).
  const FONT = {
    ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
    '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
    '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
    '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
    '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
    '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
    '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
    '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
    '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
    '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
    '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
    '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
    'A': ['.###.', '#...#', '#...#', '#...#', '#####', '#...#', '#...#'],
    'V': ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
    'W': ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
    'h': ['#....', '#....', '#.##.', '##..#', '#...#', '#...#', '#...#'],
    'p': ['.....', '.....', '####.', '#...#', '####.', '#....', '#....'],
    'm': ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#...#', '#...#'],
  };
  const FONT_ALT = {
    '6': [['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'], ['.###.', '#...#', '#....', '####.', '#...#', '#...#', '.###.']],
    '9': [['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'], ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.###.']],
    '7': [['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'], ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..']],
    '3': [['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.']],
    '1': [['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.']],
  };
  const strToRows = (rows) => rows.map(r => parseInt(r.replace(/#/g, '1').replace(/\./g, '0'), 2)).concat([0]);
  const templates = []; // {ch, rows[8]}
  for (const ch in FONT) templates.push({ ch, rows: strToRows(FONT[ch]) });
  for (const ch in FONT_ALT) for (const v of FONT_ALT[ch]) templates.push({ ch, rows: strToRows(v) });
  const popcnt5 = (x) => ((x >> 4) & 1) + ((x >> 3) & 1) + ((x >> 2) & 1) + ((x >> 1) & 1) + (x & 1);
  let custom = []; // plantillas enseñadas por el usuario

  function matchChar(rows) {
    let best = '?', bd = 99, second = 99;
    const all = custom.concat(templates);
    for (const t of all) {
      let d = 0;
      for (let j = 0; j < 8; j++) d += popcnt5(rows[j] ^ t.rows[j]);
      if (d < bd) { if (t.ch !== best) second = bd; bd = d; best = t.ch; } else if (t.ch !== best && d < second) second = d;
    }
    return { ch: bd <= 7 ? best : '?', dist: bd, margin: second - bd };
  }
  function setCustomTemplates(list) { custom = (list || []).filter(t => t && t.ch && t.rows && t.rows.length === 8); }
  function getCustomTemplates() { return custom; }
  function teach(ch, rows) { custom.push({ ch, rows: rows.slice(0, 8) }); }

  function decodeLines(bits) {
    const lines = [], worst = [];
    for (let l = 0; l < LINES; l++) {
      let t = '', w = 0;
      for (let c = 0; c < COLS; c++) { const m = matchChar(bits[l][c]); t += m.ch; w = Math.max(w, m.dist); }
      lines.push(t); worst.push(w);
    }
    return { lines, worst };
  }

  // ---------------------------------------------------------------- interpretar el texto
  const EXTRA = { Ah: 'Ah', Wh: 'Wh', Ap: 'Ap', Wp: 'Wp', Vm: 'Vm' };
  function tokens(line) {
    const out = [], re = /(\d+(?:\.\d+)?)([AVWhpm]{1,2})/g; let m;
    while ((m = re.exec(line))) out.push({ value: parseFloat(m[1]), unit: m[2], text: m[0] });
    return out;
  }
  /** lines: [string,string] → {amps, volts, watts, extra:{unit,value}|null} o null si no es válido */
  function parse(lines) {
    if (lines.length < 2) return null;
    const t1 = tokens(lines[0]), t2 = tokens(lines[1]);
    const amps = t1.find(t => t.unit === 'A'), volts = t1.find(t => t.unit === 'V');
    const watts = t2.find(t => t.unit === 'W');
    if (!amps || !volts || !watts) return null;
    const ex = t2.find(t => EXTRA[t.unit]);
    const res = { amps: amps.value, volts: volts.value, watts: watts.value, extra: ex ? { unit: ex.unit, value: ex.value } : null };
    // sanidad física: rangos del medidor y P ≈ V·I
    if (res.volts > 80 || res.amps > 160 || res.watts > 12000) return null;
    const calc = res.volts * res.amps;
    if (Math.abs(calc - res.watts) > Math.max(2.5, 0.25 * calc)) return null;
    return res;
  }

  /**
   * Lee un fotograma completo.
   * state (opcional): { rot } recuerda el giro que funcionó la última vez.
   */
  function readFrame(img, state) {
    state = state || {};
    const lcd = findLcd(img);
    if (!lcd) return { ok: false, reason: 'no-lcd' };
    if (lcd.width < 140) return { ok: false, reason: 'lcd-pequena', lcd };
    const first = state.rot === 1 ? 1 : 0;
    let lastFail = null;
    for (const rot of [first, 1 - first]) {
      const r = rectify(img, lcd, 800, rot);
      const g = fitGrid(r);
      if (!g) continue;
      const s = sampleChars(r, g);
      if (s.contrast < 60) { lastFail = { reason: 'sin-contraste' }; continue; }
      const dec = decodeLines(s.bits);
      const parsed = parse(dec.lines);
      lastFail = { reason: 'ilegible', lines: dec.lines };
      if (parsed) {
        state.rot = rot;
        return { ok: true, reading: parsed, lines: dec.lines, lcd, rot, rect: r, grid: g, bits: s.bits, contrast: s.contrast, thr: s.thr };
      }
    }
    return Object.assign({ ok: false, lcd }, lastFail || { reason: 'ilegible' });
  }

  return { findLcd, rectify, isLcdBlue, fitGrid, sampleChars, otsu, dumpBits, matchChar, decodeLines, parse, readFrame, teach, setCustomTemplates, getCustomTemplates, tokens, FONT };
});
