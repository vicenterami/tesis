// Cuerpo de PATCH /canales/{id} (docs/10 §8.4 punto 51 (ii)): `{escala_cero, escala_cien, actualizado_en}`. Las dos escalas con valor
// calibran; las dos null quitan la calibración; una sola, iguales o no finitas son 400 con el motivo, antes de tocar la base (la misma
// regla que ck_canal_escala, migración 18). `actualizado_en` es el que entregó la ficha y se devuelve a la base TAL CUAL, como texto:
// trae microsegundos y un Date de JavaScript los perdería (el bloqueo optimista daría 409 siempre).
import { BadRequestException } from '@nestjs/common';
import { validarEscalas } from './alta.dto.js';

export interface CalibracionValidada {
  escala_cero: number | null;
  escala_cien: number | null;
  actualizado_en: string;
}

// ISO 8601 con fecha, hora, segundos y zona; hasta 6 decimales (la precisión de timestamptz).
// Año de cuatro cifras entre 1900 y 2099 y hora 00–23: JavaScript acepta «0000-…» y «T24:…» y la base no (revisión del 22/10: eran un 500).
export const FORMA_ACTUALIZADO_EN = /^(?:19|20)\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

export function validarCalibracion(cuerpo: unknown): CalibracionValidada {
  if (typeof cuerpo !== 'object' || cuerpo === null || Array.isArray(cuerpo)) throw new BadRequestException(['el cuerpo debe ser un objeto JSON']);
  const c = cuerpo as Record<string, unknown>;
  const motivos: string[] = [];
  for (const k of ['escala_cero', 'escala_cien'] as const) {
    if (!(k in c)) motivos.push(`${k} es obligatoria: un número para calibrar, o null para quitar la calibración`);
  }
  const escalas = validarEscalas(c.escala_cero, c.escala_cien, '', motivos);
  const a = c.actualizado_en;
  if (typeof a !== 'string' || !FORMA_ACTUALIZADO_EN.test(a) || Number.isNaN(new Date(a).getTime())) {
    motivos.push('actualizado_en es obligatorio: el instante ISO 8601 que entregó la ficha del dispositivo para este canal, tal cual');
  }
  for (const k of Object.keys(c)) if (!['escala_cero', 'escala_cien', 'actualizado_en'].includes(k)) motivos.push(`campo no admitido: ${k}`);
  if (motivos.length > 0 || escalas === null) throw new BadRequestException(motivos);
  return { ...escalas, actualizado_en: a as string };
}

// ── PATCH /canales/{id} con `retirado` (docs/10 §8.4 punto 73; docs/19 §4 AB, puntos 1 y 2; decidido el 27/11/2026) ──────────────────────────
// `retirado` viaja SOLO, no con la calibración: son dos acciones con efectos y eventos distintos (retirar cierra condiciones; calibrar cambia la
// escala), y el panel las hace desde lugares distintos; mezclarlas habría exigido decidir qué pasa si una falla. Un cuerpo con `retirado` no
// pide `escala_cero` ni `escala_cien` (con ellas, 400). `actualizado_en` es opcional: con él se aplica el bloqueo optimista de siempre; sin él, el
// último en llegar gana (la acción es su propia inversa y no pierde datos). Lo que decide cuál de las dos validaciones corre es la presencia de la clave.
export interface RetiroValidado { retirado: boolean; actualizado_en?: string }
export function pideRetiro(cuerpo: unknown): boolean {
  return typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) && 'retirado' in cuerpo;
}
export function validarRetiro(cuerpo: unknown): RetiroValidado {
  if (typeof cuerpo !== 'object' || cuerpo === null || Array.isArray(cuerpo)) throw new BadRequestException(['el cuerpo debe ser un objeto JSON']);
  const c = cuerpo as Record<string, unknown>;
  const motivos: string[] = [];
  if (typeof c.retirado !== 'boolean') motivos.push('retirado debe ser verdadero (retirar) o falso (volver a ofrecer)');
  const a = c.actualizado_en;
  if (a !== undefined && (typeof a !== 'string' || !FORMA_ACTUALIZADO_EN.test(a) || Number.isNaN(new Date(a).getTime()))) {
    motivos.push('actualizado_en, si viene, debe ser el instante ISO 8601 que entregó la ficha del dispositivo para este canal, tal cual');
  }
  for (const k of Object.keys(c)) {
    if (k === 'escala_cero' || k === 'escala_cien') motivos.push(`${k}: retirado no se combina con la calibración; son dos peticiones`);
    else if (k !== 'retirado' && k !== 'actualizado_en') motivos.push(`campo no admitido: ${k}`);
  }
  if (motivos.length > 0) throw new BadRequestException(motivos);
  return { retirado: c.retirado as boolean, ...(a === undefined ? {} : { actualizado_en: a as string }) };
}
