// Lee el registro de caídas del emulador y las alarmas de la base (JSON), las clasifica con la regla de silencio.ts y escribe el resultado.
//   tsx src/emulador/silencio-cli.ts corrida  --registro caidas.json --alarmas alarmas.json --intervalos intervalos.json [--barrido 5] [--tolerancia 2]  → JSON
//   tsx src/emulador/silencio-cli.ts resumen  corrida-1.json corrida-2.json …                                                                              → JSON
// alarmas.json: [{id, abierta_en_ms, cerrada_en_ms, silencio_s}]; intervalos.json: {"emu-0001": 4, …} (intervalo_esperado_s de la base).
import { readFileSync } from 'node:fs';
import { Alarma, clasificar, RegistroCaidas, resumir, Resultado, wilson } from './silencio.js';

function arg(nombre: string, porDefecto?: string): string {
  const i = process.argv.indexOf(`--${nombre}`);
  const v = i >= 0 ? process.argv[i + 1] : porDefecto;
  if (v === undefined) throw new Error(`falta --${nombre}`);
  return v;
}
// Los números no enteros se escriben con 4 decimales: los de 16 dígitos parecen identificadores y no aportan nada a una proporción.
const redondear = (_k: string, v: unknown): unknown => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 10000) / 10000 : v);
const leer = <T>(ruta: string): T => JSON.parse(readFileSync(ruta, 'utf8')) as T;

const orden = process.argv[2];
if (orden === 'corrida') {
  const filas = leer<{ id: string; abierta_en_ms: number; cerrada_en_ms: number | null; silencio_s: number | null }[]>(arg('alarmas'));
  const alarmas: Alarma[] = filas.map((f) => ({ id: f.id, abiertaEnMs: f.abierta_en_ms, cerradaEnMs: f.cerrada_en_ms, silencioEventoS: f.silencio_s }));
  const r = clasificar(leer<RegistroCaidas>(arg('registro')), alarmas,
    { barridoS: Number(arg('barrido', '5')), toleranciaFinS: Number(arg('tolerancia', '2')), intervaloS: leer<Record<string, number>>(arg('intervalos')) });
  console.log(JSON.stringify(r, redondear));
} else if (orden === 'resumen') {
  const rs = process.argv.slice(3).map((f) => leer<Resultado>(f));
  const s = resumir(rs);
  const t = s.totales;
  console.log(JSON.stringify({ ...s, intervalos95: {
    sensibilidadExigibles: wilson(t.vpExigibles, t.exigibles), precision: wilson(t.vp, t.vp + t.fp) } }, redondear));
} else {
  console.error('uso: silencio-cli.ts corrida|resumen (ver cabecera)');
  process.exit(2);
}
