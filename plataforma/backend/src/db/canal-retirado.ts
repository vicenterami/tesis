// Lo que se responde al intentar algo sobre un canal RETIRADO (docs/10 §8.4 punto 73; docs/19 §4 AB; migración 31): 409 con `codigo:
// canal_retirado`, que el panel lee para ofrecer «Volver a ofrecer». Lo usan las reglas, la calibración y el relleno (un solo texto y un solo código).
import { HttpException, HttpStatus } from '@nestjs/common';

export const CODIGO_CANAL_RETIRADO = 'canal_retirado';
// Cuántas lecturas conserva un canal retirado se cuenta hasta este tope (corregido el 29/11/2026): las mediciones no vencen, y contar la historia
// entera de cada canal retirado en cada ficha no tiene techo. Con más, la respuesta trae TOPE + 1 y el panel dice «más de 100.000».
export const TOPE_CONTEO_LECTURAS = 100_000;
export function canalRetiradoError(magnitud: string): HttpException {
  return new HttpException({
    statusCode: 409, error: 'Conflict', codigo: CODIGO_CANAL_RETIRADO,
    message: `el canal de «${magnitud}» está retirado: vuelve a ofrecerlo primero`,
  }, HttpStatus.CONFLICT);
}
