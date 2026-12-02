/*
 * monitor.js — lógica de alertas del banco de pruebas. Sin DOM: se puede probar en Node.
 *
 * push(muestra) recibe {t(ms), volts, amps, watts, extra} y devuelve la lista de eventos nuevos.
 * tick(t) debe llamarse periódicamente: avisa si se pierde la lectura (watchdog).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AmpMonitor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Valores pensados para: NicePower 54 V / 1 A → buck ≈16 V → PDB → F7 4-en-1 → motor Phantom 4.
  // El suministro limitado a 1 A a 54 V entrega ≈54 W: tras el buck quedan ≈48 W (≈3 A a 16 V).
  const DEFAULTS = {
    vMin: 14.0,      // V  — por debajo: voltaje bajo
    vMax: 17.0,      // V  — por encima: voltaje alto
    iMax: 3.0,       // A  — por encima: sobrecorriente
    pMax: 50,        // W  — por encima: potencia excesiva
    dropV: 0.6,      // V  — caída súbita respecto a los últimos ~2 s
    spikeV: 0.8,     // V  — pico súbito de voltaje
    spikeI: 1.5,     // A  — pico súbito de corriente
    dropI: 1.5,      // A  — caída súbita de corriente (motor que se atasca / ESC que corta)
    checkJumps: true,
    watchdogMs: 4000,   // sin lectura válida durante este tiempo → aviso
    armMs: 3000,        // tiempo con el voltaje en rango antes de vigilar caídas de voltaje
    cooldownMs: 6000,   // no repetir el mismo tipo de alerta antes de este tiempo
  };

  const median = (a) => { const s = a.slice().sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
  const f1 = (x) => x.toFixed(1), f2 = (x) => x.toFixed(2);

  function createMonitor(userCfg) {
    const cfg = Object.assign({}, DEFAULTS, userCfg || {});
    let hist = [];            // últimas muestras (≈60 s)
    const lastFire = {};      // tipo → t
    const extraSeen = {};     // unidad → último valor
    let lastSampleT = null, startT = null, lastWatchdog = -1e12;
    let armed = false, inRangeSince = null; // se arma tras 3 s con el voltaje en rango: evita falsas alarmas al encender la fuente
    const stats = { n: 0, vMin: Infinity, vMax: -Infinity, iMax: -Infinity, pMax: -Infinity, alerts: 0 };

    function fire(out, t, type, severity, text, speak) {
      const prev = lastFire[type];
      if (prev !== undefined && t - prev < cfg.cooldownMs) return;
      lastFire[type] = t; stats.alerts++;
      out.push({ t, type, severity, text, speak: speak || text });
    }

    function push(s) {
      const out = [], t = s.t;
      if (startT === null) startT = t;
      lastSampleT = t;
      if (!armed) {
        if (s.volts >= cfg.vMin && s.volts <= cfg.vMax) { if (inRangeSince === null) inRangeSince = t; if (t - inRangeSince >= cfg.armMs) armed = true; } else inRangeSince = null;
      }
      // límites absolutos
      if (armed && s.volts < cfg.vMin) fire(out, t, 'v-bajo', 'critical', `Voltaje bajo: ${f2(s.volts)} V (mín. ${f1(cfg.vMin)} V)`, `Alerta. Voltaje bajo. ${f1(s.volts)} voltios.`);
      if (s.volts > cfg.vMax) fire(out, t, 'v-alto', 'critical', `Voltaje alto: ${f2(s.volts)} V (máx. ${f1(cfg.vMax)} V)`, `Alerta. Voltaje alto. ${f1(s.volts)} voltios.`);
      if (s.amps > cfg.iMax) fire(out, t, 'i-alta', 'critical', `Sobrecorriente: ${f2(s.amps)} A (máx. ${f1(cfg.iMax)} A)`, `Alerta. Sobrecorriente. ${f1(s.amps)} amperios.`);
      if (s.watts > cfg.pMax) fire(out, t, 'p-alta', 'warning', `Potencia alta: ${f1(s.watts)} W (máx. ${cfg.pMax} W)`, `Atención. Potencia alta. ${Math.round(s.watts)} vatios.`);

      // saltos súbitos respecto a la referencia de hace ~0.7–2.5 s
      if (cfg.checkJumps) {
        const ref = hist.filter(h => t - h.t >= 700 && t - h.t <= 2500);
        if (ref.length >= 2) {
          const rv = median(ref.map(h => h.volts)), ri = median(ref.map(h => h.amps));
          const dv = s.volts - rv, di = s.amps - ri;
          if (armed && dv <= -cfg.dropV) fire(out, t, 'v-caida', 'critical', `Caída de voltaje: ${f2(rv)} → ${f2(s.volts)} V`, `Alerta. Caída de voltaje. De ${f1(rv)} a ${f1(s.volts)} voltios.`);
          if (armed && dv >= cfg.spikeV) fire(out, t, 'v-pico', 'critical', `Pico de voltaje: ${f2(rv)} → ${f2(s.volts)} V`, `Alerta. Pico de voltaje. ${f1(s.volts)} voltios.`);
          if (di >= cfg.spikeI) fire(out, t, 'i-pico', 'critical', `Pico de corriente: ${f2(ri)} → ${f2(s.amps)} A`, `Alerta. Pico de corriente. ${f1(s.amps)} amperios.`);
          if (di <= -cfg.dropI) fire(out, t, 'i-caida', 'warning', `Caída de corriente: ${f2(ri)} → ${f2(s.amps)} A`, `Atención. Caída de corriente. De ${f1(ri)} a ${f1(s.amps)} amperios.`);
        }
      }

      // picos / mínimos que guarda el propio medidor (capturan eventos más rápidos que la cámara)
      if (s.extra) {
        const { unit, value } = s.extra, prev = extraSeen[unit];
        if (prev !== undefined && Math.abs(value - prev) > 1e-9) {
          if (unit === 'Ap' && value > cfg.iMax && value > prev) fire(out, t, 'x-ap', 'critical', `El medidor registró un pico de ${f2(value)} A`, `Alerta. El medidor registró un pico de corriente de ${f1(value)} amperios.`);
          if (unit === 'Wp' && value > cfg.pMax && value > prev) fire(out, t, 'x-wp', 'warning', `El medidor registró un pico de ${f1(value)} W`, `Atención. El medidor registró un pico de potencia de ${Math.round(value)} vatios.`);
          if (unit === 'Vm' && value < cfg.vMin && value < prev) fire(out, t, 'x-vm', 'critical', `El medidor registró un mínimo de ${f2(value)} V`, `Alerta. El medidor registró una caída de voltaje a ${f1(value)} voltios.`);
          if (unit === 'Ap' && value - prev >= cfg.spikeI) fire(out, t, 'x-ap-salto', 'warning', `Pico de corriente registrado: ${f2(value)} A`, `Atención. Pico de corriente registrado. ${f1(value)} amperios.`);
        }
        extraSeen[unit] = value;
      }

      hist.push({ t, volts: s.volts, amps: s.amps, watts: s.watts });
      while (hist.length && t - hist[0].t > 60000) hist.shift();
      stats.n++; stats.vMin = Math.min(stats.vMin, s.volts); stats.vMax = Math.max(stats.vMax, s.volts);
      stats.iMax = Math.max(stats.iMax, s.amps); stats.pMax = Math.max(stats.pMax, s.watts);
      return out;
    }

    function tick(t) {
      const out = [];
      const since = lastSampleT === null ? (startT === null ? 0 : t - startT) : t - lastSampleT;
      if (startT === null) { startT = t; return out; }
      if (since > cfg.watchdogMs && t - lastWatchdog > 10000) {
        lastWatchdog = t; stats.alerts++;
        out.push({ t, type: 'sin-lectura', severity: 'warning', text: 'No logro leer el medidor (enfoca la pantalla o mejora la luz)', speak: 'Atención. No puedo leer el medidor.' });
      }
      return out;
    }

    return {
      cfg, stats, push, tick,
      history: () => hist,
      setConfig: (c) => Object.assign(cfg, c),
      isArmed: () => armed,
      resetExtras: () => { for (const k in extraSeen) delete extraSeen[k]; },
      reset: () => { hist = []; for (const k in lastFire) delete lastFire[k]; for (const k in extraSeen) delete extraSeen[k]; lastSampleT = null; startT = null; armed = false; inRangeSince = null; stats.n = 0; stats.vMin = Infinity; stats.vMax = -Infinity; stats.iMax = -Infinity; stats.pMax = -Infinity; stats.alerts = 0; },
    };
  }

  /** Sugiere límites a partir de una lectura estable (±7 % en voltaje). */
  function suggestLimits(volts) {
    return { vMin: Math.round(volts * 0.93 * 10) / 10, vMax: Math.round(volts * 1.07 * 10) / 10 };
  }

  /** Arma el correo de aviso a partir de los eventos y la última lectura. */
  function formatAlertEmail(events, reading) {
    const hh = (t) => new Date(t).toLocaleTimeString('es', { hour12: false });
    const crit = events.some(e => e.severity === 'critical');
    const first = events[0].text.length > 90 ? events[0].text.slice(0, 87) + '…' : events[0].text;
    const lines = events.map(e => `[${hh(e.t)}] ${e.text}`);
    if (reading) lines.push('', `Última lectura: ${reading.volts.toFixed(2)} V · ${reading.amps.toFixed(2)} A · ${reading.watts.toFixed(1)} W`);
    return { subject: `${crit ? '🚨' : '⚠️'} Banco de pruebas: ${first}${events.length > 1 ? ` (+${events.length - 1})` : ''}`, message: lines.join('\n') };
  }

  return { createMonitor, suggestLimits, formatAlertEmail, DEFAULTS };
});
