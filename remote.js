// Vista remota (WebRTC con PeerJS): el celular transmite lecturas, alertas y (opcional) video a un visor.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AmpRemote = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PREFIX = 'ampmon-';
  const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

  function randomCode(n) {
    n = n || 10; let s = '';
    const buf = new Uint32Array(n);
    (typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto.getRandomValues(buf) : buf.forEach((_, i) => { buf[i] = Math.random() * 4294967296; }));
    for (let i = 0; i < n; i++) s += ALPHABET[buf[i] % ALPHABET.length];
    return s;
  }
  function cleanCode(c) { return String(c || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function peerCfg() {
    const c = (typeof window !== 'undefined' && window.AMP_PEER) || {};
    return Object.assign({ debug: 0 }, c);
  }

  // ---------------------------------------------------------------- lado del celular
  function host(o) {
    const code = cleanCode(o.code);
    const conns = new Set();
    let peer = null, stopped = false, state = 'conectando', retry = null;
    const change = () => o.onChange && o.onChange({ state, viewers: conns.size });

    function helloFor() { return Object.assign({ type: 'hello' }, o.getHello ? o.getHello() : {}); }
    function onConn(conn) {
      conn.on('open', () => {
        conns.add(conn); change();
        try { conn.send(helloFor()); } catch (e) {}
      });
      conn.on('data', (m) => {
        if (!m || typeof m !== 'object') return;
        if (m.type === 'video') {
          conn._wantVideo = !!m.on;
          if (m.on) callViewer(conn); else if (conn._call) { try { conn._call.close(); } catch (e) {} conn._call = null; }
        } else if (m.type === 'hello?') { try { conn.send(helloFor()); } catch (e) {} }
      });
      const gone = () => { conns.delete(conn); if (conn._call) { try { conn._call.close(); } catch (e) {} } change(); };
      conn.on('close', gone); conn.on('error', gone);
    }
    function callViewer(conn) {
      const stream = o.getStream && o.getStream();
      if (!stream) { try { conn.send({ type: 'novideo' }); } catch (e) {} return; }
      if (conn._call) { try { conn._call.close(); } catch (e) {} }
      try { conn._call = peer.call(conn.peer, stream); } catch (e) { try { conn.send({ type: 'novideo' }); } catch (e2) {} }
    }
    function open() {
      if (stopped) return;
      if (typeof Peer === 'undefined') { state = 'sin-peerjs'; change(); return; }
      peer = new Peer(PREFIX + code, peerCfg());
      peer.on('open', () => { state = 'listo'; change(); });
      peer.on('connection', onConn);
      peer.on('disconnected', () => { state = 'reconectando'; change(); try { peer.reconnect(); } catch (e) {} });
      peer.on('error', (err) => {
        if (err && err.type === 'unavailable-id') { state = 'codigo-en-uso'; change(); retry = setTimeout(() => { try { peer.destroy(); } catch (e) {} open(); }, 4000); return; }
        if (err && (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed')) {
          state = 'sin-servidor'; change();
          retry = setTimeout(() => { try { peer.destroy(); } catch (e) {} open(); }, 5000);
        }
      });
    }
    open();
    return {
      send(m) { conns.forEach(c => { if (c.open) { try { c.send(m); } catch (e) {} } }); },
      refreshVideo() { conns.forEach(c => { if (c._wantVideo) callViewer(c); }); },
      viewers() { return conns.size; },
      state() { return state; },
      stop() { stopped = true; clearTimeout(retry); conns.forEach(c => { try { c.close(); } catch (e) {} }); conns.clear(); try { peer && peer.destroy(); } catch (e) {} },
    };
  }

  // ---------------------------------------------------------------- lado de la computadora
  function view(codeIn, h) {
    const code = cleanCode(codeIn);
    let peer = null, conn = null, stopped = false, timer = null, wantVideo = false;
    function status(s) { h.onStatus && h.onStatus(s); }
    function schedule(ms) { clearTimeout(timer); if (!stopped) timer = setTimeout(connect, ms); }
    function connect() {
      if (stopped) return;
      if (typeof Peer === 'undefined') { status('sin-peerjs'); return; }
      try { peer && peer.destroy(); } catch (e) {}
      status('conectando');
      peer = new Peer(peerCfg());
      peer.on('open', () => {
        conn = peer.connect(PREFIX + code, { reliable: true });
        conn.on('open', () => { status('conectado'); if (wantVideo) conn.send({ type: 'video', on: true }); });
        conn.on('data', (m) => { if (m && m.type) h.onMessage && h.onMessage(m); });
        conn.on('close', () => { status('desconectado'); schedule(2500); });
        conn.on('error', () => { status('desconectado'); schedule(3000); });
        // si en 12 s no abre, reintenta
        const c = conn; setTimeout(() => { if (conn === c && !c.open && !stopped) { status('sin-respuesta'); schedule(500); } }, 12000);
      });
      peer.on('call', (call) => {
        call.answer();
        call.on('stream', (s) => { h.onStream && h.onStream(s); });
        call.on('close', () => { h.onStream && h.onStream(null); });
      });
      peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
      peer.on('error', (err) => {
        const t = err && err.type;
        status(t === 'peer-unavailable' ? 'celular-no-disponible' : 'sin-servidor');
        schedule(t === 'peer-unavailable' ? 3000 : 5000);
      });
    }
    connect();
    return {
      requestVideo(on) { wantVideo = !!on; if (conn && conn.open) conn.send({ type: 'video', on: !!on }); },
      stop() { stopped = true; clearTimeout(timer); try { peer && peer.destroy(); } catch (e) {} },
    };
  }

  return { PREFIX, randomCode, cleanCode, host, view };
});
