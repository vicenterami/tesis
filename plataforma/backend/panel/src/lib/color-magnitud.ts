// Un color por magnitud (docs/19 §4 AC): cada magnitud tiene un color de la paleta ya validada (tema.ts, SERIES), el mismo en todo el
// panel; no se agrega ningún color ni se cambia el orden de la paleta. Aquí solo se decide el ÍNDICE (1 a 6, el de los tokens
// `--serie-N` de app.css); el color sale de los tokens (clase `mag-serie-N`) o, para el lienzo de uPlot, de `coloresSeries`.
// Por familia (AC punto 1); una magnitud sin familia recibe uno de los seis por una función estable de su código (FNV-1a de 32 bits),
// sin azar ni orden de llegada: siempre el mismo, en cualquier navegador.
import { coloresSeries, type Tema } from './tema';

export type IndiceSerie = 1 | 2 | 3 | 4 | 5 | 6;

// [prefijo, serie]: el prefijo cubre el código exacto («temperatura») y sus variantes («temperatura_suelo»).
const FAMILIAS: readonly (readonly [string, IndiceSerie])[] = [
  ['temperatura', 2], // naranja
  ['humedad', 1], // azul
  ['bateria', 3], // verde
  ['tension', 3],
  ['presion', 4], // amarillo
  ['pm', 5], // rosa: material particulado (pm10, pm2_5)
  ['rssi', 6], // celeste: señal del enlace
  ['snr', 6],
];

// FNV-1a de 32 bits sobre los bytes UTF-8 del código.
function fnv1a(texto: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(texto)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function serieDeMagnitud(codigo: string): IndiceSerie {
  for (const [prefijo, serie] of FAMILIAS) if (codigo.startsWith(prefijo)) return serie;
  return ((fnv1a(codigo) % 6) + 1) as IndiceSerie;
}

export const claseDeMagnitud = (codigo: string): string => `mag-serie-${serieDeMagnitud(codigo)}`;

// El mismo color como hex del tema, para el lienzo (que no lee variables CSS).
export const colorDeMagnitud = (codigo: string, tema?: Tema): string => coloresSeries(tema)[serieDeMagnitud(codigo) - 1]!;
