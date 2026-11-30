// Retirar, volver a ofrecer y borrar un canal (docs/19 §4 AB, puntos 1 a 3): las llamadas, los textos de la confirmación y del aviso con las cifras
// que devuelve el servidor, y sus errores en palabras de la persona. Los comparte Configurar («Magnitudes que guarda») y, para el aviso, nadie más.
import { ErrorApi, pedir } from './api';
import { avisoDeError, type DatosAviso } from './avisos';
import type { CanalRetirado } from './modelo';
import { fechaHora, zonaVista } from './tiempo';

// `PATCH /canales/{id}` con `{retirado}`: lo que el servidor responde (sin las escalas, que aquí no se usan).
export interface RespuestaRetiro {
  id: string;
  magnitud: string;
  retirado_en: string | null;
  actualizado_en: string;
  cambio: boolean;
  lecturas: number | null;
  condiciones_cerradas: number;
}

// Solo `retirado` (y la marca leída): mezclarlo con la calibración lo rechaza el servidor.
export const pedirRetiro = (canalId: string, actualizadoEn: string | undefined): Promise<RespuestaRetiro> =>
  pedir<RespuestaRetiro>('PATCH', `/canales/${encodeURIComponent(canalId)}`, { cuerpo: actualizadoEn === undefined ? { retirado: true } : { retirado: true, actualizado_en: actualizadoEn } });
export const pedirBorrado = (canalId: string): Promise<{ id: string; magnitud: string; borrado: boolean }> =>
  pedir('DELETE', `/canales/${encodeURIComponent(canalId)}`);

const cifra = (n: number): string => n.toLocaleString('es-CL');
export const plural = (n: number, uno: string, varios: string): string => `${cifra(n)} ${n === 1 ? uno : varios}`;
// Las lecturas que conserva una magnitud retirada: el servidor cuenta hasta 100.000; con más, responde 100.001 y aquí se dice «más de».
export const TOPE_CONTEO_LECTURAS = 100_000;
export const cuantasLecturas = (n: number): string => n > TOPE_CONTEO_LECTURAS ? `más de ${cifra(TOPE_CONTEO_LECTURAS)} lecturas` : plural(n, 'lectura', 'lecturas');
const dia = (iso: string, zona: string): string =>
  new Intl.DateTimeFormat('es-CL', { timeZone: zonaVista(zona), day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));

// La confirmación de retirar: las consecuencias, escritas (el panel no cuenta lecturas ni alertas de un canal en uso: eso lo dice el aviso, con las cifras del servidor).
export const textoConfirmarRetiro = (magnitud: string, equipo: string): string =>
  `Vas a retirar «${magnitud}» de «${equipo}». Deja de guardarse y de mostrarse; lo ya guardado se conserva y puedes volver a ofrecerla. ` +
  'Se cierran sus alertas abiertas y sus reglas quedan guardadas, sin efecto.';
export const textoConfirmarBorrado = (magnitud: string, equipo: string): string =>
  `Vas a borrar «${magnitud}» de «${equipo}». No tiene lecturas; se quita del todo y no se puede deshacer.`;

// El aviso tras retirar, con lo que el servidor dijo. Sin lecturas, ofrece borrarla (quien llama pone la acción).
export function textoRetirada(magnitud: string, r: RespuestaRetiro): string {
  if (!r.cambio) return `${magnitud}: ya estaba retirada.`;
  const lecturas = r.lecturas ?? 0;
  const alertas = r.condiciones_cerradas === 0 ? 'no había alertas abiertas' : r.condiciones_cerradas === 1 ? 'se cerró 1 alerta' : `se cerraron ${cifra(r.condiciones_cerradas)} alertas`;
  return lecturas === 0
    ? `${magnitud}: retirada. No tiene lecturas guardadas; ${alertas}. Puedes borrarla.`
    : `${magnitud}: retirada. Conserva ${cuantasLecturas(lecturas)}; ${alertas}.`;
}

// Una fila de «Retiradas»: desde cuándo y qué conserva.
export const textoRetiradoEn = (c: CanalRetirado, zona: string): string => `retirada el ${fechaHora(c.retirado_en, zona)}`;
export function textoConserva(c: CanalRetirado, zona: string): string {
  if (c.lecturas === 0) return 'sin lecturas';
  const rango = c.primera_lectura !== null && c.ultima_lectura !== null ? ` (del ${dia(c.primera_lectura, zona)} al ${dia(c.ultima_lectura, zona)})` : '';
  return `conserva ${cuantasLecturas(c.lecturas ?? 0)}${rango}`;
}

// Los 409 de estas acciones en palabras de la persona. El de bloqueo optimista trae el `actualizado_en` vigente en el cuerpo; los demás
// (baja, máximo de canales) traen su frase en el mensaje y se muestra tal cual. Un 409 sin mensaje cae en el aviso general.
export function avisoDeCanal(e: unknown): DatosAviso {
  if (e instanceof ErrorApi && e.codigo === 409) {
    const codigo = e.cuerpo.codigo;
    if (codigo === 'canal_con_lecturas') return { tipo: 'conflicto', texto: 'Tiene lecturas guardadas: no se borra. Puedes retirarla.' };
    if (codigo === 'canal_retirado') return { tipo: 'conflicto', texto: 'Otra persona retiró esta magnitud entretanto: se recargó. Vuelve a ofrecerla para editar sus reglas.' };
    if (typeof e.cuerpo.actualizado_en === 'string') return { tipo: 'conflicto', texto: 'Otra persona cambió este canal: se recargó. Vuelve a intentarlo.' };
    const motivo = e.motivos[0];
    if (motivo !== undefined && motivo !== '') return { tipo: 'conflicto', texto: `${motivo.charAt(0).toUpperCase()}${motivo.slice(1)}.` };
  }
  return avisoDeError(e);
}
// ¿Hay que releer la ficha tras este error? Sí cuando lo que se ve ya no es lo que hay (otra persona cambió o retiró el canal).
export const hayQueRecargar = (e: unknown): boolean =>
  e instanceof ErrorApi && e.codigo === 409 && (e.cuerpo.codigo === 'canal_retirado' || e.cuerpo.codigo === 'canal_con_lecturas' || typeof e.cuerpo.actualizado_en === 'string');
