// Vista remota de extremo a extremo: celular simulado + visor, con un servidor de señal PeerJS local.
const path = require('path');
const { PeerServer } = require('peer');
const { chromium } = require('playwright');
const { makeServer, SYNTH } = require('./synth');

(async () => {
  const PORT = 9871;
  const sig2 = PeerServer({ port: PORT, host: '127.0.0.1', path: '/' });
  const server = makeServer(); await new Promise(r => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  const cfg = `window.AMP_PEER = { host: '127.0.0.1', port: ${PORT}, path: '/', secure: false };`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const errors = []; let fails = 0;
  const ok = (n, c, x) => { if (!c) { fails++; console.log('  ✗', n, x || ''); } else console.log('  ✓', n); };
  const watch = (p, tag) => { p.on('pageerror', e => errors.push(tag + ': ' + e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(tag + ': ' + m.text()); }); };

  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await phoneCtx.newPage(); watch(phone, 'cel');
  await phone.addInitScript(cfg);
  await phone.goto(base + 'index.html'); await phone.evaluate(SYNTH);
  const setLcd = (a, b) => phone.evaluate(([a, b]) => { window.__lcd = [a, b]; }, [a, b]);
  
  await phone.evaluate(() => { const c = document.getElementById('optShare'); c.checked = true; c.dispatchEvent(new Event('change')); });
  await phone.click('#btnStart'); await phone.waitForTimeout(2500);
  const link = await phone.$eval('#shareLink', e => e.value);
  ok('hay enlace con código', /viewer\.html#[a-z0-9]{10}$/.test(link), link);

  const viewCtx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const view = await viewCtx.newPage(); watch(view, 'visor');
  await view.addInitScript(cfg);
  await view.goto(link);
  const t = (id) => view.$eval('#' + id, e => e.textContent);
  await view.waitForFunction(() => document.getElementById('conn').textContent === 'conectado', null, { timeout: 15000 }).catch(() => {});
  ok('visor conectado', (await t('conn')) === 'conectado', await t('conn'));
  await phone.waitForTimeout(1500);
  ok('visor muestra voltaje 14.85', (await t('vV')) === '14.85', await t('vV'));
  ok('celular indica 1 conectado', /1 conectado/.test(await phone.$eval('#remState', e => e.textContent)), await phone.$eval('#remState', e => e.textContent));

  await setLcd('   0.80A  15.90V', '   0.40Ap  12.7W'); await phone.waitForTimeout(2500);
  ok('visor actualiza a 15.90 V / 0.80 A', (await t('vV')) === '15.90' && (await t('vI')) === '0.80', (await t('vV')) + ' ' + (await t('vI')));
  ok('visor muestra campo Ap', (await t('exLabel')).includes('Pico'), await t('exLabel'));
  ok('la gráfica acumula puntos', await view.evaluate(() => { const c = document.getElementById('chart'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }));

  // alerta
  await setLcd('   1.00A  13.10V', '   0.40Ap  13.1W'); await phone.waitForTimeout(2500);
  const b = await view.$eval('#banner', e => ({ c: e.className, t: e.textContent }));
  ok('alerta llega al visor', b.c.includes('show') && /oltaje/.test(b.t), JSON.stringify(b));
  ok('tile de voltaje en rojo en el visor', (await view.$eval('#tV', e => e.className)).includes('bad'));
  ok('evento en el registro del visor', (await view.$$eval('#log div', d => d.length)) >= 1);

  // video
  await view.click('#btnVideo'); 
  await view.waitForFunction(() => { const v = document.getElementById('video'); return v.videoWidth > 0; }, null, { timeout: 15000 }).catch(() => {});
  const vw = await view.$eval('#video', v => v.videoWidth);
  ok('el video llega al visor', vw > 0, 'videoWidth=' + vw);
  await view.click('#btnVideo'); await view.waitForTimeout(300);
  ok('ocultar video lo detiene', (await view.$eval('#video', v => getComputedStyle(v).display)) === 'none');

  // código nuevo: el visor viejo deja de recibir
  await phone.evaluate(() => { window.confirm = () => true; document.getElementById('btnNewCode').click(); });
  await phone.waitForTimeout(1500);
  const link2 = await phone.$eval('#shareLink', e => e.value);
  ok('el enlace cambia al regenerar', link2 !== link, link2);

  // reconexión: el visor se vuelve a abrir tras recargar
  await view.goto('about:blank'); await view.goto(link2); await view.waitForFunction(() => document.getElementById('conn').textContent === 'conectado', null, { timeout: 15000 }).catch(() => {});
  ok('visor reconecta con el enlace nuevo', (await t('conn')) === 'conectado', await t('conn'));

  ok('sin errores de JavaScript', errors.length === 0, errors.join(' | '));
  await browser.close(); server.close(); sig2.close && sig2.close();
  console.log(fails ? '\nFALLÓ (' + fails + ')' : '\nREMOTO OK'); process.exit(fails ? 1 : 0);
})();
