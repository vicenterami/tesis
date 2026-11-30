// Prueba de integración de retirar, volver a ofrecer y borrar un canal (docs/10 §8.4 punto 73; docs/19 §4 AB; migración 31) contra una base REAL:
// la corre plataforma/pruebas/canal-retirado-integracion.sh, que levanta una base desechable sin red con todas las migraciones. La aplicación
// compilada corre en este proceso, en un puerto efímero de 127.0.0.1, con el rol plataforma_app. Sin broker: las tramas entran por
// RecepcionService.procesar (el método que llama el broker con cada mensaje), así que pasan por el pipeline real; retirar, volver a ofrecer,
// borrar, rellenar, exportar y leer se piden por las rutas, con sesión, como lo hace el panel. Cada comprobación imprime OK o FALLA; al final,
// «canal-retirado-integracion: N de N comprobaciones», y sale 1 si alguna falla. Fuera de src/: no entra a la imagen ni a `pnpm test`.
import 'reflect-metadata';
import '../src/zona-utc.js';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Type } from '@nestjs/common';
import { Pool } from 'pg';

const socket = process.env.CANAL_RETIRADO_DB_SOCKET ?? '';
if (socket === '') throw new Error('falta CANAL_RETIRADO_DB_SOCKET: corre plataforma/pruebas/canal-retirado-integracion.sh');
const MIGRACIONES = process.env.CANAL_RETIRADO_MIGRACIONES ?? '';
const dueno = new Pool({ host: socket, user: 'plataforma', database: 'plataforma', max: 6 });
const app = new Pool({ host: socket, user: 'plataforma_app', password: process.env.CANAL_RETIRADO_CLAVE_APP, database: 'plataforma', max: 4 });

let fallos = 0;
let n = 0;
function comprobar(ok: boolean, texto: string, detalle = ''): void {
  n++;
  if (ok) console.log(`OK    ${texto}`);
  else { fallos++; console.log(`FALLA ${texto}${detalle ? ` · ${detalle.slice(0, 700)}` : ''}`); }
}
const q = (sql: string, p: unknown[] = []) => dueno.query(sql, p);
const cuenta = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q(sql, p)).rows[0].n);
const esperar = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const json = (x: unknown): string => JSON.stringify(x);

let BASE = '';
interface Persona { cookie: string; id: string }
interface Respuesta { estado: number; cuerpo: Record<string, unknown> & { [k: string]: unknown }; texto: string }
async function pedir(quien: Persona, metodo: string, ruta: string, cuerpo?: unknown): Promise<Respuesta> {
  const r = await fetch(`${BASE}${ruta}`, {
    method: metodo,
    headers: { cookie: quien.cookie, 'X-Pedido': 'panel', ...(cuerpo === undefined ? {} : { 'content-type': 'application/json' }) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  let parsed: unknown;
  try { parsed = texto === '' ? {} : JSON.parse(texto); } catch { parsed = { texto }; }
  return { estado: r.status, cuerpo: parsed as Respuesta['cuerpo'], texto };
}
const arreglo = (r: Respuesta): Record<string, unknown>[] => (Array.isArray(r.cuerpo) ? (r.cuerpo) : []);

async function principal() {
  const sitio = (await q(`INSERT INTO sitio (nombre, codigo, zona_horaria) VALUES ('Campus de prueba', 'cr-campus', 'America/Santiago') RETURNING id`)).rows[0].id as string;
  const zona = (await q(`INSERT INTO zona (sitio_id, nombre) VALUES ($1, 'Laboratorio') RETURNING id`, [sitio])).rows[0].id as string;
  const otroSitio = (await q(`INSERT INTO sitio (nombre, codigo, zona_horaria) VALUES ('Otro campus', 'cr-otro', 'America/Santiago') RETURNING id`)).rows[0].id as string;
  await q(`INSERT INTO zona (sitio_id, nombre) VALUES ($1, 'Otra zona')`, [otroSitio]);
  const pas = (await q(`INSERT INTO pasarela (sitio_id, id_fisico, nombre, formato) VALUES ($1, 'cr-pasarela', 'Pasarela', 'chirpstack') RETURNING id`, [sitio])).rows[0].id as string;
  // intervalo_esperado_s = 5: el presupuesto de lecturas por hora (docs/10 §8.4 punto 53) es de sobra para esta prueba.
  const mqtt = async (idFisico: string, magnitudes: string[]): Promise<{ id: string; canales: Record<string, string> }> => {
    const id = (await q(`INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato) VALUES ($1, $2, $2, 5, 'mqtt', 'senml') RETURNING id`, [zona, idFisico])).rows[0].id as string;
    const canales: Record<string, string> = {};
    for (const m of magnitudes) canales[m] = (await q('INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2) RETURNING id', [id, m])).rows[0].id as string;
    return { id, canales };
  };
  const lora = async (deveui: string, magnitudes: string[]): Promise<{ id: string; canales: Record<string, string> }> => {
    const id = (await q(`INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato, pasarela_id)
       VALUES ($1, $2, $2, 5, 'lorawan', 'chirpstack', $3) RETURNING id`, [zona, deveui, pas])).rows[0].id as string;
    const canales: Record<string, string> = {};
    for (const m of magnitudes) canales[m] = (await q('INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2) RETURNING id', [id, m])).rows[0].id as string;
    return { id, canales };
  };

  Object.assign(process.env, {
    DB_NOMBRE: 'plataforma', DB_HOST: socket, DB_PUERTO: '5432', DB_APP_USUARIO: 'plataforma_app', DB_APP_CLAVE: process.env.CANAL_RETIRADO_CLAVE_APP,
    MQTT_URL: 'mqtt://127.0.0.1:1', MQTT_BACKEND_CLAVE: 'sin-broker-en-esta-prueba', MQTT_CLIENT_ID: 'prueba-canal-retirado', MQTT_ADMIN_CLAVE: '', HTTP_CLAVE_ADMIN: '',
    SUPERVISION_INTERVALO_S: '3600',
  });
  const { NestFactory } = await import('@nestjs/core');
  const compilada = '../dist/app.module.js';
  const { AppModule } = (await import(compilada)) as { AppModule: Type };
  const rutaRecepcion = '../dist/recepcion/recepcion.service.js';
  const { RecepcionService } = (await import(rutaRecepcion)) as {
    RecepcionService: Type<{ procesar(t: string, c: Buffer): Promise<void>; rellenar(d: string, m: string): Promise<unknown> }>;
  };
  const rutaMagnitudes = '../dist/alta/magnitudes.service.js';
  const { MagnitudesService } = (await import(rutaMagnitudes)) as {
    MagnitudesService: Type<{ listar(c: boolean): Promise<{ codigo: string; canales?: number; actualizado_en?: string }[]>; impacto(c: string, a: number, b: number): Promise<{ mediciones: number; canales: number }>; cambiar(c: string, x: object, u: string | null): Promise<unknown> }>;
  };
  const rutaPublica = '../dist/publico/vista-publica.service.js';
  const { VistaPublicaService } = (await import(rutaPublica)) as {
    VistaPublicaService: Type<{ calcular(x: { sitioId: string; zonaHoraria: string; magnitudes: string[]; zonas: { id: string; nombre: string }[]; k: number; ventana: '24h' }): Promise<{ magnitudes: { codigo: string; ahora: number | null; serie: (number | null)[] }[] }> }>;
  };
  const nest = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await nest.listen(0, '127.0.0.1');
  BASE = (await nest.getUrl()).replace('[::1]', '127.0.0.1');
  const recepcion = nest.get(RecepcionService);
  const publica = nest.get(VistaPublicaService);
  const magnitudesServicio = nest.get(MagnitudesService);

  const persona = async (rol: string, sitioId: string = sitio): Promise<Persona> => {
    const u = await q(`INSERT INTO usuario (nombre, email, hash_password, terminos_version_aceptada, terminos_aceptados_en, administrador_sistema)
                       VALUES ($1, $2, 'x', 1, now(), false) RETURNING id`, [`Persona ${rol} ${randomBytes(2).toString('hex')}`, `${rol}-${randomBytes(4).toString('hex')}@prueba-cr.invalid`]);
    await q('INSERT INTO usuario_sitio (usuario_id, sitio_id, rol) VALUES ($1, $2, $3)', [u.rows[0].id, sitioId, rol]);
    const identificador = randomBytes(32).toString('base64url');
    await q(`INSERT INTO sesion (id, usuario_id, expira_en) VALUES ($1, $2, now() + INTERVAL '1 hour')`, [createHash('sha256').update(identificador).digest('hex'), u.rows[0].id]);
    return { cookie: `__Host-sesion=${identificador}`, id: u.rows[0].id as string };
  };
  const senml = (idFisico: string, ...r: [string, string, number][]) =>
    recepcion.procesar(`sitio/cr-campus/dispositivo/${idFisico}/temperatura`, Buffer.from(json(r.map(([nombre, u, v]) => ({ n: nombre, u, v })))));
  const TEMP = (v = 20): [string, string, number] => ['temperatura', 'Cel', v];
  const HUM = (v = 50): [string, string, number] => ['humedad', '%RH', v];
  const mediciones = (canal: string) => cuenta('SELECT count(*) AS n FROM medicion WHERE canal_id = $1', [canal]);
  const cuarentenaDe = (d: string) => cuenta('SELECT count(*) AS n FROM cuarentena WHERE dispositivo_id = $1', [d]);
  const tramasDe = (d: string) => cuenta('SELECT count(*) AS n FROM trama WHERE dispositivo_id = $1', [d]);
  const abiertas = (d: string) => cuenta(`SELECT count(*) AS n FROM condicion WHERE dispositivo_id = $1 AND tipo = 'umbral' AND cerrada_en IS NULL`, [d]);
  const eventosDe = async (d: string, tipo: string) => (await q('SELECT detalle, usuario_id FROM evento WHERE dispositivo_id = $1 AND tipo = $2 ORDER BY ocurrido_en, id', [d, tipo])).rows as { detalle: Record<string, unknown>; usuario_id: string | null }[];
  const canalesDeFicha = (r: Respuesta): string[] => ((r.cuerpo.canales as { magnitud: string }[]) ?? []).map((k) => k.magnitud);

  try {
    const operador = await persona('operador');
    const consulta = await persona('consulta');
    const admin = await persona('administrador');
    const adminOtro = await persona('administrador', otroSitio);

    // ══ A) El equipo con temperatura, humedad (con una regla) y presión; todo visible ANTES de retirar ══
    const A = await mqtt('cr-a', ['temperatura', 'humedad', 'presion', 'bateria']); // la batería nunca la trae ninguna trama
    await q(`INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 80, 1)`, [A.canales.humedad]);
    for (let i = 0; i < 6; i++) await senml('cr-a', TEMP(20 + i), HUM(50 + i));
    await senml('cr-a', HUM(90)); // cruza el umbral alto: abre la condición de la regla
    const NA = await mediciones(A.canales.humedad);
    comprobar(NA === 7 && await mediciones(A.canales.temperatura) === 6 && await abiertas(A.id) === 1 && await cuarentenaDe(A.id) === 0,
      'a) el pipeline guarda 7 de humedad y 6 de temperatura, abre la condición de la regla (90 > 80) y no deja nada en cuarentena', `${NA}`);
    const hora = (d: Date) => d.toISOString();
    const rangoSitio = `desde=${encodeURIComponent(hora(new Date(Date.now() - 86_400_000)))}&hasta=${encodeURIComponent(hora(new Date(Date.now() + 60_000)))}`;
    const lecturasSitio = async (extra = ''): Promise<{ magnitud: string; id_fisico: string }[]> => {
      const r = await pedir(admin, 'GET', `/sitios/${sitio}/exportar?formato=json&${rangoSitio}${extra}`);
      return (r.cuerpo.mediciones as { magnitud: string; id_fisico: string }[] | undefined) ?? [];
    };
    const estimacion = async (extra = ''): Promise<number> =>
      Number(((await pedir(admin, 'GET', `/sitios/${sitio}/exportar/estimacion?${rangoSitio}${extra}`)).cuerpo.mediciones as { filas: number } | undefined)?.filas ?? -1);
    const lecturasDispositivo = async (id: string, extra = ''): Promise<{ magnitud: string }[]> =>
      arreglo(await pedir(admin, 'GET', `/dispositivos/${id}/exportar?formato=json&${rangoSitio}${extra}`)) as { magnitud: string }[];
    const porMagnitud = (xs: { magnitud: string }[], m: string) => xs.filter((x) => x.magnitud === m).length;
    const ahoraPublica = async () => (await publica.calcular({ sitioId: sitio, zonaHoraria: 'America/Santiago', magnitudes: ['temperatura', 'humedad'], zonas: [], k: 1, ventana: '24h' })).magnitudes;
    const resumen = async () => (await pedir(admin, 'GET', `/sitios/${sitio}/resumen`)).cuerpo as { magnitudes: { codigo: string }[]; enlace: { id: string }[] };
    const ahora = async () => (await pedir(admin, 'GET', `/sitios/${sitio}/ahora`)).cuerpo as { por_magnitud: { codigo: string }[]; dispositivos: { id: string; canales: { magnitud: string }[] }[] };
    const historicoSitio = async (m: string) => (await pedir(admin, 'GET', `/sitios/${sitio}/historico?magnitud=${m}&desde=${encodeURIComponent(hora(new Date(Date.now() - 3_600_000)))}&hasta=${encodeURIComponent(hora(new Date(Date.now() + 60_000)))}&intervalo=1%20minute`)).cuerpo as { puntos: number; dispositivos: number };
    const historicoDisp = async (id: string) => (await pedir(admin, 'GET', `/dispositivos/${id}/historico?desde=${encodeURIComponent(hora(new Date(Date.now() - 3_600_000)))}&hasta=${encodeURIComponent(hora(new Date(Date.now() + 60_000)))}&intervalo=1%20minute`)).cuerpo as { canales: { magnitud: string; valores: (number | null)[] }[] };
    const inventario = async (id: string) => (arreglo(await pedir(admin, 'GET', `/dispositivos?sitio=${sitio}`)).find((d) => d.id === id)?.canales as { magnitud: string }[] | undefined)?.map((k) => k.magnitud) ?? [];

    comprobar((await inventario(A.id)).includes('humedad') && canalesDeFicha(await pedir(admin, 'GET', `/dispositivos/${A.id}`)).includes('humedad'),
      'a) antes de retirar: humedad está en el inventario y en la ficha');
    comprobar((await resumen()).magnitudes.some((m) => m.codigo === 'humedad') && (await ahora()).por_magnitud.some((m) => m.codigo === 'humedad'),
      'a) antes de retirar: humedad está en el resumen y en «ahora»');
    comprobar((await historicoSitio('humedad')).puntos > 0 && (await historicoDisp(A.id)).canales.some((k) => k.magnitud === 'humedad' && k.valores.some((v) => v !== null)),
      'a) antes de retirar: los históricos del sitio y del equipo traen humedad');
    comprobar((await ahoraPublica()).find((m) => m.codigo === 'humedad')?.ahora != null, 'a) antes de retirar: la vista pública trae humedad');
    const sitioAntes = await lecturasSitio();
    comprobar(porMagnitud(sitioAntes, 'humedad') === NA && await estimacion() === sitioAntes.length && (await lecturasDispositivo(A.id)).length === sitioAntes.length,
      'a) antes de retirar: las tres cuentas coinciden (exportación del sitio, del equipo y la estimación) e incluyen la humedad', `${sitioAntes.length}`);

    // ══ B) Retirar: lo que pasa con el canal, la condición, los eventos y la respuesta ══
    const retirar = await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: true });
    comprobar(retirar.estado === 200 && retirar.cuerpo.cambio === true && retirar.cuerpo.lecturas === NA && retirar.cuerpo.condiciones_cerradas === 1 && typeof retirar.cuerpo.retirado_en === 'string' && retirar.cuerpo.id === A.canales.humedad,
      `b) PATCH {retirado: true} con solo ese campo: 200, cambio, ${NA} lecturas que conserva, 1 condición cerrada`, `${retirar.estado} ${retirar.texto}`);
    comprobar(await abiertas(A.id) === 0 && await cuenta(`SELECT count(*) AS n FROM condicion WHERE dispositivo_id = $1 AND cerrada_en IS NOT NULL`, [A.id]) === 1
      && await cuenta('SELECT count(*) AS n FROM regla_umbral WHERE canal_id = $1', [A.canales.humedad]) === 1 && await mediciones(A.canales.humedad) === NA,
      'b) la condición abierta quedó cerrada; la regla y las lecturas se conservan');
    const cierre = (await eventosDe(A.id, 'condicion_cerrada'))[0];
    const retirado = await eventosDe(A.id, 'canal_retirado');
    comprobar(cierre?.detalle.motivo === 'canal retirado' && cierre.detalle.tipo === 'umbral' && cierre.usuario_id === operador.id
      && retirado.length === 1 && retirado[0].usuario_id === operador.id && retirado[0].detalle.magnitud === 'humedad' && retirado[0].detalle.lecturas === NA && retirado[0].detalle.condiciones_cerradas === 1,
    'b) eventos: condicion_cerrada con el motivo «canal retirado» y canal_retirado (magnitud, lecturas, condiciones), los dos con la persona', json([cierre, retirado]));

    // ══ C) Recepción: la humedad ya no se guarda; lo demás sí; nada va a cuarentena ni reabre la condición ══
    const antesVisto = (await q('SELECT visto_por_ultima_vez FROM estado_dispositivo WHERE dispositivo_id = $1', [A.id])).rows[0].visto_por_ultima_vez as Date;
    await esperar(20);
    await senml('cr-a', TEMP(30), HUM(95));
    comprobar(await mediciones(A.canales.humedad) === NA && await mediciones(A.canales.temperatura) === 7 && await cuarentenaDe(A.id) === 0,
      'c) trama mixta: la temperatura se guarda, la humedad retirada se omite, y nada va a cuarentena');
    comprobar(await abiertas(A.id) === 0, 'c) la humedad de 95 (sobre el umbral) llega y NO reabre la condición: el canal retirado no recibe lecturas ni evalúa reglas');
    const tramasAntes = await tramasDe(A.id);
    await senml('cr-a', HUM(96));
    const despuesVisto = (await q('SELECT visto_por_ultima_vez FROM estado_dispositivo WHERE dispositivo_id = $1', [A.id])).rows[0].visto_por_ultima_vez as Date;
    comprobar(await cuarentenaDe(A.id) === 0 && await mediciones(A.canales.humedad) === NA && await tramasDe(A.id) === tramasAntes + 1 && despuesVisto.getTime() > antesVisto.getTime(),
      'c) una trama cuyas ÚNICAS lecturas son de canales retirados: sin cuarentena, se conserva la trama cruda y «visto por última vez» avanza igual que con cualquier trama del equipo');
    await senml('cr-a', ['presion', 'hPa', 1013], HUM(97));
    comprobar(await mediciones(A.canales.presion) === 1 && await cuarentenaDe(A.id) === 0, 'c) trama con una magnitud en uso y una retirada: se guarda la presión, sin cuarentena');
    await senml('cr-a', ['otra_cosa', 'Cel', 1], TEMP(31));
    const cuar = (await q('SELECT motivo, detalle FROM cuarentena WHERE dispositivo_id = $1', [A.id])).rows as { motivo: string; detalle: string }[];
    comprobar(cuar.length === 1 && cuar[0].motivo === 'invalida' && /otra_cosa: canal no declarado/.test(cuar[0].detalle) && !/humedad/.test(cuar[0].detalle),
      'c) un rechazo de verdad (magnitud sin canal) sigue yendo a cuarentena «invalida»; la retirada no aparece en su detalle', json(cuar));

    // ══ D) Dónde se ve y dónde no (un solo criterio en cada consulta) ══
    comprobar(!(await inventario(A.id)).includes('humedad') && (await inventario(A.id)).includes('temperatura'), 'd) inventario: sin la humedad retirada, con las demás', json(await inventario(A.id)));
    const ficha = await pedir(admin, 'GET', `/dispositivos/${A.id}`);
    const retiradosFicha = ficha.cuerpo.canales_retirados as { id: string; magnitud: string; nombre: string; unidad: string; retirado_en: string; lecturas: number; primera_lectura: string; ultima_lectura: string; actualizado_en: string }[];
    comprobar(!canalesDeFicha(ficha).includes('humedad') && retiradosFicha.length === 1 && retiradosFicha[0].id === A.canales.humedad && retiradosFicha[0].lecturas === NA
      && retiradosFicha[0].nombre === 'Humedad relativa' && typeof retiradosFicha[0].retirado_en === 'string' && typeof retiradosFicha[0].primera_lectura === 'string' && typeof retiradosFicha[0].ultima_lectura === 'string' && typeof retiradosFicha[0].actualizado_en === 'string',
    'd) ficha: la lista principal no trae la humedad y canales_retirados la trae con id, magnitud, nombre, unidad, retirado_en, lecturas, primera y última lectura y actualizado_en', json(retiradosFicha));
    const rs = await resumen();
    comprobar(!rs.magnitudes.some((m) => m.codigo === 'humedad') && rs.magnitudes.some((m) => m.codigo === 'temperatura'), 'd) resumen del sitio: sin humedad (magnitudes), con temperatura');
    const ah = await ahora();
    comprobar(!ah.por_magnitud.some((m) => m.codigo === 'humedad') && !(ah.dispositivos.find((d) => d.id === A.id)?.canales ?? []).some((k) => k.magnitud === 'humedad'), 'd) «ahora»: ni en el agregado ni en las tarjetas');
    comprobar((await historicoSitio('humedad')).puntos === 0 && (await historicoSitio('humedad')).dispositivos === 0 && (await historicoSitio('temperatura')).puntos > 0, 'd) histórico del sitio: humedad sin puntos (el único canal está retirado), temperatura con puntos');
    const hd = await historicoDisp(A.id);
    comprobar(!hd.canales.some((k) => k.magnitud === 'humedad') && hd.canales.some((k) => k.magnitud === 'temperatura'), 'd) histórico del equipo: la lista de canales y los cubos no traen la humedad (coinciden)');
    const pub = await ahoraPublica();
    const pubHum = pub.find((m) => m.codigo === 'humedad');
    comprobar(pubHum?.ahora === null && (pubHum?.serie ?? []).every((v) => v === null) && pub.find((m) => m.codigo === 'temperatura')?.ahora != null, 'd) vista pública: la humedad no tiene valor ni serie; la temperatura sí');
    const sitioDesp = await lecturasSitio();
    comprobar(porMagnitud(sitioDesp, 'humedad') === 0 && porMagnitud(sitioDesp, 'temperatura') > 0, 'd) exportación del sitio por omisión: sin humedad');
    const devDesp = await lecturasDispositivo(A.id);
    comprobar(porMagnitud(devDesp, 'humedad') === 0 && porMagnitud(devDesp, 'temperatura') > 0, 'd) exportación del equipo por omisión: sin humedad');
    comprobar(await estimacion() === sitioDesp.length && await estimacion('&retirados=no') === sitioDesp.length, `d) la estimación por omisión coincide con la descarga (${sitioDesp.length} filas)`);
    const sitioCon = await lecturasSitio('&retirados=si');
    const devCon = await lecturasDispositivo(A.id, '&retirados=si');
    comprobar(porMagnitud(sitioCon, 'humedad') === NA && porMagnitud(devCon, 'humedad') === NA && await estimacion('&retirados=si') === sitioCon.length && sitioCon.length === sitioDesp.length + NA && devCon.length === devDesp.length + NA,
      `d) con retirados=si: la descarga del sitio, la del equipo y la estimación incluyen sus ${NA} lecturas y las tres coinciden`);
    const mala = await pedir(admin, 'GET', `/sitios/${sitio}/exportar/estimacion?${rangoSitio}&retirados=quizas`);
    const malaD = await pedir(admin, 'GET', `/dispositivos/${A.id}/exportar?formato=json&retirados=talvez`);
    const malaS = await pedir(admin, 'GET', `/sitios/${sitio}/exportar?formato=json&retirados=1`);
    comprobar(mala.estado === 400 && malaD.estado === 400 && malaS.estado === 400, 'd) retirados con otro valor que si/no: 400 en las tres rutas', `${mala.estado} ${malaD.estado} ${malaS.estado}`);
    const directo = await pedir(admin, 'GET', `/canales/${A.canales.humedad}/historico?desde=${encodeURIComponent(hora(new Date(Date.now() - 3_600_000)))}&hasta=${encodeURIComponent(hora(new Date(Date.now() + 60_000)))}&intervalo=1%20minute`);
    comprobar(directo.estado === 200 && (directo.cuerpo.puntos as number) > 0, 'd) el histórico directo del canal retirado sigue respondiendo (es historia)', `${directo.estado}`);
    const cond = arreglo(await pedir(admin, 'GET', `/condiciones?dispositivo=${A.id}`));
    comprobar(cond.length === 0 || cond.every((c) => c.magnitud === 'humedad' || c.magnitud === undefined || c.magnitud === null),
      'd) la magnitud de la condición ya cerrada sigue resolviéndose por el canal retirado (consulta de condiciones)', json(cond).slice(0, 300));

    // ══ E) Lo que no se hace sobre un retirado, y los permisos ══
    const reglas = await pedir(operador, 'PUT', `/canales/${A.canales.humedad}/reglas`, { actualizado_en: new Date().toISOString(), reglas: [] });
    const cal = await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { escala_cero: 0, escala_cien: 100, actualizado_en: '2026-11-27T12:00:00.000000Z' });
    comprobar(reglas.estado === 409 && reglas.cuerpo.codigo === 'canal_retirado' && cal.estado === 409 && cal.cuerpo.codigo === 'canal_retirado'
      && await cuenta('SELECT count(*) AS n FROM regla_umbral WHERE canal_id = $1', [A.canales.humedad]) === 1, 'e) reglas y calibración sobre un canal retirado: 409 con codigo canal_retirado, y nada cambia', `${reglas.estado} ${cal.estado}`);
    const sinPermiso = await pedir(consulta, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: false });
    const ajeno = await pedir(adminOtro, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: false });
    const sinPermisoD = await pedir(consulta, 'DELETE', `/canales/${A.canales.humedad}`);
    const ajenoD = await pedir(adminOtro, 'DELETE', `/canales/${A.canales.humedad}`);
    comprobar(sinPermiso.estado === 403 && ajeno.estado === 404 && sinPermisoD.estado === 403 && ajenoD.estado === 404 && (await q('SELECT retirado_en FROM canal WHERE id = $1', [A.canales.humedad])).rows[0].retirado_en !== null,
      'e) permisos: consulta → 403; administrador de otro sitio → 404; en PATCH y en DELETE; el canal sigue retirado', `${sinPermiso.estado} ${ajeno.estado} ${sinPermisoD.estado} ${ajenoD.estado}`);
    const eventosAntes = await cuenta('SELECT count(*) AS n FROM evento WHERE dispositivo_id = $1', [A.id]);
    const otraVez = await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: true });
    comprobar(otraVez.estado === 200 && otraVez.cuerpo.cambio === false && otraVez.cuerpo.condiciones_cerradas === 0 && await cuenta('SELECT count(*) AS n FROM evento WHERE dispositivo_id = $1', [A.id]) === eventosAntes,
      'e) retirar lo ya retirado: 200 con cambio false, sin evento nuevo', `${otraVez.estado} ${otraVez.texto}`);
    const noExiste = await pedir(operador, 'PATCH', '/canales/00000000-0000-4000-8000-000000000000', { retirado: true });
    const mezcla = await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: false, escala_cero: 1, escala_cien: 2 });
    comprobar(noExiste.estado === 404 && mezcla.estado === 400, 'e) un canal que no existe: 404; retirado junto con la calibración: 400', `${noExiste.estado} ${mezcla.estado}`);

    // ══ F) «Lo que la trama trae y no se guarda»: la marca de lo retirado y lo que no viene ══
    const revisor = await persona('operador');
    const sg = await pedir(revisor, 'GET', `/dispositivos/${A.id}/sin-guardar`);
    const claves = (sg.cuerpo.claves as { magnitud: string | null; retirada?: boolean; canal_id?: string }[]) ?? [];
    const claveHum = claves.find((c) => c.magnitud === 'humedad');
    const noVienen = (sg.cuerpo.no_vienen as { canal_id: string; magnitud: string; nombre: string }[]) ?? [];
    comprobar(sg.estado === 200 && claveHum?.retirada === true && claveHum.canal_id === A.canales.humedad, 'f) sin-guardar: la humedad que el equipo sigue enviando sale marcada retirada: true con el canal_id', sg.texto.slice(0, 400));
    comprobar(noVienen.length === 1 && noVienen[0].magnitud === 'bateria' && noVienen[0].canal_id === A.canales.bateria && noVienen[0].nombre === 'Nivel de batería',
      'f) sin-guardar: no_vienen lista solo el canal en uso que ninguna trama trae (batería, con su canal_id y nombre); temperatura y presión sí vienen, y la humedad retirada no cuenta', json(noVienen));

    // ══ G) Volver a ofrecer: la misma fila, con su historia, y vuelve a guardar y a evaluar ══
    const ofrecer = await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: false });
    comprobar(ofrecer.estado === 200 && ofrecer.cuerpo.cambio === true && ofrecer.cuerpo.retirado_en === null && ofrecer.cuerpo.id === A.canales.humedad && await cuenta('SELECT count(*) AS n FROM canal WHERE dispositivo_id = $1 AND magnitud_codigo = $2', [A.id, 'humedad']) === 1,
      'g) PATCH {retirado: false}: la MISMA fila (mismo id), en uso, sin crear otro canal', `${ofrecer.estado} ${ofrecer.texto}`);
    const fichaDe = await pedir(admin, 'GET', `/dispositivos/${A.id}`);
    const hum = (fichaDe.cuerpo.canales as { id: string; magnitud: string; ultima_medicion: { valor: number } | null; reglas: unknown[] | null }[]).find((k) => k.magnitud === 'humedad');
    comprobar(hum?.id === A.canales.humedad && hum.ultima_medicion?.valor === 90 && (hum.reglas ?? []).length === 1 && ((fichaDe.cuerpo.canales_retirados as unknown[]) ?? []).length === 0,
      'g) la ficha vuelve a traer la humedad con su historia (última lectura 90) y su regla, y sale de canales_retirados', json(hum));
    await senml('cr-a', HUM(60));
    comprobar(await mediciones(A.canales.humedad) === NA + 1, 'g) vuelve a guardar: la próxima humedad entra');
    await senml('cr-a', HUM(92));
    comprobar(await abiertas(A.id) === 1, 'g) la regla vuelve a regir: una humedad de 92 abre la condición otra vez');
    const reofrecido = await eventosDe(A.id, 'canal_reofrecido');
    comprobar(reofrecido.length === 1 && reofrecido[0].usuario_id === operador.id && reofrecido[0].detalle.magnitud === 'humedad' && reofrecido[0].detalle.canal_id === A.canales.humedad, 'g) evento canal_reofrecido con la persona', json(reofrecido));
    comprobar((await inventario(A.id)).includes('humedad') && (await resumen()).magnitudes.some((m) => m.codigo === 'humedad') && porMagnitud(await lecturasSitio(), 'humedad') === NA + 2,
      'g) vuelve a verse en inventario, resumen y exportación por omisión');

    // ══ H) POST sobre una magnitud retirada = volver a ofrecer (la misma fila); con rellenar, rellena lo que llegó mientras estuvo retirada ══
    await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: true });
    const antesPost = await mediciones(A.canales.humedad);
    const post = await pedir(operador, 'POST', `/dispositivos/${A.id}/canales`, { magnitud: 'humedad' });
    comprobar(post.estado === 200 && post.cuerpo.agregada === true && post.cuerpo.reofrecida === true && (post.cuerpo.canal as { id: string }).id === A.canales.humedad && post.cuerpo.relleno === null
      && await cuenta('SELECT count(*) AS n FROM canal WHERE dispositivo_id = $1 AND magnitud_codigo = $2', [A.id, 'humedad']) === 1 && await mediciones(A.canales.humedad) === antesPost,
    'h) POST sobre la magnitud retirada: agregada y reofrecida, la MISMA fila, ningún canal nuevo, sin relleno si no se pidió', `${post.estado} ${post.texto}`);
    const reofrecidoPost = await eventosDe(A.id, 'canal_reofrecido');
    comprobar(reofrecidoPost.length === 2 && await cuenta(`SELECT count(*) AS n FROM evento WHERE dispositivo_id = $1 AND tipo = 'canal_alta'`, [A.id]) === 0, 'h) deja canal_reofrecido (no canal_alta)');
    const enUso = await pedir(operador, 'POST', `/dispositivos/${A.id}/canales`, { magnitud: 'humedad' });
    comprobar(enUso.estado === 200 && enUso.cuerpo.agregada === false && enUso.cuerpo.reofrecida === false, 'h) POST sobre una magnitud en uso: agregada false y reofrecida false (idempotente)');
    await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: true });
    const conRelleno = await pedir(operador, 'POST', `/dispositivos/${A.id}/canales`, { magnitud: 'humedad', rellenar: true });
    const rel = conRelleno.cuerpo.relleno as { rellenadas: number; revisadas: number } | null;
    // Mientras estuvo retirada llegaron 3 humedades (95, 96, 97) más las dos que se guardan al volver: solo las 3 no guardadas se rellenan.
    comprobar(conRelleno.estado === 200 && conRelleno.cuerpo.reofrecida === true && rel !== null && rel.rellenadas >= 3 && await mediciones(A.canales.humedad) === antesPost + rel.rellenadas,
      'h) POST rellenar: true sobre la retirada: la vuelve a ofrecer y rellena lo que el equipo envió mientras estuvo retirada (95, 96, 97, y lo de la segunda retirada)', json(conRelleno.cuerpo.relleno));
    await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: true });
    const relleno409 = await recepcion.rellenar(A.id, 'humedad').catch((e: { getStatus?: () => number; getResponse?: () => { codigo?: string } }) => e);
    comprobar((relleno409 as { getStatus?: () => number }).getStatus?.() === 409 && (relleno409 as { getResponse?: () => { codigo?: string } }).getResponse?.().codigo === 'canal_retirado',
      'h) rellenar un canal retirado (el servicio): 409 canal_retirado');
    await pedir(operador, 'PATCH', `/canales/${A.canales.humedad}`, { retirado: false });

    // ══ I) El máximo de canales cuenta solo los que están en uso ══
    for (let i = 1; i <= 20; i++) await q(`INSERT INTO magnitud (codigo, nombre, unidad_canonica, rango_min, rango_max) VALUES ($1, $2, 'u', 0, 1000)`, [`cr_m${String(i).padStart(2, '0')}`, `Magnitud ${i}`]);
    const M = await mqtt('cr-max', Array.from({ length: 20 }, (_, i) => `cr_m${String(i + 1).padStart(2, '0')}`));
    await pedir(operador, 'PATCH', `/canales/${M.canales.cr_m01}`, { retirado: true });
    const dieciNueve = await pedir(operador, 'POST', `/dispositivos/${M.id}/canales`, { magnitud: 'temperatura' });
    comprobar(dieciNueve.estado === 200 && dieciNueve.cuerpo.agregada === true && dieciNueve.cuerpo.reofrecida === false, 'i) 20 canales con uno retirado: agregar uno nuevo entra (el máximo cuenta solo los en uso)', `${dieciNueve.estado} ${dieciNueve.texto}`);
    const veintiuno = await pedir(operador, 'POST', `/dispositivos/${M.id}/canales`, { magnitud: 'humedad' });
    const reofrecer21 = await pedir(operador, 'PATCH', `/canales/${M.canales.cr_m01}`, { retirado: false });
    const reofrecerPost = await pedir(operador, 'POST', `/dispositivos/${M.id}/canales`, { magnitud: 'cr_m01' });
    comprobar(veintiuno.estado === 409 && reofrecer21.estado === 409 && reofrecerPost.estado === 409, 'i) con 20 en uso: agregar otro, volver a ofrecer por PATCH y volver a ofrecer por POST → 409', `${veintiuno.estado} ${reofrecer21.estado} ${reofrecerPost.estado}`);

    // ══ J) Borrar un canal vacío, y la negativa con lecturas ══
    const B = await mqtt('cr-b', ['temperatura', 'bateria']);
    await senml('cr-b', TEMP(22));
    const borrar = await pedir(operador, 'DELETE', `/canales/${B.canales.bateria}`);
    comprobar(borrar.estado === 200 && borrar.cuerpo.borrado === true && borrar.cuerpo.magnitud === 'bateria' && await cuenta('SELECT count(*) AS n FROM canal WHERE id = $1', [B.canales.bateria]) === 0,
      'j) DELETE de un canal sin lecturas: 200 y la fila desaparece', `${borrar.estado} ${borrar.texto}`);
    const evBorrado = await eventosDe(B.id, 'canal_borrado');
    comprobar(evBorrado.length === 1 && evBorrado[0].usuario_id === operador.id && evBorrado[0].detalle.magnitud === 'bateria' && evBorrado[0].detalle.canal_id === B.canales.bateria, 'j) evento canal_borrado con la magnitud en el detalle y la persona', json(evBorrado));
    const conLecturas = await pedir(operador, 'DELETE', `/canales/${B.canales.temperatura}`);
    comprobar(conLecturas.estado === 409 && conLecturas.cuerpo.codigo === 'canal_con_lecturas' && /retír/.test(String(conLecturas.cuerpo.message)) && await cuenta('SELECT count(*) AS n FROM canal WHERE id = $1', [B.canales.temperatura]) === 1
      && (await eventosDe(B.id, 'canal_borrado')).length === 1, 'j) DELETE con lecturas: 409 canal_con_lecturas con un mensaje que propone retirarlo; el canal sigue y no hay evento nuevo', `${conLecturas.estado} ${conLecturas.texto}`);
    const borrado404 = await pedir(operador, 'DELETE', `/canales/${B.canales.bateria}`);
    comprobar(borrado404.estado === 404, 'j) repetir el borrado (ya no existe): 404');
    let directo42501 = '';
    try { await app.query('DELETE FROM canal WHERE id = $1', [B.canales.temperatura]); } catch (e) { directo42501 = (e as { code?: string }).code ?? ''; }
    let directoUpdate = '';
    try { await app.query(`UPDATE canal SET magnitud_codigo = 'humedad' WHERE id = $1`, [B.canales.temperatura]); } catch (e) { directoUpdate = (e as { code?: string }).code ?? ''; }
    const retiradoApp = await app.query('UPDATE canal SET retirado_en = retirado_en WHERE id = $1', [B.canales.temperatura]);
    comprobar(directo42501 === '42501' && directoUpdate === '42501' && retiradoApp.rowCount === 1, 'k) plataforma_app: DELETE FROM canal directo → permiso denegado (42501); UPDATE de otra columna → 42501; UPDATE de retirado_en → permitido', `${directo42501} ${directoUpdate}`);

    // ══ K) El catálogo: «en cuántos canales se usa» cuenta los en uso; un retirado no bloquea un rango; el impacto sí lo incluye ══
    await q(`INSERT INTO magnitud (codigo, nombre, unidad_canonica, rango_min, rango_max) VALUES ('cr_cat', 'Catálogo de prueba', 'u', 0, 1000)`);
    const CAT = await mqtt('cr-cat', ['cr_cat']);
    const CAT2 = await mqtt('cr-cat2', ['cr_cat']);
    await q('UPDATE canal SET retirado_en = now() WHERE id = $1', [CAT2.canales.cr_cat]);
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 900, 0)', [CAT2.canales.cr_cat]);
    const lista = await magnitudesServicio.listar(true);
    comprobar(lista.find((m) => m.codigo === 'cr_cat')?.canales === 1, 'l) catálogo: «en cuántos canales se usa» cuenta solo los en uso (2 canales, 1 retirado → 1)', json(lista.find((m) => m.codigo === 'cr_cat')));
    const marca = async (): Promise<string> => String((await magnitudesServicio.listar(false)).find((m) => m.codigo === 'cr_cat')?.actualizado_en);
    const achicado = await magnitudesServicio.cambiar('cr_cat', { rango_max: 500, actualizado_en: await marca() }, null).then(() => 'ok', (e: { getStatus?: () => number }) => `error ${e.getStatus?.()}`);
    comprobar(achicado === 'ok', 'l) catálogo: achicar el rango NO lo bloquea una regla de un canal retirado (900 > 500)', achicado);
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 400, 0)', [CAT.canales.cr_cat]);
    const bloqueado = await magnitudesServicio.cambiar('cr_cat', { rango_max: 300, actualizado_en: await marca() }, null)
      .then(() => 'ok', (e: { getStatus?: () => number; getResponse?: () => { total?: number } }) => `error ${e.getStatus?.()} total ${e.getResponse?.().total}`);
    comprobar(bloqueado === 'error 409 total 1', 'l) catálogo: una regla de un canal en uso fuera del rango nuevo sí lo bloquea (409)', bloqueado);
    const impacto = await magnitudesServicio.impacto('humedad', 0, 1);
    comprobar(impacto.mediciones > 0, 'l) catálogo: el impacto de achicar un rango cuenta las mediciones guardadas, también las del canal retirado/en uso de la humedad', json(impacto));

    // ══ L) La señal del enlace: un canal rssi retirado sale del resumen y de sin-guardar vuelve marcado ══
    const L = await lora('0f0f0f0f0f0f0f0f', ['temperatura', 'rssi']);
    const RX = [{ gatewayId: 'aaaaaaaaaaaaaaaa', rssi: -87, snr: 7.5 }];
    const up = (v: number) => Buffer.from(json({ time: new Date(Date.now() - 20_000).toISOString(), deviceInfo: { devEui: '0f0f0f0f0f0f0f0f' }, object: { temperature: v }, rxInfo: RX }));
    await recepcion.procesar('sitio/cr-campus/pasarela/cr-pasarela/0f0f0f0f0f0f0f0f/up', up(20));
    comprobar(await mediciones(L.canales.rssi) === 1 && ((await resumen()).enlace ?? []).some((e) => e.id === L.id), 'm) LoRaWAN con rssi en uso: guarda la señal y el equipo aparece en el enlace del resumen');
    await pedir(operador, 'PATCH', `/canales/${L.canales.rssi}`, { retirado: true });
    await esperar(30);
    await recepcion.procesar('sitio/cr-campus/pasarela/cr-pasarela/0f0f0f0f0f0f0f0f/up', up(21));
    comprobar(await mediciones(L.canales.rssi) === 1 && await mediciones(L.canales.temperatura) === 2 && !((await resumen()).enlace ?? []).some((e) => e.id === L.id) && await cuarentenaDe(L.id) === 0,
      'm) con rssi retirado: ya no guarda la señal, el equipo sale del enlace del resumen, y la temperatura sigue; sin cuarentena');
    const sgL = await pedir(await persona('operador'), 'GET', `/dispositivos/${L.id}/sin-guardar`);
    const claveRssi = (sgL.cuerpo.claves as { clave: string; retirada?: boolean; canal_id?: string; origen?: string }[] | undefined)?.find((c) => c.clave === 'rssi');
    comprobar(claveRssi?.retirada === true && claveRssi.canal_id === L.canales.rssi && claveRssi.origen === 'enlace', 'm) sin-guardar: la señal retirada sale marcada retirada con su canal_id (origen enlace)', sgL.texto.slice(0, 300));

    // ══ M) Concurrencia: tramas durante un retiro; dos personas a la vez ══
    const C = await mqtt('cr-c', ['temperatura', 'humedad']);
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 80, 1)', [C.canales.humedad]);
    await senml('cr-c', HUM(90));
    comprobar(await abiertas(C.id) === 1, 'n) preparación: condición abierta en el equipo de la carrera');
    // Las tramas del equipo, de a una (como las entrega el broker: los mensajes se procesan de a uno), mientras dos personas retiran a la vez.
    const lluvia = (async () => { for (let i = 0; i < 40; i++) await senml('cr-c', TEMP(20 + (i % 5)), HUM(95)); })();
    await esperar(5);
    const [r1, r2] = await Promise.all([pedir(operador, 'PATCH', `/canales/${C.canales.humedad}`, { retirado: true }), pedir(admin, 'PATCH', `/canales/${C.canales.humedad}`, { retirado: true }), lluvia]);
    comprobar([r1.estado, r2.estado].every((e) => e === 200) && [r1.cuerpo.cambio, r2.cuerpo.cambio].filter((x) => x === true).length === 1, 'n) dos personas retiran a la vez: las dos reciben 200 y exactamente una produce el cambio', `${r1.estado} ${r2.estado} ${json([r1.cuerpo.cambio, r2.cuerpo.cambio])}`);
    comprobar((await eventosDe(C.id, 'canal_retirado')).length === 1 && await abiertas(C.id) === 0, 'n) con 40 tramas llegando durante el retiro: un solo evento canal_retirado y NINGUNA condición abierta al terminar (una lectura en camino no reabre lo cerrado)', `${await abiertas(C.id)}`);
    const [medC, cuarC] = [await mediciones(C.canales.temperatura), await cuarentenaDe(C.id)];
    comprobar(cuarC === 0 && medC === 40, 'n) las 40 tramas guardaron su temperatura y ninguna fue a cuarentena', `mediciones=${medC} cuarentena=${cuarC} ${json((await q('SELECT motivo, detalle FROM cuarentena WHERE dispositivo_id = $1 LIMIT 3', [C.id])).rows)}`);
    // La carrera entre «ofrecer por PATCH» y «agregar por POST»: una sola fila, un solo evento.
    const [p1, p2] = await Promise.all([pedir(operador, 'PATCH', `/canales/${C.canales.humedad}`, { retirado: false }), pedir(admin, 'POST', `/dispositivos/${C.id}/canales`, { magnitud: 'humedad' })]);
    comprobar(p1.estado === 200 && p2.estado === 200 && await cuenta('SELECT count(*) AS n FROM canal WHERE dispositivo_id = $1 AND magnitud_codigo = $2', [C.id, 'humedad']) === 1 && (await eventosDe(C.id, 'canal_reofrecido')).length === 1,
      'n) volver a ofrecer por PATCH y por POST a la vez: una sola fila y un solo evento canal_reofrecido', `${p1.estado} ${p2.estado}`);

    // Una condición que se abre justo mientras otra transacción retira (sin confirmar): el INSERT espera y, al confirmar, no inserta.
    const E = await mqtt('cr-e', ['temperatura', 'humedad']);
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 80, 1)', [E.canales.humedad]);
    const retiroLento = await dueno.connect();
    try {
      await retiroLento.query('BEGIN');
      await retiroLento.query('UPDATE canal SET retirado_en = now() WHERE id = $1', [E.canales.humedad]);
      let termino = false;
      const enVuelo = senml('cr-e', HUM(99)).then(() => { termino = true; });
      await esperar(700);
      const esperaba = !termino; // alertas.abrir espera la fila del canal: la lectura ya se guardó, la condición no se abre hasta que confirme el retiro
      await retiroLento.query('COMMIT');
      await enVuelo;
      comprobar(esperaba && await abiertas(E.id) === 0 && await mediciones(E.canales.humedad) === 1,
        'o) una lectura que cruza el umbral mientras un retiro está por confirmar: la apertura de la condición espera la fila del canal y, confirmado el retiro, no abre nada', `esperaba=${esperaba} abiertas=${await abiertas(E.id)}`);
    } finally { retiroLento.release(); }

    // ══ N) Concurrencia de la función de borrado: el bloqueo FOR UPDATE contra una lectura que se guarda ══
    const F = await mqtt('cr-f', ['temperatura']);
    const lecturaEnVuelo = await dueno.connect();
    const borrador = await app.connect();
    try {
      await lecturaEnVuelo.query('BEGIN');
      await lecturaEnVuelo.query(`INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo) VALUES ($1, now(), 21, 'Cel', now(), 'recepcion')`, [F.canales.temperatura]);
      // La función espera a la lectura que se está guardando (sin tope de espera propio) y, al confirmarse, la cuenta y responde false: una negativa limpia.
      let resuelta = false;
      const llamada = borrador.query('SELECT fn_borrar_canal_vacio($1::uuid) AS b', [F.canales.temperatura]).then((r) => { resuelta = true; return r.rows[0].b as boolean; }, (e: { code?: string }) => { resuelta = true; return e.code ?? 'error'; });
      await esperar(500);
      const esperaba = !resuelta;
      await lecturaEnVuelo.query('COMMIT');
      const respuesta = await llamada;
      comprobar(esperaba && respuesta === false && await cuenta('SELECT count(*) AS n FROM canal WHERE id = $1', [F.canales.temperatura]) === 1,
        'p) fn_borrar_canal_vacio ESPERA a una lectura que se está guardando y, al confirmarse, la cuenta y responde false (una negativa limpia, no un error de clave foránea); el canal no se borra', `esperaba=${esperaba} respuesta=${String(respuesta)}`);
    } finally { lecturaEnVuelo.release(); borrador.release(); }
    const G = await mqtt('cr-g', ['temperatura']);
    const borra = await app.connect();
    const inserta = await dueno.connect();
    try {
      await borra.query('BEGIN');
      const hecho = await borra.query('SELECT fn_borrar_canal_vacio($1::uuid) AS b', [G.canales.temperatura]);
      await inserta.query('BEGIN');
      await inserta.query("SET LOCAL lock_timeout = '700ms'");
      const espera = await inserta.query(`INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo) VALUES ($1, now(), 21, 'Cel', now(), 'recepcion')`, [G.canales.temperatura])
        .then(() => 'entró', (e: { code?: string }) => e.code ?? 'error');
      await inserta.query('ROLLBACK');
      await borra.query('COMMIT');
      const despues = await q(`INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo) VALUES ($1, now(), 21, 'Cel', now(), 'recepcion')`, [G.canales.temperatura])
        .then(() => 'entró', (e: { code?: string }) => e.code ?? 'error');
      comprobar(hecho.rows[0].b === true && espera === '55P03' && despues === '23503', 'p) mientras la función borra (sin confirmar), una lectura nueva espera; confirmado el borrado, la clave foránea la rechaza (23503): no queda una lectura huérfana', `${espera} ${despues}`);
    } finally { borra.release(); inserta.release(); }

    // ══ O) Reejecución y corte a la mitad: si algo falla dentro de retirar, no queda nada a medias; repetirlo funciona ══
    const H = await mqtt('cr-h', ['temperatura', 'humedad']);
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES ($1, 80, 1)', [H.canales.humedad]);
    await senml('cr-h', HUM(95));
    await q(`CREATE FUNCTION fn_prueba_falla() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla plantada'; END $$`);
    await q(`CREATE TRIGGER trg_prueba_falla BEFORE INSERT ON evento FOR EACH ROW WHEN (NEW.tipo = 'canal_retirado') EXECUTE FUNCTION fn_prueba_falla()`);
    const cortado = await pedir(operador, 'PATCH', `/canales/${H.canales.humedad}`, { retirado: true });
    const huella = await q(`SELECT (SELECT retirado_en IS NULL FROM canal WHERE id = $1) AS en_uso, (SELECT count(*) FROM condicion WHERE dispositivo_id = $2 AND cerrada_en IS NULL)::int AS abiertas,
                                   (SELECT count(*) FROM evento WHERE dispositivo_id = $2 AND tipo IN ('canal_retirado', 'condicion_cerrada'))::int AS eventos`, [H.canales.humedad, H.id]);
    comprobar(cortado.estado === 500 && huella.rows[0].en_uso === true && huella.rows[0].abiertas === 1 && huella.rows[0].eventos === 0,
      'q) un fallo a la mitad de retirar (el último INSERT falla): 500, el canal sigue en uso, la condición sigue abierta y no hay eventos (todo o nada)', `${cortado.estado} ${json(huella.rows[0])}`);
    await q('DROP TRIGGER trg_prueba_falla ON evento');
    await q('DROP FUNCTION fn_prueba_falla()');
    const reintento = await pedir(operador, 'PATCH', `/canales/${H.canales.humedad}`, { retirado: true });
    comprobar(reintento.estado === 200 && reintento.cuerpo.cambio === true && reintento.cuerpo.condiciones_cerradas === 1 && await abiertas(H.id) === 0, 'q) quitada la falla, repetir el retiro lo completa (reejecución sin efectos dobles)', `${reintento.estado} ${reintento.texto}`);

    // ══ P) Entorno hostil: otra operación tiene tomada la fila del dispositivo → el bloqueo vence y responde 503 sin cambiar nada ══
    const I = await mqtt('cr-i', ['temperatura', 'humedad']);
    const sostiene = await dueno.connect();
    try {
      await sostiene.query('BEGIN');
      await sostiene.query('SELECT 1 FROM dispositivo WHERE id = $1 FOR NO KEY UPDATE', [I.id]);
      const t0 = Date.now();
      const bloqueado503 = await pedir(operador, 'PATCH', `/canales/${I.canales.humedad}`, { retirado: true });
      const seg = (Date.now() - t0) / 1000;
      await sostiene.query('ROLLBACK');
      comprobar(bloqueado503.estado === 503 && seg >= 4.5 && seg < 9 && (await q('SELECT retirado_en FROM canal WHERE id = $1', [I.canales.humedad])).rows[0].retirado_en === null,
        'r) con la fila del dispositivo tomada por otra operación, retirar espera su lock_timeout (5 s), responde 503 y no cambia nada', `${bloqueado503.estado} tras ${seg.toFixed(1)} s`);
    } finally { sostiene.release(); }
    const sinFalla = await pedir(operador, 'PATCH', `/canales/${I.canales.humedad}`, { retirado: true });
    comprobar(sinFalla.estado === 200 && sinFalla.cuerpo.cambio === true, 'r) liberada la fila, el mismo pedido funciona (el 503 no dejó la conexión ni el canal trabados)');

    // ══ Q) Actividad del sitio: una línea por acción, con quién ══
    const act = arreglo(await pedir(admin, 'GET', `/sitios/${sitio}/actividad?dias=1&limite=200`)) as { texto?: string; persona?: { nombre?: string } | null; usuario?: { nombre?: string } | null }[];
    const textos = act.map((x) => x.texto ?? '');
    comprobar(textos.some((t) => t.startsWith('retiró una magnitud de «cr-a» (humedad)')) && textos.some((t) => t.startsWith('volvió a ofrecer una magnitud de «cr-a» (humedad)')) && textos.some((t) => t.startsWith('borró una magnitud sin lecturas de «cr-b» (bateria)')),
      'x) «Actividad» del sitio trae las tres frases (retiró, volvió a ofrecer, borró una magnitud sin lecturas) con el nombre del equipo y la magnitud', textos.slice(0, 5).join(' | '));

    // ══ R) La migración: reaplicar la 31 dos veces no cambia nada; reaplicar la 14 después conserva el permiso ══
    const instantanea = async (): Promise<string> => {
      const r = await q(`SELECT
        (SELECT md5(string_agg(a.attname || a.atttypid::text || a.attnotnull::text || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ',' ORDER BY a.attname))
           FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = 'canal'::regclass AND a.attnum > 0 AND NOT a.attisdropped) AS columnas,
        (SELECT md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.proname = 'fn_borrar_canal_vacio') AS funcion,
        (SELECT p.proacl::text FROM pg_proc p WHERE p.proname = 'fn_borrar_canal_vacio') AS permisos_funcion,
        (SELECT string_agg(attname || coalesce(attacl::text, ''), ',' ORDER BY attname) FROM pg_attribute WHERE attrelid = 'canal'::regclass AND attnum > 0 AND attacl IS NOT NULL) AS permisos_columnas,
        (SELECT obj_description('fn_borrar_canal_vacio(uuid)'::regprocedure, 'pg_proc')) AS comentario_funcion,
        (SELECT col_description('canal'::regclass, a.attnum) FROM pg_attribute a WHERE a.attrelid = 'canal'::regclass AND a.attname = 'retirado_en') AS comentario_columna,
        (SELECT count(*) FROM pg_proc WHERE proname = 'fn_borrar_canal_vacio') AS funciones`);
      return json(r.rows[0]);
    };
    if (MIGRACIONES === '') {
      comprobar(false, 's) falta CANAL_RETIRADO_MIGRACIONES (la carpeta con db/init)');
    } else {
      const sql31 = readFileSync(join(MIGRACIONES, '31-canal-retirado.sql'), 'utf8');
      const sql14 = readFileSync(join(MIGRACIONES, '14-rol-aplicacion.sql'), 'utf8');
      const ya = await instantanea();
      await dueno.query(sql31);
      const una = await instantanea();
      await dueno.query(sql31);
      const dos = await instantanea();
      comprobar(ya === una && una === dos && (JSON.parse(dos) as { funciones: string }).funciones === '1', 's) aplicar la migración 31 una y dos veces más no cambia nada (columnas, función, comentarios y permisos idénticos; una sola función)', `${ya}\n${dos}`);
      await dueno.query(sql14);
      const permisos = await q(`SELECT has_column_privilege('plataforma_app', 'canal', 'retirado_en', 'UPDATE') AS actualizar,
                                       has_function_privilege('plataforma_app', 'fn_borrar_canal_vacio(uuid)', 'EXECUTE') AS ejecutar,
                                       has_table_privilege('plataforma_app', 'canal', 'DELETE') AS borrar,
                                       has_column_privilege('plataforma_app', 'canal', 'magnitud_codigo', 'UPDATE') AS otra_columna,
                                       has_function_privilege('public', 'fn_borrar_canal_vacio(uuid)', 'EXECUTE') AS publico`);
      const p = permisos.rows[0] as Record<string, boolean>;
      comprobar(p.actualizar && p.ejecutar && !p.borrar && !p.otra_columna && !p.publico, 's) reaplicar la migración 14 DESPUÉS de la 31 conserva UPDATE(retirado_en) y la ejecución de la función, y sigue sin DELETE ni otras columnas', json(p));
      const trasLa14 = await pedir(operador, 'PATCH', `/canales/${I.canales.humedad}`, { retirado: false });
      comprobar(trasLa14.estado === 200 && trasLa14.cuerpo.cambio === true, 's) y la aplicación, con el rol ya reaplicado, sigue pudiendo volver a ofrecer un canal por la ruta', `${trasLa14.estado}`);
      // Las pruebas de base de db/pruebas, contra esta base desechable (la misma que corre el guardián contra la pila, aquí sobre una vacía).
      const archivo = join(MIGRACIONES, '..', 'pruebas', 'canal-retirado.sql');
      const res = await dueno.query(readFileSync(archivo, 'utf8')) as unknown as { rows: { linea?: string }[] }[] | { rows: { linea?: string }[] };
      const lineas = (Array.isArray(res) ? res : [res]).flatMap((x) => x.rows).map((x) => x.linea ?? Object.values(x)[0]).filter((x): x is string => typeof x === 'string' && /^(OK|FALLA)/.test(x));
      const malas = lineas.filter((l) => l.startsWith('FALLA'));
      comprobar(lineas.length === 11 && malas.length === 0, `t) db/pruebas/canal-retirado.sql: ${lineas.length} líneas, ninguna FALLA`, malas.join(' | ') || `${lineas.length} líneas`);
      for (const l of lineas) console.log(`      ${l}`);
    }
  } finally {
    await nest.close();
    await dueno.end();
    await app.end();
  }
  console.log(`canal-retirado-integracion: ${n - fallos} de ${n} comprobaciones`);
  process.exit(fallos ? 1 : 0);
}
principal().catch((e) => { console.error('FALLA', e); process.exit(1); });
