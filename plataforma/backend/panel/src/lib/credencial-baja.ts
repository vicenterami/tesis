// «Rotar la credencial» y «Dar de baja» en P6 Configurar (docs/19 §4, AB, punto 7): los textos de las confirmaciones y de los avisos, y la
// respuesta de cada ruta del servidor (alta.service.ts: CredencialRotada y DispositivoDadoDeBaja).
import { ErrorApi } from './api';
import { avisoDeError, type DatosAviso } from './avisos';

export interface RespuestaRotacion {
  id: string;
  id_fisico: string;
  via: 'mqtt' | 'http';
  sitio_codigo: string;
  rotada_en: string;
  conexion: Record<string, unknown>;
}
export interface RespuestaBaja {
  id: string;
  id_fisico: string;
  estado: 'baja';
  estado_anterior: 'activo' | 'mantenimiento';
  via: string;
  credenciales_revocadas: number;
  condiciones_cerradas: number;
  dado_de_baja_en: string;
}

export const MOTIVO_LORAWAN = 'un nodo LoRaWAN no tiene credencial propia: lo autentica su pasarela';

export const textoConfirmarRotar = (equipo: string): string =>
  `Vas a rotar la credencial de «${equipo}». La credencial actual deja de valer al confirmar: el equipo no podrá enviar hasta que le cargues la nueva. ` +
  'La nueva se muestra una sola vez. Esto no se deshace.';
export const textoConfirmarBaja = (equipo: string): string =>
  `Vas a dar de baja «${equipo}». Su credencial se revoca y el equipo deja de poder enviar; se cierran sus condiciones abiertas; lo que envíe ` +
  'después queda entre las rechazadas como «dado de baja». Su historial de mediciones se conserva y se puede seguir consultando y exportando. ' +
  'No se puede deshacer desde el panel: no existe «volver a dar de alta».';

const plural = (n: number, uno: string, varios: string): string => (n === 1 ? `1 ${uno}` : `${n} ${varios}`);
export const textoBajaHecha = (equipo: string, r: RespuestaBaja): string =>
  `«${equipo}» quedó dado de baja. Se ${r.credenciales_revocadas === 1 ? 'revocó' : 'revocaron'} ${plural(r.credenciales_revocadas, 'credencial', 'credenciales')} y se ` +
  `${r.condiciones_cerradas === 1 ? 'cerró' : 'cerraron'} ${plural(r.condiciones_cerradas, 'condición abierta', 'condiciones abiertas')}. Su historial se conserva.`;

// Los errores de la rotación (los códigos de alta.controller.ts): 502 y 503 no cambiaron nada y se repiten; sin respuesta no se sabe si cambió.
export function avisoDeRotacion(e: unknown): DatosAviso {
  if (e instanceof ErrorApi) {
    if (e.codigo === 0) return { tipo: 'error', texto: 'No llegó la respuesta del servicio: la credencial anterior puede haber dejado de valer. Repite la rotación para obtener una nueva.' };
    if (e.codigo === 502) return { tipo: 'espera', texto: 'El broker no confirmó la clave nueva: nada cambió y la credencial actual sigue valiendo. Repite la rotación.' };
    if (e.codigo === 503 && e.motivos.length === 0) return { tipo: 'espera', texto: 'El servicio no pudo rotarla ahora: nada cambió. Reintenta en un momento.' };
    if (e.codigo === 409) return { tipo: 'conflicto', texto: `${e.motivos[0] ?? 'Está dado de baja: no se rota su credencial'}. Se relee la pantalla.` };
  }
  return avisoDeError(e);
}
export const reintentableRotar = (e: unknown): boolean => e instanceof ErrorApi && [0, 429, 502, 503].includes(e.codigo);

export function avisoDeBaja(e: unknown): DatosAviso {
  if (e instanceof ErrorApi && e.codigo === 409) return { tipo: 'conflicto', texto: 'Ya estaba dado de baja: se relee la pantalla.' };
  if (e instanceof ErrorApi && (e.codigo === 502 || e.codigo === 503)) return { tipo: 'espera', texto: 'No se pudo dar de baja ahora: nada cambió. Reintenta en un momento.' };
  if (e instanceof ErrorApi && e.codigo === 0) return { tipo: 'error', texto: 'No llegó la respuesta del servicio: no sabemos si se dio de baja. Recarga la pantalla para ver el estado.' };
  return avisoDeError(e);
}
