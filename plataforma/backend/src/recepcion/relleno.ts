// Rellenar una magnitud desde las tramas retenidas (docs/10 §8.4 punto 73 (vi) y (vii); docs/19 §4 AB, punto 4). Aquí, lo puro (sin base):
// de una trama retenida, las lecturas de ESA magnitud que la recepción habría guardado, con los mismos adaptadores. La validación de cada
// una es `validarLectura` (la de la recepción) y el INSERT lo hace RecepcionService.rellenar.
import type { Adaptador } from './adaptadores/adaptador.js';
import { resolverDesde } from './adaptadores/mapa-claves.js';
import { Lectura, MAGNITUDES_ENLACE } from './lectura.js';
import type { ContextoTrama } from './lectura.js';
import { EquipoSinGuardar, FilaRetenida, contextoDeFila } from './sin-guardar.js';

export const MAX_TRAMAS_RELLENO = 5_000; // tramas revisadas por petición; si hay más, `completo: false` y se continúa con `rellenar_hasta`
export const TANDA_RELLENO = 500; // tramas por tanda: una transacción corta cada una, de la más reciente a la más antigua
export const TOPE_RELLENO_MS = 8_000; // plazo total de la petición (y statement_timeout de cada tanda: lo que queda del plazo)
export const MAX_RELLENOS_EN_CURSO = 2; // por proceso; otro, 429
// Una lectura con hora de recepción no tiene marca propia: la recepción puso `clock_timestamp()` microsegundos después de `recibido_en`.
// Para no duplicar una que ya está, el relleno busca una fila de ese canal con el mismo `recibido_en` y hora a esta distancia como mucho.
export const VENTANA_RECEPCION_S = 600;

// Topes de una petición, sustituibles solo para probar con pocas tramas (la ruta usa siempre los de arriba).
export interface TopesRelleno { maxTramas?: number; tanda?: number; ms?: number }

// La lectura de una tanda: las tramas aceptadas y las rechazadas del equipo recibidas hasta `$2` INCLUSIVE (null = sin límite), `$3` como máximo, de
// la más reciente a la más antigua. Inclusive (corregido el 29/11/2026): la hora de recepción tiene precisión de milisegundo y varias tramas pueden
// compartirla; con «anteriores a» estricto, las que quedaban al otro lado del corte de una tanda con la misma hora no se revisaban nunca. Las del
// borde ya revisadas las descarta RecepcionService (`Borde`). Cada rama usa su índice (dispositivo_id, recibido_en DESC) y el LIMIT corta temprano; la prueba de integración la
// explica con EXPLAIN contra una base real.
export const SQL_TRAMAS_RETENIDAS = `SELECT payload, topico, recibido_en FROM (
           (SELECT payload, topico, recibido_en FROM trama WHERE dispositivo_id = $1 AND recibido_en <= COALESCE($2::timestamptz, 'infinity') ORDER BY recibido_en DESC LIMIT $3)
           UNION ALL
           (SELECT payload_crudo, topico, recibido_en FROM cuarentena WHERE dispositivo_id = $1 AND recibido_en <= COALESCE($2::timestamptz, 'infinity') ORDER BY recibido_en DESC LIMIT $3)) u
          ORDER BY recibido_en DESC LIMIT $3`;

// Las tramas ya revisadas en la hora del corte de la tanda anterior: la siguiente tanda las vuelve a leer (corte inclusivo) y las descarta.
export interface Borde { ms: number; cargas: Buffer[] }
// Lo que una tanda devuelve: si la consulta vino llena (`llena`: puede haber más), las filas que no se habían revisado (`leidas`), tramas distintas entre ellas, la hora
// de la más antigua y de la más reciente, lecturas candidatas e insertadas, y el borde para la tanda siguiente.
export interface ResumenTanda { llena: boolean; leidas: number; revisadas: number; mas: Date | null; recientes: Date | null; candidatas: number; insertadas: number; borde: Borde | null }

export type EquipoRetenido = Pick<EquipoSinGuardar, 'formato' | 'idFisico' | 'declaradas' | 'decodificador' | 'receta' | 'alias'>;

// Las lecturas de la señal del enlace (docs/10 §8.4 punto 71): de `ctx.enlace`, las magnitudes que el nodo declaró como canal y que el
// sensor no envió él mismo (no se mezclan dos orígenes en un canal), con la marca de las lecturas del sensor. Sin canal declarado, ninguna.
// La usan la recepción y el relleno: `rssi` y `snr` no salen de `analizar`, sino de este camino lateral.
export function lecturasDeEnlace(ctx: ContextoTrama, declaradas: readonly string[], delSensor: readonly Lectura[]): Lectura[] {
  const r: Lectura[] = [];
  for (const m of MAGNITUDES_ENLACE) {
    const valor = ctx.enlace?.[m];
    if (valor === undefined || !declaradas.includes(m) || delSensor.some((l) => l.magnitud === m)) continue;
    // Con su unidad (corrección del 25/11/2026): si el catálogo dijera otra canónica para la magnitud, la conversión la rechaza.
    r.push({ magnitud: m, valor, unidad: m === 'rssi' ? 'dBm' : 'dB', tiempo: delSensor[0]?.tiempo });
  }
  return r;
}

// Lo que una trama retenida trae de `magnitud`: las lecturas del adaptador de su formato y, si es rssi o snr, las del enlace (solo con lecturas
// del sensor en la trama, como en la recepción). Una trama que el adaptador no reconoce o no entiende no trae ninguna. No escribe nada.
export function lecturasDeLaMagnitud(
  f: FilaRetenida, e: EquipoRetenido, magnitud: string, adaptador: Adaptador, resolver: ReturnType<typeof resolverDesde>,
): Lectura[] {
  const dePasarela = e.formato === 'chirpstack' || e.formato === 'milesight';
  const ctx = contextoDeFila(f, e, dePasarela, resolver);
  let lecturas: Lectura[];
  try {
    if (!adaptador.reconoce(ctx)) return [];
    lecturas = adaptador.analizar(ctx);
  } catch {
    return [];
  }
  const delEnlace = lecturas.length > 0 ? lecturasDeEnlace(ctx, e.declaradas, lecturas) : [];
  return [...lecturas, ...delEnlace].filter((l) => l.magnitud === magnitud);
}

// Lo que responde el relleno (docs/19 §4 AB, punto 4): cuántas tramas revisó, cuántas lecturas insertó y desde cuándo.
export interface ResultadoRelleno {
  revisadas: number; rellenadas: number; omitidas: number;
  desde: string | null; // la hora de recepción de la trama más antigua revisada (la siguiente petición sigue desde aquí con `rellenar_hasta`)
  hasta: string | null; // la de la más reciente revisada
  completo: boolean; // false si se cortó por el tope de tramas o de tiempo
}
