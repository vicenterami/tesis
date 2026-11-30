import {
  BadGatewayException, BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, InternalServerErrorException,
  Logger, NotFoundException, Optional, ServiceUnavailableException,
} from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { POOL } from '../db/db.module.js';
import { ErrorDynsec, ROL_DISPOSITIVO, ROL_PASARELA, ordenBaja, ordenRotacion, ordenesAlta, ordenesAltaDispositivo, ordenesAltaPasarela } from '../broker/dynsec.js';
import { DynsecService } from '../broker/dynsec.service.js';
import { AltaValidada, Formato, MAX_CANALES, Via } from './alta.dto.js';
import { CalibracionValidada } from './calibracion.dto.js';
import { isoUs } from '../db/iso-us.js';
import { registrarEvento, registrarEventos } from '../db/evento.js';
import { errorDeCliente } from '../db/cliente.js';
import { canalRetiradoError, TOPE_CONTEO_LECTURAS } from '../db/canal-retirado.js';
import { generarSecreto, resumirSecreto } from './credenciales.js';
import { FormatoPasarela, PasarelaValidada } from './pasarela.dto.js';
import { AltaDeLote, Catalogos, ChoqueDeLote, ClaveEnLaBase, PasarelaCatalogo, ZonaCatalogo } from './lote.js';
import { EventosService } from '../tiempo-real/eventos.service.js';
import { RecepcionService } from '../recepcion/recepcion.service.js';
import type { ResultadoRelleno } from '../recepcion/relleno.js';

// El COMMIT del lote falló y no se pudo saber si se aplicó (crearLote): no se deshace nada en el broker.
class LoteIncierto extends Error {}
// El `codigo` del 503 de un lote incierto (docs/10 §8.4 punto 67): el panel lo distingue de un 503 definitivo («nada se creó»).
export const CODIGO_LOTE_INCIERTO = 'lote_incierto';
// Un 500, 502 o 503 del lote que sale de aquí es definitivo (se deshizo la transacción o no se abrió): `codigo: nada_creado`, aditivo, para
// que el panel no lo confunda con una respuesta perdida, que sí puede haber creado algo (revisión del 15/11/2026).
export const CODIGO_NADA_CREADO = 'nada_creado';
function nadaCreado(e: HttpException): HttpException {
  const estado = e.getStatus();
  if (estado !== 500 && estado !== 502 && estado !== 503) return e;
  const r = e.getResponse();
  const message = typeof r === 'string' ? r : (r as { message?: unknown }).message;
  return new HttpException({ statusCode: estado, error: e.name, codigo: CODIGO_NADA_CREADO, message }, estado);
}

export interface CanalCreado {
  id: string;
  magnitud: string;
  unidad: string;
  etiqueta: string | null;
  escala_cero: number | null;
  escala_cien: number | null;
}
// Resultado de PATCH /canales/{id} (docs/10 §8.4 punto 51 (ii)): el canal con su calibración vigente y su `actualizado_en` nuevo, en
// ISO 8601 UTC con microsegundos (el que hay que mandar en el próximo cambio).
export interface CanalCalibrado {
  id: string;
  dispositivo_id: string;
  magnitud: string;
  unidad: string;
  etiqueta: string | null;
  escala_cero: number | null;
  escala_cien: number | null;
  actualizado_en: string;
}
// Resultado de POST /dispositivos/{id}/canales: el canal (el nuevo, o el que ya tenía esa magnitud), si se agregó ahora y, si se pidió
// `rellenar`, lo que el relleno hizo (null si no se pidió).
// `reofrecida` (docs/10 §8.4 punto 73 i): la magnitud estaba RETIRADA y esta llamada reactivó la misma fila (con `agregada: true`: ahora está en uso);
// falso en un canal nuevo y en uno que ya estaba en uso.
export interface CanalAgregado { agregada: boolean; reofrecida: boolean; dispositivo_id: string; canal: CanalCreado; relleno: ResultadoRelleno | null }
// Resultado de PATCH /canales/{id} con `retirado` y de DELETE /canales/{id} (docs/10 §8.4 punto 73; docs/19 §4 AB). `cambio`: false si el canal ya
// estaba en el estado pedido (sin UPDATE ni evento). `lecturas` solo al retirar: cuántas conserva; `condiciones_cerradas`: las de umbral que cerró.
export interface CanalRetirado {
  id: string; dispositivo_id: string; magnitud: string; unidad: string; etiqueta: string | null; escala_cero: number | null; escala_cien: number | null;
  retirado_en: string | null; actualizado_en: string; cambio: boolean; lecturas: number | null; condiciones_cerradas: number;
}
export interface CanalBorrado { id: string; dispositivo_id: string; magnitud: string; borrado: true }
// Lo que pide `rellenar` (validarCanalNuevo): `hasta` = «solo tramas anteriores a esta hora» (rellenar_hasta).
export interface PedidoRelleno { hasta?: Date }
interface CanalBloqueado { id: string; dispositivo_id: string; magnitud: string; unidad: string; etiqueta: string | null; escala_cero: number | null; escala_cien: number | null; actualizado_en: string; retirado: boolean }
// Lo que el dispositivo necesita para conectarse, según su vía (docs/10 §3). La credencial aparece aquí UNA vez.
export interface ConexionMqtt {
  via: 'mqtt';
  usuario: string;
  credencial: string;
  topico: string;
  ejemplo: { topico: string; carga: string };
}
export interface ConexionHttp {
  via: 'http';
  token: string;
  nota: string;
}
export interface ConexionLorawan {
  via: 'lorawan';
  pasarela_id: string;
  nota: string;
}
export interface DispositivoCreado {
  id: string;
  id_fisico: string;
  nombre: string;
  estado: 'activo';
  zona_id: string;
  sitio_codigo: string;
  via: Via;
  formato: Formato;
  decodificador: string | null;
  intervalo_esperado_s: number;
  creado_en: string;
  canales: CanalCreado[];
  conexion: ConexionMqtt | ConexionHttp | ConexionLorawan;
}
// Resultado de la baja (docs/10 §3): el dispositivo queda, con historial, pero ya no se le acepta nada.
export interface DispositivoDadoDeBaja {
  id: string;
  id_fisico: string;
  estado: 'baja';
  estado_anterior: 'activo' | 'mantenimiento';
  via: Via;
  credenciales_revocadas: number;
  condiciones_cerradas: number;
  dado_de_baja_en: string;
}
// Resultado de la rotación (docs/10 §3): la credencial nueva se muestra UNA vez; la anterior deja de valer al confirmar.
// Pasarelas (rutas B y C, docs/10 §8.4 punto 47). La conexión trae el puerto con TLS, el usuario, la credencial (una sola vez) y las
// plantillas de tópico del formato declarado, listas para copiar en ChirpStack o en la pasarela Milesight.
export interface ConexionPasarela {
  usuario: string;
  credencial: string;
  puerto: number;
  publica_en: string;
  comandos: string;
  plantillas: Record<string, string>;
  nota: string;
}
export interface PasarelaCreada {
  id: string;
  id_fisico: string;
  nombre: string;
  sitio_codigo: string;
  formato: FormatoPasarela;
  activo: true;
  creado_en: string;
  conexion: ConexionPasarela;
}
export interface PasarelaDadaDeBaja {
  id: string;
  id_fisico: string;
  activo: false;
  credenciales_revocadas: number;
  nodos_sin_pasarela: number;
  dada_de_baja_en: string;
}
export interface CredencialPasarelaRotada {
  id: string;
  id_fisico: string;
  rotada_en: string;
  conexion: ConexionPasarela;
}
export interface PasarelaListada {
  id: string;
  id_fisico: string;
  nombre: string;
  sitio_codigo: string;
  formato: FormatoPasarela;
  activo: boolean;
  nodos: number;
  vista_por_ultima_vez: string | null;
  creado_en: string;
}
interface PasarelaBloqueada { id: string; id_fisico: string; activo: boolean; formato: FormatoPasarela; sitio_codigo: string }

export interface CredencialRotada {
  id: string;
  id_fisico: string;
  via: 'mqtt' | 'http';
  sitio_codigo: string;
  rotada_en: string;
  conexion: ConexionMqtt | ConexionHttp;
}

interface ErrorPg {
  code?: string;
  detail?: string;
  constraint?: string;
  message: string;
}
// La fila que bloquea la baja y la rotación: ninguna otra baja o rotación la toca hasta confirmar (FOR NO KEY UPDATE: las tramas
// y eventos que la referencian por clave foránea siguen entrando; con FOR UPDATE esperaban mientras se esperaba al broker, 15/10).
interface FilaBloqueada {
  id: string;
  id_fisico: string;
  estado: 'activo' | 'mantenimiento' | 'baja';
  via: Via;
  pasarela_id: string | null;
  sitio_codigo: string;
}
type Operacion = 'alta' | 'baja' | 'rotación' | 'calibración' | 'magnitud nueva' | 'retiro de magnitud' | 'borrado de magnitud';

// Operaciones de escritura simultáneas admitidas por proceso (alta, baja o rotación): cada una retiene una conexión del pool
// (de 5, compartido con la recepción de tramas) mientras espera al broker (hasta 5 s). Más que esto, 429: el pool no se agota
// por administrar.
export const MAX_ALTAS_EN_CURSO = 2;

// Aprovisionamiento por API (docs/10 §3 y §8.4 puntos 25, 41 y 42): alta (HU-11), baja y rotación de la credencial. Todo o
// nada: lo de la base va en UNA transacción y la orden al broker se ejecuta dentro de ella, antes de confirmar. Si el broker
// falla, la transacción se deshace; si la base falla al confirmar después de tocar el broker, se deja el broker como estaba
// cuando se puede (alta: se borra el cliente) o se dice qué repetir cuando no (rotación: la clave anterior puede ya no valer).
// Dos operaciones simultáneas sobre el mismo dispositivo: la base las serializa (bloqueo por identificador del disparador de
// la migración 11 en el alta; FOR NO KEY UPDATE de la fila en la baja y la rotación) y la segunda recibe 409 o espera su turno.
@Injectable()
export class AltaService {
  private readonly log = new Logger('alta');
  private enCurso = 0;

  constructor(
    @Inject(POOL) private readonly pool: Pool,
    private readonly dynsec: DynsecService,
    private readonly eventos: EventosService,
    @Optional() private readonly recepcion?: RecepcionService, // el relleno de una magnitud desde las tramas retenidas (docs/10 §8.4 punto 73 (vi))
  ) {}

  // Operaciones de aprovisionamiento en curso (las ve GET /salud, docs/10 §8.4 punto 43).
  get operacionesEnCurso(): number {
    return this.enCurso;
  }

  async crear(a: AltaValidada, usuarioId: string | null = null): Promise<DispositivoCreado> {
    // Sin administración del broker no se abre siquiera la transacción: un dispositivo sin credencial no sirve de nada.
    if (a.via === 'mqtt' && !this.dynsec.disponible) throw this.sinBroker();
    // El secreto y su resumen antes de abrir la transacción. Hasta el 13/11/2026 el resumen era scrypt y, con el pool de hilos ocupado,
    // retenía la transacción más que su idle_in_transaction (15 s; docs/16 §61); desde entonces es SHA-256, síncrono (docs/11 §4).
    const secreto = a.via === 'lorawan' ? null : generarSecreto(); // la pasarela autentica a los lorawan (docs/10 §3)
    const hash = secreto === null ? null : resumirSecreto(secreto);
    const c = await this.tomar();
    let enBroker = false;
    try {
      await this.abrir(c);
      const sitio = await this.sitioDe(c, a);
      // Un nodo lorawan copia el formato de su pasarela (la base exige que sean iguales: migración 15); uno directo trae el suyo.
      const formato: Formato = a.formato ?? sitio.formatoPasarela ?? 'senml';
      const unidades = await this.unidadesDe(c, a);
      const d = await c.query<{ id: string; creado_en: Date }>(
        'INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato, pasarela_id, decodificador) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, creado_en',
        [a.zona_id, a.id_fisico, a.nombre, a.intervalo_esperado_s, a.via, formato, a.pasarela_id, a.decodificador],
      );
      const id = d.rows[0].id;
      const canales: CanalCreado[] = [];
      for (const k of a.canales) {
        const r = await c.query<{ id: string }>(
          'INSERT INTO canal (dispositivo_id, magnitud_codigo, etiqueta, escala_cero, escala_cien) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [id, k.magnitud, k.etiqueta, k.escala_cero, k.escala_cien],
        );
        canales.push({ id: r.rows[0].id, magnitud: k.magnitud, unidad: unidades.get(k.magnitud) ?? '', etiqueta: k.etiqueta, escala_cero: k.escala_cero, escala_cien: k.escala_cien });
      }
      if (hash !== null) await c.query('INSERT INTO credencial (dispositivo_id, hash) VALUES ($1, $2)', [id, hash]); // nunca el secreto
      await registrarEvento(c, {
        dispositivoId: id, tipo: 'alta', usuarioId,
        detalle: { via: a.via, formato, decodificador: a.decodificador, canales: a.canales.map((k) => k.magnitud), origen: 'api' },
      });
      if (a.via === 'mqtt' && secreto !== null) {
        await this.dynsec.ordenar(ordenesAltaDispositivo(a.id_fisico, secreto));
        enBroker = true;
      }
      await c.query('COMMIT');
      this.log.log(`alta: ${a.id_fisico} (${a.via}/${formato}, ${canales.length} canal(es)) en el sitio ${sitio.codigo}`);
      return {
        id, id_fisico: a.id_fisico, nombre: a.nombre, estado: 'activo', zona_id: a.zona_id, sitio_codigo: sitio.codigo, via: a.via,
        formato, decodificador: a.decodificador, intervalo_esperado_s: a.intervalo_esperado_s, creado_en: d.rows[0].creado_en.toISOString(), canales,
        conexion: this.conexion(a.via, a.id_fisico, sitio.codigo, canales, secreto, a.pasarela_id),
      };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      // Se deshace en el broker si la orden se confirmó, o si pudo ejecutarse sin confirmación (sin respuesta, conexión perdida):
      // borrar un cliente que no existe solo devuelve un error inofensivo; dejarlo vivo sería una credencial huérfana.
      if (enBroker || (e instanceof ErrorDynsec && e.ambiguo)) await this.deshacerEnBroker(a.id_fisico);
      throw this.traducir(e, a.id_fisico, 'alta');
    } finally {
      this.soltar(c);
    }
  }

  // Baja (docs/10 §3): `estado = baja`, credenciales desactivadas, condiciones abiertas cerradas (ya nada va a cerrarlas) y
  // evento, en una transacción; el cliente del broker se borra dentro de ella, antes de confirmar. Un cliente que el broker ya
  // no tiene cuenta como borrado (una baja repetida tras un corte deja el mismo estado final). La fila queda: el historial de
  // mediciones y eventos no se pierde, y el filtro 1 manda a cuarentena («dado_de_baja») lo que llegue por otra vía.
  async darDeBaja(id: string, usuarioId: string | null = null): Promise<DispositivoDadoDeBaja> {
    const c = await this.tomar();
    let idFisico = id;
    try {
      await this.abrir(c);
      const d = await this.bloquear(c, id);
      idFisico = d.id_fisico;
      if (d.estado === 'baja') throw new ConflictException(`«${d.id_fisico}» ya está dado de baja`);
      if (d.via === 'mqtt' && !this.dynsec.disponible) throw this.sinBroker();
      await c.query('UPDATE dispositivo SET estado = $2 WHERE id = $1', [id, 'baja']);
      const cred = await c.query('UPDATE credencial SET activa = false WHERE dispositivo_id = $1 AND activa', [id]);
      const cond = await c.query<{ tipo: string }>('UPDATE condicion SET cerrada_en = now() WHERE dispositivo_id = $1 AND cerrada_en IS NULL RETURNING tipo', [id]);
      const ocurrido = await registrarEvento(c, {
        dispositivoId: id, tipo: 'baja', usuarioId,
        detalle: { via: d.via, estado_anterior: d.estado, credenciales_revocadas: cred.rowCount ?? 0, condiciones_cerradas: cond.rowCount ?? 0, origen: 'api' },
      });
      if (d.via === 'mqtt') await this.borrarEnBroker(d.id_fisico);
      await c.query('COMMIT');
      // Después del COMMIT: el panel se entera de cada condición cerrada por la baja (si se deshiciera, no sale ningún aviso).
      for (const k of cond.rows) this.eventos.publicar({ tipo: 'condicion', dispositivo_id: id, condicion: k.tipo as 'umbral', estado: 'cerrada' });
      this.log.log(`baja: ${d.id_fisico} (${d.via}; ${cred.rowCount ?? 0} credencial(es) revocada(s), ${cond.rowCount ?? 0} condición(es) cerrada(s))`);
      return {
        id, id_fisico: d.id_fisico, estado: 'baja', estado_anterior: d.estado, via: d.via, credenciales_revocadas: cred.rowCount ?? 0,
        condiciones_cerradas: cond.rowCount ?? 0, dado_de_baja_en: ocurrido.toISOString(),
      };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      // Nada que deshacer en el broker: si el cliente llegó a borrarse, repetir la baja lo da por borrado y termina bien.
      throw this.traducir(e, idFisico, 'baja');
    } finally {
      this.soltar(c);
    }
  }

  // Rotación (docs/10 §3; RF-45): la credencial perdida no se recupera, se reemplaza. Nueva fila en `credencial` (la anterior
  // queda inactiva), evento, y `setClientPassword` en el broker dentro de la transacción. Si el broker no conoce al cliente
  // (huérfano al revés: la base lo tiene y el broker no), se crea con su rol: rotar es también la reparación. Un corte después
  // de cambiar la clave en el broker deja al dispositivo sin poder entrar con la anterior: el remedio es repetir la rotación.
  async rotarCredencial(id: string, usuarioId: string | null = null): Promise<CredencialRotada> {
    const secreto = generarSecreto(); // y su resumen, antes de la transacción (ver crear)
    const hash = resumirSecreto(secreto);
    const c = await this.tomar();
    let idFisico = id;
    try {
      await this.abrir(c);
      const d = await this.bloquear(c, id);
      idFisico = d.id_fisico;
      if (d.estado === 'baja') throw new ConflictException(`«${d.id_fisico}» está dado de baja: no se rota su credencial`);
      if (d.via === 'lorawan') throw new BadRequestException(['un dispositivo lorawan no tiene credencial propia: lo autentica su pasarela']);
      if (d.via === 'mqtt' && !this.dynsec.disponible) throw this.sinBroker();
      const canales = await this.canalesDe(c, id);
      await c.query('UPDATE credencial SET activa = false WHERE dispositivo_id = $1 AND activa', [id]);
      await c.query('INSERT INTO credencial (dispositivo_id, hash) VALUES ($1, $2)', [id, hash]); // nunca el secreto
      const ocurrido = await registrarEvento(c, { dispositivoId: id, tipo: 'rotacion', usuarioId, detalle: { via: d.via, origen: 'api' } });
      if (d.via === 'mqtt') await this.rotarEnBroker(d.id_fisico, secreto);
      await c.query('COMMIT');
      this.log.log(`rotación: ${d.id_fisico} (${d.via})`);
      return {
        id, id_fisico: d.id_fisico, via: d.via, sitio_codigo: d.sitio_codigo, rotada_en: ocurrido.toISOString(),
        conexion: this.conexion(d.via, d.id_fisico, d.sitio_codigo, canales, secreto, null) as ConexionMqtt | ConexionHttp,
      };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, idFisico, 'rotación');
    } finally {
      this.soltar(c);
    }
  }

  // Calibración de un canal por API (docs/10 §8.4 punto 51 (ii) a (v)), con BLOQUEO OPTIMISTA: el cambio exige el `actualizado_en` que
  // entregó la ficha; si otro lo cambió entretanto (la API, la vía por SQL: el disparador de la migración 05 lo pone en cada UPDATE), 409
  // con la hora del cambio, como hará el panel configurable (docs/19). La fila se lee bloqueada (FOR NO KEY UPDATE: las mediciones que la referencian siguen
  // entrando) para que «antes» sea exactamente lo que el UPDATE reemplaza; el evento `canal_calibrado` va en la misma transacción. Nada
  // guardado se reescribe: el % sale con la escala vigente en la siguiente consulta o lectura (consulta/escala.ts). No pasa por el cupo de
  // las operaciones de aprovisionamiento: no espera al broker y dura lo que dos sentencias. FOR SHARE OF m (TT-12, 23/11/2026): achicar el
  // rango de la magnitud toma FOR NO KEY UPDATE y revisa las calibraciones; así no se cruza con una calibración en curso. La calibración no
  // se valida contra el rango al guardarla: solo al achicarlo (docs/10 §8.4 punto 69 iii).
  async calibrar(id: string, cal: CalibracionValidada, usuarioId: string | null = null): Promise<CanalCalibrado> {
    const c = await this.pool.connect();
    try {
      await this.abrir(c);
      const a = await c.query<CanalBloqueado>(
        `SELECT c.id, c.dispositivo_id, c.magnitud_codigo AS magnitud, m.unidad_canonica AS unidad, c.etiqueta, c.escala_cero, c.escala_cien,
                (c.retirado_en IS NOT NULL) AS retirado, ${isoUs('c.actualizado_en')} AS actualizado_en
           FROM canal c JOIN magnitud m ON m.codigo = c.magnitud_codigo WHERE c.id = $1 FOR NO KEY UPDATE OF c FOR SHARE OF m`,
        [id],
      );
      const antes = a.rows[0];
      if (antes === undefined) throw new NotFoundException('canal no encontrado');
      // Un canal retirado no se calibra (docs/10 §8.4 punto 73): se vuelve a ofrecer primero. Antes del «nada que cambiar»: tampoco un reintento idéntico.
      if (antes.retirado) throw canalRetiradoError(antes.magnitud);
      if (antes.escala_cero === cal.escala_cero && antes.escala_cien === cal.escala_cien) {
        // Nada que cambiar: sin UPDATE ni evento, y actualizado_en sigue siendo el vigente (revisión del 22/10: un reintento idéntico
        // no debe mover la marca ni llenar el rastro).
        await c.query('COMMIT');
        return { id: antes.id, dispositivo_id: antes.dispositivo_id, magnitud: antes.magnitud, unidad: antes.unidad, etiqueta: antes.etiqueta,
                 escala_cero: antes.escala_cero, escala_cien: antes.escala_cien, actualizado_en: antes.actualizado_en };
      }
      const u = await c.query<CanalCalibrado>(
        `UPDATE canal c SET escala_cero = $2, escala_cien = $3 FROM magnitud m
          WHERE c.id = $1 AND c.actualizado_en = $4::timestamptz AND m.codigo = c.magnitud_codigo
          RETURNING c.id, c.dispositivo_id, c.magnitud_codigo AS magnitud, m.unidad_canonica AS unidad, c.etiqueta, c.escala_cero, c.escala_cien,
                    ${isoUs('c.actualizado_en')} AS actualizado_en`,
        [id, cal.escala_cero, cal.escala_cien, cal.actualizado_en],
      );
      const despues = u.rows[0];
      if (despues === undefined) {
        throw new ConflictException({
          statusCode: 409, error: 'Conflict', actualizado_en: antes.actualizado_en,
          message: `alguien lo cambió a las ${antes.actualizado_en.slice(11, 16)} UTC (${antes.actualizado_en}); recarga`,
        });
      }
      await registrarEvento(c, {
        dispositivoId: antes.dispositivo_id, tipo: 'canal_calibrado', usuarioId, detalle: {
          canal_id: id, magnitud: antes.magnitud, antes: { cero: antes.escala_cero, cien: antes.escala_cien },
          despues: { cero: despues.escala_cero, cien: despues.escala_cien }, origen: 'api',
        },
      });
      await c.query('COMMIT');
      this.log.log(`calibración: canal ${id} (${antes.magnitud}) ${antes.escala_cero ?? '—'}/${antes.escala_cien ?? '—'} → ${despues.escala_cero ?? '—'}/${despues.escala_cien ?? '—'}`);
      return despues;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, id, 'calibración');
    } finally {
      c.release();
    }
  }

  // «Agregar una magnitud» a un equipo ya creado (POST /dispositivos/{id}/canales; docs/19 §4 AA; docs/10 §8.4 punto 71 vi): un canal de una
  // magnitud del catálogo, con su evento `canal_alta` y quién, en una transacción; los canales existentes no se tocan. Idempotente: si ya la
  // tiene, responde el canal que hay y `agregada: false`, sin evento. La fila del dispositivo se bloquea (FOR NO KEY UPDATE, como la baja):
  // dos peticiones a la vez se ordenan y el tope de MAX_CANALES no se cruza; una trama que entra a la vez no espera (las inserciones hijas
  // toman FOR KEY SHARE). Con `rellenar` (docs/10 §8.4 punto 73 (vi); docs/19 §4 AB, punto 4), DESPUÉS de confirmar y soltar ese bloqueo, se
  // rellena la magnitud desde las tramas retenidas, tanto si el canal es nuevo como si ya existía: el relleno es largo (tandas de hasta
  // TOPE_RELLENO_MS) y sostener el bloqueo frenaría las bajas y rotaciones del equipo; no hace falta, porque con el canal ya confirmado la
  // recepción guarda lo nuevo y el relleno solo mira lo retenido. Sin `rellenar`, el canal empieza con la próxima trama.
  async agregarCanal(id: string, magnitud: string, usuarioId: string | null = null, relleno?: PedidoRelleno): Promise<CanalAgregado> {
    const base = await this.agregarCanalSinRelleno(id, magnitud, usuarioId);
    if (relleno === undefined) return { ...base, relleno: null };
    if (this.recepcion === undefined) throw new ServiceUnavailableException('el relleno no está disponible');
    const r = await this.recepcion.rellenar(id, magnitud, relleno.hasta);
    // El evento solo si se insertó algo (una repetición que no agrega nada no llena el rastro). Va aparte de las inserciones, que ya están
    // confirmadas por tandas: si el proceso se cortara entre una cosa y la otra, quedan los datos y falta la línea de «Actividad».
    if (r.rellenadas > 0) {
      await registrarEvento(this.pool, {
        dispositivoId: id, tipo: 'canal_rellenado', usuarioId, detalle: {
          canal_id: base.canal.id, magnitud, revisadas: r.revisadas, rellenadas: r.rellenadas, desde: r.desde, hasta: r.hasta, origen: 'api',
        },
      });
      this.log.log(`canal: ${base.dispositivo_id} ${magnitud} rellenado con ${r.rellenadas} lectura(s) de ${r.revisadas} trama(s) retenida(s)`);
    }
    return { ...base, relleno: r };
  }

  private async agregarCanalSinRelleno(id: string, magnitud: string, usuarioId: string | null): Promise<Omit<CanalAgregado, 'relleno'>> {
    const c = await this.pool.connect();
    c.on('error', errorDeCliente);
    try {
      await this.abrir(c);
      const d = await this.bloquear(c, id);
      if (d.estado === 'baja') throw new ConflictException('está dado de baja: no se le agregan magnitudes');
      const m = await c.query<{ unidad: string }>('SELECT unidad_canonica AS unidad FROM magnitud WHERE codigo = $1 FOR SHARE', [magnitud]);
      if (m.rows.length === 0) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message: [`magnitud: «${magnitud}» no está en el catálogo`], errores: [{ campo: 'magnitud', motivo: 'no está en el catálogo (GET /magnitudes)' }] });
      // Todos los canales del equipo, también los retirados: la unicidad (dispositivo, magnitud) obliga a reactivar la misma fila, nunca a insertar otra.
      const todos = await this.canalesDe(c, id, true);
      const ya = todos.find((k) => k.magnitud === magnitud);
      // El máximo cuenta solo los canales EN USO (docs/10 §8.4 punto 73; docs/19 §4 AB, punto 1).
      const enUso = todos.filter((k) => !k.retirado).length;
      if (ya !== undefined && !ya.retirado) {
        await c.query('COMMIT');
        return { agregada: false, reofrecida: false, dispositivo_id: id, canal: soloCanal(ya) };
      }
      if (enUso >= MAX_CANALES) throw new ConflictException(`ya tiene ${MAX_CANALES} canales, el máximo por dispositivo`);
      if (ya !== undefined) {
        // La magnitud estaba retirada: volver a ofrecerla. Se bloquea la fila del canal (como PATCH /canales/{id}): un retiro o una baja a la vez.
        await c.query('SELECT 1 FROM canal WHERE id = $1 FOR NO KEY UPDATE', [ya.id]);
        await c.query('UPDATE canal SET retirado_en = NULL WHERE id = $1', [ya.id]);
        await registrarEvento(c, { dispositivoId: id, tipo: 'canal_reofrecido', usuarioId, detalle: { canal_id: ya.id, magnitud, origen: 'api' } });
        await c.query('COMMIT');
        this.log.log(`canal: ${d.id_fisico} + ${magnitud} (vuelto a ofrecer)`);
        return { agregada: true, reofrecida: true, dispositivo_id: id, canal: soloCanal(ya) };
      }
      const r = await c.query<{ id: string }>(
        'INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2) ON CONFLICT (dispositivo_id, magnitud_codigo) DO NOTHING RETURNING id', [id, magnitud]);
      const canalId = r.rows[0]?.id;
      if (canalId === undefined) throw new ConflictException('otra operación agregó esa magnitud entretanto: recarga'); // no ocurre con el bloqueo
      await registrarEvento(c, { dispositivoId: id, tipo: 'canal_alta', usuarioId, detalle: { canal_id: canalId, magnitud, origen: 'api' } });
      await c.query('COMMIT');
      this.log.log(`canal: ${d.id_fisico} + ${magnitud}`);
      return { agregada: true, reofrecida: false, dispositivo_id: id, canal: { id: canalId, magnitud, unidad: m.rows[0].unidad, etiqueta: null, escala_cero: null, escala_cien: null } };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, id, 'magnitud nueva');
    } finally {
      c.off('error', errorDeCliente);
      c.release();
    }
  }

  // Retirar o volver a ofrecer un canal (PATCH /canales/{id} con `retirado`; docs/10 §8.4 punto 73 i a iv; docs/19 §4 AB, puntos 1 y 2). Retirar es
  // una fecha en el canal, no un borrado: `retirado_en = now()` (volver a ofrecer: NULL), sobre la MISMA fila, con su historia y sus reglas. Al
  // retirar se cierran las condiciones de umbral ABIERTAS de sus reglas (ya no llegará la lectura que las cerraría), cada una con su evento
  // `condicion_cerrada` y el motivo «canal retirado», y se borra la marca de `fuera_de_banda_desde` (la cuenta del retardo empieza de cero al
  // volver); el aviso al canal en vivo sale después del COMMIT, como en cualquier cierre. Idempotente: pedir el estado en que ya está responde
  // `cambio: false`, sin UPDATE ni evento. `actualizado_en` es OPCIONAL: con él, el bloqueo optimista de la ficha (409 si el canal cambió); sin él,
  // el último en llegar gana, porque la acción es su propia inversa y no pierde datos. Orden de bloqueos: primero la fila del dispositivo (como
  // agregar y dar de baja: se ordenan, y una baja no se cruza con esto), después la del canal (FOR NO KEY UPDATE: las lecturas que se guardan en este
  // momento no esperan, pero una condición que se abre sí: alertas.abrir toma FOR SHARE sobre la fila y revisa `retirado_en`).
  async cambiarRetiro(id: string, retirar: boolean, actualizadoEn: string | undefined, usuarioId: string | null = null): Promise<CanalRetirado> {
    const c = await this.pool.connect();
    c.on('error', errorDeCliente);
    let cerradas: { id: string }[] = [];
    let dispositivoId = '';
    try {
      await this.abrir(c);
      const previo = await c.query<{ dispositivo_id: string }>('SELECT dispositivo_id FROM canal WHERE id = $1', [id]);
      if (previo.rows[0] === undefined) throw new NotFoundException('canal no encontrado');
      dispositivoId = previo.rows[0].dispositivo_id;
      const d = await this.bloquear(c, dispositivoId);
      const a = await c.query<CanalBloqueado & { retirado_en: string | null }>(
        `SELECT c.id, c.dispositivo_id, c.magnitud_codigo AS magnitud, m.unidad_canonica AS unidad, c.etiqueta, c.escala_cero, c.escala_cien,
                (c.retirado_en IS NOT NULL) AS retirado, ${isoUs('c.retirado_en')} AS retirado_en, ${isoUs('c.actualizado_en')} AS actualizado_en
           FROM canal c JOIN magnitud m ON m.codigo = c.magnitud_codigo WHERE c.id = $1 FOR NO KEY UPDATE OF c FOR SHARE OF m`,
        [id],
      );
      const antes = a.rows[0];
      if (antes === undefined) throw new NotFoundException('canal no encontrado'); // se borró entre las dos lecturas
      const forma = (x: CanalBloqueado & { retirado_en: string | null }, extra: Pick<CanalRetirado, 'cambio' | 'lecturas' | 'condiciones_cerradas'>): CanalRetirado => ({
        id: x.id, dispositivo_id: x.dispositivo_id, magnitud: x.magnitud, unidad: x.unidad, etiqueta: x.etiqueta, escala_cero: x.escala_cero, escala_cien: x.escala_cien,
        retirado_en: x.retirado_en, actualizado_en: x.actualizado_en, ...extra,
      });
      if (d.estado === 'baja') throw new ConflictException('está dado de baja: no se retiran ni se vuelven a ofrecer sus magnitudes');
      if (antes.retirado === retirar) {
        await c.query('COMMIT');
        return forma(antes, { cambio: false, lecturas: null, condiciones_cerradas: 0 });
      }
      if (actualizadoEn !== undefined && actualizadoEn !== antes.actualizado_en) {
        // Con el valor de la ficha tal cual (microsegundos): se compara en la base, no en JavaScript.
        const igual = await c.query<{ igual: boolean }>('SELECT $1::timestamptz = $2::timestamptz AS igual', [actualizadoEn, antes.actualizado_en]);
        if (igual.rows[0]?.igual !== true) {
          throw new ConflictException({
            statusCode: 409, error: 'Conflict', actualizado_en: antes.actualizado_en,
            message: `alguien lo cambió a las ${antes.actualizado_en.slice(11, 16)} UTC (${antes.actualizado_en}); recarga`,
          });
        }
      }
      let lecturas: number | null = null;
      if (retirar) {
        // Acotado (TOPE_CONTEO_LECTURAS): esta transacción tiene filas bloqueadas y un plazo; no recorre años de historia para dar una cifra.
        const n = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM (SELECT 1 FROM medicion WHERE canal_id = $1 LIMIT $2) x', [id, TOPE_CONTEO_LECTURAS + 1]);
        lecturas = n.rows[0]?.n ?? 0;
        const cc = await c.query<{ id: string }>(
          `UPDATE condicion SET cerrada_en = now()
            WHERE tipo = 'umbral' AND cerrada_en IS NULL AND regla_id IN (SELECT r.id FROM regla_umbral r WHERE r.canal_id = $1) RETURNING id`, [id]);
        cerradas = cc.rows;
        await c.query('UPDATE regla_umbral SET fuera_de_banda_desde = NULL WHERE canal_id = $1 AND fuera_de_banda_desde IS NOT NULL', [id]);
        await c.query('UPDATE canal SET retirado_en = now() WHERE id = $1', [id]);
        await registrarEventos(c, cerradas.map((k) => ({
          dispositivoId, tipo: 'condicion_cerrada', usuarioId, detalle: { tipo: 'umbral', condicion_id: k.id, motivo: 'canal retirado', canal_id: id },
        })));
        await registrarEvento(c, {
          dispositivoId, tipo: 'canal_retirado', usuarioId,
          detalle: { canal_id: id, magnitud: antes.magnitud, lecturas, condiciones_cerradas: cerradas.length, origen: 'api' },
        });
      } else {
        // Volver a ofrecer cuenta para el máximo de canales del equipo, como agregar (docs/19 §4 AB, punto 1).
        const n = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM canal WHERE dispositivo_id = $1 AND retirado_en IS NULL', [dispositivoId]);
        if ((n.rows[0]?.n ?? 0) >= MAX_CANALES) throw new ConflictException(`ya tiene ${MAX_CANALES} canales, el máximo por dispositivo`);
        await c.query('UPDATE canal SET retirado_en = NULL WHERE id = $1', [id]);
        await registrarEvento(c, { dispositivoId, tipo: 'canal_reofrecido', usuarioId, detalle: { canal_id: id, magnitud: antes.magnitud, origen: 'api' } });
      }
      const despues = await c.query<{ retirado_en: string | null; actualizado_en: string }>(
        `SELECT ${isoUs('retirado_en')} AS retirado_en, ${isoUs('actualizado_en')} AS actualizado_en FROM canal WHERE id = $1`, [id]);
      await c.query('COMMIT');
      this.log.log(`canal: ${d.id_fisico} ${antes.magnitud} ${retirar ? `retirado (${(lecturas ?? 0) > TOPE_CONTEO_LECTURAS ? `más de ${TOPE_CONTEO_LECTURAS}` : lecturas} lectura(s) conservada(s), ${cerradas.length} condición(es) cerrada(s))` : 'vuelto a ofrecer'}`);
      cerradas.forEach(() => this.eventos.publicar({ tipo: 'condicion', dispositivo_id: dispositivoId, condicion: 'umbral', estado: 'cerrada' }));
      return forma({ ...antes, ...despues.rows[0] }, { cambio: true, lecturas, condiciones_cerradas: cerradas.length });
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, id, 'retiro de magnitud');
    } finally {
      c.off('error', errorDeCliente);
      c.release();
    }
  }

  // DELETE /canales/{id} (docs/10 §8.4 punto 73 v; docs/19 §4 AB, punto 3): borra un canal SIN lecturas, y solo por fn_borrar_canal_vacio (la aplicación no
  // tiene DELETE sobre `canal`; migración 31). Con lecturas, 409 `canal_con_lecturas`: el panel ofrece retirarlo. Mismo orden de bloqueos que retirar
  // (dispositivo, luego canal): la función vuelve a tomar la fila del canal con FOR UPDATE, que espera a una lectura que se esté guardando. Deja el
  // evento `canal_borrado` con la magnitud en el detalle (la fila ya no existe) y quién.
  async borrarCanal(id: string, usuarioId: string | null = null): Promise<CanalBorrado> {
    const c = await this.pool.connect();
    c.on('error', errorDeCliente);
    try {
      await this.abrir(c);
      const previo = await c.query<{ dispositivo_id: string }>('SELECT dispositivo_id FROM canal WHERE id = $1', [id]);
      if (previo.rows[0] === undefined) throw new NotFoundException('canal no encontrado');
      const dispositivoId = previo.rows[0].dispositivo_id;
      const d = await this.bloquear(c, dispositivoId);
      const a = await c.query<{ magnitud: string }>('SELECT magnitud_codigo AS magnitud FROM canal WHERE id = $1 FOR UPDATE', [id]);
      if (a.rows[0] === undefined) throw new NotFoundException('canal no encontrado');
      if (d.estado === 'baja') throw new ConflictException('está dado de baja: no se le borran magnitudes');
      const f = await c.query<{ borrado: boolean }>('SELECT fn_borrar_canal_vacio($1::uuid) AS borrado', [id]);
      if (f.rows[0]?.borrado !== true) {
        throw new ConflictException({
          statusCode: 409, error: 'Conflict', codigo: 'canal_con_lecturas',
          message: `el canal de «${a.rows[0].magnitud}» tiene lecturas guardadas y no se borra: retíralo (deja de guardarse y de mostrarse, y se conserva lo guardado)`,
        });
      }
      await registrarEvento(c, { dispositivoId, tipo: 'canal_borrado', usuarioId, detalle: { canal_id: id, magnitud: a.rows[0].magnitud, origen: 'api' } });
      await c.query('COMMIT');
      this.log.log(`canal: ${d.id_fisico} ${a.rows[0].magnitud} borrado (sin lecturas)`);
      return { id, dispositivo_id: dispositivoId, magnitud: a.rows[0].magnitud, borrado: true };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      // La segunda guarda: si la función dejara pasar un canal con mediciones, la clave foránea de `medicion` lo rechaza (23503): es el mismo «tiene
      // lecturas», no un «zona o pasarela no existe».
      if ((e as { code?: string }).code === '23503' && (e as { constraint?: string }).constraint === 'fk_medicion_canal') {
        throw new ConflictException({ statusCode: 409, error: 'Conflict', codigo: 'canal_con_lecturas', message: 'el canal tiene lecturas guardadas y no se borra: retíralo (deja de guardarse y de mostrarse, y se conserva lo guardado)' });
      }
      throw this.traducir(e, id, 'borrado de magnitud');
    } finally {
      c.off('error', errorDeCliente);
      c.release();
    }
  }

  // Alta de una pasarela: la misma forma que la de un dispositivo (todo o nada; el cliente del broker nace con su rol en una orden).
  async crearPasarela(p: PasarelaValidada, usuarioId: string | null = null): Promise<PasarelaCreada> {
    if (!this.dynsec.disponible) throw this.sinBroker();
    const secreto = generarSecreto(); // y su resumen, antes de la transacción (ver crear)
    const hash = resumirSecreto(secreto);
    const c = await this.tomar();
    let enBroker = false;
    try {
      await this.abrir(c);
      const s = await c.query<{ codigo: string; activo: boolean }>('SELECT codigo, activo FROM sitio WHERE id = $1', [p.sitio_id]);
      if (s.rows.length === 0) throw new BadRequestException(['sitio_id no existe']);
      if (!s.rows[0].activo) throw new BadRequestException(['el sitio está inactivo']);
      const r = await c.query<{ id: string; creado_en: Date }>(
        'INSERT INTO pasarela (sitio_id, id_fisico, nombre, formato) VALUES ($1, $2, $3, $4) RETURNING id, creado_en',
        [p.sitio_id, p.id_fisico, p.nombre, p.formato],
      );
      const id = r.rows[0].id;
      await c.query('INSERT INTO credencial (pasarela_id, hash) VALUES ($1, $2)', [id, hash]); // nunca el secreto
      await registrarEvento(c, { dispositivoId: null, tipo: 'pasarela_alta', usuarioId, detalle: { pasarela_id: id, id_fisico: p.id_fisico, formato: p.formato, origen: 'api' } });
      await this.dynsec.ordenar(ordenesAltaPasarela(p.id_fisico, secreto));
      enBroker = true;
      await c.query('COMMIT');
      this.log.log(`alta de pasarela: ${p.id_fisico} (${p.formato}) en el sitio ${s.rows[0].codigo}`);
      return {
        id, id_fisico: p.id_fisico, nombre: p.nombre, sitio_codigo: s.rows[0].codigo, formato: p.formato, activo: true,
        creado_en: r.rows[0].creado_en.toISOString(), conexion: this.conexionPasarela(p.formato, s.rows[0].codigo, p.id_fisico, secreto),
      };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      if (enBroker || (e instanceof ErrorDynsec && e.ambiguo)) await this.deshacerEnBroker(p.id_fisico);
      throw this.traducir(e, p.id_fisico, 'alta');
    } finally {
      this.soltar(c);
    }
  }

  // Baja de una pasarela: `activo = false`, credenciales revocadas, evento y cliente borrado del broker, en una transacción. Sus nodos
  // quedan sin quien publique por ellos: el broker borra su cliente y corta la sesión abierta; si algo llegara igual, el filtro 1 lo
  // manda a cuarentena («pasarela inactiva»).
  async darDeBajaPasarela(id: string, usuarioId: string | null = null): Promise<PasarelaDadaDeBaja> {
    const c = await this.tomar();
    let idFisico = id;
    try {
      await this.abrir(c);
      const p = await this.bloquearPasarela(c, id);
      idFisico = p.id_fisico;
      if (!p.activo) throw new ConflictException(`la pasarela «${p.id_fisico}» ya está dada de baja`);
      if (!this.dynsec.disponible) throw this.sinBroker();
      await c.query('UPDATE pasarela SET activo = false WHERE id = $1', [id]);
      const cred = await c.query('UPDATE credencial SET activa = false WHERE pasarela_id = $1 AND activa', [id]);
      const nodos = await c.query<{ n: string }>("SELECT count(*) AS n FROM dispositivo WHERE pasarela_id = $1 AND estado <> 'baja'", [id]);
      const ocurrido = await registrarEvento(c, {
        dispositivoId: null, tipo: 'pasarela_baja', usuarioId, detalle: { pasarela_id: id, id_fisico: p.id_fisico, credenciales_revocadas: cred.rowCount ?? 0, origen: 'api' },
      });
      await this.borrarEnBroker(p.id_fisico);
      await c.query('COMMIT');
      this.log.log(`baja de pasarela: ${p.id_fisico} (${cred.rowCount ?? 0} credencial(es) revocada(s), ${nodos.rows[0].n} nodo(s) sin pasarela)`);
      return {
        id, id_fisico: p.id_fisico, activo: false, credenciales_revocadas: cred.rowCount ?? 0, nodos_sin_pasarela: Number(nodos.rows[0].n),
        dada_de_baja_en: ocurrido.toISOString(),
      };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, idFisico, 'baja');
    } finally {
      this.soltar(c);
    }
  }

  // Rotación de la credencial de una pasarela: la misma que la de un dispositivo (rotar también repara un cliente que falta).
  async rotarPasarela(id: string, usuarioId: string | null = null): Promise<CredencialPasarelaRotada> {
    const secreto = generarSecreto(); // y su resumen, antes de la transacción (ver crear)
    const hash = resumirSecreto(secreto);
    const c = await this.tomar();
    let idFisico = id;
    try {
      await this.abrir(c);
      const p = await this.bloquearPasarela(c, id);
      idFisico = p.id_fisico;
      if (!p.activo) throw new ConflictException(`la pasarela «${p.id_fisico}» está dada de baja: no se rota su credencial`);
      if (!this.dynsec.disponible) throw this.sinBroker();
      await c.query('UPDATE credencial SET activa = false WHERE pasarela_id = $1 AND activa', [id]);
      await c.query('INSERT INTO credencial (pasarela_id, hash) VALUES ($1, $2)', [id, hash]); // nunca el secreto
      const ocurrido = await registrarEvento(c, { dispositivoId: null, tipo: 'pasarela_rotacion', usuarioId, detalle: { pasarela_id: id, id_fisico: p.id_fisico, origen: 'api' } });
      await this.rotarEnBroker(p.id_fisico, secreto, ROL_PASARELA);
      await c.query('COMMIT');
      this.log.log(`rotación de pasarela: ${p.id_fisico}`);
      return { id, id_fisico: p.id_fisico, rotada_en: ocurrido.toISOString(), conexion: this.conexionPasarela(p.formato, p.sitio_codigo, p.id_fisico, secreto) };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw this.traducir(e, idFisico, 'rotación');
    } finally {
      this.soltar(c);
    }
  }

  // Catálogos del alta por lote (docs/10 §8.4 punto 65 iv), leídos una vez para todo el archivo (no una consulta por fila): las zonas de
  // los sitios donde quien carga puede dar de alta (`sitios` null = todos), las magnitudes, las pasarelas de esos sitios, los dispositivos
  // que ya tienen alguno de los id_fisico del archivo y los id_fisico de pasarela (comparten espacio de nombres, migración 11).
  // Los códigos de las recetas de decodificación (TT-12): el lote y la ayuda de la plantilla los leen de la base, no de una lista del código.
  async recetas(): Promise<string[]> {
    return (await this.pool.query<{ codigo: string }>('SELECT codigo FROM receta_decodificacion ORDER BY codigo')).rows.map((x) => x.codigo);
  }

  // El sitio donde el lote crea las zonas que faltan (docs/19 §4 U2; el permiso `ajustes` ya lo exigió el controlador). 404 si no existe o
  // está inactivo.
  async sitioParaZonasNuevas(sitioId: string): Promise<{ id: string; codigo: string; nombre: string }> {
    const s = await this.pool.query<{ id: string; codigo: string; nombre: string }>('SELECT id, codigo, nombre FROM sitio WHERE id = $1 AND activo', [sitioId]);
    if (s.rows.length === 0) throw new NotFoundException('sitio no encontrado');
    return s.rows[0];
  }

  // Cada nombre candidato a zona nueva (lote.ts, candidatasZonasNuevas) con la clave que le da la BASE (lower(btrim()), la del índice
  // uq_zona_sitio_nombre_normalizado) y si esa clave ya existe en el sitio, activa o retirada. La normalización de JS (claveZona) no coincide
  // en todo Unicode: la existencia, y qué candidatas son la misma zona, las decide la base. Una entrada por cada texto recibido.
  async zonasEnLaBase(sitioId: string, nombres: readonly string[]): Promise<Map<string, ClaveEnLaBase>> {
    if (nombres.length === 0) return new Map();
    const r = await this.pool.query<{ n: string; clave: string; existe: boolean }>(
      `SELECT n, lower(btrim(n)) AS clave,
              EXISTS (SELECT 1 FROM zona z WHERE z.sitio_id = $1 AND lower(btrim(z.nombre)) = lower(btrim(n))) AS existe
         FROM unnest($2::text[]) AS n`, [sitioId, nombres]);
    return new Map(r.rows.map((x) => [x.n, { clave: x.clave, existe: x.existe }]));
  }

  async catalogosLote(sitios: string[] | null, idsFisicos: string[]): Promise<Catalogos> {
    const [z, m, p, e, ip, r] = await Promise.all([
      // Las retiradas también (migración 28), marcadas: no reciben altas, pero la fila dice por qué (corregido el 24/11/2026).
      this.pool.query<Omit<ZonaCatalogo, 'retirada'> & { retirada?: boolean }>(
        `SELECT z.id, z.nombre, z.sitio_id, s.codigo AS sitio_codigo, s.nombre AS sitio_nombre, NOT z.activo AS retirada FROM zona z JOIN sitio s ON s.id = z.sitio_id
          WHERE s.activo AND ($1::uuid[] IS NULL OR z.sitio_id = ANY($1::uuid[]))`, [sitios]),
      this.pool.query<{ codigo: string; nombre: string; unidad_canonica: string }>('SELECT codigo, nombre, unidad_canonica FROM magnitud'),
      this.pool.query<PasarelaCatalogo>(
        'SELECT id, id_fisico, sitio_id, activo, formato FROM pasarela WHERE $1::uuid[] IS NULL OR sitio_id = ANY($1::uuid[])', [sitios]),
      // Con el sitio de cada uno: lo de otro sitio no devuelve id ni estado (RF-41), solo «ese identificador ya está en uso en la plataforma» (lote.ts, `ajenos`).
      this.pool.query<{ id: string; id_fisico: string; estado: string; propio: boolean }>(
        `SELECT d.id, d.id_fisico, d.estado, ($2::uuid[] IS NULL OR z.sitio_id = ANY($2::uuid[])) AS propio
           FROM dispositivo d JOIN zona z ON z.id = d.zona_id WHERE d.id_fisico = ANY($1::text[])`, [idsFisicos, sitios]),
      this.pool.query<{ id_fisico: string; propio: boolean }>(
        'SELECT id_fisico, ($2::uuid[] IS NULL OR sitio_id = ANY($2::uuid[])) AS propio FROM pasarela WHERE id_fisico = ANY($1::text[])', [idsFisicos, sitios]),
      this.recetas(),
    ]);
    return {
      zonas: z.rows.map(({ retirada, ...x }) => (retirada === true ? { ...x, retirada: true as const } : x)), magnitudes: new Map(m.rows.map((x) => [x.codigo, { nombre: x.nombre, unidad: x.unidad_canonica }])), pasarelas: p.rows,
      existentes: new Map(e.rows.filter((x) => x.propio).map((x) => [x.id_fisico, { id: x.id, estado: x.estado }])),
      idsDePasarela: new Set(ip.rows.filter((x) => x.propio).map((x) => x.id_fisico)),
      ajenos: new Set([...e.rows, ...ip.rows].filter((x) => !x.propio).map((x) => x.id_fisico)),
      recetas: r,
    };
  }

  // ¿Quedó el lote? Se pregunta por otra conexión y solo cuando el proceso de la base que tenía la transacción ya terminó (revisión del
  // 15/11/2026): la conexión se destruyó y se pide a la base terminar ese proceso; mientras exista, un COMMIT en vuelo todavía podría
  // aplicarse y «no está» no probaría nada. Después se buscan los `id` que devolvió el INSERT de ESTE lote (no los id_fisico: otra
  // petición pudo crear uno de esos identificadores entre tanto): 'todos' = quedó; 'ninguno' = no quedó; null = no se sabe (el proceso no
  // terminó a tiempo, la consulta falló, o están algunos y no todos, que una transacción no deja).
  private async loteQuedo(ids: string[], pid: number | null, esperaMs = 5_000): Promise<'todos' | 'ninguno' | null> {
    try {
      if (pid === null) return null;
      await this.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      for (let t = 0; ; t += 100) {
        const vivo = await this.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid]);
        if (vivo.rows.length === 0) break;
        if (t >= esperaMs) return null;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      const r = await this.pool.query<{ n: string }>('SELECT count(*) AS n FROM dispositivo WHERE id = ANY($1::uuid[])', [ids]);
      const n = Number(r.rows[0]?.n ?? -1);
      return n === ids.length ? 'todos' : n === 0 ? 'ninguno' : null;
    } catch {
      return null;
    }
  }

  // El catálogo de magnitudes (GET /magnitudes, docs/19 §4, N4): código, nombre y unidad canónica. No es de ningún sitio.
  // Alta por lote: las filas válidas en dos sentencias, no N (una con UNNEST que inserta dispositivos, canales y credenciales, y la de
  // los eventos por registrarEventos), en una transacción, y las credenciales de las vías mqtt en el broker antes de confirmar, en tandas de 100 órdenes por
  // mensaje (el plugin las ejecuta en orden; un mensaje con 500 pasaría el tope de paquete del broker). Si el broker o la base fallan,
  // nada queda creado y los clientes que alcanzaron a crearse se borran. Los secretos se generan y se resumen (SHA-256, síncrono: docs/11 §4)
  // antes de abrir la transacción. Hasta el 13/11/2026 el resumen era scrypt, en tandas para no acaparar el pool de hilos (docs/16 §61);
  // ya no hace falta (docs/16 §65). Devuelve, por fila del archivo, el id y la conexión (la credencial, una sola vez).
  async crearLote(altas: readonly AltaDeLote[], usuarioId: string | null): Promise<Map<number, { id: string; credencial: string | null; topico: string | null }>> {
    if (altas.some((x) => x.alta.via === 'mqtt') && !this.dynsec.disponible) throw nadaCreado(this.sinBroker());
    const secretos = altas.map((x) => (x.alta.via === 'lorawan' ? null : generarSecreto()));
    const hashes = secretos.map((k) => (k === null ? null : resumirSecreto(k)));
    const c = await this.tomar();
    const creadosEnBroker: string[] = [];
    let destruida = false;
    try {
      await this.abrir(c);
      // El proceso de la base que lleva esta transacción: si el COMMIT responde con error, se espera a que termine antes de preguntar si quedó.
      const pid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? null;
      // Las pasarelas del lote, bloqueadas en modo compartido hasta confirmar y todavía activas (revisión del 15/11/2026: la FK solo cuida
      // el formato; una pasarela dada de baja entre el cálculo del plan y el INSERT dejaría nodos colgando de ella). Si alguna ya no lo
      // está, es un plan que cambió.
      const pasarelas = [...new Set(altas.map((x) => x.alta.pasarela_id).filter((x): x is string => x !== null))];
      if (pasarelas.length > 0) {
        const activas = await c.query<{ id: string }>('SELECT id FROM pasarela WHERE id = ANY($1::uuid[]) AND activo FOR SHARE', [pasarelas]);
        if (activas.rows.length !== pasarelas.length) throw new ChoqueDeLote();
      }
      // Las zonas existentes del lote, igual (corregido el 24/11/2026): FOR SHARE choca con el FOR NO KEY UPDATE con que PATCH /zonas/{id}
      // retira una zona después de contar sus equipos. Sin esto, la FK del INSERT solo toma FOR KEY SHARE, que no choca, y un retiro
      // concurrente podía dejar equipos en una zona retirada. Si alguna ya no está activa, es un plan que cambió.
      const zonas = [...new Set(altas.map((x) => x.alta.zona_id).filter((z) => !z.startsWith('nueva:')))];
      if (zonas.length > 0) {
        const vivas = await c.query<{ id: string }>('SELECT id FROM zona WHERE id = ANY($1::uuid[]) AND activo FOR SHARE', [zonas]);
        if (vivas.rows.length !== zonas.length) throw new ChoqueDeLote();
      }
      // Las zonas nuevas del lote (docs/19 §4 U2): una por id provisional `nueva:<nombre>`, insertada aquí, con su evento; las filas pasan a
      // su UUID. Si otra petición creó la misma zona entre la vista previa y ahora (23505), es un plan que cambió: el controlador lo recalcula
      // y la persona confirma de nuevo.
      const zonaDe = new Map<string, string>();
      for (const x of altas) {
        const z = x.alta.zona_id;
        if (!z.startsWith('nueva:') || zonaDe.has(z)) continue;
        const nueva = x.zonaNueva;
        if (nueva === undefined) throw new ChoqueDeLote();
        const r = await c.query<{ id: string }>('INSERT INTO zona (sitio_id, nombre) VALUES ($1, $2) RETURNING id', [nueva.sitio_id, nueva.nombre])
          .catch((e: unknown) => { if ((e as { code?: string }).code === '23505') throw new ChoqueDeLote(); throw e; });
        zonaDe.set(z, r.rows[0].id);
        await registrarEvento(c, { dispositivoId: null, tipo: 'zona_alta', usuarioId, detalle: { sitio_id: nueva.sitio_id, zona_id: r.rows[0].id, nombre: nueva.nombre, origen: 'lote' } });
      }
      const zonaReal = (z: string): string => zonaDe.get(z) ?? z;
      const canales = altas.flatMap((x) => x.alta.canales.map((k) => [x.alta.id_fisico, k.magnitud] as const));
      const credenciales = altas.flatMap((x, i) => (hashes[i] === null ? [] : [[x.alta.id_fisico, hashes[i]] as const]));
      const r = await c.query<{ id: string; id_fisico: string; via: string; formato: string }>(
        `WITH d AS (
           INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato, pasarela_id, decodificador)
           SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::int[], $5::text[], $6::text[], $7::uuid[], $8::text[])
           RETURNING id, id_fisico, via, formato),
         k AS (
           INSERT INTO canal (dispositivo_id, magnitud_codigo)
           SELECT d.id, x.magnitud FROM unnest($9::text[], $10::text[]) AS x(id_fisico, magnitud) JOIN d ON d.id_fisico = x.id_fisico
           RETURNING 1),
         cr AS (
           INSERT INTO credencial (dispositivo_id, hash)
           SELECT d.id, x.hash FROM unnest($11::text[], $12::text[]) AS x(id_fisico, hash) JOIN d ON d.id_fisico = x.id_fisico
           RETURNING 1)
         SELECT d.id, d.id_fisico, d.via, d.formato FROM d`,
        [
          altas.map((x) => zonaReal(x.alta.zona_id)), altas.map((x) => x.alta.id_fisico), altas.map((x) => x.alta.nombre),
          altas.map((x) => x.alta.intervalo_esperado_s), altas.map((x) => x.alta.via), altas.map((x) => x.formato),
          altas.map((x) => x.alta.pasarela_id), altas.map((x) => x.alta.decodificador),
          canales.map((x) => x[0]), canales.map((x) => x[1]), credenciales.map((x) => x[0]), credenciales.map((x) => x[1]),
        ],
      );
      // Los eventos, por el ayudante único de db/evento.ts (una sentencia para todas las filas), en la misma transacción.
      await registrarEventos(c, r.rows.map((x) => ({ dispositivoId: x.id, tipo: 'alta', usuarioId, detalle: { via: x.via, formato: x.formato, origen: 'lote' } })));
      const ids = new Map(r.rows.map((x) => [x.id_fisico, x.id]));
      const ordenes = altas.flatMap((x, i) => (x.alta.via === 'mqtt' && secretos[i] !== null ? [{ id_fisico: x.alta.id_fisico, secreto: secretos[i] }] : []));
      for (let i = 0; i < ordenes.length; i += 100) {
        const tanda = ordenes.slice(i, i + 100);
        try {
          await this.dynsec.ordenar(tanda.flatMap((o) => ordenesAltaDispositivo(o.id_fisico, o.secreto)));
          creadosEnBroker.push(...tanda.map((o) => o.id_fisico));
        } catch (e) {
          // Sin respuesta, o una orden rechazada a mitad de la tanda: las anteriores pueden haberse ejecutado. Se borra la tanda entera
          // (borrar un cliente que no existe es un error inofensivo; dejarlo vivo sería una credencial huérfana).
          if (e instanceof ErrorDynsec) creadosEnBroker.push(...tanda.map((o) => o.id_fisico));
          throw e;
        }
      }
      const resultado = new Map(altas.map((x, i) => {
        const codigo = x.sitio_codigo;
        const topico = x.alta.via === 'mqtt' ? `sitio/${codigo}/dispositivo/${x.alta.id_fisico}/<magnitud>` : null;
        return [x.n, { id: ids.get(x.alta.id_fisico) ?? '', credencial: secretos[i] ?? null, topico }] as const;
      }));
      try {
        await c.query('COMMIT');
      } catch (e) {
        // Un COMMIT que falla puede haberse confirmado igual (la conexión se cortó después de que la base lo aplicó; revisión del
        // 15/11/2026). La conexión se destruye (no vuelve al grupo con una transacción quizá abierta) y, por otra, se mira si el lote
        // quedó: si quedó, sus credenciales valen; si no, se deshace en el broker; si no se puede saber, nada se borra y se dice qué revisar.
        this.soltar(c, true);
        destruida = true;
        const quedo = await this.loteQuedo(r.rows.map((x) => x.id), pid);
        if (quedo === 'todos') {
          this.log.warn(`alta por lote: el COMMIT respondió con error pero los ${altas.length} dispositivo(s) quedaron en la base; se dan por creados`);
          return resultado;
        }
        if (quedo === null) throw new LoteIncierto();
        throw e;
      }
      this.log.log(`alta por lote: ${altas.length} dispositivo(s), ${ordenes.length} credencial(es) en el broker`);
      return resultado;
    } catch (e) {
      if (!destruida) await c.query('ROLLBACK').catch(() => undefined);
      if (e instanceof LoteIncierto) {
        // No se borra nada del broker: si el lote quedó, esos clientes son los suyos. Si no quedó, quedan clientes sin dispositivo: se
        // listan aquí (son identificadores, no secretos) para borrarlos a mano.
        this.log.error(`alta por lote: no se pudo saber si ${altas.length} dispositivo(s) quedaron creados; no se tocó el broker. Si no aparecen en el inventario, sus clientes quedaron sin dispositivo: borrarlos con pruebas/broker-cliente.sh --borrar <id> (${creadosEnBroker.join(', ') || 'ninguno creado en el broker'})`);
        throw new ServiceUnavailableException({
          statusCode: 503, error: 'Service Unavailable', codigo: CODIGO_LOTE_INCIERTO,
          message: 'no se pudo confirmar si el lote quedó creado: revisa el inventario. Los que aparezcan quedaron creados y necesitan rotar su credencial (las de esta respuesta no se entregaron); si no aparecen, pudo quedar su usuario en el broker sin dispositivo y el administrador del servidor debe borrarlo (el registro del backend dice cuáles)',
        });
      }
      for (const id of creadosEnBroker) await this.deshacerEnBroker(id);
      // Un 23505 aquí es un identificador que otra petición creó entre la validación y la creación; un 23503 de
      // fk_dispositivo_pasarela_formato, el formato de una pasarela que cambió en el mismo intervalo. Lo que ve solo la base: se deshizo
      // todo y el controlador recalcula y responde `plan_cambio` con el plan nuevo (docs/19 §4, N8).
      const pg = e as ErrorPg;
      if (e instanceof ChoqueDeLote || pg.code === '23505' || (pg.code === '23503' && pg.constraint === 'fk_dispositivo_pasarela_formato')) throw new ChoqueDeLote();
      throw nadaCreado(this.traducir(e, `lote de ${altas.length}`, 'alta'));
    } finally {
      if (!destruida) this.soltar(c);
    }
  }

  // Lista de pasarelas con sus nodos y la última vez vista, derivada de ellos (la recepción no escribe la fila de la pasarela: punto 27).
  // `sitios`: el alcance de quien pregunta (docs/20 §5); null = todos (usuario del sistema).
  async listarPasarelas(sitios: string[] | null = null): Promise<PasarelaListada[]> {
    const r = await this.pool.query<{ id: string; id_fisico: string; nombre: string; sitio_codigo: string; formato: FormatoPasarela; activo: boolean; nodos: string; vista: Date | null; creado_en: Date }>(
      `SELECT p.id, p.id_fisico, p.nombre, s.codigo AS sitio_codigo, p.formato, p.activo, p.creado_en,
              count(d.id) FILTER (WHERE d.estado <> 'baja') AS nodos, max(e.visto_por_ultima_vez) AS vista
         FROM pasarela p JOIN sitio s ON s.id = p.sitio_id
         LEFT JOIN dispositivo d ON d.pasarela_id = p.id LEFT JOIN estado_dispositivo e ON e.dispositivo_id = d.id
        WHERE $1::uuid[] IS NULL OR p.sitio_id = ANY($1::uuid[])
        GROUP BY p.id, s.codigo ORDER BY p.id_fisico`,
      [sitios],
    );
    return r.rows.map((x) => ({
      id: x.id, id_fisico: x.id_fisico, nombre: x.nombre, sitio_codigo: x.sitio_codigo, formato: x.formato, activo: x.activo,
      nodos: Number(x.nodos), vista_por_ultima_vez: x.vista ? x.vista.toISOString() : null, creado_en: x.creado_en.toISOString(),
    }));
  }

  private async bloquearPasarela(c: PoolClient, id: string): Promise<PasarelaBloqueada> {
    const r = await c.query<PasarelaBloqueada>(
      `SELECT p.id, p.id_fisico, p.activo, p.formato, s.codigo AS sitio_codigo
         FROM pasarela p JOIN sitio s ON s.id = p.sitio_id WHERE p.id = $1 FOR NO KEY UPDATE OF p`,
      [id],
    );
    if (r.rows.length === 0) throw new NotFoundException('pasarela no encontrada');
    return r.rows[0];
  }

  private conexionPasarela(formato: FormatoPasarela, codigo: string, idFisico: string, secreto: string): ConexionPasarela {
    const base = `sitio/${codigo}/pasarela/${idFisico}`;
    const plantillas: Record<string, string> = formato === 'chirpstack'
      ? { event_topic: `${base}/{{dev_eui}}/{{event}}`, command_topic: `${base}/{{dev_eui}}/command/{{command}}` }
      // Milesight: el tópico del uplink si se configura en la pasarela, o la línea del puente de Mosquitto si se mantiene el tópico nativo
      // de la pasarela y se reenvía desde otro broker (docs/10 §8.4 punto 47); <app> es el nivel que trae su tópico. Solo los eventos:
      // con device/# se reenviaría también cualquier otro subárbol (comandos), que aquí solo sería cuarentena.
      // Comodín en minúsculas: la UG65 publica «$devEUI» literal y solo sustituye «$deveui» (prueba de campo del 20/10/2026; docs/16 §45).
      : { uplink: `${base}/$deveui/up`, puente_mosquitto: `topic device/+/event/# out 1 application/<app>/ ${base}/` };
    return {
      usuario: idFisico, credencial: secreto, puerto: 8883, publica_en: `${base}/<deveui>/<evento> o ${base}/device/<deveui>/event/<evento>`, comandos: `${base}/<deveui>/command/#`, plantillas,
      nota: 'MQTT sobre TLS con la CA del servidor; la credencial solo se muestra ahora (docs/10 §8.4 punto 47)',
    };
  }

  private async tomar(): Promise<PoolClient> {
    if (this.enCurso >= MAX_ALTAS_EN_CURSO) throw new HttpException(`hay ${MAX_ALTAS_EN_CURSO} operaciones de aprovisionamiento en curso; inténtalo en un momento`, HttpStatus.TOO_MANY_REQUESTS);
    this.enCurso++;
    try {
      const c = await this.pool.connect();
      // Oyente de 'error' mientras está prestado (db/cliente.ts): sin él, una conexión cortada a mitad tumbaba el proceso.
      c.on('error', errorDeCliente);
      return c;
    } catch (e) {
      this.enCurso--;
      throw e;
    }
  }

  // `destruir`: la conexión no vuelve al grupo (pg la cierra). Se usa cuando su estado es dudoso (un COMMIT que respondió con error).
  private soltar(c: PoolClient, destruir = false): void {
    c.off('error', errorDeCliente);
    c.release(destruir ? true : undefined);
    this.enCurso--;
  }

  private async abrir(c: PoolClient): Promise<void> {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '5s'"); // otra operación sobre el mismo dispositivo en curso: esperar poco y avisar
    await c.query("SET LOCAL statement_timeout = '10s'");
    await c.query("SET LOCAL idle_in_transaction_session_timeout = '15s'"); // la espera al broker ocurre ENTRE sentencias: también acotada
  }

  private sinBroker(): HttpException {
    return new ServiceUnavailableException('sin conexión de administración con el broker (MQTT_ADMIN_CLAVE): nada cambió');
  }

  // La fila del dispositivo, bloqueada hasta confirmar: dos bajas o rotaciones a la vez se ordenan, no se cruzan. NO KEY porque
  // ninguna cambia la clave: una inserción hija (trama, evento: FOR KEY SHARE) no espera; con FOR UPDATE esperaba hasta 5 s.
  private async bloquear(c: PoolClient, id: string): Promise<FilaBloqueada> {
    const r = await c.query<FilaBloqueada>(
      `SELECT d.id, d.id_fisico, d.estado, d.via, d.pasarela_id, s.codigo AS sitio_codigo
         FROM dispositivo d JOIN zona z ON z.id = d.zona_id JOIN sitio s ON s.id = z.sitio_id
        WHERE d.id = $1 FOR NO KEY UPDATE OF d`,
      [id],
    );
    if (r.rows.length === 0) throw new NotFoundException('dispositivo no encontrado');
    return r.rows[0];
  }

  // Los canales del equipo. Por omisión solo los EN USO (los que cuentan para el ejemplo de conexión y el máximo); `conRetirados` agrega los retirados,
  // con su marca, para que agregar una magnitud reactive la fila que ya existe (docs/10 §8.4 punto 73).
  private async canalesDe(c: PoolClient, id: string, conRetirados?: false): Promise<CanalCreado[]>;
  private async canalesDe(c: PoolClient, id: string, conRetirados: true): Promise<(CanalCreado & { retirado: boolean })[]>;
  private async canalesDe(c: PoolClient, id: string, conRetirados = false): Promise<(CanalCreado & { retirado: boolean })[]> {
    const r = await c.query<CanalCreado & { retirado: boolean }>(
      `SELECT c.id, c.magnitud_codigo AS magnitud, m.unidad_canonica AS unidad, c.etiqueta, c.escala_cero, c.escala_cien, (c.retirado_en IS NOT NULL) AS retirado
         FROM canal c JOIN magnitud m ON m.codigo = c.magnitud_codigo WHERE c.dispositivo_id = $1 AND ($2::boolean OR c.retirado_en IS NULL) ORDER BY c.magnitud_codigo`,
      [id, conRetirados],
    );
    return r.rows;
  }

  // La zona existe y, si hay pasarela, es del mismo sitio y está activa. Lo que falta aquí es 400: es un dato del cuerpo.
  private async sitioDe(c: PoolClient, a: AltaValidada): Promise<{ id: string; codigo: string; formatoPasarela: Formato | null }> {
    // FOR SHARE de la zona: un retiro en curso (PATCH /zonas/{id}, FOR NO KEY UPDATE) espera a este alta o este alta lo ve retirado.
    const z = await c.query<{ sitio_id: string; codigo: string; activo: boolean }>(
      'SELECT z.sitio_id, s.codigo, z.activo FROM zona z JOIN sitio s ON s.id = z.sitio_id WHERE z.id = $1 FOR SHARE OF z', [a.zona_id]);
    if (z.rows.length === 0) throw new BadRequestException(['zona_id no existe']);
    if (!z.rows[0].activo) throw new BadRequestException(['la zona está retirada: elige otra o vuelve a ofrecerla en Ajustes del sitio → Zonas']);
    const sitio: { id: string; codigo: string; formatoPasarela: Formato | null } = { id: z.rows[0].sitio_id, codigo: z.rows[0].codigo, formatoPasarela: null };
    if (a.pasarela_id !== null) {
      // FOR SHARE: una baja de la pasarela en curso (FOR NO KEY UPDATE) espera a este alta o este alta espera a la baja; sin el
      // bloqueo, un nodo podía quedar asociado a una pasarela recién dada de baja (revisión del 15/10).
      const p = await c.query<{ sitio_id: string; activo: boolean; formato: Formato; id_fisico: string }>(
        'SELECT sitio_id, activo, formato, id_fisico FROM pasarela WHERE id = $1 FOR SHARE', [a.pasarela_id]);
      if (p.rows.length === 0) throw new BadRequestException(['pasarela_id no existe']);
      if (p.rows[0].sitio_id !== sitio.id) throw new BadRequestException([`la pasarela ${p.rows[0].id_fisico} pertenece a otro sitio`]);
      if (!p.rows[0].activo) throw new BadRequestException([`la pasarela ${p.rows[0].id_fisico} está dada de baja`]);
      sitio.formatoPasarela = p.rows[0].formato;
    }
    return sitio;
  }

  // Cada magnitud debe estar en el catálogo (docs/08): el mensaje nombra las desconocidas y las que existen.
  private async unidadesDe(c: PoolClient, a: AltaValidada): Promise<Map<string, string>> {
    const r = await c.query<{ codigo: string; unidad_canonica: string }>('SELECT codigo, unidad_canonica FROM magnitud ORDER BY codigo');
    const unidades = new Map(r.rows.map((m) => [m.codigo, m.unidad_canonica]));
    const desconocidas = a.canales.map((k) => k.magnitud).filter((m) => !unidades.has(m));
    if (desconocidas.length > 0) throw new BadRequestException([`magnitud desconocida: ${desconocidas.join(', ')} (catálogo: ${[...unidades.keys()].join(', ')})`]);
    return unidades;
  }

  private conexion(via: Via, idFisico: string, codigo: string, canales: CanalCreado[], secreto: string | null, pasarelaId: string | null): DispositivoCreado['conexion'] {
    if (via === 'lorawan') return { via: 'lorawan', pasarela_id: pasarelaId ?? '', nota: 'sin credencial propia: lo autentica su pasarela (docs/10 §3)' };
    if (via === 'http') return { via: 'http', token: secreto ?? '', nota: 'token para la recepción por HTTP (tanda posterior); solo se muestra ahora' };
    const primero = canales[0] ?? { magnitud: 'temperatura', unidad: 'Cel' };
    return {
      via: 'mqtt',
      usuario: idFisico,
      credencial: secreto ?? '',
      topico: `sitio/${codigo}/dispositivo/${idFisico}/<magnitud>`,
      ejemplo: { topico: `sitio/${codigo}/dispositivo/${idFisico}/${primero.magnitud}`, carga: JSON.stringify([{ n: primero.magnitud, u: primero.unidad, v: 21.5 }]) },
    };
  }

  // Baja: un cliente que el broker ya no tiene se da por borrado (baja repetida tras un corte; cliente borrado a mano).
  private async borrarEnBroker(idFisico: string): Promise<void> {
    try {
      await this.dynsec.ordenar(ordenBaja(idFisico));
    } catch (e) {
      if (!(e instanceof ErrorDynsec) || e.ambiguo || !/not found/i.test(e.message)) throw e;
      this.log.warn(`baja de ${idFisico}: el broker no tenía ese cliente; se da por borrado`);
    }
  }

  // Rotación: si el broker no conoce al cliente, se crea con su rol (reparación de un huérfano al revés).
  private async rotarEnBroker(idFisico: string, secreto: string, rol: string = ROL_DISPOSITIVO): Promise<void> {
    try {
      await this.dynsec.ordenar(ordenRotacion(idFisico, secreto));
    } catch (e) {
      if (!(e instanceof ErrorDynsec) || e.ambiguo || !/not found/i.test(e.message)) throw e;
      this.log.warn(`rotación de ${idFisico}: el broker no tenía ese cliente; se crea con su rol`);
      await this.dynsec.ordenar(ordenesAlta(idFisico, secreto, rol));
    }
  }

  // La base no confirmó después de crear el cliente en el broker: se borra para no dejar una credencial sin dispositivo. Si
  // tampoco se puede, queda registrado cómo limpiarlo a mano.
  private async deshacerEnBroker(idFisico: string): Promise<void> {
    try {
      await this.dynsec.ordenar(ordenBaja(idFisico));
    } catch (e) {
      this.log.error(`cliente huérfano en el broker: ${idFisico}; borrarlo con pruebas/broker-cliente.sh --borrar ${idFisico} (${(e as Error).message})`);
    }
  }

  private traducir(e: unknown, idFisico: string, op: Operacion): HttpException {
    if (e instanceof HttpException) return e;
    // Después de cambiar la clave en el broker nada la devuelve: la anterior puede ya no valer y la nueva no se mostró.
    const remedio = op === 'rotación' ? '; repetir la rotación: la clave anterior puede haber dejado de valer' : '';
    if (e instanceof ErrorDynsec) {
      if (op === 'alta' && /already exists/i.test(e.message)) {
        this.log.warn(`alta de ${idFisico}: el broker ya tiene ese cliente sin alta en la base (huérfano)`);
        return new ConflictException(`«${idFisico}» ya existe en el broker sin alta en la base: borrarlo con pruebas/broker-cliente.sh --borrar ${idFisico} y repetir`);
      }
      this.log.error(`${op} de ${idFisico}: el broker no aceptó la orden (${e.message})`);
      return new BadGatewayException(`el broker no confirmó la ${op}; nada cambió en la base${e.ambiguo ? remedio : ''}`);
    }
    const pg = e as ErrorPg;
    switch (pg.code) {
      case '23505': // unique_violation: id_fisico en dispositivo, o en pasarela (disparador de la migración 11)
        return new ConflictException(`id_fisico «${idFisico}» ya existe`);
      case '23503': // foreign_key_violation: la zona o la pasarela desaparecieron entre la comprobación y el INSERT
        // …o el formato de la pasarela cambió entre la lectura y el INSERT (fk_dispositivo_pasarela_formato, migración 15).
        if (pg.constraint === 'fk_dispositivo_pasarela_formato') return new ConflictException('el formato de la pasarela cambió durante el alta: repetirla');
        // …o el decodificador no es una receta del catálogo (fk_dispositivo_decodificador, migración 27; TT-12 bloque 5).
        if (pg.constraint === 'fk_dispositivo_decodificador') return new BadRequestException(['decodificador: no es una receta de decodificación del catálogo (GET /recetas-decodificacion)']);
        return new BadRequestException(['zona_id o pasarela_id no existe']);
      case '23514': // check_violation: la base exige algo que el validador no cubrió; el detalle (trae la fila) va al registro, no a la API
        this.log.warn(`${op} de ${idFisico}: la base rechazó la fila (${pg.constraint ?? 'restricción'}): ${pg.detail ?? pg.message}`);
        return new BadRequestException([`la base rechazó la ${op}: no cumple ${pg.constraint ?? 'una restricción'}`]);
      case '22007': // invalid_datetime_format
      case '22008': // datetime_field_overflow (un año o una hora que JavaScript admite y la base no)
      case '22P02': // invalid_text_representation
        return new BadRequestException(['actualizado_en no es una fecha que la base acepte']);
      case '55P03': // lock_not_available
      case '57014': // query_canceled (statement_timeout)
      case '25P03': // idle_in_transaction_session_timeout
        return new ServiceUnavailableException(`otra operación sobre el mismo dispositivo está en curso o la base no responde; reintentar en unos segundos${remedio}`);
      default:
        this.log.error(`${op} de ${idFisico}: ${pg.message}`);
        return new InternalServerErrorException(`no se pudo completar la ${op}; nada cambió en la base${remedio}`);
    }
  }
}

// El canal sin la marca interna de retirado (la forma de CanalCreado).
function soloCanal(k: CanalCreado & { retirado: boolean }): CanalCreado {
  return { id: k.id, magnitud: k.magnitud, unidad: k.unidad, etiqueta: k.etiqueta, escala_cero: k.escala_cero, escala_cien: k.escala_cien };
}
