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

  const LCD_ASPECT = 4.65; // ancho/alto del área azul de la LCD (medido en fotos reales)

  /**
   * Localiza la LCD. Prueba varios umbrales de "azul puro" (B−G relativo al azul más puro de la imagen),
   * recorta por proyecciones para descartar el bisel azul claro y elige el rectángulo con proporción de LCD.
   */
  function findLcd(img, opts) {
    opts = opts || {};
    const target = opts.targetWidth || 480;
    const step = Math.max(1, Math.round(img.width / target));
    const w = Math.floor(img.width / step), h = Math.floor(img.height / step);
    const d = img.data;
    const sv = new Int16Array(w * h), hist = new Uint32Array(256);
    let cnt = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = ((y * step) * img.width + x * step) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (b > 70 && b > g + 25 && b > r + 40 && r < 0.45 * b) { const v = b - g; sv[y * w + x] = v; hist[v]++; cnt++; }
      }
    }
    if (cnt < 100) return null;
    let acc = 0, p99 = 255; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= cnt * 0.01) { p99 = v; break; } }

    let best = null;
    for (const frac of [0.5, 0.62, 0.74, 0.86]) {
      const thr = Math.max(45, frac * p99);
      const cand = lcdFromMask(sv, w, h, thr, step);
      if (!cand) continue;
      const ar = cand.width / cand.height;
      if (ar < 3.3 || ar > 6.8) continue;
      const sc = Math.abs(Math.log(ar / LCD_ASPECT)); // manda la proporción; si empatan (±0.04) gana el de mayor área
      if (!best || sc < best.sc - 0.04 || (Math.abs(sc - best.sc) <= 0.04 && cand.area > best.area)) { best = cand; best.sc = sc; }
    }
    return best;
  }

  function lcdFromMask(sv, w, h, thr, step) {
    const mask = new Uint8Array(w * h);
    for (let k = 0; k < w * h; k++) if (sv[k] >= thr) mask[k] = 1;
    // cierre morfológico (dilatar y erosionar, radio 3): rellena los huecos que deja el texto sin agrandar el recuadro
    const R_ = 3, tmp = new Uint8Array(w * h), dil = new Uint8Array(w * h), cl = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0; for (let d = -R_; d <= R_ && !v; d++) { const xx = x + d; if (xx >= 0 && xx < w && mask[y * w + xx]) v = 1; } tmp[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0; for (let d = -R_; d <= R_ && !v; d++) { const yy = y + d; if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1; } dil[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 1; for (let d = -R_; d <= R_ && v; d++) { const xx = x + d; if (xx < 0 || xx >= w || !dil[y * w + xx]) v = 0; } tmp[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 1; for (let d = -R_; d <= R_ && v; d++) { const yy = y + d; if (yy < 0 || yy >= h || !tmp[yy * w + x]) v = 0; } cl[y * w + x] = v;
    }
    const label = new Int32Array(w * h), stack = new Int32Array(w * h);
    let best = null, nl = 0;
    for (let s0 = 0; s0 < w * h; s0++) {
      if (!cl[s0] || label[s0]) continue;
      nl++; let sp = 0; stack[sp++] = s0; label[s0] = nl;
      const members = [];
      while (sp) {
        const p = stack[--sp], x = p % w, y = (p / w) | 0;
        members.push(p);
        if (x > 0 && cl[p - 1] && !label[p - 1]) { label[p - 1] = nl; stack[sp++] = p - 1; }
        if (x < w - 1 && cl[p + 1] && !label[p + 1]) { label[p + 1] = nl; stack[sp++] = p + 1; }
        if (y > 0 && cl[p - w] && !label[p - w]) { label[p - w] = nl; stack[sp++] = p - w; }
        if (y < h - 1 && cl[p + w] && !label[p + w]) { label[p + w] = nl; stack[sp++] = p + w; }
      }
      if (!best || members.length > best.length) best = members;
    }
    if (!best || best.length < 120) return null;

    // orientación + recorte por proyecciones (2 iteraciones): quita bisel claro y apéndices finos
    let mem = best, fit = null;
    for (let it = 0; it < 3; it++) {
      const n = mem.length; if (n < 100) return null;
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let k = 0; k < n; k++) { const x = mem[k] % w, y = (mem[k] / w) | 0; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
      const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
      const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy), ux = Math.cos(th), uy = Math.sin(th), vx = -uy, vy = ux;
      const us = new Float32Array(n), vs = new Float32Array(n);
      let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
      for (let k = 0; k < n; k++) {
        const dx = (mem[k] % w) - mx, dy = ((mem[k] / w) | 0) - my;
        const u = dx * ux + dy * uy, v = dx * vx + dy * vy; us[k] = u; vs[k] = v;
        if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      fit = { mx, my, ux, uy, vx, vy, n };
      if (it === 2) {
        const lo = (arr, q) => percentile(arr, q);
        const umin = lo(us, 0.002), umax = lo(us, 0.998), vmin = lo(vs, 0.002), vmax = lo(vs, 0.998);
        const Lw = (umax - umin + 1) * step, Lh = (vmax - vmin + 1) * step;
        if (Lw < Lh) return null;
        const ox = (mx + umin * ux + vmin * vx + 0.5) * step, oy = (my + umin * uy + vmin * vy + 0.5) * step;
        return {
          origin: [ox, oy], u: [ux, uy], v: [vx, vy], width: Lw, height: Lh, area: n * step * step,
          quad: [[ox, oy], [ox + ux * Lw, oy + uy * Lw], [ox + ux * Lw + vx * Lh, oy + uy * Lw + vy * Lh], [ox + vx * Lh, oy + vy * Lh]],
        };
      }
      // histogramas de columnas (u) y filas (v) → tramo contiguo con densidad ≥ 50 % del percentil 90
      const span = (arr, lo0, hi0, other, olo, ohi) => {
        const nb = Math.max(1, Math.ceil(hi0 - lo0 + 1)), c = new Float32Array(nb);
        for (let k = 0; k < n; k++) if (other[k] >= olo && other[k] <= ohi) c[Math.min(nb - 1, Math.floor(arr[k] - lo0))]++;
        const sm = new Float32Array(nb); for (let i = 0; i < nb; i++) { let s2 = 0, m2 = 0; for (let dd = -1; dd <= 1; dd++) if (i + dd >= 0 && i + dd < nb) { s2 += c[i + dd]; m2++; } sm[i] = s2 / m2; }
        const nz = Array.from(sm).filter(v => v > 0).sort((p, q) => p - q);
        if (!nz.length) return [lo0, hi0];
        const thrC = 0.4 * nz[Math.floor(nz.length * 0.9)];
        let pk = 0; for (let i = 1; i < nb; i++) if (sm[i] > sm[pk]) pk = i;
        let a2 = pk, b2 = pk; while (a2 > 0 && sm[a2 - 1] >= thrC) a2--; while (b2 < nb - 1 && sm[b2 + 1] >= thrC) b2++;
        return [lo0 + a2, lo0 + b2 + 1];
      };
      const [ua, ub] = span(us, u0, u1, vs, v0, v1);
      const [va, vb] = span(vs, v0, v1, us, ua, ub);
      const [ua2, ub2] = span(us, u0, u1, vs, va, vb);
      const keep = [];
      for (let k = 0; k < n; k++) if (us[k] >= ua2 && us[k] <= ub2 && vs[k] >= va && vs[k] <= vb) keep.push(mem[k]);
      mem = keep;
    }
    return null;
  }

  // ---------------------------------------------------------------- enderezar
  /** Amplía el rectángulo detectado (relleno lateral padX y alto como mínimo el nominal ×hFactor), centrado. */
  function padLcd(lcd, padX, hFactor) {
    const Lw = lcd.width * (1 + 2 * padX), Lh = Math.max(lcd.height, lcd.width / LCD_ASPECT) * hFactor;
    const cu = lcd.width / 2, cv = lcd.height / 2, ou = cu - Lw / 2, ov = cv - Lh / 2;
    const [ox, oy] = lcd.origin, [ux, uy] = lcd.u, [vx, vy] = lcd.v;
    return Object.assign({}, lcd, { origin: [ox + ux * ou + vx * ov, oy + uy * ou + vy * ov], width: Lw, height: Lh });
  }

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
  function fitGrid(r, padX) {
    padX = padX || 0;
    const W = r.w, H = r.h;
    const ya = Math.round(H * 0.15), yb = Math.round(H * 0.85);
    const prof = new Float32Array(W), col = new Float32Array(yb - ya);
    for (let x = 0; x < W; x++) {
      for (let y = ya; y < yb; y++) col[y - ya] = r.px[y * W + x];
      prof[x] = percentile(col, 0.2);
    }
    let best = null;
    const pc = 0.0552 * W / (1 + 2 * padX), g0c = (0.0684 + padX) * W / (1 + 2 * padX);
    for (let pitch = pc * 0.86; pitch <= pc * 1.2; pitch += pc * 0.006) {
      const lo = Math.max(2, g0c - W * 0.1), hi = Math.min(W - 16 * pitch - 2, g0c + W * 0.05);
      for (let g0 = lo; g0 <= hi; g0 += 0.5) {
        let gs = 0, cs = 0, ng = 0, nc = 0;
        for (let k = 1; k < COLS; k++) { // solo huecos interiores: los bordes externos se confunden con el bisel
          const gx = g0 + k * pitch;
          for (let d = -2; d <= 2; d++) { const xx = Math.round(gx + d); if (xx >= 0 && xx < W) { gs += prof[xx]; ng++; } }
        }
        for (let k = 0; k < COLS; k++) { const cx = g0 + k * pitch + pitch / 2; for (let d = -8; d <= 8; d += 2) { const xx = Math.round(cx + d); if (xx >= 0 && xx < W) { cs += prof[xx]; nc++; } } }
        if (ng < 40 || nc < 80) continue;
        // la rejilla debe quedar centrada en la pantalla detectada (evita saltar una celda entera)
        const sc = gs / ng - cs / nc - 1.5 * Math.abs(g0 + 8 * pitch - W / 2) / pitch - 0.005 * Math.abs(g0 - g0c);
        if (!best || sc > best.score) best = { score: sc, pitch, g0 };
      }
    }
    if (!best) return null;
    // filas: el hueco entre las dos líneas es una banda más oscura que las filas de celdas (arriba y abajo)
    const x0 = Math.round(best.g0), x1 = Math.round(best.g0 + COLS * best.pitch);
    const rowMean = new Float32Array(H);
    for (let y = 0; y < H; y++) { let s = 0; for (let x = x0; x < x1; x++) s += r.px[y * W + x]; rowMean[y] = s / Math.max(1, x1 - x0); }
    const cum = new Float64Array(H + 1); for (let y = 0; y < H; y++) cum[y + 1] = cum[y] + rowMean[y];
    const mean = (ya0, yb0) => { const a0 = Math.max(0, Math.round(ya0)), b0 = Math.min(H, Math.round(yb0)); return b0 > a0 ? (cum[b0] - cum[a0]) / (b0 - a0) : 0; };
    const dp0 = best.pitch / DOT_PER_CELL, gap0 = 1.25 * dp0, cellH0 = 8 * dp0;
    let gy = H / 2, gv = -1e18;
    for (let y = H * 0.3; y < H * 0.7; y += 0.5) {
      const cells = (mean(y - gap0 / 2 - cellH0, y - gap0 / 2) + mean(y + gap0 / 2, y + gap0 / 2 + cellH0)) / 2;
      const gapBand = mean(y - gap0 / 2, y + gap0 / 2);
      const outside = (mean(y - gap0 / 2 - cellH0 - 1.5 * dp0, y - gap0 / 2 - cellH0) + mean(y + gap0 / 2 + cellH0, y + gap0 / 2 + cellH0 + 1.5 * dp0)) / 2;
      const sc = cells - gapBand + 0.5 * (cells - outside);
      if (sc > gv) { gv = sc; gy = y; }
    }
    best.gapY = gy;
    best.dot = best.pitch / DOT_PER_CELL;
    return best;
  }

  /**
   * Muestrea 5x8 puntos de cada una de las 2x16 celdas → bits[line][col] = array de 8 filas (5 bits).
   * hint (opcional): offsets de la última lectura buena [[dx,dy,ds],[dx,dy,ds]] → evita la búsqueda gruesa.
   */
  function sampleChars(r, g, hint) {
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
    const sampleLine = (l, dx, dy, ds) => {
      const out = new Float32Array(COLS * 40), k = 1 + (ds || 0);
      let q = 0;
      for (let c = 0; c < COLS; c++) {
        const cx0 = g.g0 + c * g.pitch * k + (g.pitch * k - 5 * dp * k) / 2 + dx * dp;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 5; i++) out[q++] = val(cx0 + (i + 0.5) * dp * k, baseTops[l] + dy * dp + (j + 0.5) * dp);
      }
      return out;
    };
    // umbral global (Otsu) sobre la alineación nominal; thrCell lo repite por celda
    const med = (a) => { const c = Array.prototype.slice.call(a).sort((x, y) => x - y); return c[c.length >> 1]; };
    const nominal = [sampleLine(0, 0, 0, 0), sampleLine(1, 0, 0, 0)];
    const thr = otsu(Array.from(nominal[0]).concat(Array.from(nominal[1])));
    const thrCell = [new Array(COLS).fill(thr), new Array(COLS).fill(thr)];
    const decisive = (arr, l) => { let s = 0; for (let k = 0; k < arr.length; k++) s += Math.abs(arr[k] - thrCell[l][(k / 40) | 0]); return s / arr.length; };
    const bitsOf = (arr, l, c) => {
      const t = thrCell[l][c], rows = [];
      for (let j = 0; j < 8; j++) { let m = 0; for (let i = 0; i < 5; i++) m |= (arr[c * 40 + j * 5 + i] > t ? 1 : 0) << (4 - i); rows.push(m); }
      return rows;
    };
    const fontCost = (arr, l) => { let tot = 0; for (let c = 0; c < COLS; c++) tot += matchChar(bitsOf(arr, l, c)).dist; return tot; };
    const cost = (arr, l) => fontCost(arr, l) * 1000 - decisive(arr, l);

    const raw = [], offsets = [];
    for (let l = 0; l < LINES; l++) {
      let dx = 0, dy = 0, ds = 0, best = Infinity;
      const h0 = hint && hint[l];
      if (h0) { dx = h0[0]; dy = h0[1]; ds = h0[2]; best = cost(sampleLine(l, dx, dy, ds), l); }
      // búsqueda gruesa (±2.5 puntos en vertical); solo si no hay pista buena
      if (!h0 || best >= 4000) {
        best = Infinity;
        for (let ty = -2.5; ty <= 2.51; ty += 0.25) for (let tx = -1.2; tx <= 1.21; tx += 0.3) {
          const c = cost(sampleLine(l, tx, ty, 0), l); if (c < best) { best = c; dx = tx; dy = ty; ds = 0; }
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        for (let t = dy - 0.3; t <= dy + 0.31; t += 0.1) { const c = cost(sampleLine(l, dx, t, ds), l); if (c < best) { best = c; dy = t; } }
        for (let t = dx - 0.3; t <= dx + 0.31; t += 0.1) { const c = cost(sampleLine(l, t, dy, ds), l); if (c < best) { best = c; dx = t; } }
        for (let t = ds - 0.02; t <= ds + 0.0201; t += 0.005) { const c = cost(sampleLine(l, dx, dy, t), l); if (c < best) { best = c; ds = t; } }
      }
      raw.push(sampleLine(l, dx, dy, ds)); offsets.push([dx, dy, ds]);
    }
    const all = Array.from(raw[0]).concat(Array.from(raw[1]));
    const contrast = percentile(all, 0.97) - percentile(all, 0.05);
    const bits = raw.map((arr, l) => { const cells = []; for (let c = 0; c < COLS; c++) cells.push(bitsOf(arr, l, c)); return cells; });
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
  let allT = templates;

  function matchChar(rows) {
    let best = '?', bd = 99, second = 99;
    const all = allT;
    for (const t of all) {
      let d = 0;
      for (let j = 0; j < 8; j++) d += popcnt5(rows[j] ^ t.rows[j]);
      if (d < bd) { if (t.ch !== best) second = bd; bd = d; best = t.ch; } else if (t.ch !== best && d < second) second = d;
    }
    return { ch: bd <= 7 ? best : '?', dist: bd, margin: second - bd };
  }
  function setCustomTemplates(list) { custom = (list || []).filter(t => t && t.ch && t.rows && t.rows.length === 8); allT = custom.concat(templates); }
  function getCustomTemplates() { return custom; }
  function teach(ch, rows) { custom.push({ ch, rows: rows.slice(0, 8) }); allT = custom.concat(templates); }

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
    const padX = 0.06, wide = padLcd(lcd, padX, 1.5);
    for (const rot of [first, 1 - first]) {
      const r = rectify(img, wide, 800, rot);
      const g = fitGrid(r, padX);
      if (!g) continue;
      const s = sampleChars(r, g, state.rot === rot ? state.hint : null);
      if (s.contrast < 60) { lastFail = { reason: 'sin-contraste' }; continue; }
      const dec = decodeLines(s.bits);
      const parsed = parse(dec.lines);
      lastFail = { reason: 'ilegible', lines: dec.lines };
      if (parsed) {
        state.rot = rot; state.hint = s.offsets;
        return { ok: true, reading: parsed, lines: dec.lines, lcd, rot, rect: r, grid: g, bits: s.bits, contrast: s.contrast, thr: s.thr };
      }
    }
    return Object.assign({ ok: false, lcd }, lastFail || { reason: 'ilegible' });
  }

  return { padLcd, findLcd, rectify, isLcdBlue, fitGrid, sampleChars, otsu, dumpBits, matchChar, decodeLines, parse, readFrame, teach, setCustomTemplates, getCustomTemplates, tokens, FONT };
});
