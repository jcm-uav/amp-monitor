// Pruebas del lector y del monitor. Uso: npm test
const fs = require('fs'), path = require('path');
const jpeg = require('jpeg-js');
const R = require('../reader.js');
const M = require('../monitor.js');

let fails = 0, total = 0;
function check(name, cond, extra) {
  total++;
  if (!cond) { fails++; console.log('  ✗', name, extra || ''); } else if (process.env.VERBOSE) console.log('  ✓', name);
}
const load = (k) => jpeg.decode(fs.readFileSync(path.join(__dirname, 'fixtures', `medidor_${k}.jpg`)), { useTArray: true });

// verdad de terreno de las 5 fotos reales (una por pantalla del campo rotativo)
const TRUTH = {
  1: { amps: 0, volts: 14.85, watts: 0, extra: { unit: 'Wh', value: 0 } },
  2: { amps: 0, volts: 14.85, watts: 0, extra: { unit: 'Ap', value: 0.02 } },
  3: { amps: 0, volts: 14.85, watts: 0, extra: { unit: 'Vm', value: 14.83 } },
  4: { amps: 0, volts: 14.85, watts: 0, extra: { unit: 'Wp', value: 0 } },
  5: { amps: 0, volts: 14.85, watts: 0, extra: { unit: 'Ah', value: 0 } },
};
const same = (a, b) => a && a.amps === b.amps && a.volts === b.volts && a.watts === b.watts &&
  ((!a.extra && !b.extra) || (a.extra && b.extra && a.extra.unit === b.extra.unit && a.extra.value === b.extra.value));

// ---- transformaciones para simular cámara real
function transform(img, o) {
  o = o || {};
  const s = o.scale || 1, ang = (o.deg || 0) * Math.PI / 180;
  const W = Math.round(img.width * s), H = Math.round(img.height * s);
  const out = new Uint8ClampedArray(W * H * 4);
  const cx = img.width / 2, cy = img.height / 2, ca = Math.cos(ang), sa = Math.sin(ang);
  let seed = o.seed || 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x / s - cx, dy = y / s - cy;
    const X = ca * dx + sa * dy + cx, Y = -sa * dx + ca * dy + cy;
    const x0 = Math.floor(X), y0 = Math.floor(Y), o4 = (y * W + x) * 4;
    if (x0 < 0 || y0 < 0 || x0 >= img.width - 1 || y0 >= img.height - 1) { out[o4 + 3] = 255; continue; }
    const ax = X - x0, ay = Y - y0;
    for (let c = 0; c < 3; c++) {
      const g = (xx, yy) => img.data[(yy * img.width + xx) * 4 + c];
      let v = (g(x0, y0) * (1 - ax) + g(x0 + 1, y0) * ax) * (1 - ay) + (g(x0, y0 + 1) * (1 - ax) + g(x0 + 1, y0 + 1) * ax) * ay;
      if (o.gGrad && c === 1) v += o.gGrad * (x / W);          // degradado verdoso (ángulo de visión / reflejo)
      if (o.gGrad && c === 2) v -= 0.12 * o.gGrad * (x / W);
      v = (v - 128) * (o.contrast || 1) + 128 + (o.bright || 0);
      if (o.noise) v += (rnd() - 0.5) * 2 * o.noise;
      out[o4 + c] = v;
    }
    out[o4 + 3] = 255;
  }
  let res = { data: out, width: W, height: H };
  if (o.blur) res = boxBlur(res, o.blur);
  return res;
}
function boxBlur(img, r) {
  const { width: W, height: H } = img, out = new Uint8ClampedArray(img.data.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0;
    for (let yy = Math.max(0, y - r); yy <= Math.min(H - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(W - 1, x + r); xx++) { s += img.data[(yy * W + xx) * 4 + c]; n++; }
    out[(y * W + x) * 4 + c] = s / n;
  }
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  return { data: out, width: W, height: H };
}

console.log('Lector — fotos originales');
for (let k = 1; k <= 5; k++) {
  const r = R.readFrame(load(k), {});
  check(`foto ${k}`, r.ok && same(r.reading, TRUTH[k]), JSON.stringify(r.lines || r.reason));
}

console.log('Lector — variantes (giro, escala, brillo, ruido, desenfoque)');
const VARIANTS = [
  { name: 'giro +12°', o: { deg: 12 } }, { name: 'giro -15°', o: { deg: -15 } },
  { name: 'giro 90°', o: { deg: 90 } }, { name: 'giro 180°', o: { deg: 180 } }, { name: 'giro 270°', o: { deg: 270 } },
  { name: 'escala 0.6', o: { scale: 0.6 } }, { name: 'escala 0.45 + giro 7°', o: { scale: 0.45, deg: 7 } },
  { name: 'oscuro', o: { bright: -50, contrast: 0.8 } }, { name: 'brillante', o: { bright: 40, contrast: 1.15 } },
  { name: 'ruido ±25', o: { noise: 25 } }, { name: 'desenfoque 1px', o: { blur: 1 } },
  { name: 'escala 0.6 + ruido + giro', o: { scale: 0.6, noise: 20, deg: -9 } },
  { name: 'degradado de color en el azul', o: { gGrad: 70 } },
  { name: 'degradado + escala 0.6', o: { gGrad: 60, scale: 0.6 } },
  { name: 'escala 0.55 (pantalla ≈330 px) + desenfoque', o: { scale: 0.55, blur: 1 } },
  { name: 'escala 0.4 (pantalla ≈240 px)', o: { scale: 0.4 } },
  { name: 'escala 0.5 + desenfoque + oscuro + giro', o: { scale: 0.5, blur: 1, bright: -30, contrast: 0.85, deg: 20 } },
];
for (const v of VARIANTS) {
  let okc = 0;
  for (let k = 1; k <= 5; k++) {
    const r = R.readFrame(transform(load(k), v.o), {});
    if (r.ok && same(r.reading, TRUTH[k])) okc++; else if (process.env.VERBOSE) console.log('    foto', k, JSON.stringify(r.lines || r.reason));
  }
  check(`${v.name}: ${okc}/5`, okc === 5);
}

console.log('Lector — imágenes sin pantalla no deben dar lecturas falsas');
{
  const W = 640, H = 480, data = new Uint8ClampedArray(W * H * 4);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < W * H; i++) { data[i * 4] = rnd() * 255; data[i * 4 + 1] = rnd() * 255; data[i * 4 + 2] = rnd() * 255; data[i * 4 + 3] = 255; }
  const r = R.readFrame({ data, width: W, height: H }, {});
  check('ruido aleatorio → sin lectura', !r.ok, JSON.stringify(r.reading));
  const blank = { data: new Uint8ClampedArray(W * H * 4).fill(128), width: W, height: H };
  check('gris uniforme → sin lectura', !R.readFrame(blank, {}).ok);
  // pantalla apagada: se recorta la foto 1 y se oscurece todo
  const off = transform(load(1), { bright: -200, contrast: 0.2 });
  check('pantalla apagada → sin lectura', !R.readFrame(off, {}).ok);
}

console.log('Fuente — cada plantilla se reconoce a sí misma y las distintas se separan');
{
  const chars = Object.keys(R.FONT);
  for (const ch of chars) {
    const rows = R.FONT[ch].map(r => parseInt(r.replace(/#/g, '1').replace(/\./g, '0'), 2)).concat([0]);
    const m = R.matchChar(rows);
    check(`glifo '${ch}'`, m.ch === ch && m.dist === 0, JSON.stringify(m));
  }
  // ruido de 2 puntos no debe cambiar el carácter
  for (const ch of chars) {
    const rows = R.FONT[ch].map(r => parseInt(r.replace(/#/g, '1').replace(/\./g, '0'), 2)).concat([0]);
    rows[2] ^= 0b00100; rows[4] ^= 0b00001;
    const m = R.matchChar(rows);
    check(`glifo '${ch}' con 2 puntos de ruido`, m.ch === ch, JSON.stringify(m));
  }
}

console.log('Parser');
{
  const p = R.parse(['   0.00A  14.85V', '    0.0Wh   0.0W']);
  check('lectura en reposo', p && p.volts === 14.85 && p.amps === 0);
  const q = R.parse(['   2.31A  15.62V', '    36.1Wp  36.1W']);
  check('lectura bajo carga + pico', q && q.amps === 2.31 && q.extra.unit === 'Wp' && q.watts === 36.1, JSON.stringify(q));
  check('rechaza P≠V·I', R.parse(['   2.31A  15.62V', '    0.0Wh   99.0W']) === null);
  check('rechaza basura', R.parse(['??????????????', '              ']) === null);
}

require('./monitor_test.js')(check);

console.log(fails ? `\n${fails} de ${total} comprobaciones FALLARON` : `\nOK: ${total} comprobaciones`);
process.exit(fails ? 1 : 0);
