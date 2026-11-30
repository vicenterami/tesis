// Filtros 3 y 4 para UNA lectura, en función pura (docs/10 §8.4 punto 73 (vi); docs/19 §4 AB, punto 4): unidad convertible a la canónica,
// valor finito, rango físico de la magnitud y hora plausible. La recepción (`guardarLectura`) y el relleno desde las tramas retenidas la
// usan las dos, para que una lectura pase o no pase igual sea cual sea el camino por el que llegó. No toca la base, no publica y no alerta.
import type { OrigenTiempo } from './lectura.js';
import { Lectura } from './lectura.js';
import { tiempoPlausible } from './tiempo.js';
import { aCanonica } from './unidades.js';

// Lo que la validación necesita saber del canal: la unidad canónica y el rango físico de su magnitud (catálogo).
export interface CanalValidable { unidad_canonica: string; rango_min: number | null; rango_max: number | null }

export interface LecturaValida {
  valor: number; // ya en la unidad canónica, sin -0
  tiempo: Date; // la marca del emisor si es plausible; si no, exactamente `recibidoEn` (misma referencia)
  tiempoDelEmisor: boolean; // true si `tiempo` lo puso el emisor (o la pasarela), false si es la hora de recepción
}

export function validarLectura(
  l: Lectura, canal: CanalValidable, recibidoEn: Date, origenTiempo: Exclude<OrigenTiempo, 'recepcion'> | undefined,
): { rechazo: string } | LecturaValida {
  const convertido = aCanonica(l.valor, l.unidad, canal.unidad_canonica);
  if (convertido === undefined) {
    return { rechazo: `${l.magnitud}: unidad ${l.unidad} no convertible a ${canal.unidad_canonica}` };
  }
  // Un valor finito deja de serlo al convertir (1e306 bar son 1e309 hPa): con un canal sin rango máximo, Infinity pasaría la comparación
  // de abajo y se guardaría. Se rechaza aquí, sobre el valor ya convertido (docs/10 §4.1).
  if (!Number.isFinite(convertido)) {
    return { rechazo: `${l.magnitud}: ${l.valor} ${l.unidad} no cabe en un número finito al convertirlo a ${canal.unidad_canonica}` };
  }
  const valor = convertido === 0 ? 0 : convertido; // -0 se guarda como 0 (docs/10 §4.1): un cero no tiene signo físico
  if ((canal.rango_min !== null && valor < canal.rango_min) || (canal.rango_max !== null && valor > canal.rango_max)) {
    return { rechazo: `${l.magnitud}: ${valor} ${canal.unidad_canonica} fuera del rango físico [${canal.rango_min ?? '−∞'}, ${canal.rango_max ?? '∞'}]` };
  }
  const tiempo = tiempoPlausible(l.tiempo, recibidoEn, origenTiempo);
  return { valor, tiempo, tiempoDelEmisor: tiempo !== recibidoEn };
}
