// «Rellenar» una magnitud desde las tramas retenidas (docs/19 §4 AB, punto 4; `rellenar` en `POST /dispositivos/{id}/canales`): el cuerpo
// que se envía, el aviso con las cifras que devuelve el servidor y los topes (429 `relleno_en_curso` / `relleno_ocupado`, 503). Lo comparten
// «Magnitudes que guarda» (Configurar) y «Lo que la trama trae y no se guarda» (TramaSinGuardar): una sola redacción para las dos.
import { ErrorApi, pedir } from './api';
import { avisoDeError, type DatosAviso } from './avisos';
import { fechaHora } from './tiempo';

export interface Relleno { revisadas: number; rellenadas: number; omitidas: number; desde: string | null; hasta: string | null; completo: boolean }
export interface RespuestaCanal { agregada?: boolean; reofrecida?: boolean; relleno?: Relleno | null }
export type AvisoRelleno = DatosAviso & { accion?: { etiqueta: string; alHacer: () => void } };

// Sin `rellenar` el cuerpo es el de siempre ({magnitud}); con `rellenar` lleva `rellenar: true` y, para seguir, `rellenar_hasta` = el `desde` anterior.
export function cuerpoCanal(magnitud: string, rellenar: boolean, hasta: string | null = null): Record<string, unknown> {
  if (!rellenar) return { magnitud };
  return hasta === null ? { magnitud, rellenar: true } : { magnitud, rellenar: true, rellenar_hasta: hasta };
}
export const pedirCanal = (dispositivoId: string, cuerpo: Record<string, unknown>): Promise<RespuestaCanal> =>
  pedir<RespuestaCanal>('POST', `/dispositivos/${encodeURIComponent(dispositivoId)}/canales`, { cuerpo });

const formaRelleno = (r: unknown): r is Relleno =>
  typeof r === 'object' && r !== null && typeof (r as Relleno).revisadas === 'number' && typeof (r as Relleno).rellenadas === 'number' && typeof (r as Relleno).completo === 'boolean';
export const hayMas = (r: Relleno | null | undefined): r is Relleno & { desde: string } => formaRelleno(r) && !r.completo && typeof r.desde === 'string';

// El aviso de éxito en palabras. `nombre` ya viene listo para mostrar («Humedad relativa» o ««rssi»»); `zona`: la del sitio.
// `reofrecida`: la magnitud estaba retirada y se volvió a ofrecer (docs/19 §4 AB, punto 2): dice «vuelta a ofrecer» donde diría «agregada».
export function textoRelleno(nombre: string, agregada: boolean, r: unknown, zona: string, reofrecida = false): string {
  const alta = reofrecida ? 'vuelta a ofrecer' : 'agregada';
  if (!formaRelleno(r)) return agregada ? `${nombre}: ${alta}.` : `${nombre}: el equipo ya la tenía.`;
  const n = r.revisadas;
  const tramas = n === 1 ? '1 trama' : `${n} tramas`;
  const cola = hayMas(r) ? ' Quedan tramas más antiguas por revisar.' : '';
  if (n === 0) return `${nombre}: ${agregada ? `${alta}; ` : ''}no hay tramas retenidas de este equipo.${cola}`;
  if (r.rellenadas === 0) return `${nombre}: ${agregada ? `${alta}; ` : ''}no había nada que rellenar en ${n === 1 ? 'la única trama retenida' : `las ${n} tramas retenidas`}.${cola}`;
  const lecturas = r.rellenadas === 1 ? '1 lectura' : `${r.rellenadas} lecturas`;
  const desde = r.desde === null ? '' : `, desde el ${fechaHora(r.desde, zona)}`;
  return `${nombre}: ${agregada ? `${alta} y rellenada` : 'rellenada'} con ${lecturas} de ${tramas} ${n === 1 ? 'revisada' : 'revisadas'}${desde}.${cola}`;
}

// Los topes del relleno por su código, con los segundos de espera si el servidor los da; lo demás, el aviso de siempre.
export function avisoDeRelleno(e: unknown): DatosAviso {
  if (e instanceof ErrorApi && e.codigo === 429 && (e.cuerpo.codigo === 'relleno_en_curso' || e.cuerpo.codigo === 'relleno_ocupado')) {
    const espera = e.reintentarEnS === null ? 'espera un momento' : `espera ${e.reintentarEnS} s`;
    const que = e.cuerpo.codigo === 'relleno_en_curso' ? 'Ya hay un relleno en curso para este equipo' : 'Hay otros rellenos en curso en el servicio';
    return { tipo: 'espera', texto: `${que}: ${espera} y reintenta.` };
  }
  return avisoDeError(e);
}
