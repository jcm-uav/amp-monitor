const M = require('../monitor.js');
module.exports = function (check) {
  console.log('Monitor de alertas');
  const types = (ev) => ev.map(e => e.type).sort().join(',');
  const run = (m, samples) => { const all = []; for (const s of samples) all.push(...m.push(s)); return all; };
  const steady = (t0, n, v, i, dt = 330) => Array.from({ length: n }, (_, k) => ({ t: t0 + k * dt, volts: v, amps: i, watts: +(v * i).toFixed(1), extra: null }));

  { // encender la fuente con la app ya abierta: 0 V → 16 V no debe alarmar
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 0, 0).concat(steady(3300, 4, 8, 0.1), steady(4700, 20, 15.9, 0.1)));
    check('encendido de la fuente sin falsas alarmas', ev.length === 0, types(ev));
    check('queda armado tras 3 s con voltaje en rango', m.isArmed());
    const ev2 = run(m, steady(12000, 8, 0.2, 0));   // se pierde la alimentación ya armado → sí alerta
    check('pérdida de alimentación estando armado alerta', types(ev2).includes('v-caida') || types(ev2).includes('v-bajo'), types(ev2));
  }
  { // reposo normal: sin alertas
    const m = M.createMonitor();
    check('reposo normal sin alertas', run(m, steady(0, 60, 15.9, 0.8)).length === 0);
  }
  { // caída de voltaje súbita (la fuente entra en límite de corriente)
    const m = M.createMonitor();
    const ev = run(m, steady(0, 20, 15.9, 0.8).concat(steady(7000, 6, 14.9, 1.0)));
    check('caída súbita de voltaje', types(ev).includes('v-caida'), types(ev));
    check('la caída habla en español', ev.some(e => /caída de voltaje/i.test(e.speak)));
  }
  { // voltaje bajo absoluto
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 15.9, 0.5).concat(steady(5500, 3, 13.2, 0.5)));
    check('voltaje bajo absoluto', types(ev).includes('v-bajo'), types(ev));
  }
  { // pico de voltaje
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 15.9, 0.5).concat(steady(5500, 3, 17.4, 0.5)));
    check('pico de voltaje + voltaje alto', types(ev) === 'v-alto,v-pico', types(ev));
  }
  { // pico de corriente súbito y sobrecorriente
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 15.9, 0.3).concat(steady(5500, 3, 15.6, 3.4)));
    check('pico y sobrecorriente', types(ev).includes('i-pico') && types(ev).includes('i-alta'), types(ev));
  }
  { // caída de corriente (motor se atasca / ESC corta)
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 15.5, 2.4).concat(steady(5500, 3, 15.9, 0.1)));
    check('caída de corriente', types(ev).includes('i-caida'), types(ev));
  }
  { // enfriamiento: la misma falla sostenida no satura de alertas
    const m = M.createMonitor();
    const ev = run(m, steady(0, 16, 15.9, 0.5).concat(steady(5500, 30, 13.0, 0.5)));
    const n = ev.filter(e => e.type === 'v-bajo').length;
    check('cooldown limita repeticiones', n >= 1 && n <= 3, `n=${n}`);
  }
  { // rampa lenta de corriente (acelerar el motor suavemente) no dispara salto
    const m = M.createMonitor();
    const s = []; for (let k = 0; k < 60; k++) s.push({ t: k * 330, volts: 15.9, amps: 0.05 * k * 0.5, watts: 0, extra: null });
    check('rampa lenta sin saltos', !types(run(m, s)).includes('i-pico'));
  }
  { // campo rotativo: pico de corriente guardado por el medidor
    const m = M.createMonitor();
    const mk = (t, ap) => ({ t, volts: 15.9, amps: 0.5, watts: 8, extra: { unit: 'Ap', value: ap } });
    const ev = run(m, [mk(0, 0.5), mk(330, 0.5), mk(660, 3.6)]);
    check('pico Ap registrado por el medidor', types(ev) === 'x-ap,x-ap-salto' || types(ev) === 'x-ap', types(ev));
  }
  { // mínimo de voltaje guardado
    const m = M.createMonitor();
    const mk = (t, vm) => ({ t, volts: 15.9, amps: 0.5, watts: 8, extra: { unit: 'Vm', value: vm } });
    const ev = run(m, [mk(0, 15.6), mk(330, 12.9)]);
    check('mínimo Vm registrado por el medidor', types(ev) === 'x-vm', types(ev));
  }
  { // el valor guardado antiguo del medidor al arrancar NO dispara (solo cambios)
    const m = M.createMonitor();
    const ev = run(m, [{ t: 0, volts: 15.9, amps: 0.5, watts: 8, extra: { unit: 'Vm', value: 12.0 } }, { t: 330, volts: 15.9, amps: 0.5, watts: 8, extra: { unit: 'Vm', value: 12.0 } }]);
    check('valores guardados previos no alertan', ev.length === 0, types(ev));
  }
  { // watchdog
    const m = M.createMonitor();
    run(m, steady(0, 5, 15.9, 0.5));
    check('sin alerta antes del plazo', m.tick(3000).length === 0);
    const ev = m.tick(9000);
    check('watchdog: sin lectura', ev.length === 1 && ev[0].type === 'sin-lectura');
    check('watchdog no se repite enseguida', m.tick(11000).length === 0);
  }
  { // correo de aviso
    const ev = [{ t: 0, type: 'v-caida', severity: 'critical', text: 'Caída de voltaje: 15.90 → 13.10 V', speak: '' }, { t: 500, type: 'i-pico', severity: 'critical', text: 'Pico de corriente: 0.30 → 3.40 A', speak: '' }];
    const m = M.formatAlertEmail(ev, { volts: 13.1, amps: 3.4, watts: 44.5 });
    check('correo: asunto con la primera alerta y el resto contado', /Caída de voltaje/.test(m.subject) && /\(\+1\)/.test(m.subject), m.subject);
    check('correo: cuerpo con todas las alertas y la lectura', /Pico de corriente/.test(m.message) && /13\.10 V/.test(m.message), m.message);
  }
  { // sugerencia de límites
    const l = M.suggestLimits(16);
    check('suggestLimits ±7 %', l.vMin === 14.9 && l.vMax === 17.1, JSON.stringify(l));
  }
};
