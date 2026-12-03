# Monitor de Banco (amp-monitor)

App web instalable (PWA) para **Android y iPhone**. Usa la cámara para leer el medidor de potencia
"150A" (LCD 16×2), muestra corriente, voltaje y potencia, y avisa con **zumbido, voz y vibración**
cuando hay picos, caídas o valores fuera de rango.

Montaje previsto: NicePower 54 V / 1 A → buck ≈16 V → **[medidor]** → PDB → F7 4-en-1 → motor Phantom 4.

## Cómo usarla

1. Publica la carpeta `amp-monitor/` con **HTTPS** (la cámara no funciona sin él). Opciones rápidas:
   GitHub Pages, Netlify Drop o Cloudflare Pages: basta con subir esta carpeta tal cual.
2. Abre la dirección en el teléfono → *Añadir a pantalla de inicio* (Android: menú ⋮; iPhone: Compartir).
3. Apoya el teléfono frente al medidor (pantalla azul completa y enfocada, a ~15–25 cm). No importa si
   está girado. Pulsa **Iniciar cámara** y acepta el permiso.
4. En **Alarmas y límites** ajusta los valores. Con el voltaje ya estable, **Usar voltaje actual como
   referencia** pone mín/máx a ±7 %.

La pantalla debe quedarse encendida y la app abierta (se pide "mantener pantalla activa"). iPhone no
permite vibración desde el navegador; sí suenan el zumbido y la voz.

## Qué detecta

| Alerta | Cuándo |
|---|---|
| Voltaje bajo / alto | fuera de `Vmín`–`Vmáx` |
| Sobrecorriente / potencia alta | por encima de `Imáx` / `Pmáx` |
| Caída o pico súbito de voltaje | cambio ≥ umbral frente a los últimos ~2 s |
| Pico o caída súbita de corriente | idem (la caída suele ser motor atascado o ESC que corta) |
| Pico / mínimo guardado por el medidor | el campo rotativo (`Ap`, `Wp`, `Vm`) cambia fuera de límites: capta eventos más rápidos que la cámara |
| No leo el medidor | sin lectura válida durante 4 s |

Al encender la fuente con la app abierta no hay falsas alarmas: se "arma" tras 3 s con el voltaje en
rango. Una lectura nueva debe repetirse en 2 fotogramas seguidos para aceptarse (filtra errores sueltos).

## Zoom

- **Zoom automático** (activado por defecto): la app localiza la pantalla y lee un recorte a la resolución
  nativa de la cámara, como si hiciera zoom sobre el medidor. Por eso no hace falta llenar el cuadro con él.
- **Zoom de la cámara**: si el teléfono lo permite aparece un deslizador (también funciona pellizcando el video).
- Si no lee, el estado muestra el ancho de la pantalla en píxeles; por debajo de ~250 px acércate o sube el zoom.
- **Diagnóstico → Guardar fotograma** guarda una imagen sin recuadros de lo que ve la cámara.

## Cómo lee la pantalla

No usa OCR genérico: localiza el rectángulo azul de la LCD, lo endereza, ajusta la rejilla de
16×2 caracteres de 5×8 puntos y compara cada carácter con la fuente real de la pantalla (medida de tus
fotos). Valida que P ≈ V·I. Si un carácter se lee mal: **Diagnóstico del lector** → tócalo y dile cuál
es; la app lo aprende.

## Pruebas

```
npm install
npm test                 # lector (5 fotos reales + variantes), parser, alertas
node test/e2e.js         # navegador real con cámara simulada (requiere Playwright)
```

## Límites conocidos

- Validado con 5 fotos reales de tu medidor y con una LCD sintética; **aún no con la cámara en vivo**.
- Los dígitos 6, 7 y 9 no aparecían en las fotos: se usan formas estándar (si fallan, enséñalos).
- El borde del recuadro verde/amarillo es solo guía visual; no afecta a la lectura.
- Un pico más corto que el refresco de la LCD (~0,3–0,5 s) solo se ve vía `Ap`/`Wp`/`Vm`.
- Si la NicePower entra en límite de 1 A, el voltaje se hundirá al arrancar el motor: la app lo avisará.

## Vista remota (ver desde la computadora)

1. En el celular abre **📡 Vista remota** y activa *Compartir lecturas en vivo*.
2. Copia o envía el enlace (`viewer.html#código`) y ábrelo en el navegador de la computadora.
3. Verás voltaje, corriente, potencia, gráfica de 5 min y alertas (con sonido/voz opcional en la computadora). El botón *Ver video* muestra la cámara del celular.

Notas: usa WebRTC (PeerJS, señalización en su nube pública); el enlace es un código secreto, genera uno nuevo si se filtra. No hay servidor TURN: en algunas redes celulares/corporativas la conexión directa puede fallar; lo más fiable es celular y computadora en la misma Wi-Fi. Mantén la app abierta y la pantalla encendida. Pruebas: `node test/e2e_remote.js`.
