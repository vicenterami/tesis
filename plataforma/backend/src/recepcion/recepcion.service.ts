import { AvisosAcotados } from '../arranque.js';
import { ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type PoolClient, type QueryConfig } from 'pg';
import { errorDeCliente } from '../db/cliente.js';
import { canalRetiradoError } from '../db/canal-retirado.js';
import { AlertasService } from '../alertas/alertas.service.js';
import { BrokerService } from '../broker/broker.service.js';
import { POOL } from '../db/db.module.js';
import { leerEntero } from '../retencion/retencion.service.js';
import { SupervisionService } from '../supervision/supervision.service.js';
import { EventosService } from '../tiempo-real/eventos.service.js';
import { Adaptador, TramaMalformada } from './adaptadores/adaptador.js';
import { ChirpstackAdaptador } from './adaptadores/chirpstack.adaptador.js';
import { IdentidadNoVerificada } from './adaptadores/lorawan.js';
import { MilesightAdaptador } from './adaptadores/milesight.adaptador.js';
import { PlanoAdaptador } from './adaptadores/plano.adaptador.js';
import { SenmlAdaptador } from './adaptadores/senml.adaptador.js';
import { ContadorCuota, CuotaPorEmisor, inicioDeVentana } from './cuota.js';
import { ContextoTrama, Lectura } from './lectura.js';
import { desvioDePasarela, tiempoPlausible } from './tiempo.js';
import { limpia } from './texto.js';
import { validarLectura } from './validar-lectura.js';
import { Borde, EquipoRetenido, MAX_RELLENOS_EN_CURSO, MAX_TRAMAS_RELLENO, ResultadoRelleno, TANDA_RELLENO, TOPE_RELLENO_MS, ResumenTanda, TopesRelleno, SQL_TRAMAS_RETENIDAS, VENTANA_RECEPCION_S, lecturasDeEnlace, lecturasDeLaMagnitud } from './relleno.js';
import { porcentaje } from '../consulta/escala.js';
import { DestinoClave, resolverDesde } from './adaptadores/mapa-claves.js';
import type { Receta } from './adaptadores/receta.js';
import { CanalEnUso, ClaveSinGuardar, ESPERA_SIN_GUARDAR_MS, FilaRetenida, MAX_SIN_GUARDAR_EN_CURSO, MAX_TRAMAS_SIN_GUARDAR, TOPE_SIN_GUARDAR_MS, magnitudesQueNoVienen, revisarTramas } from './sin-guardar.js';

// Forma del tópico acordada: sitio/<sitio>/dispositivo/<id_fisico>/<magnitud>
const PATRON_TOPICO = /^sitio\/([^/]+)\/dispositivo\/([^/]+)\/([^/]+)$/;
// Tópico de pasarela (rutas B y C, docs/10 §8.4 punto 47): sitio/<sitio>/pasarela/<id_pasarela>/<deveui>/<evento>, o su forma
// nativa sitio/<sitio>/pasarela/<id_pasarela>/device/<deveui>/event/<evento> (16/10): la que deja un puente de Mosquitto al cambiar
// el prefijo application/<app>/ de la pasarela Milesight por el nuestro, porque el puente no reordena tópicos.
const PATRON_PASARELA = /^sitio\/([^/]+)\/pasarela\/([^/]+)\/(?:device\/([^/]+)\/event\/([^/]+)|([^/]+)\/([^/]+))$/;
// Formatos que solo llegan por el tópico de su pasarela (el nodo lorawan los hereda de ella: migración 15).
const FORMATOS_PASARELA = new Set(['milesight', 'chirpstack']);

interface Dispositivo {
  id: string; estado: 'activo' | 'mantenimiento' | 'baja'; formato: string; pasarela_id: string | null; sitio_codigo: string;
  decodificador: string | null; // perfil de decodificación (migración 17)
  ultimo_fcnt: string | null; // bigint: node-postgres lo entrega como texto (cabe en un número: 32 bits)
  // Tope por emisor (migración 19; docs/10 §8.4 punto 53): lo que fija el presupuesto de la hora y los contadores de la hora en curso.
  intervalo_esperado_s: number; canales: number;
  ventana_inicio: Date | null; ventana_lecturas: number; ventana_cuarentena: number; ventana_sobre_tope: number; ventana_omitidas: number;
  // ¿Tiene abierta la condición reloj_desviado? (docs/10 §8.4 punto 54): la trae la misma consulta del filtro 1, así abrir y cerrar
  // escriben solo en la transición, sin una consulta más por trama.
  reloj_desviado: boolean;
  // Catálogo editable (TT-12, docs/10 §8.4 punto 69 v y vi), en la misma consulta y sin memoria: la receta del nodo si tiene una, y los
  // alias solo si su formato es de pasarela. JSON: node-postgres lo entrega ya como objeto, con los int4 como números.
  receta: Receta | null;
  alias: Record<string, DestinoClave> | null;
  // Las magnitudes de los canales declarados (docs/10 §8.4 punto 71): la señal del enlace se suma solo si el nodo declaró `rssi` o `snr`.
  magnitudes: string[] | null;
}
interface Pasarela { id: string; activo: boolean; sitio_codigo: string }
// Dominio cerrado: el mismo CHECK de la migración 19 (antes 09). Agregar un motivo exige migración, no solo código.
type Motivo = 'no_registrado' | 'dado_de_baja' | 'malformada' | 'invalida' | 'tope';
// Lo que se sabe de la trama al rechazarla. dispositivoId solo existe si el filtro 1 pudo atribuirla.
// pasarela: el id_fisico de la pasarela que la publicó (rutas B y C), para el detalle de reloj_desviado (docs/10 §8.4 punto 54).
interface TramaRecibida { topico: string; carga: Buffer; recibidoEn: Date; dispositivoId?: string; origen?: 'mqtt' | 'http'; pasarela?: string }
// Lo que pasó con una trama después del filtro 1 (lo usa la recepción por HTTP para responder; la de MQTT no lo necesita).
// `retiradas`: las magnitudes de la trama cuyo canal está retirado (docs/10 §8.4 punto 73 iii): omitidas, sin cuarentena; no son rechazos.
export interface ResumenTrama { guardadas: number; duplicadas: number; rechazos: string[]; malformada: string | null; repetida: boolean; retiradas: string[] }
// Lo que el filtro 1 de la vía HTTP necesita: el dispositivo, su vía, su estado y la huella de su credencial activa, con el id de esa fila
// de `credencial` (para convertir una huella anterior, docs/10 §8.4 punto 52).
export interface CredencialHttp { id: string; via: string; estado: string; credencial_id: string | null; hash: string | null }
interface Canal { id: string; magnitud: string; unidad_canonica: string; rango_min: number | null; rango_max: number | null; escala_cero: number | null; escala_cien: number | null }

// M1 Recepción + M2 Normalización (pipeline). Los seis filtros: 1 autenticar · 2 analizar · 3 validar ·
// 4 normalizar · 5 alertar (con AlertasService) · 6 supervisar (con SupervisionService).
//
//   trama ─► [1] ¿registrado, activo y en su sitio? ──no──► cuarentena "no_registrado" o "dado_de_baja"
//             │
//             ▼
//           [2] ¿la entiende el adaptador de su formato declarado? ──no──► cuarentena "malformada"
//             │  (senml nativo · plano; milesight y chirpstack, de la pasarela: docs/10 §8.4 punto 47)
//             ▼  lecturas {magnitud, valor, unidad, tiempo}
//           [3] ¿repite el fCnt de la última trama LoRaWAN guardada? ──sí──► se descarta y se anota (no es cuarentena)
//             │  ¿canal declarado? ¿unidad convertible? ¿valor en rango? ──no──► cuarentena "invalida"
//             │
//             ▼
//           [4] convertir a unidad canónica · fijar tiempo · INSERT medicion (hypertable)
//             │  (rechazos de [3] acumulados → UNA fila de cuarentena con todos los porqués)
//             │  (si guardó al menos una lectura, o su único reparo es «canal no declarado» → INSERT trama cruda, RETENCION_TRAMA_DIAS)
//             │
//             ▼
//           [5] umbrales con histéresis → abre/cierra condición "umbral" (AlertasService)
//             │
//             ▼
//           [6] estado_dispositivo.visto_por_ultima_vez = now() · ultimo_fcnt si la trama dejó huella (lectura o trama cruda) · cierra "sin_comunicacion"
//               (corre SIEMPRE tras [1], aunque [2] o [3] hayan mandado la trama a cuarentena)
//               (la APERTURA de "sin_comunicacion" la hace el barrido periódico de SupervisionService)
@Injectable()
export class RecepcionService implements OnModuleInit {
  private readonly log = new Logger('recepcion');
  private readonly avisosImprevistos = new AvisosAcotados();
  // Uno por formato declarado (docs/10 §8.4 puntos 25 y 47): el filtro 2 no adivina, usa el del alta.
  private readonly adaptadores: Map<string, Adaptador>;
  // Tope por emisor (docs/10 §8.4 punto 53): presupuesto de lecturas por hora y cuota de cuarentena, configurables y validados al
  // arrancar como los plazos de retención. Lo que el filtro 1 rechaza no tiene fila de estado: su cuota vive en memoria por emisor.
  private readonly topes: { factor: number; minimo: number; cuarentenaHora: number };
  private readonly cuotaSinAlta = new CuotaPorEmisor();

  constructor(
    @Inject(POOL) private readonly pool: Pool,
    private readonly broker: BrokerService,
    private readonly alertas: AlertasService,
    private readonly supervision: SupervisionService,
    private readonly eventos: EventosService,
    senml: SenmlAdaptador,
    plano: PlanoAdaptador,
    chirpstack: ChirpstackAdaptador,
    milesight: MilesightAdaptador,
    @Optional() config?: ConfigService,
  ) {
    this.adaptadores = new Map<string, Adaptador>([senml, plano, chirpstack, milesight].map((a) => [a.nombre, a]));
    this.topes = {
      factor: leerEntero(config?.get<string>('TOPE_LECTURAS_FACTOR'), { variable: 'TOPE_LECTURAS_FACTOR', porDefecto: 10, minimo: 1 }),
      minimo: leerEntero(config?.get<string>('TOPE_LECTURAS_MINIMO'), { variable: 'TOPE_LECTURAS_MINIMO', porDefecto: 600, minimo: 1 }),
      cuarentenaHora: leerEntero(config?.get<string>('TOPE_CUARENTENA_HORA'), { variable: 'TOPE_CUARENTENA_HORA', porDefecto: 60, minimo: 1 }),
    };
  }

  onModuleInit(): void {
    this.broker.alRecibir((topico, carga) => this.procesar(topico, carga));
  }

  async procesar(topico: string, carga: Buffer): Promise<void> {
    // La hora de llegada se toma ANTES de consultar la base: es la del mensaje, no la del final del pipeline.
    const recibidoEn = new Date();
    const trama: TramaRecibida = { topico, carga, recibidoEn };
    const dePasarela = PATRON_PASARELA.exec(topico);
    if (dePasarela) return this.procesarDePasarela(trama, dePasarela);
    const partes = PATRON_TOPICO.exec(topico);
    if (!partes) {
      // Sin identidad en el tópico, una sola cuota compartida: es ruido, y el broker ya exige credencial para publicar.
      return this.cuarentena(trama, 'malformada',
        'tópico fuera de los dos patrones: sitio/<sitio>/dispositivo/<id>/<magnitud> o sitio/<sitio>/pasarela/<id>/[device/]<deveui>/[event/]<evento>',
        this.cuotaSinAlta.contador('sin-patron', recibidoEn));
    }
    const ctx: ContextoTrama = { topico, idFisico: partes[2], magnitudTopico: partes[3].toLowerCase(), carga, recibidoEn };

    // ── [1] Autenticar: credencial válida (ya la verificó el broker) ≠ dispositivo dado de alta ──
    const dispositivo = await this.buscarDispositivo(ctx.idFisico);
    // Sin credencial la trama ni siquiera llega aquí: la corta el broker (allow_anonymous false + ACL).
    // Llega con credencial válida y sin alta, o con alta dada de baja: la clave vive en el plugin del broker (docs/10 §8.4
    // punto 42) y el alta en la base. Un dado de baja SÍ queda identificado: es la señal de que su clave sigue viva.
    const cuota = this.cuotaSinAlta.contador(`id:${limpia(ctx.idFisico, 64)}`, recibidoEn); // el emisor, por su identificador
    if (!dispositivo) return this.cuarentena(trama, 'no_registrado', `id_fisico=${limpia(ctx.idFisico, 64)} sin alta en la plataforma`, cuota);
    if (dispositivo.estado === 'baja') {
      return this.cuarentena({ ...trama, dispositivoId: dispositivo.id },
        'dado_de_baja', `id_fisico=${limpia(ctx.idFisico, 64)}: revocar su credencial en el broker`, cuota);
    }
    // El sitio del tópico debe ser el registrado (08/10, docs/10 §8.4 punto 24): la ACL acepta cualquiera en ese nivel (`+`),
    // así que lo comprueba el pipeline. Sin esto, un dispositivo podría publicar bajo el sitio de otra sede. No se marca
    // vivo: no pasó el filtro 1.
    if (dispositivo.sitio_codigo !== partes[1]) {
      return this.cuarentena({ ...trama, dispositivoId: dispositivo.id }, 'no_registrado',
        `id_fisico=${ctx.idFisico} está registrado en el sitio «${dispositivo.sitio_codigo}», no en «${limpia(partes[1], 64)}»`, cuota);
    }
    trama.dispositivoId = dispositivo.id;
    await this.filtros2a6(trama, ctx, dispositivo, false); // MQTT no responde al emisor: el resumen no se usa
  }

  // Rutas B y C (docs/10 §8.4 punto 47). Orden del filtro 1: (i) la pasarela registrada, activa y del sitio del tópico, si no
  // cuarentena con cualquier evento (una credencial publicando donde no le corresponde); (ii) un evento distinto de «up» se anota en el
  // registro de depuración y termina, sin escribir en la base (punto 27); (iii) el DevEUI del tópico, en minúsculas, debe
  // ser un nodo asociado a esa pasarela.
  private async procesarDePasarela(trama: TramaRecibida, partes: RegExpExecArray): Promise<void> {
    const [sitio, idPasarela] = [partes[1], partes[2]];
    const deveuiTopico = partes[3] ?? partes[5]; // forma nativa (device/<deveui>/event/<evento>) o la propia (<deveui>/<evento>)
    const evento = partes[4] ?? partes[6];
    const pasarela = await this.buscarPasarela(idPasarela);
    const cuota = this.cuotaSinAlta.contador(`pasarela:${limpia(idPasarela, 64)}`, trama.recibidoEn); // el emisor es la pasarela
    if (!pasarela) return this.cuarentena(trama, 'no_registrado', `pasarela ${limpia(idPasarela, 64)} sin alta en la plataforma`, cuota);
    if (!pasarela.activo) return this.cuarentena(trama, 'no_registrado', `pasarela ${limpia(idPasarela, 64)} inactiva: revocar su credencial en el broker`, cuota);
    if (pasarela.sitio_codigo !== sitio) {
      return this.cuarentena(trama, 'no_registrado',
        `pasarela ${limpia(idPasarela, 64)} está registrada en el sitio «${pasarela.sitio_codigo}», no en «${limpia(sitio, 64)}»`, cuota);
    }
    if (evento !== 'up') {
      // Depuración, no información: ChirpStack emite status, ack y log por cada nodo, y con muchos nodos llenarían el registro.
      this.log.debug(`pasarela ${limpia(idPasarela, 64)}: evento «${limpia(evento)}» de ${limpia(deveuiTopico)} · no se guarda (docs/10 §8.4 punto 47)`);
      return;
    }
    const deveui = deveuiTopico.toLowerCase();
    const nodo = await this.buscarDispositivo(deveui);
    if (!nodo || nodo.pasarela_id !== pasarela.id) {
      return this.cuarentena(trama, 'no_registrado', `DevEUI ${limpia(deveui)} no está asociado a la pasarela ${limpia(idPasarela, 64)}`, cuota);
    }
    if (nodo.estado === 'baja') {
      return this.cuarentena({ ...trama, dispositivoId: nodo.id }, 'dado_de_baja', `DevEUI ${deveui}: dado de baja`, cuota);
    }
    // El nodo y su pasarela son del mismo sitio por el alta; se comprueba igual (defensa en profundidad, revisión del 15/10).
    if (nodo.sitio_codigo !== sitio) {
      return this.cuarentena({ ...trama, dispositivoId: nodo.id }, 'no_registrado', `DevEUI ${deveui} está registrado en el sitio «${nodo.sitio_codigo}», no en «${limpia(sitio, 64)}»`, cuota);
    }
    trama.dispositivoId = nodo.id;
    trama.pasarela = idPasarela;
    const ctx: ContextoTrama = { topico: trama.topico, idFisico: deveui, magnitudTopico: '', carga: trama.carga, deveui, decodificador: nodo.decodificador ?? undefined,
      receta: nodo.receta ?? undefined, resolver: resolverDesde(nodo.alias), recibidoEn: trama.recibidoEn };
    await this.filtros2a6(trama, ctx, nodo, true, cuota);
  }

  // Filtros 2 a 6, comunes a las dos formas de tópico: el dispositivo ya pasó el filtro 1.
  // `cuotaPasarela`: por el tópico de una pasarela, la trama cuyo cuerpo no deja verificar el DevEUI no marca vivo al nodo ni escribe su
  // fila de estado; su cuarentena cuenta en la cuota en memoria de la pasarela, el emisor que sí se autenticó (docs/10 §8.4 punto 53).
  private async filtros2a6(trama: TramaRecibida, ctx: ContextoTrama, dispositivo: Dispositivo, dePasarela: boolean, cuotaPasarela?: ContadorCuota): Promise<ResumenTrama> {
    const { topico, carga, recibidoEn } = trama;
    let malformada: string | null = null;
    const sinLecturas = (): ResumenTrama => ({ guardadas: 0, duplicadas: 0, rechazos: [], malformada, repetida: false, retiradas: [] });
    // ── Tope por emisor (docs/10 §8.4 punto 53): la ventana es la hora del reloj y sus contadores vienen en la fila de estado ──
    // Si la fila es de otra hora, se parte de cero; el filtro 6 escribe los nuevos valores en el mismo INSERT de siempre.
    const ventanaInicio = inicioDeVentana(recibidoEn);
    const mismaVentana = dispositivo.ventana_inicio !== null && dispositivo.ventana_inicio.getTime() === ventanaInicio.getTime();
    const antes = mismaVentana
      ? { lecturas: dispositivo.ventana_lecturas, cuarentena: dispositivo.ventana_cuarentena, sobreTope: dispositivo.ventana_sobre_tope, omitidas: dispositivo.ventana_omitidas }
      : { lecturas: 0, cuarentena: 0, sobreTope: 0, omitidas: 0 };
    const cuota: ContadorCuota = { guardadas: antes.cuarentena, omitidas: antes.omitidas };
    const cuotaSinIdentidad = cuotaPasarela ?? cuota; // cuando el nodo no se marca vivo, la fila de estado no se escribe
    let sobreTope = 0;

    // ── [2] Analizar: el adaptador del formato declarado en el alta la traduce a lecturas (punto 47: no se adivina) ──
    // Una trama que no se entiende va a cuarentena, pero el pipeline NO termina aquí: el dispositivo ya
    // se autenticó, así que el filtro 6 debe marcarlo vivo igual (docs/10 §4: «vivo» es salud del enlace,
    // no calidad del dato; un nodo mal configurado está vivo, no en silencio). Con lecturas vacías, los
    // filtros 3 a 5 simplemente no tienen nada que hacer.
    let lecturas: Lectura[] = [];
    // Un formato de pasarela solo llega por el tópico de su pasarela, y uno directo solo por el del dispositivo.
    const formatoEnSuTopico = FORMATOS_PASARELA.has(dispositivo.formato) === dePasarela;
    const adaptador = formatoEnSuTopico ? this.adaptadores.get(dispositivo.formato) : undefined;
    if (!adaptador) {
      malformada = `formato declarado ${dispositivo.formato}: no se recibe por este tópico`;
      await this.cuarentena(trama, 'malformada', malformada, dePasarela ? cuotaSinIdentidad : cuota);
      // Por el tópico de pasarela sin un adaptador de pasarela nadie verificó el DevEUI: no se marca vivo (§4.1). Hoy lo impide la
      // clave foránea compuesta de la migración 15; esto cierra el camino si esa regla cambiara (defensa en profundidad).
      if (dePasarela) return sinLecturas();
    } else if (!adaptador.reconoce(ctx)) {
      malformada = `formato declarado ${dispositivo.formato}: la trama no tiene esa forma`;
      await this.cuarentena(trama, 'malformada', malformada, dePasarela ? cuotaSinIdentidad : cuota);
      // Por el tópico de pasarela, una trama que ni siquiera tiene la forma no identifica al nodo: no se marca vivo (§4.1).
      if (dePasarela) return sinLecturas();
    } else {
      try {
        lecturas = adaptador.analizar(ctx);
      } catch (e) {
        // Un adaptador solo traduce bytes (no toca la base ni el broker): cualquier error suyo es un problema de la trama o un defecto del
        // adaptador, nunca de infraestructura. Uno que no es TramaMalformada se trata como trama malformada con un motivo genérico (revisión
        // del 15/11/2026: relanzarlo dejaba el mensaje sin confirmar y el broker lo reenviaba sin fin, como pasó con un `n` numérico en
        // SenML). El error real va al registro con su clase, sin su mensaje, que puede traer pedazos de la trama.
        const imprevisto = !(e instanceof TramaMalformada);
        if (imprevisto) {
          // Acotado (revisión del 15/11/2026): una trama repetida que provoca el mismo error no llena el registro; un ERROR por adaptador y
          // clase de error por minuto, con cuántos se callaron.
          const aviso = this.avisosImprevistos.registrar(`adaptador ${adaptador.nombre}: error imprevisto (${e instanceof Error ? e.name : typeof e}); la trama va a cuarentena como malformada`);
          if (aviso !== null) this.log.error(aviso);
        }
        // El contador pudo anotarse antes de fallar (p. ej. data corta): una trama que no se entendió no es «la repetida» (§4.1). Lo mismo la señal.
        ctx.fcnt = undefined;
        ctx.enlace = undefined;
        malformada = `formato declarado ${adaptador.nombre}: ${imprevisto ? 'la trama no se pudo interpretar' : (e).message}`;
        // El cuerpo no deja verificar el DevEUI (otro, ausente o ilegible): no hay certeza de que sea del nodo, no se marca vivo (§4.1).
        // Un error imprevisto por el tópico de pasarela tampoco verificó nada.
        const sinIdentidad = e instanceof IdentidadNoVerificada || (imprevisto && dePasarela);
        await this.cuarentena(trama, 'malformada', malformada, sinIdentidad ? cuotaSinIdentidad : cuota);
        if (sinIdentidad) return sinLecturas();
      }
    }

    // ── [3] Validar: una trama LoRaWAN que repite el contador de trama de la última guardada es la misma trama (docs/10 §4.1) ──
    // Se descarta entera, sin cuarentena; el nodo sí se marca vivo (llegó por su pasarela con su DevEUI verificado). Un contador
    // menor se acepta: vuelve a cero cuando el nodo se une otra vez a la red; y el 0 nunca se compara, porque es la primera trama de
    // cada unión y la sesión anterior pudo terminar también en 0 (revisión del 17/10). Leer, comparar y escribir sin bloqueo basta
    // porque los mensajes se procesan de a uno (decisión 4, BrokerService).
    const repetida = ctx.fcnt !== undefined && ctx.fcnt !== 0 && dispositivo.ultimo_fcnt !== null && Number(dispositivo.ultimo_fcnt) === ctx.fcnt;
    if (repetida) lecturas = [];
    // La señal del enlace (docs/10 §8.4 punto 71): solo con lecturas del sensor y solo lo que el nodo declaró y el sensor no envió.
    let enlace = lecturas.length > 0 ? this.lecturasDeEnlace(ctx, dispositivo, lecturas) : [];

    // ── [3] Validar: ¿cabe la trama en el presupuesto de lecturas de la hora? (tope por emisor, docs/10 §8.4 punto 53) ──
    // Se rechaza entera: una serie a medias confunde más que un hueco. La condición se abre una vez por ventana y la cierra la
    // primera trama que entra dentro del presupuesto en una hora posterior. El dispositivo se marca vivo igual: es volumen, no enlace.
    const tope = this.presupuesto(dispositivo);
    let rechazoTope: string | null = null;
    // Las del enlace cuentan contra el tope, pero nunca hacen rechazar una trama que sin ellas cabía (punto 53 vii; corrección del 25/11/2026):
    // si las del sensor caben y con la señal no, la señal se omite, sin cuarentena, y lo dice la línea de registro de la trama.
    let senalOmitidaPorTope = 0;
    if (enlace.length > 0 && antes.lecturas + lecturas.length <= tope && antes.lecturas + lecturas.length + enlace.length > tope) {
      senalOmitidaPorTope = enlace.length;
      enlace = [];
    }
    if (lecturas.length > 0 && antes.lecturas + lecturas.length + enlace.length > tope) {
      // Lo que trae es lo del sensor; la señal, que no se intenta, se nombra aparte (corrección del 25/11/2026). Sin señal, el texto de antes.
      const trae = lecturas.length;
      const senal = enlace.length > 0 ? ` del sensor (y ${enlace.length} de la señal del enlace, que no se intentan)` : '';
      rechazoTope = `tope de ${tope} lecturas por hora superado: ${antes.lecturas} ya aceptadas desde las ${ventanaInicio.toISOString().slice(11, 16)} UTC y la trama trae ${trae}${senal}; se rechaza entera`;
      await this.cuarentena(trama, 'tope', rechazoTope, cuota);
      sobreTope = 1;
      lecturas = [];
      enlace = [];
      if (antes.sobreTope === 0) {
        await this.supervision.abrirTope(dispositivo.id, ctx.idFisico, { tope, aceptadas: antes.lecturas, trama: trae, ventana: ventanaInicio.toISOString() });
      }
    } else if (!mismaVentana && lecturas.length > 0) {
      // Hora nueva y la trama cabe: si había condición abierta, se cierra (un UPDATE por dispositivo y hora; sin condición no hace nada).
      // Si la hora nueva empezó con tramas sin lecturas, este camino no corre: la cierra el barrido de supervisión (revisión del 17/10).
      await this.supervision.cerrarTope(dispositivo.id, ctx.idFisico, { ventana: ventanaInicio.toISOString(), rechazadas_hora_anterior: dispositivo.ventana_sobre_tope });
    }

    // ── [4] Desvío del reloj de la pasarela (docs/10 §8.4 punto 54; docs/13 regla 18) ──
    // Una marca de pasarela a más de 10 min de la llegada se reemplaza por la hora de recepción (abajo, tiempoPlausible) y abre la
    // condición reloj_desviado del nodo; la primera marca de pasarela plausible la cierra. Solo se escribe en la transición: la
    // consulta del filtro 1 ya dice si estaba abierta.
    if (adaptador?.origenTiempo === 'pasarela' && lecturas.length > 0) {
      const desviada = lecturas.find((l) => desvioDePasarela(l.tiempo, recibidoEn, 'pasarela') !== undefined);
      if (desviada?.tiempo) {
        if (!dispositivo.reloj_desviado) {
          await this.supervision.abrirRelojDesviado(dispositivo.id, ctx.idFisico, {
            pasarela: trama.pasarela ?? null,
            desvio_s: Math.round((desviada.tiempo.getTime() - recibidoEn.getTime()) / 1000),
            marca_pasarela: desviada.tiempo.toISOString(),
          });
        }
      } else if (dispositivo.reloj_desviado && lecturas.some((l) => l.tiempo && tiempoPlausible(l.tiempo, recibidoEn, 'pasarela') === l.tiempo)) {
        await this.supervision.cerrarRelojDesviado(dispositivo.id, ctx.idFisico, { pasarela: trama.pasarela ?? null });
      }
    }

    // ── [3] Validar y [4] Normalizar, lectura por lectura ──
    // Los rechazos se acumulan: una trama con tres lecturas malas deja UNA fila de cuarentena (con su payload
    // una sola vez) y los tres porqués en el detalle, no tres copias del mismo payload.
    const rechazos: string[] = [];
    // Las magnitudes cuyo canal está retirado (docs/10 §8.4 punto 73 iii): la lectura se omite con su motivo propio. NO es un rechazo: no va
    // a cuarentena ni cuenta como tal. Siguen contando contra el presupuesto de la hora (`examinadas`): cada una costó una consulta. Por eso
    // el presupuesto cuenta TODOS los canales del equipo, también los retirados (`buscarDispositivo`): si contara solo los en uso, retirar
    // achicaría el tope mientras el equipo sigue enviando lo mismo, y una trama buena iría a cuarentena por `tope` (corregido el 29/11/2026).
    const retiradas: string[] = [];
    let guardadas = 0;
    let duplicadas = 0;
    // Cuántos de los rechazos son solo «canal no declarado» (docs/10 §8.4 punto 73 viii): la trama se entendió y el equipo no se equivocó.
    let sinDeclarar = 0;
    for (const l of lecturas) {
      const r = await this.guardarLectura(l, ctx, dispositivo, recibidoEn, adaptador);
      if (typeof r === 'object') { rechazos.push(r.rechazo); if (r.sinDeclarar) sinDeclarar++; }
      else if (r === 'duplicada') duplicadas++;
      else if (r === 'retirada') retiradas.push(l.magnitud);
      else guardadas++;
    }
    // ── La señal del enlace, al final y solo si la trama dejó al menos una lectura del sensor (docs/10 §8.4 punto 71) ──
    // Excepción al filtro 3 (docs/10 §4.1): lo que no se guarda NO va a cuarentena; se nombra en la línea de registro de la trama.
    const omitidasEnlace: string[] = [];
    let guardadasEnlace = 0;
    if (guardadas > 0) {
      for (const l of enlace) {
        const r = await this.guardarLectura(l, ctx, dispositivo, recibidoEn, adaptador);
        if (typeof r === 'object') omitidasEnlace.push(r.rechazo);
        else if (r === 'duplicada') duplicadas++;
        else if (r === 'retirada') retiradas.push(l.magnitud); // no ocurre: la señal solo se intenta de los canales en uso (buscarDispositivo)
        else guardadasEnlace++;
      }
    }

    // Contra el presupuesto cuentan las lecturas examinadas, válidas o no: cada una cuesta una consulta (revisión del 17/10). Las de la señal,
    // solo si se intentaron: con ninguna del sensor guardada no se examinan (corrección del 25/11/2026).
    const examinadas = (): number => lecturas.length + (guardadas > 0 ? enlace.length : 0);
    if (rechazos.length) await this.cuarentena(trama, 'invalida', rechazos.join('; '), cuota);
    // Trama cruda aceptada (migración 09): si dejó al menos una lectura nueva (y los dos casos de abajo). Una reentrega duplicada
    // no se vuelve a guardar: su original ya está. Vence a los RETENCION_TRAMA_DIAS (RetencionService).
    // También la que solo trae magnitudes de canales retirados y ningún rechazo (docs/10 §8.4 punto 73 iii y vi; decidido el 27/11/2026): no es
    // inválida, así que no va a cuarentena, pero tampoco se pierde: queda en `trama` para que «volver a ofrecer» con `rellenar` encuentre lo que
    // el equipo siguió enviando, y para que «lo que la trama trae y no se guarda» lo vea y ofrezca volver a ofrecerlo.
    // Y la que el adaptador entendió y cuyo único reparo es que alguna magnitud no tiene canal declarado (punto 73 viii; decidido el
    // 27/11/2026): sigue yendo a las rechazadas, que es donde se lee el porqué, pero esa tabla tiene cupo por hora y un equipo sin canales
    // lo agota; la trama cruda queda además aquí, sin cupo, para que declarar la magnitud después con `rellenar` recupere todo lo enviado.
    // Con una lectura rechazada por otra causa (unidad, rango, hora) no: esa trama sí tiene un error del equipo y va solo a las rechazadas.
    const soloSinDeclarar = rechazos.length > 0 && sinDeclarar === rechazos.length;
    const tramaGuardada = guardadas > 0 || (duplicadas === 0 && (soloSinDeclarar || (retiradas.length > 0 && rechazos.length === 0)));
    if (tramaGuardada) {
      await this.pool.query(
        'INSERT INTO trama (dispositivo_id, recibido_en, topico, payload, adaptador) VALUES ($1, $2, $3, $4, $5)',
        [dispositivo.id, recibidoEn, topico, carga, adaptador?.nombre],
      );
    }

    // ── [6] Supervisar: el dispositivo dio señales de vida; si estaba "sin comunicación", se cierra ──
    // En estado_dispositivo, no en dispositivo: la fila que edita una persona no cambia con cada trama (migración 11).
    // El contador de trama se guarda aquí, DESPUÉS de las lecturas y solo si la trama dejó huella (alguna lectura nueva o ya guardada,
    // migración 17): si el proceso se corta antes, la reentrega vuelve a pasar el filtro 3, la absorbe el índice único de medicion y esa
    // vez sí avanza el contador (docs/10 §4.1). Sin contador en la trama, se borra: la sesión nueva no hereda el de la anterior.
    // Los contadores de la hora (migración 19) van en el mismo INSERT: se suman si la ventana es la misma, se reemplazan si cambió.
    const visto = await this.pool.query<{ visto_por_ultima_vez: Date }>(
      `INSERT INTO estado_dispositivo (dispositivo_id, visto_por_ultima_vez, ultimo_fcnt, ventana_inicio, ventana_lecturas, ventana_cuarentena, ventana_sobre_tope, ventana_omitidas)
       VALUES ($1, now(), $2, $3, $4, $5, $6, $7)
       ON CONFLICT (dispositivo_id) DO UPDATE SET visto_por_ultima_vez = EXCLUDED.visto_por_ultima_vez,
         ultimo_fcnt = CASE WHEN $8 THEN EXCLUDED.ultimo_fcnt ELSE estado_dispositivo.ultimo_fcnt END,
         ventana_inicio = EXCLUDED.ventana_inicio,
         ventana_lecturas = CASE WHEN estado_dispositivo.ventana_inicio = EXCLUDED.ventana_inicio THEN estado_dispositivo.ventana_lecturas + EXCLUDED.ventana_lecturas ELSE EXCLUDED.ventana_lecturas END,
         ventana_cuarentena = CASE WHEN estado_dispositivo.ventana_inicio = EXCLUDED.ventana_inicio THEN estado_dispositivo.ventana_cuarentena + EXCLUDED.ventana_cuarentena ELSE EXCLUDED.ventana_cuarentena END,
         ventana_sobre_tope = CASE WHEN estado_dispositivo.ventana_inicio = EXCLUDED.ventana_inicio THEN estado_dispositivo.ventana_sobre_tope + EXCLUDED.ventana_sobre_tope ELSE EXCLUDED.ventana_sobre_tope END,
         ventana_omitidas = CASE WHEN estado_dispositivo.ventana_inicio = EXCLUDED.ventana_inicio THEN estado_dispositivo.ventana_omitidas + EXCLUDED.ventana_omitidas ELSE EXCLUDED.ventana_omitidas END
       RETURNING visto_por_ultima_vez`,
      [dispositivo.id, ctx.fcnt ?? null, ventanaInicio, examinadas(),
        cuota.guardadas - antes.cuarentena, sobreTope, cuota.omitidas - antes.omitidas, tramaGuardada || duplicadas > 0 || retiradas.length > 0],
    );
    this.eventos.publicar({
      tipo: 'visto', dispositivo_id: dispositivo.id,
      tiempo: visto.rows[0].visto_por_ultima_vez.toISOString(),
    });
    await this.supervision.marcarVivo(dispositivo.id, ctx.idFisico);
    if (repetida) this.log.log(`${ctx.idFisico}: trama repetida (fCnt ${ctx.fcnt}, el de la última guardada) · descartada vía ${adaptador?.nombre}`);
    if (guardadas || duplicadas || retiradas.length > 0) {
      const dup = duplicadas ? ` · ${duplicadas} duplicada(s) ignorada(s)` : '';
      const ret = retiradas.length > 0 ? ` · ${retiradas.length} lectura(s) de canal retirado omitida(s) (sin cuarentena): ${[...new Set(retiradas)].map((m) => limpia(m, 40)).join(', ')}` : '';
      const ign = ctx.ignoradas?.length ? ` · ${ctx.ignoradas.length} clave(s) fuera del mapa: ${ctx.ignoradas.slice(0, 5).join(', ')}` : '';
      const enl = enlace.length ? ` · enlace ${guardadasEnlace}/${enlace.length}` : '';
      const omi = (omitidasEnlace.length ? ` · enlace omitido (sin cuarentena): ${omitidasEnlace.join('; ')}` : '')
        + (senalOmitidaPorTope > 0 ? ` · señal omitida por el tope (${senalOmitidaPorTope} lectura(s) del enlace; las del sensor cabían)` : '');
      this.log.log(`${ctx.idFisico}: ${guardadas}/${lecturas.length} lecturas guardadas vía ${adaptador?.nombre}${dup}${ign}${enl}${omi}${ret}`);
    }
    return { guardadas: guardadas + guardadasEnlace, duplicadas, rechazos: rechazoTope !== null ? [rechazoTope, ...rechazos] : rechazos, malformada, repetida, retiradas };
  }

  // Filtros 3 a 5 para UNA lectura: canal declarado, unidad, rango, INSERT idempotente, evento en vivo y umbral. Devuelve el motivo del
  // rechazo, o si quedó guardada o ya estaba.
  // `'retirada'` (docs/10 §8.4 punto 73 iii): el canal de esa magnitud está retirado; la lectura se omite, sin cuarentena.
  private async guardarLectura(l: Lectura, ctx: ContextoTrama, dispositivo: Dispositivo, recibidoEn: Date, adaptador: Adaptador | undefined): Promise<{ rechazo: string; sinDeclarar?: true } | 'guardada' | 'duplicada' | 'retirada'> {
    const canal = await this.buscarCanal(dispositivo.id, l.magnitud);
    if (!canal) return await this.canalRetirado(dispositivo.id, l.magnitud) ? 'retirada' : { rechazo: `${l.magnitud}: canal no declarado para este dispositivo`, sinDeclarar: true };
    // Unidad, finitud, rango y hora plausible: la misma función que usa el relleno desde las tramas retenidas (validar-lectura.ts).
    const v = validarLectura(l, canal, recibidoEn, adaptador?.origenTiempo);
    if ('rechazo' in v) return v;
    const { valor, tiempo, tiempoDelEmisor } = v;
    // Idempotente: la misma lectura (canal + instante) puede llegar dos veces con QoS 1 —reentrega
    // tras una reconexión, o un nodo que reenvía su cola— y debe contar una sola vez (RF-10).
    // La deduplicación solo tiene sentido si el INSTANTE LO PUSO EL EMISOR. Si la marca no es plausible
    // y se usa la hora de recepción, cada llegada es una lectura distinta por definición: la base pone
    // clock_timestamp() (microsegundos) en vez del Date de JavaScript (milisegundos), porque una ráfaga
    // de tramas en cola se procesa en el mismo milisegundo y colisionaría entre sí (visto el 15/09).
    // recibido_en y origen_tiempo (migración 08): la fila dice de dónde salió `tiempo` y permite medir la
    // deriva del reloj del emisor (recibido_en − tiempo, RF-47). Con origen 'recepcion' esa deriva no
    // significa nada (tiempo lo puso la base microsegundos después): la vista de salud la excluye.
    let r: { rowCount: number | null; rows: { tiempo: Date }[] };
    try {
      r = await this.pool.query<{ tiempo: Date }>(
        `INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo)
         VALUES ($1, COALESCE($2::timestamptz, clock_timestamp()), $3, $4, $5, $6)
         ON CONFLICT (canal_id, tiempo) DO NOTHING
         RETURNING tiempo`,
        [canal.id, tiempoDelEmisor ? tiempo : null, valor, canal.unidad_canonica, recibidoEn,
          tiempoDelEmisor ? adaptador?.origenTiempo : 'recepcion'],
      );
    } catch (e) {
      // 23503: el canal se borró (DELETE /canales/{id}, un canal sin lecturas) entre buscarCanal y este INSERT. La clave foránea lo impide y la
      // lectura se trata como la de un canal que ya no está declarado (migración 31): rechazo normal, no un error que corte el pipeline.
      if ((e as { code?: string }).code === '23503') return { rechazo: `${l.magnitud}: canal no declarado para este dispositivo (se borró mientras llegaba la lectura)`, sinDeclarar: true };
      throw e;
    }
    if (r.rowCount === 0) return 'duplicada'; // ya estaba: no se reevalúa el umbral ni se cuenta como nueva
    // Al panel en vivo (TT-39), ya guardada: el INSERT se confirma solo (sin transacción por trama).
    this.eventos.publicar({
      tipo: 'medicion', dispositivo_id: dispositivo.id, canal_id: canal.id, valor, unidad: canal.unidad_canonica,
      tiempo: r.rows[0].tiempo.toISOString(), // la marca que puso la base, no la de JavaScript
      porcentaje: porcentaje(valor, canal.escala_cero ?? null, canal.escala_cien ?? null),
    });
    // ── [5] Alertar: ¿la medición cruza un umbral de este canal? (en mantenimiento no abre condiciones, RF-22) ──
    await this.alertas.evaluar(dispositivo.id, canal.id, ctx.idFisico, valor, canal.unidad_canonica, dispositivo.estado === 'mantenimiento',
      { tiempo: r.rows[0].tiempo, intervaloS: dispositivo.intervalo_esperado_s });
    return 'guardada';
  }

  // Las lecturas de la señal del enlace (docs/10 §8.4 punto 71): de `ctx.enlace`, las magnitudes que el nodo declaró como canal y que el
  // sensor no envió él mismo (no se mezclan dos orígenes en un canal), con la marca de las lecturas del sensor. Sin canal declarado, ninguna:
  // un nodo sin `rssi` ni `snr` recibe exactamente lo de antes.
  private lecturasDeEnlace(ctx: ContextoTrama, dispositivo: Dispositivo, delSensor: readonly Lectura[]): Lectura[] {
    return lecturasDeEnlace(ctx, dispositivo.magnitudes ?? [], delSensor);
  }

  // ── Vía HTTP (docs/10 §8.4 punto 52): el filtro 1 lo hace la capa HTTP (http/verificacion.ts) con lo que esta consulta entrega ──
  // El dispositivo, su vía, su estado y la huella de su credencial activa (o sin fila si no existe). Corre fuera del cupo de scrypt (que
  // desde el 13/11/2026 solo usan las credenciales anteriores); con tiempo máximo, para que una base colgada no deje peticiones colgadas. pg lo lee de la consulta (`config.query_timeout`,
  // pg 8.23 lib/client.js), aunque sus tipos no lo declaren.
  async credencialHttp(idFisico: string): Promise<CredencialHttp | undefined> {
    const consulta: QueryConfig & { query_timeout: number } = {
      text: `SELECT d.id, d.via, d.estado, c.id AS credencial_id, c.hash FROM dispositivo d
               LEFT JOIN credencial c ON c.dispositivo_id = d.id AND c.activa
              WHERE d.id_fisico = $1 ORDER BY c.creada_en DESC NULLS LAST LIMIT 1`,
      values: [idFisico],
      query_timeout: 5_000,
    };
    const r = await this.pool.query<CredencialHttp>(consulta);
    return r.rows[0];
  }

  // Conversión de una credencial anterior (docs/10 §8.4 punto 52; docs/11 §4): tras verificar el token contra la huella scrypt, la fila
  // pasa a `sha256$…`. Condicionada a que la fila siga activa y con la huella verificada: si entretanto se rotó (la fila quedó inactiva,
  // con su huella intacta) o ya se convirtió, no toca nada, y dos tramas simultáneas escriben el mismo valor (SHA-256 sin sal). Con tiempo
  // máximo, como la consulta de la credencial.
  async convertirCredencial(credencialId: string, anterior: string, nueva: string): Promise<boolean> {
    const sentencia: QueryConfig & { query_timeout: number } = {
      text: 'UPDATE credencial SET hash = $3 WHERE id = $1 AND activa AND hash = $2',
      values: [credencialId, anterior, nueva],
      query_timeout: 5_000,
    };
    const r = await this.pool.query(sentencia);
    return (r.rowCount ?? 0) > 0;
  }

  // La trama ya autenticada: la misma tubería que en MQTT. `magnitud` la usa el formato `plano` (un número solo no dice qué mide).
  // Una trama a la vez por identificador (docs/10 §8.4 punto 53 (iv)): el presupuesto de la hora se decide sobre los contadores que
  // trae la fila de estado, y dos tramas solapadas del mismo dispositivo leerían la misma foto. Por MQTT ya van de a una (decisión 4).
  private readonly enCursoHttp = new Map<string, Promise<ResumenTrama | null>>();
  async procesarHttp(idFisico: string, carga: Buffer, magnitud: string | undefined): Promise<ResumenTrama | null> {
    const recibidoEn = new Date();
    const topico = `/recepcion/${idFisico}`;
    const trabajo = async (): Promise<ResumenTrama | null> => {
      const dispositivo = await this.buscarDispositivo(idFisico); // se lee recién cuando le toca: contadores frescos
      if (!dispositivo || dispositivo.estado === 'baja') return null; // se dio de baja entre la autenticación y aquí
      const trama: TramaRecibida = { topico, carga, recibidoEn, dispositivoId: dispositivo.id, origen: 'http' };
      const ctx: ContextoTrama = { topico, idFisico, magnitudTopico: (magnitud ?? '').toLowerCase(), carga, recibidoEn };
      return this.filtros2a6(trama, ctx, dispositivo, false);
    };
    const anterior = this.enCursoHttp.get(idFisico) ?? Promise.resolve(null);
    const propia = anterior.then(trabajo, trabajo); // después de la anterior, termine como termine
    this.enCursoHttp.set(idFisico, propia);
    try {
      return await propia;
    } finally {
      if (this.enCursoHttp.get(idFisico) === propia) this.enCursoHttp.delete(idFisico);
    }
  }

  // «Lo que la trama trae y no se guarda» (GET /dispositivos/{id}/sin-guardar; docs/10 §8.4 punto 72 i): las MAX_TRAMAS_SIN_GUARDAR tramas
  // más recientes del equipo, entre las aceptadas (`trama`) y las rechazadas (`cuarentena`), releídas con el adaptador, la receta y los alias
  // vigentes (la misma consulta del filtro 1). No escribe nada. undefined si el equipo no existe. Topes, por proceso (correcciones del
  // 25/11/2026): una a la vez (429 sin_guardar_ocupado); una cada ESPERA_SIN_GUARDAR_MS por persona y equipo, contada solo desde una relectura
  // que terminó bien (429 sin_guardar_espera); y un plazo TOTAL de TOPE_SIN_GUARDAR_MS para el trabajo en la base, obtener la conexión
  // incluido: una sola conexión del grupo, en una transacción de solo lectura, con `statement_timeout` = lo que queda del plazo antes de
  // cada sentencia (la base la cancela en el servidor) y sin lanzar la siguiente si ya no queda (503 sin_guardar_tiempo).
  private sinGuardarEnCurso = 0;
  private readonly ultimaRelectura = new Map<string, number>();
  // Desde el 27/11/2026 (docs/19 §4 AB, puntos 5c y 5d): las claves de una magnitud RETIRADA que el equipo sigue enviando llevan `retirada` y el
  // `canal_id`; y `no_vienen` lista los canales en uso que NINGUNA de las tramas entendidas trae (vacía si no se entendió ninguna).
  async sinGuardar(dispositivoId: string, quien: string): Promise<{ revisadas: number; claves: ClaveSinGuardar[]; no_vienen: CanalEnUso[] } | undefined> {
    const inicio = Date.now();
    const llave = `${quien}|${dispositivoId}`;
    const anterior = this.ultimaRelectura.get(llave);
    if (anterior !== undefined && inicio - anterior < ESPERA_SIN_GUARDAR_MS) {
      throw demasiadas('sin_guardar_espera', 'acabas de revisar las tramas de este equipo', Math.ceil((ESPERA_SIN_GUARDAR_MS - (inicio - anterior)) / 1000));
    }
    if (this.sinGuardarEnCurso >= MAX_SIN_GUARDAR_EN_CURSO) throw demasiadas('sin_guardar_ocupado', 'otra revisión de tramas está en curso', 5);
    this.sinGuardarEnCurso++;
    const limite = inicio + TOPE_SIN_GUARDAR_MS;
    const restante = (): number => {
      const ms = limite - Date.now();
      if (ms <= 0) throw tiempoVencido();
      return ms;
    };
    let c: PoolClient | undefined;
    let abierta = false;
    try {
      c = await conPlazo(this.pool.connect(), restante());
      c.on('error', errorDeCliente);
      await c.query('BEGIN READ ONLY');
      abierta = true;
      const cliente = c;
      const q = async <T extends object>(text: string, values: unknown[] = []) => {
        await cliente.query(`SET LOCAL statement_timeout = '${restante()}ms'`);
        return cliente.query<T>(text, values);
      };
      const id = await q<{ id_fisico: string }>('SELECT id_fisico FROM dispositivo WHERE id = $1', [dispositivoId]);
      const d = id.rows[0] === undefined ? undefined : await this.buscarDispositivo(id.rows[0].id_fisico, { query: q } as unknown as Pick<Pool, 'query'>);
      let r: { revisadas: number; claves: ClaveSinGuardar[]; no_vienen: CanalEnUso[] } | undefined;
      if (d !== undefined) {
        const filas = await q<FilaRetenida>(
          `SELECT payload, topico, recibido_en FROM (
             (SELECT payload, topico, recibido_en FROM trama WHERE dispositivo_id = $1 ORDER BY recibido_en DESC LIMIT $2)
             UNION -- sin ALL: la trama que está en las dos tablas (docs/10 §8.4 punto 73 viii) cuenta una vez entre las más recientes
             (SELECT payload_crudo, topico, recibido_en FROM cuarentena WHERE dispositivo_id = $1 ORDER BY recibido_en DESC LIMIT $2)) u
            ORDER BY recibido_en DESC LIMIT $2`, [dispositivoId, MAX_TRAMAS_SIN_GUARDAR]);
        const catalogo = await q<{ codigo: string }>('SELECT codigo FROM magnitud');
        // Los canales del equipo, en uso y retirados, en UNA consulta: los retirados marcan las claves; los en uso, lo que «no viene».
        const canales = await q<{ canal_id: string; magnitud: string; nombre: string; retirado: boolean }>(
          `SELECT c.id AS canal_id, c.magnitud_codigo AS magnitud, m.nombre, (c.retirado_en IS NOT NULL) AS retirado
             FROM canal c JOIN magnitud m ON m.codigo = c.magnitud_codigo WHERE c.dispositivo_id = $1 ORDER BY c.magnitud_codigo`, [dispositivoId]);
        const rev = revisarTramas(filas.rows, {
          formato: d.formato, idFisico: id.rows[0].id_fisico, declaradas: d.magnitudes ?? [], catalogo: new Set(catalogo.rows.map((m) => m.codigo)),
          decodificador: d.decodificador, receta: d.receta, alias: d.alias,
          retiradas: new Map(canales.rows.filter((k) => k.retirado).map((k) => [k.magnitud, k.canal_id])),
        }, this.adaptadores);
        const enUso = canales.rows.filter((k) => !k.retirado).map(({ canal_id, magnitud, nombre }) => ({ canal_id, magnitud, nombre }));
        r = { revisadas: filas.rows.length, claves: rev.claves, no_vienen: magnitudesQueNoVienen(enUso, rev) };
      }
      await c.query('COMMIT');
      abierta = false;
      if (r !== undefined) {
        // La espera la consume solo una relectura que terminó bien (un 404, un 503 o un 500 no).
        const ahora = Date.now();
        if (this.ultimaRelectura.size > 1000) for (const [k, t] of this.ultimaRelectura) if (ahora - t >= ESPERA_SIN_GUARDAR_MS) this.ultimaRelectura.delete(k);
        this.ultimaRelectura.set(llave, ahora);
      }
      return r;
    } catch (e) {
      if (abierta) await c?.query('ROLLBACK').catch(() => undefined);
      if ((e as { code?: string }).code === '57014') throw tiempoVencido();
      throw e;
    } finally {
      this.sinGuardarEnCurso--;
      c?.off('error', errorDeCliente);
      c?.release();
    }
  }

  // Rellenar una magnitud desde las tramas retenidas (POST /dispositivos/{id}/canales con `rellenar`; docs/10 §8.4 punto 73 (vi) y (vii);
  // docs/19 §4 AB, punto 4). Vuelve a leer las tramas y las rechazadas retenidas del equipo, de la más reciente a la más antigua y por tandas,
  // y de cada una inserta en `medicion` las lecturas de ESA magnitud (las del adaptador y, si es rssi o snr, las del enlace) que pasan la
  // misma validación de la recepción (validar-lectura.ts). Cada una lleva la hora de recepción de su trama en `recibido_en` y, como hora del
  // dato, la del emisor si es plausible y, si no, esa misma: una hora ESTABLE (la recepción usa clock_timestamp()), que con la unicidad de
  // (canal, tiempo) hace el relleno repetible sin duplicar. No publica al canal en vivo, no evalúa umbrales, no toca `estado_dispositivo`
  // (ni visto, ni contador de trama, ni el presupuesto por hora) y no escribe en `cuarentena`.
  //
  // Concurrencia: cada tanda es su propia transacción corta (leer, insertar, confirmar), sin bloquear la fila del dispositivo: la recepción
  // sigue guardando. El canal ya está confirmado cuando esto corre, así que una trama nueva se guarda en vivo y el relleno la ve (o no) sin
  // duplicarla: o comparten hora del emisor (ON CONFLICT) o el mismo `recibido_en` (NOT EXISTS de abajo). Dos personas a la vez: una por
  // dispositivo en este proceso (429); entre procesos, el índice único absorbe lo repetido. Cortado a la mitad: lo confirmado queda y lo
  // demás se repite sin efecto (misma hora, mismo valor). Un tope de tramas o de tiempo deja `completo: false`.
  private rellenosEnCurso = new Set<string>();
  async rellenar(dispositivoId: string, magnitud: string, hasta?: Date, topes: TopesRelleno = {}): Promise<ResultadoRelleno> {
    const maxTramas = topes.maxTramas ?? MAX_TRAMAS_RELLENO;
    const porTanda = topes.tanda ?? TANDA_RELLENO;
    const plazoMs = topes.ms ?? TOPE_RELLENO_MS;
    if (this.rellenosEnCurso.has(dispositivoId)) throw demasiadas('relleno_en_curso', 'ya se está rellenando este equipo', 5);
    if (this.rellenosEnCurso.size >= MAX_RELLENOS_EN_CURSO) throw demasiadas('relleno_ocupado', 'hay otros rellenos en curso', 5);
    this.rellenosEnCurso.add(dispositivoId);
    const limite = Date.now() + plazoMs;
    let c: PoolClient | undefined;
    try {
      c = await conPlazo(this.pool.connect(), plazoMs);
      c.on('error', errorDeCliente);
      const cliente = c;
      const id = await cliente.query<{ id_fisico: string }>('SELECT id_fisico FROM dispositivo WHERE id = $1', [dispositivoId]);
      if (id.rows[0] === undefined) throw new NotFoundException('dispositivo no encontrado');
      const d = await this.buscarDispositivo(id.rows[0].id_fisico);
      if (d === undefined) throw new NotFoundException('dispositivo no encontrado');
      if (d.estado === 'baja') throw new ConflictException('está dado de baja: no se rellena');
      const canal = await this.buscarCanal(dispositivoId, magnitud);
      if (canal === undefined) {
        // Un canal retirado no se rellena (docs/10 §8.4 punto 73): se vuelve a ofrecer primero (POST con `rellenar: true` lo hace en un paso).
        if (await this.canalRetirado(dispositivoId, magnitud)) throw canalRetiradoError(magnitud);
        throw new NotFoundException(`el dispositivo no tiene un canal de «${magnitud}»`);
      }
      const adaptador = this.adaptadores.get(d.formato);
      const equipo = { formato: d.formato, idFisico: id.rows[0].id_fisico, declaradas: d.magnitudes ?? [], decodificador: d.decodificador, receta: d.receta, alias: d.alias };
      const resolver = resolverDesde(d.formato === 'chirpstack' || d.formato === 'milesight' ? d.alias : null);
      const r: ResultadoRelleno = { revisadas: 0, rellenadas: 0, omitidas: 0, desde: null, hasta: null, completo: true };
      let cursor: Date | null = hasta ?? null;
      let leidasTotal = 0; // filas leídas (el tope se cuenta sobre ellas); `revisadas` cuenta tramas distintas
      let borde: Borde | null = null; // lo ya revisado en la hora del corte: la tanda siguiente lo relee y lo descarta
      while (adaptador !== undefined) {
        if (leidasTotal >= maxTramas || Date.now() >= limite) { r.completo = false; break; }
        const pedir = Math.min(porTanda, maxTramas - leidasTotal);
        let tanda: ResumenTanda;
        try {
          tanda = await this.tandaDeRelleno(cliente, { dispositivoId, canal, equipo, resolver, adaptador, cursor, pedir, borde, restanteMs: limite - Date.now() });
        } catch (e) {
          if ((e as { code?: string }).code !== '57014') throw e;
          if (leidasTotal === 0) throw tiempoVencido();
          r.completo = false; // la tanda se deshizo entera: lo anterior queda confirmado y lo de esta se repite sin efecto
          break;
        }
        // Nada nuevo: se terminó. Si aun así la consulta vino llena (una sola hora con más tramas que una tanda, todas ya revisadas), no se
        // puede afirmar que no queden más: se dice incompleto.
        if (tanda.leidas === 0) { if (tanda.llena) r.completo = false; break; }
        leidasTotal += tanda.leidas;
        r.revisadas += tanda.revisadas;
        r.rellenadas += tanda.insertadas;
        r.omitidas += tanda.candidatas - tanda.insertadas;
        r.hasta ??= tanda.recientes?.toISOString() ?? null;
        r.desde = tanda.mas?.toISOString() ?? r.desde;
        cursor = tanda.mas;
        borde = tanda.borde;
        if (!tanda.llena) break; // no quedan más tramas retenidas hasta esta hora
      }
      return r;
    } finally {
      this.rellenosEnCurso.delete(dispositivoId);
      c?.off('error', errorDeCliente);
      c?.release();
    }
  }

  // Una tanda: leer hasta `pedir` tramas (las aceptadas y las rechazadas del equipo) recibidas hasta `cursor` inclusive, descartar las de `borde`
  // (ya revisadas en la tanda anterior), comprobar que el canal siga en uso, sacar las lecturas de la magnitud,
  // validarlas e insertar las que faltan, todo en una transacción corta con `statement_timeout` = lo que queda del plazo (SET LOCAL: solo vale
  // dentro de la transacción). `mas` es la hora de la trama más antigua leída; `recientes`, la de la más reciente.
  private async tandaDeRelleno(
    c: PoolClient,
    t: { dispositivoId: string; canal: Canal; equipo: EquipoRetenido; resolver: ReturnType<typeof resolverDesde>; adaptador: Adaptador; cursor: Date | null; pedir: number; borde: Borde | null; restanteMs: number },
  ): Promise<ResumenTanda> {
    await c.query('BEGIN');
    try {
      await c.query(`SET LOCAL statement_timeout = '${Math.max(1, Math.floor(t.restanteMs))}ms'`);
      // El canal tiene que seguir en uso durante TODA la tanda (corregido el 29/11/2026): `FOR SHARE` hace esperar a quien lo retire o lo borre
      // hasta el COMMIT de esta tanda, y si ya lo retiraron o borraron entre dos tandas, el relleno se detiene con 409 (lo de las tandas
      // anteriores queda confirmado). No bloquea la recepción en vivo, que solo toma la clave del canal al insertar una medición.
      const enUso = await c.query('SELECT 1 FROM canal WHERE id = $1 AND retirado_en IS NULL FOR SHARE', [t.canal.id]);
      if (enUso.rows.length === 0) {
        const queda = await c.query('SELECT 1 FROM canal WHERE id = $1', [t.canal.id]);
        if (queda.rows.length === 0) throw new NotFoundException(`el canal de «${t.canal.magnitud}» ya no existe: lo borraron mientras se rellenaba`);
        throw canalRetiradoError(t.canal.magnitud);
      }
      // Se piden `pedir` más las del borde, que vuelven a salir (corte inclusivo): así cada tanda avanza `pedir` tramas nuevas.
      const limite = t.pedir + (t.borde?.cargas.length ?? 0);
      const traidas = await c.query<FilaRetenida>(
        SQL_TRAMAS_RETENIDAS,
        [t.dispositivoId, t.cursor, limite],
      );
      // Las de la hora del corte que la tanda anterior ya revisó se descartan (una vez cada una: dos tramas iguales en la misma hora son dos).
      const pendientes = t.borde === null ? [] : [...t.borde.cargas];
      const filas = { rows: traidas.rows.filter((f) => {
        if (t.borde === null || f.recibido_en.getTime() !== t.borde.ms) return true;
        const i = pendientes.findIndex((p) => p.equals(f.payload));
        if (i < 0) return true;
        pendientes.splice(i, 1);
        return false;
      }) };
      const tiempos: string[] = [];
      const valores: number[] = [];
      const recibidas: string[] = [];
      const origenes: string[] = [];
      // `candidatas` cuenta todas las lecturas de la magnitud, también las que la validación rechaza: `omitidas` = candidatas − insertadas.
      let candidatas = 0;
      // Una trama con una magnitud declarada y otra no está en las dos tablas (trama, por la declarada; cuarentena «invalida», por la otra), con
      // la misma hora y la misma carga: es UNA trama, no dos. Se revisa una vez (las tablas se leen ordenadas por hora, así que las gemelas son vecinas).
      const vistas = new Map<number, Buffer[]>();
      const unicas = filas.rows.filter((f) => {
        const t = f.recibido_en.getTime();
        const mismas = vistas.get(t) ?? [];
        if (mismas.some((p) => p.equals(f.payload))) return false;
        vistas.set(t, [...mismas, f.payload]);
        return true;
      });
      for (const f of unicas) {
        for (const l of lecturasDeLaMagnitud(f, t.equipo, t.canal.magnitud, t.adaptador, t.resolver)) {
          candidatas++;
          const v = validarLectura(l, t.canal, f.recibido_en, t.adaptador.origenTiempo);
          if ('rechazo' in v) continue;
          tiempos.push(v.tiempo.toISOString());
          valores.push(v.valor);
          recibidas.push(f.recibido_en.toISOString());
          origenes.push(v.tiempoDelEmisor ? t.adaptador.origenTiempo : 'recepcion');
        }
      }
      let insertadas = 0;
      if (tiempos.length > 0) {
        const r = await c.query(
          `INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo)
           SELECT $1, x.tiempo, x.valor, $2, x.recibido_en, x.origen
             FROM unnest($3::timestamptz[], $4::float8[], $5::timestamptz[], $6::text[]) AS x(tiempo, valor, recibido_en, origen)
            WHERE x.origen <> 'recepcion' OR NOT EXISTS (
              SELECT 1 FROM medicion m WHERE m.canal_id = $1 AND m.recibido_en = x.recibido_en
                 AND m.tiempo BETWEEN x.recibido_en - make_interval(secs => $7) AND x.recibido_en + make_interval(secs => $7))
           ON CONFLICT (canal_id, tiempo) DO NOTHING`,
          [t.canal.id, t.canal.unidad_canonica, tiempos, valores, recibidas, origenes, VENTANA_RECEPCION_S],
        );
        insertadas = r.rowCount ?? 0;
      }
      await c.query('COMMIT');
      const rs = filas.rows;
      // El borde de la tanda siguiente: todo lo de la hora más antigua que trajo la consulta (lo recién revisado y, si es la misma hora del
      // borde anterior, también lo que ya venía revisado).
      const todas = traidas.rows;
      const masAntigua = todas.length > 0 ? todas[todas.length - 1].recibido_en : null;
      const borde: Borde | null = masAntigua === null ? null : {
        ms: masAntigua.getTime(),
        cargas: [
          ...(t.borde !== null && t.borde.ms === masAntigua.getTime() ? t.borde.cargas : []),
          ...rs.filter((f) => f.recibido_en.getTime() === masAntigua.getTime()).map((f) => f.payload),
        ],
      };
      return { llena: todas.length >= limite, leidas: rs.length, revisadas: unicas.length, mas: masAntigua, recientes: rs.length > 0 ? rs[0].recibido_en : null, candidatas, insertadas, borde };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    }
  }

  private async buscarPasarela(idFisico: string): Promise<Pasarela | undefined> {
    const r = await this.pool.query<Pasarela>(
      'SELECT p.id, p.activo, s.codigo AS sitio_codigo FROM pasarela p JOIN sitio s ON s.id = p.sitio_id WHERE p.id_fisico = $1',
      [idFisico],
    );
    return r.rows[0];
  }

  private async buscarDispositivo(idFisico: string, c: Pick<Pool, 'query'> | PoolClient = this.pool): Promise<Dispositivo | undefined> {
    const r = await c.query<Dispositivo>(
      `SELECT d.id, d.estado, d.formato, d.pasarela_id, s.codigo AS sitio_codigo, d.decodificador, e.ultimo_fcnt, d.intervalo_esperado_s,
              (SELECT count(*)::int FROM canal c WHERE c.dispositivo_id = d.id) AS canales, e.ventana_inicio,
              ARRAY(SELECT c.magnitud_codigo FROM canal c WHERE c.dispositivo_id = d.id AND c.retirado_en IS NULL) AS magnitudes,
              COALESCE(e.ventana_lecturas, 0) AS ventana_lecturas, COALESCE(e.ventana_cuarentena, 0) AS ventana_cuarentena,
              COALESCE(e.ventana_sobre_tope, 0) AS ventana_sobre_tope, COALESCE(e.ventana_omitidas, 0) AS ventana_omitidas,
              EXISTS (SELECT 1 FROM condicion rc WHERE rc.dispositivo_id = d.id AND rc.tipo = 'reloj_desviado' AND rc.cerrada_en IS NULL) AS reloj_desviado,
              CASE WHEN d.decodificador IS NOT NULL THEN (
                SELECT json_build_object('codigo', r.codigo, 'largo_bytes', r.largo_bytes, 'campos',
                         (SELECT json_agg(json_build_object('magnitud', f.magnitud_codigo, 'unidad', fm.unidad_canonica, 'desplazamiento', f.desplazamiento,
                                 'tipo', f.tipo, 'sumar_antes', f.sumar_antes, 'multiplicar_por', f.multiplicar_por, 'dividir_por', f.dividir_por) ORDER BY f.orden)
                            FROM receta_campo f JOIN magnitud fm ON fm.codigo = f.magnitud_codigo WHERE f.receta_codigo = r.codigo))
                  FROM receta_decodificacion r WHERE r.codigo = d.decodificador) END AS receta,
              CASE WHEN d.formato IN ('milesight', 'chirpstack') THEN (
                SELECT json_object_agg(a.clave, json_build_object('magnitud', a.magnitud_codigo, 'unidad', am.unidad_canonica))
                  FROM magnitud_alias a JOIN magnitud am ON am.codigo = a.magnitud_codigo) END AS alias
         FROM dispositivo d
         JOIN zona z ON z.id = d.zona_id JOIN sitio s ON s.id = z.sitio_id
         LEFT JOIN estado_dispositivo e ON e.dispositivo_id = d.id
        WHERE d.id_fisico = $1`,
      [idFisico],
    );
    return r.rows[0];
  }

  // El canal une dispositivo + magnitud y trae del catálogo la unidad canónica y el rango válido. Solo los canales EN USO: uno retirado no
  // recibe lecturas (docs/10 §8.4 punto 73 ii; migración 31), y quien necesite distinguirlo de uno que no existe llama a canalRetirado.
  private async buscarCanal(dispositivoId: string, magnitud: string): Promise<Canal | undefined> {
    const r = await this.pool.query<Canal>(
      `SELECT c.id, m.codigo AS magnitud, m.unidad_canonica, m.rango_min, m.rango_max, c.escala_cero, c.escala_cien
         FROM canal c JOIN magnitud m ON m.codigo = c.magnitud_codigo
        WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = $2 AND c.retirado_en IS NULL`,
      [dispositivoId, magnitud],
    );
    return r.rows[0];
  }

  // ¿Esa magnitud es de un canal RETIRADO del equipo? Solo se pregunta cuando buscarCanal no encontró uno en uso (docs/10 §8.4 punto 73 iii):
  // la lectura de un canal retirado no es un error del equipo, se omite con su motivo propio y no va a cuarentena. Una consulta más, solo en
  // ese camino (un canal en uso no la paga).
  private async canalRetirado(dispositivoId: string, magnitud: string): Promise<boolean> {
    const r = await this.pool.query(
      'SELECT 1 FROM canal c WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = $2 AND c.retirado_en IS NOT NULL', [dispositivoId, magnitud]);
    return r.rows.length > 0;
  }

  // La trama rechazada se guarda CRUDA con su motivo y su detalle: no contamina las series,
  // pero permite diagnosticar ("¿por qué el nodo 7 manda basura desde ayer?"). El detalle va a la base
  // (lo consulta el usuario y no vence con la rotación de logs) y también al log (lo observa el equipo).
  // Con cuota (docs/10 §8.4 punto 53 (iii)): por emisor y hora se guardan completas las primeras TOPE_CUARENTENA_HORA; las demás
  // solo se cuentan, y el registro lo dice una vez por hora (la primera omitida). Sin contador (ninguna vía lo omite hoy), sin cuota.
  private async cuarentena(t: TramaRecibida, motivo: Motivo, detalle: string, cuota?: ContadorCuota): Promise<void> {
    if (cuota !== undefined && cuota.guardadas >= this.topes.cuarentenaHora) {
      cuota.omitidas++;
      if (cuota.omitidas === 1) {
        this.log.warn(`cuarentena (${motivo}) ${limpia(t.topico, 256)} · ${detalle} · cuota de ${this.topes.cuarentenaHora} tramas por hora ` +
          'alcanzada: las siguientes de este emisor solo se cuentan hasta la próxima hora');
      }
      return;
    }
    await this.pool.query(
      `INSERT INTO cuarentena (origen, topico, motivo, payload_crudo, detalle, dispositivo_id, recibido_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [t.origen ?? 'mqtt', t.topico, motivo, t.carga, detalle, t.dispositivoId ?? null, t.recibidoEn],
    );
    if (cuota !== undefined) cuota.guardadas++;
    // El tópico crudo queda en su columna como evidencia; al registro va limpio (revisión del 15/10).
    this.log.warn(`cuarentena (${motivo}) ${limpia(t.topico, 256)} · ${detalle}`);
  }

  // Presupuesto de lecturas por hora (docs/10 §8.4 punto 53 (ii)): lo normal del dispositivo, por diez (cubre un reenvío de cola
  // tras una caída), y nunca menos que el mínimo (un dispositivo lento también puede reenviar su cola).
  private presupuesto(d: Dispositivo): number {
    const porHora = Math.ceil(3600 / Math.max(1, d.intervalo_esperado_s));
    return Math.max(this.topes.minimo, this.topes.factor * Math.max(1, d.canales) * porHora);
  }
}

// Un 429 con `codigo` y `reintentar_en_s` (lo que el panel lee para decir cuánto esperar, lib/api.ts).
function demasiadas(codigo: string, motivo: string, segundos: number): HttpException {
  return new HttpException({ statusCode: 429, error: 'Too Many Requests', codigo, message: `${motivo}: reintenta en ${segundos} s`, reintentar_en_s: segundos },
    HttpStatus.TOO_MANY_REQUESTS);
}

// La relectura pasó de su plazo total (docs/10 §8.4 punto 72 i).
function tiempoVencido(): HttpException {
  return new HttpException({ statusCode: 503, error: 'Service Unavailable', codigo: 'sin_guardar_tiempo', message: 'la relectura tardó demasiado: inténtalo de nuevo' },
    HttpStatus.SERVICE_UNAVAILABLE);
}

// Una conexión del grupo con plazo: si no llega a tiempo (el grupo está agotado), 503; la que llegue después se devuelve al grupo.
async function conPlazo(pedida: Promise<PoolClient>, ms: number): Promise<PoolClient> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  let vencido = false;
  const plazo = new Promise<never>((_, rechazar) => { reloj = setTimeout(() => { vencido = true; rechazar(tiempoVencido()); }, ms); });
  try {
    return await Promise.race([pedida, plazo]);
  } finally {
    clearTimeout(reloj);
    if (vencido) void pedida.then((c) => c.release(), () => undefined);
  }
}
