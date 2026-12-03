// Utilidades de prueba compartidas: servidor estático y cámara/LCD sintética.
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const makeServer = () => http.createServer((q, s) => {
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
module.exports = { root, makeServer, SYNTH };
