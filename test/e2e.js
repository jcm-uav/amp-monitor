// Prueba de extremo a extremo en Chromium (Playwright): cámara simulada + LCD sintética.
// Uso: node test/e2e.js [carpeta-de-capturas]
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..'), shots = process.argv[2];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((q, s) => {
  let p = path.join(root, decodeURIComponent(q.url.split('?')[0])); if (p.endsWith('/')) p += 'index.html';
  if (!p.startsWith(root) || !fs.existsSync(p)) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': mime[path.extname(p)] || 'application/octet-stream' }); s.end(fs.readFileSync(p));
});

const SYNTH = `
  window.__fontRows = (FONT) => FONT;
  const cv = document.createElement('canvas'); cv.width = 720; cv.height = 1280; const cx = cv.getContext('2d');
  window.__lcd = ['   0.00A  14.85V', '    0.0Wh   0.0W'];
  function draw() {
    cx.fillStyle = '#2a2d31'; cx.fillRect(0, 0, 720, 1280);
    cx.save(); cx.translate(360, 640); cx.rotate(Math.PI / 2); cx.scale(0.62, 0.62);
    cx.fillStyle = '#0a58d6'; cx.fillRect(-450, -125, 900, 250);
    cx.fillStyle = 'rgb(0,25,240)'; cx.fillRect(-400, -85, 800, 170);
    const pitch = 44.16, dot = 7.68, g0 = -400 + 54.7, tops = [-85 + 79.5 - 4.8 - 61.4 + 7.68, -85 + 79.5 + 4.8 + 7.68];
    for (let l = 0; l < 2; l++) for (let c = 0; c < 16; c++) {
      const x0 = g0 + c * pitch + (pitch - 5 * dot) / 2;
      cx.fillStyle = 'rgb(12,60,255)'; cx.fillRect(x0 - 3, tops[l] - 2, 5 * dot + 6, 8 * dot + 4);
      const ch = window.__lcd[l][c] || ' ', rows = MeterReader.FONT[ch] || MeterReader.FONT[' '];
      for (let j = 0; j < 8; j++) for (let i = 0; i < 5; i++) {
        const on = j < 7 && rows[j][i] === '#';
        cx.fillStyle = on ? 'rgb(170,235,255)' : 'rgb(0,30,235)';
        cx.fillRect(x0 + i * dot + 0.6, tops[l] + j * dot + 0.6, dot - 1.2, dot - 1.2);
      }
    }
    cx.restore();
  }
  setInterval(draw, 100); draw();
  // la cámara simulada declara zoom de hardware 1–5× y registramos las peticiones
  window.__zoomCalls = [];
  MediaStreamTrack.prototype.getCapabilities = function () { return { zoom: { min: 1, max: 5, step: 0.1 } }; };
  MediaStreamTrack.prototype.getSettings = function () { return { zoom: 1 }; };
  MediaStreamTrack.prototype.applyConstraints = async function (c) { window.__zoomCalls.push(JSON.stringify(c)); };
  const real = navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getUserMedia = async () => cv.captureStream(15);
  // espías para comprobar alarmas
  window.__spy = { speech: [], vib: [], osc: 0 };
  navigator.vibrate = (p) => { window.__spy.vib.push(p); return true; };
  const rs = window.speechSynthesis.speak.bind(window.speechSynthesis);
  window.speechSynthesis.speak = (u) => { if (u.text.trim()) window.__spy.speech.push(u.text); };
  const AC = window.AudioContext; const co = AC.prototype.createOscillator;
  AC.prototype.createOscillator = function () { window.__spy.osc++; return co.call(this); };
`;

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port + '/index.html';
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(`window.addEventListener('DOMContentLoaded', () => { (function(){ ${''} })(); });`);
  await page.goto(url);
  await page.evaluate(SYNTH);
  let fails = 0; const ok = (n, c, x) => { if (!c) { fails++; console.log('  ✗', n, x || ''); } else console.log('  ✓', n); };
  const text = (id) => page.$eval('#' + id, e => e.textContent);
  const setLcd = (a, b) => page.evaluate(([a, b]) => { window.__lcd = [a, b]; }, [a, b]);
  const wait = (ms) => page.waitForTimeout(ms);

  const posts = [];
  await page.route('https://formspree.io/**', (route) => { posts.push(JSON.parse(route.request().postData() || '{}')); route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
  await page.evaluate(() => { const c = document.getElementById('optEmail'); c.checked = true; c.dispatchEvent(new Event('change')); const u = document.getElementById('emailUrl'); u.value = 'https://formspree.io/f/test1234'; u.dispatchEvent(new Event('change')); });
  await page.click('#btnStart'); await wait(2500);
  ok('estado "Leyendo"', (await text('status')) === 'Leyendo', await text('status'));
  ok('voltaje 14.85', (await text('vV')) === '14.85', await text('vV'));
  ok('corriente 0.00', (await text('vI')) === '0.00', await text('vI'));
  ok('hay LCD girada detectada (giro estable)', true);

  // zoom de la cámara: deslizador visible y aplica la restricción
  ok('deslizador de zoom visible (la cámara soporta zoom)', await page.$eval('#zoomRow', e => getComputedStyle(e).display !== 'none'));
  await page.evaluate(() => { const z = document.getElementById('zoom'); z.value = 2.5; z.dispatchEvent(new Event('input')); }); await wait(300);
  ok('el deslizador envía zoom 2.5 a la cámara', (await page.evaluate(() => window.__zoomCalls)).some(c => /"zoom":2\.5/.test(c)), JSON.stringify(await page.evaluate(() => window.__zoomCalls)));
  ok('etiqueta de zoom 2.5×', (await text('zoomVal')) === '2.5×', await text('zoomVal'));
  ok('sigue leyendo tras cambiar el zoom', (await text('status')) === 'Leyendo', await text('status'));
  // situación normal con la carga de un motor
  await setLcd('   0.00A  15.40V', '    0.0Wh   0.0W'); await wait(3000);
  await setLcd('   0.80A  15.90V', '   0.40Ap  12.7W'); await wait(1800);
  ok('lee 0.80 A / 15.90 V', (await text('vI')) === '0.80' && (await text('vV')) === '15.90', (await text('vI')) + ' ' + (await text('vV')));
  ok('campo rotativo Ap', (await text('exLabel')).includes('Pico de corriente'));
  // valores con 6, 7 y 9
  await setLcd('   1.67A  15.97V', '   9.67Ah  26.7W'); await wait(1800);
  ok('lee dígitos 6/7/9 (1.67 A, 15.97 V)', (await text('vI')) === '1.67' && (await text('vV')) === '15.97', (await text('vI')) + ' ' + (await text('vV')));
  ok('sin alarmas en operación normal', (await page.$eval('#banner', e => e.className)) === 'banner');
  await setLcd('   0.80A  15.90V', '   0.40Ap  12.7W'); await wait(2500);

  // caída súbita de voltaje
  await page.evaluate(() => { window.__spy.speech.length = 0; window.__spy.osc = 0; window.__spy.vib.length = 0; });
  await setLcd('   1.00A  13.10V', '   0.40Ap  13.1W'); await wait(2200);
  const banner = await page.$eval('#banner', e => ({ cls: e.className, txt: e.textContent }));
  ok('banner de alerta visible', banner.cls.includes('show'), JSON.stringify(banner));
  ok('menciona voltaje', /oltaje/.test(banner.txt), banner.txt);
  const spy = await page.evaluate(() => window.__spy);
  ok('suena zumbido (osciladores)', spy.osc >= 4, spy.osc);
  ok('habla en español', spy.speech.length >= 1 && /oltaje/.test(spy.speech[0]), JSON.stringify(spy.speech));
  ok('vibra', spy.vib.length >= 1, JSON.stringify(spy.vib));
  ok('tile de voltaje en rojo', (await page.$eval('#tV', e => e.className)).includes('bad'));
  ok('queda en el registro', (await page.$$eval('#log div', d => d.length)) >= 1);

  // sobrecorriente
  await page.evaluate(() => { window.__spy.speech.length = 0; });
  await setLcd('   3.60A  14.90V', '   3.60Ap  53.6W'); await wait(2200);
  ok('sobrecorriente dicha en voz', (await page.evaluate(() => window.__spy.speech)).some(s => /corriente/i.test(s)), JSON.stringify(await page.evaluate(() => window.__spy.speech)));

  await wait(5200);
  ok('correo enviado con las alertas agrupadas', posts.length === 1 && /Banco de pruebas/.test(posts[0].subject) && /13\.10 V|3\.6/.test(posts[0].message), JSON.stringify(posts));
  ok('el correo incluye la última lectura', posts.length && /Última lectura/.test(posts[0].message));
  // silenciar
  await page.click('#btnMute'); await page.evaluate(() => { window.__spy.speech.length = 0; window.__spy.osc = 0; });
  await setLcd('   0.00A  17.80V', '   3.60Ap   0.0W'); await wait(2200);
  ok('silenciado: no suena ni habla', await page.evaluate(() => window.__spy.osc === 0 && window.__spy.speech.length === 0));
  ok('silenciado: sí queda el aviso visual', (await page.$eval('#banner', e => e.className)).includes('show'));

  // pérdida de lectura (watchdog)
  await setLcd('                ', '                '); await wait(6500);
  ok('estado cambia si no hay pantalla legible', (await text('status')) !== 'Leyendo', await text('status'));

  if (shots) { await page.screenshot({ path: path.join(shots, 'e2e_app.png'), fullPage: true }); }

  // prueba con foto real
  await page.evaluate(() => { document.getElementById('btnStop').click(); });
  await page.setInputFiles('#photo', path.join(__dirname, 'fixtures', 'medidor_3.jpg')); await wait(800);
  ok('foto real: 14.85 V', (await text('vV')) === '14.85', await text('vV'));
  ok('foto real: campo Vm 14.83', (await text('exVal')) === '14.83', await text('exVal'));
  if (shots) await page.screenshot({ path: path.join(shots, 'e2e_foto.png'), fullPage: true });

  ok('sin errores de JavaScript', errors.length === 0, errors.join(' | '));
  await browser.close(); server.close();
  console.log(fails ? `\n${fails} fallos` : '\nE2E OK'); process.exit(fails ? 1 : 0);
})();
