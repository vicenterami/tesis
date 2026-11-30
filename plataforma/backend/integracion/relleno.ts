// Prueba de integración de «rellenar una magnitud desde las tramas retenidas» (docs/10 §8.4 punto 73 (vi) y (vii); docs/19 §4 AB, punto 4)
// contra una base REAL: la corre plataforma/pruebas/relleno-integracion.sh, que levanta una base desechable sin red con todas las migraciones.
// La aplicación compilada corre en este proceso, en un puerto efímero de 127.0.0.1, con el rol plataforma_app. Sin broker: las tramas entran
// por RecepcionService.procesar (el método que llama el broker con cada mensaje), así que las tramas retenidas son las del pipeline real;
// el relleno se pide por POST /dispositivos/{id}/canales, con sesión, como lo hace el panel. Cada comprobación imprime OK o FALLA; al final,
// «relleno-integracion: N de N comprobaciones», y sale 1 si alguna falla. Fuera de src/: no entra a la imagen ni a `pnpm test`.
import 'reflect-metadata';
import '../src/zona-utc.js';
import { createHash, randomBytes } from 'node:crypto';
import type { Type } from '@nestjs/common';
import { Pool } from 'pg';
import { SQL_TRAMAS_RETENIDAS } from '../src/recepcion/relleno.js';

const socket = process.env.RELLENO_DB_SOCKET ?? '';
if (socket === '') throw new Error('falta RELLENO_DB_SOCKET: corre plataforma/pruebas/relleno-integracion.sh');
const dueno = new Pool({ host: socket, user: 'plataforma', database: 'plataforma', max: 3 });

let fallos = 0;
let n = 0;
function comprobar(ok: boolean, texto: string, detalle = ''): void {
  n++;
  if (ok) console.log(`OK    ${texto}`);
  else { fallos++; console.log(`FALLA ${texto}${detalle ? ` · ${detalle.slice(0, 700)}` : ''}`); }
}
const q = (sql: string, p: unknown[] = []) => dueno.query(sql, p);
const cuenta = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q(sql, p)).rows[0].n);

let BASE = '';
interface Persona { cookie: string; id: string }
interface Respuesta { estado: number; cuerpo: Record<string, unknown> & { [k: string]: unknown } }
async function pedir(quien: Persona, metodo: string, ruta: string, cuerpo?: unknown): Promise<Respuesta> {
  const r = await fetch(`${BASE}${ruta}`, {
    method: metodo,
    headers: { cookie: quien.cookie, 'X-Pedido': 'panel', ...(cuerpo === undefined ? {} : { 'content-type': 'application/json' }) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  let json: unknown;
  try { json = texto === '' ? {} : JSON.parse(texto); } catch { json = { texto }; }
  return { estado: r.status, cuerpo: json as Respuesta['cuerpo'] };
}
interface Relleno { revisadas: number; rellenadas: number; omitidas: number; desde: string | null; hasta: string | null; completo: boolean }

async function principal() {
  const sitio = (await q(`INSERT INTO sitio (nombre, codigo, zona_horaria) VALUES ('Campus de prueba', 'rl-campus', 'America/Santiago') RETURNING id`)).rows[0].id as string;
  const zona = (await q(`INSERT INTO zona (sitio_id, nombre) VALUES ($1, 'Laboratorio') RETURNING id`, [sitio])).rows[0].id as string;
  const pas = (await q(`INSERT INTO pasarela (sitio_id, id_fisico, nombre, formato) VALUES ($1, 'rl-pasarela', 'Pasarela', 'chirpstack') RETURNING id`, [sitio])).rows[0].id as string;
  // intervalo_esperado_s = 5: el presupuesto de lecturas por hora (docs/10 §8.4 punto 53) es de 10 × canales × 720, de sobra para 2 000 tramas.
  const lora = async (deveui: string, magnitudes: string[]): Promise<string> => {
    const id = (await q(`INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato, pasarela_id)
       VALUES ($1, $2, $3, 5, 'lorawan', 'chirpstack', $4) RETURNING id`, [zona, deveui, `Nodo ${deveui.slice(-4)}`, pas])).rows[0].id as string;
    for (const m of magnitudes) await q('INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2)', [id, m]);
    return id;
  };
  const mqtt = async (idFisico: string, magnitudes: string[]): Promise<string> => {
    const id = (await q(`INSERT INTO dispositivo (zona_id, id_fisico, nombre, intervalo_esperado_s, via, formato)
       VALUES ($1, $2, $2, 5, 'mqtt', 'senml') RETURNING id`, [zona, idFisico])).rows[0].id as string;
    for (const m of magnitudes) await q('INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2)', [id, m]);
    return id;
  };

  Object.assign(process.env, {
    DB_NOMBRE: 'plataforma', DB_HOST: socket, DB_PUERTO: '5432', DB_APP_USUARIO: 'plataforma_app', DB_APP_CLAVE: process.env.RELLENO_CLAVE_APP,
    MQTT_URL: 'mqtt://127.0.0.1:1', MQTT_BACKEND_CLAVE: 'sin-broker-en-esta-prueba', MQTT_CLIENT_ID: 'prueba-relleno', MQTT_ADMIN_CLAVE: '', HTTP_CLAVE_ADMIN: '',
    SUPERVISION_INTERVALO_S: '3600',
  });
  const { NestFactory } = await import('@nestjs/core');
  const compilada = '../dist/app.module.js';
  const { AppModule } = (await import(compilada)) as { AppModule: Type };
  const recepcionRuta = '../dist/recepcion/recepcion.service.js';
  const { RecepcionService } = (await import(recepcionRuta)) as {
    RecepcionService: Type<{ procesar(t: string, c: Buffer): Promise<void>; rellenar(d: string, m: string, h?: Date, topes?: { maxTramas?: number; tanda?: number; ms?: number }): Promise<Relleno> }>;
  };
  const nest = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await nest.listen(0, '127.0.0.1');
  BASE = (await nest.getUrl()).replace('[::1]', '127.0.0.1');
  const recepcion = nest.get(RecepcionService);

  const persona = async (rol: string): Promise<Persona> => {
    const u = await q(`INSERT INTO usuario (nombre, email, hash_password, terminos_version_aceptada, terminos_aceptados_en, administrador_sistema)
                       VALUES ($1, $2, 'x', 1, now(), false) RETURNING id`, [`Persona ${rol}`, `${rol}-${randomBytes(4).toString('hex')}@prueba-rl.invalid`]);
    await q('INSERT INTO usuario_sitio (usuario_id, sitio_id, rol) VALUES ($1, $2, $3)', [u.rows[0].id, sitio, rol]);
    const identificador = randomBytes(32).toString('base64url');
    await q(`INSERT INTO sesion (id, usuario_id, expira_en) VALUES ($1, $2, now() + INTERVAL '1 hour')`, [createHash('sha256').update(identificador).digest('hex'), u.rows[0].id]);
    return { cookie: `__Host-sesion=${identificador}`, id: u.rows[0].id as string };
  };
  // Una trama ChirpStack v4: con la hora del servidor de red (`conHora`) o sin ella (la hora del dato es entonces la de recepción).
  const RX = [{ gatewayId: 'aaaaaaaaaaaaaaaa', rssi: -87, snr: 7.5 }];
  const up = (deveui: string, objeto: object, rxInfo: unknown = RX, conHora = true) => Buffer.from(JSON.stringify({
    ...(conHora ? { time: new Date(Date.now() - 20_000).toISOString() } : {}), deviceInfo: { devEui: deveui }, object: objeto, rxInfo,
  }));
  const tLora = (deveui: string) => `sitio/rl-campus/pasarela/rl-pasarela/${deveui}/up`;
  const enviar = async (deveui: string, k: number, objeto: (i: number) => object, rxInfo: unknown = RX, conHora = true) => {
    for (let i = 0; i < k; i++) await recepcion.procesar(tLora(deveui), up(deveui, objeto(i), rxInfo, conHora));
  };
  const senml = (id: string, registros: object[]) => recepcion.procesar(`sitio/rl-campus/dispositivo/${id}/temperatura`, Buffer.from(JSON.stringify(registros)));
  const mediciones = (d: string, mag: string) => cuenta(`SELECT count(*) AS n FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = $2`, [d, mag]);
  const rellenar = (quien: Persona, d: string, cuerpo: object) => pedir(quien, 'POST', `/dispositivos/${d}/canales`, cuerpo);
  const rel = (r: Respuesta) => r.cuerpo.relleno as Relleno;

  try {
    const operador = await persona('operador');
    const consulta = await persona('consulta');

    // ── a) Un nodo LoRaWAN sin rssi/snr; se agrega rssi con rellenar ──
    const A = '0a0a0a0a0a0a0a0a';
    const a = await lora(A, ['temperatura', 'humedad']);
    const NA = 6;
    await enviar(A, NA, (i) => ({ temperature: 20 + i, humidity: 50 + i }));
    comprobar(await mediciones(a, 'temperatura') === NA && await mediciones(a, 'humedad') === NA && await cuenta('SELECT count(*) AS n FROM trama WHERE dispositivo_id = $1', [a]) === NA
      && await cuenta('SELECT count(*) AS n FROM cuarentena WHERE dispositivo_id = $1', [a]) === 0,
    `a) el pipeline guarda temperatura y humedad (${NA} de cada una) y ${NA} tramas, sin cuarentena, sin canal de señal`);
    let r = await rellenar(operador, a, { magnitud: 'rssi', rellenar: true });
    const ra = rel(r);
    comprobar(r.estado === 200 && r.cuerpo.agregada === true && ra?.rellenadas === NA && ra.revisadas === NA && ra.omitidas === 0 && ra.completo === true,
      `a) agregar rssi con rellenar: true → agregada y relleno.rellenadas == ${NA}`, `${r.estado} ${JSON.stringify(r.cuerpo)}`);
    const unidas = await cuenta(`SELECT count(*) AS n FROM medicion m JOIN canal c ON c.id = m.canal_id
       JOIN trama t ON t.dispositivo_id = c.dispositivo_id AND t.recibido_en = m.recibido_en
      WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'rssi' AND m.valor = -87`, [a]);
    comprobar(await mediciones(a, 'rssi') === NA && unidas === NA, `a) hay ${NA} filas de rssi (-87 dBm) y cada una une con su trama por dispositivo y recibido_en`, `${await mediciones(a, 'rssi')} / ${unidas}`);
    const origenes = await q(`SELECT DISTINCT m.origen_tiempo, (m.recibido_en IS NOT NULL) AS con_recibido, (m.tiempo = t.recibido_en) AS igual_recepcion
       FROM medicion m JOIN canal c ON c.id = m.canal_id JOIN trama t ON t.dispositivo_id = c.dispositivo_id AND t.recibido_en = m.recibido_en
      WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'rssi'`, [a]);
    const vivo = await q(`SELECT DISTINCT m.origen_tiempo FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'temperatura'`, [a]);
    comprobar(origenes.rows.length === 1 && origenes.rows[0].origen_tiempo === 'pasarela' && origenes.rows[0].con_recibido === true && origenes.rows[0].igual_recepcion === false
      && vivo.rows.length === 1 && vivo.rows[0].origen_tiempo === 'pasarela',
    'a) con la hora del servidor de red: origen_tiempo «pasarela», recibido_en = el de la trama, tiempo = la hora del emisor (igual que la lectura en vivo)', JSON.stringify(origenes.rows));
    const viol = await cuenta(`SELECT count(*) AS n FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1
       AND NOT (m.recibido_en IS NOT NULL AND m.origen_tiempo IN ('dispositivo','pasarela','recepcion'))`, [a]);
    comprobar(viol === 0, 'a) ninguna fila del equipo viola ck_medicion_recepcion (la restricción rige para las filas nuevas)');
    r = await rellenar(operador, a, { magnitud: 'snr', rellenar: true });
    comprobar(rel(r)?.rellenadas === NA && await mediciones(a, 'snr') === NA, `a) lo mismo con snr (${NA} filas, 7.5 dB)`, JSON.stringify(r.cuerpo));

    // ── b) Idempotencia real ──
    const antesB = await cuenta('SELECT count(*) AS n FROM medicion');
    r = await rellenar(operador, a, { magnitud: 'rssi', rellenar: true });
    comprobar(r.estado === 200 && r.cuerpo.agregada === false && rel(r)?.rellenadas === 0 && rel(r)?.omitidas === NA && await cuenta('SELECT count(*) AS n FROM medicion') === antesB,
      'b) segunda llamada con rellenar: true sobre el canal ya existente → rellenadas 0, omitidas = las ya guardadas y medicion no cambia', JSON.stringify(r.cuerpo));

    // ── c) El canal se agrega SIN rellenar, llegan tramas en vivo (hora de recepción) y después se rellena ──
    const C = '0c0c0c0c0c0c0c0c';
    const c = await lora(C, ['temperatura']);
    const NC = 4;
    const MC = 3;
    await enviar(C, NC, (i) => ({ temperature: 20 + i }), RX, false);
    r = await rellenar(operador, c, { magnitud: 'snr' });
    comprobar(r.estado === 200 && r.cuerpo.relleno === null && await mediciones(c, 'snr') === 0, 'c) agregar snr SIN rellenar: relleno null y ninguna lectura de snr (lo anterior no se rellena)', JSON.stringify(r.cuerpo));
    await enviar(C, MC, (i) => ({ temperature: 30 + i }), RX, false);
    const enVivo = await q(`SELECT DISTINCT m.origen_tiempo FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'snr'`, [c]);
    comprobar(await mediciones(c, 'snr') === MC && enVivo.rows.length === 1 && enVivo.rows[0].origen_tiempo === 'recepcion', `c) las ${MC} tramas nuevas guardan su snr en vivo con hora de recepción (clock_timestamp)`, JSON.stringify(enVivo.rows));
    r = await rellenar(operador, c, { magnitud: 'snr', rellenar: true });
    comprobar(rel(r)?.rellenadas === NC && rel(r)?.revisadas === NC + MC && rel(r)?.omitidas === MC && await mediciones(c, 'snr') === NC + MC,
      `c) rellenar: true → solo las ${NC} anteriores; las ${MC} en vivo no se duplican (conteo exacto ${NC + MC})`, `${JSON.stringify(r.cuerpo.relleno)} · ${await mediciones(c, 'snr')}`);
    const dup = await cuenta(`SELECT count(*) AS n FROM (SELECT m.recibido_en FROM medicion m JOIN canal k ON k.id = m.canal_id WHERE k.dispositivo_id = $1 AND k.magnitud_codigo = 'snr'
       GROUP BY m.recibido_en HAVING count(*) > 1) x`, [c]);
    comprobar(dup === 0, 'c) ninguna trama tiene dos lecturas de snr (por recibido_en)');
    const orig = await q(`SELECT m.origen_tiempo, count(*)::int AS n, bool_and(m.tiempo = m.recibido_en) AS igual FROM medicion m JOIN canal k ON k.id = m.canal_id
       WHERE k.dispositivo_id = $1 AND k.magnitud_codigo = 'snr' GROUP BY 1`, [c]);
    comprobar(orig.rows.length === 1 && orig.rows[0].origen_tiempo === 'recepcion', 'c) todas con origen «recepcion»', JSON.stringify(orig.rows));

    // ── d) Una magnitud SenML declarada tarde: qué hace hoy el pipeline con una trama que trae una magnitud no declarada ──
    const D = 'rl-mqtt-01';
    const d = await mqtt(D, ['temperatura']);
    const ND_MIXTAS = 4;
    const ND_SOLO = 3;
    for (let i = 0; i < ND_MIXTAS; i++) await senml(D, [{ n: 'temperatura', u: 'Cel', v: 20 + i }, { n: 'humedad', u: '%RH', v: 40 + i }]);
    for (let i = 0; i < ND_SOLO; i++) await senml(D, [{ n: 'humedad', u: '%RH', v: 60 + i }]);
    const nTrama = await cuenta('SELECT count(*) AS n FROM trama WHERE dispositivo_id = $1', [d]);
    const cuar = await q('SELECT motivo, left(detalle, 80) AS detalle, count(*)::int AS n FROM cuarentena WHERE dispositivo_id = $1 GROUP BY 1, 2', [d]);
    const mixtasEnAmbas = await cuenta(`SELECT count(*) AS n FROM trama t WHERE t.dispositivo_id = $1 AND EXISTS (SELECT 1 FROM cuarentena c WHERE c.dispositivo_id = t.dispositivo_id AND c.recibido_en = t.recibido_en)`, [d]);
    console.log(`INFO  d) evidencia: ${ND_MIXTAS} tramas con temperatura declarada + humedad NO declarada y ${ND_SOLO} solo con humedad → trama: ${nTrama} fila(s); cuarentena: ${JSON.stringify(cuar.rows)}; tramas que están también en cuarentena (mismo recibido_en): ${mixtasEnAmbas}`);
    comprobar(nTrama === ND_MIXTAS + ND_SOLO && mixtasEnAmbas === ND_MIXTAS + ND_SOLO && cuar.rows.reduce((s, x) => s + (x.n as number), 0) === ND_MIXTAS + ND_SOLO,
      `d) la trama con una magnitud declarada y otra no entra a trama (por la declarada) Y a cuarentena «invalida» (por la otra); la que solo trae la no declarada, también a las dos (docs/10 §8.4 punto 73 viii)`);
    r = await rellenar(operador, d, { magnitud: 'humedad', rellenar: true });
    const rd = rel(r);
    comprobar(r.estado === 200 && rd?.rellenadas === ND_MIXTAS + ND_SOLO && await mediciones(d, 'humedad') === ND_MIXTAS + ND_SOLO,
      `d) agregar humedad con relleno recupera las ${ND_MIXTAS} lecturas de las tramas mixtas y las ${ND_SOLO} de las que solo traían humedad (${ND_MIXTAS + ND_SOLO} en total, sin duplicar las que están en las dos tablas)`, JSON.stringify(r.cuerpo));
    comprobar(rd?.revisadas === ND_MIXTAS + ND_SOLO, `d) revisadas cuenta cada trama una vez (${ND_MIXTAS + ND_SOLO}), no dos veces la que está en trama y en cuarentena`, JSON.stringify(rd));
    const valoresD = (await q(`SELECT string_agg(m.valor::text, ',' ORDER BY m.valor) AS s FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'humedad'`, [d])).rows[0].s;
    comprobar(valoresD === '40,41,42,43,60,61,62', 'd) los valores recuperados son los de las tramas (40–43 y 60–62)', String(valoresD));

    // ── e) Sin efectos laterales ──
    const E = '0e0e0e0e0e0e0e0e';
    const e = await lora(E, ['temperatura']);
    await enviar(E, 5, (i) => ({ temperature: 20, humidity: 80 + i }));
    // humedad no declarada: cada trama dejó además una cuarentena «invalida».
    const canalH = (await rellenar(operador, e, { magnitud: 'humedad' })).cuerpo.canal as { id: string };
    await q('INSERT INTO regla_umbral (canal_id, umbral_alto) VALUES ($1, 50)', [canalH.id]);
    const fotoEstado = async () => (await q('SELECT row_to_json(x)::text AS j FROM estado_dispositivo x WHERE dispositivo_id = $1', [e])).rows[0]?.j as string;
    const antesEstado = await fotoEstado();
    const antes = { condicion: await cuenta('SELECT count(*) AS n FROM condicion'), cuarentena: await cuenta('SELECT count(*) AS n FROM cuarentena'), trama: await cuenta('SELECT count(*) AS n FROM trama') };
    r = await rellenar(operador, e, { magnitud: 'humedad', rellenar: true });
    comprobar(r.estado === 200 && rel(r)?.rellenadas === 5, 'e) rellena 5 lecturas de humedad (todas sobre el umbral de 50 de la regla)', JSON.stringify(r.cuerpo));
    comprobar(await fotoEstado() === antesEstado, 'e) estado_dispositivo queda igual, campo por campo (visto, contador de trama, ventana de lecturas, cuarentena…)', `${antesEstado} → ${await fotoEstado()}`);
    comprobar(await cuenta('SELECT count(*) AS n FROM condicion') === antes.condicion && await cuenta('SELECT count(*) AS n FROM condicion WHERE dispositivo_id = $1', [e]) === 0,
      'e) no se abre ninguna condición, aunque las lecturas rellenadas violan la regla de umbral');
    comprobar(await cuenta('SELECT count(*) AS n FROM cuarentena') === antes.cuarentena && await cuenta('SELECT count(*) AS n FROM trama') === antes.trama, 'e) no hay filas nuevas en cuarentena ni en trama');
    const evs = await q(`SELECT detalle, usuario_id FROM evento WHERE tipo = 'canal_rellenado' AND dispositivo_id = $1`, [e]);
    const det = evs.rows[0]?.detalle as Record<string, unknown> | undefined;
    comprobar(evs.rows.length === 1 && evs.rows[0].usuario_id === operador.id && det?.magnitud === 'humedad' && det.canal_id === canalH.id && det.revisadas === 5 && det.rellenadas === 5 && det.origen === 'api'
      && typeof det.desde === 'string' && typeof det.hasta === 'string' && det.desde <= det.hasta,
    'e) exactamente un evento canal_rellenado con {canal_id, magnitud, revisadas, rellenadas, desde, hasta, origen} y quién', JSON.stringify(evs.rows));
    r = await rellenar(operador, e, { magnitud: 'humedad', rellenar: true });
    comprobar(rel(r)?.rellenadas === 0 && await cuenta(`SELECT count(*) AS n FROM evento WHERE tipo = 'canal_rellenado' AND dispositivo_id = $1`, [e]) === 1 && await fotoEstado() === antesEstado,
      'e) rellenar otra vez (0 lecturas): ningún evento más y el estado sigue igual');
    const act = (await pedir(await persona('administrador'), 'GET', `/sitios/${sitio}/actividad?limite=50`)).cuerpo as unknown as { tipo: string; texto: string }[];
    comprobar(act.some((x) => x.tipo === 'canal_rellenado' && x.texto === 'rellenó una magnitud de «Nodo 0e0e» con 5 lecturas de las tramas retenidas (humedad)'),
      'e) Actividad: «rellenó una magnitud de «…» con 5 lecturas de las tramas retenidas (humedad)»', JSON.stringify(act.filter((x) => x.tipo === 'canal_rellenado')));
    const noRegistrado = await cuenta(`SELECT count(*) AS n FROM evento WHERE tipo = 'canal_rellenado' AND dispositivo_id = $1`, [c]);
    comprobar(noRegistrado === 1, 'e) el relleno del caso c) (3… lecturas) dejó su evento, y el de b) (0 lecturas) ninguno', String(noRegistrado));

    // ── f) Validación: una lectura retenida fuera del rango de su magnitud ──
    const F = '0f0f0f0f0f0f0f0f';
    const f = await lora(F, ['temperatura']);
    await enviar(F, 1, () => ({ temperature: 20, humidity: 55 }));
    await enviar(F, 1, () => ({ temperature: 20, humidity: 150 })); // el rango de humedad es 0–100
    await enviar(F, 1, () => ({ temperature: 20, humidity: 56 }));
    r = await rellenar(operador, f, { magnitud: 'humedad', rellenar: true });
    comprobar(rel(r)?.rellenadas === 2 && rel(r)?.omitidas === 1 && rel(r)?.revisadas === 3 && await cuenta(`SELECT count(*) AS n FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND m.valor > 100`, [f]) === 0,
      'f) una humedad de 150 % retenida no se rellena y cuenta en omitidas (2 rellenadas, 1 omitida, 3 revisadas)', JSON.stringify(r.cuerpo));

    // ── g) Tope y continuación (topes chicos, solo en la llamada de la prueba) ──
    const G = '1a1a1a1a1a1a1a1a';
    const g = await lora(G, ['temperatura']);
    const NG = 23;
    await enviar(G, NG, (i) => ({ temperature: 20 + (i % 5) }));
    const distintas = await cuenta('SELECT count(DISTINCT recibido_en) AS n FROM trama WHERE dispositivo_id = $1', [g]);
    console.log(`INFO  g) ${NG} tramas, ${distintas} horas de recepción distintas`);
    await q('INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES ($1, $2)', [g, 'rssi']);
    const pasos: Relleno[] = [];
    let hasta: Date | undefined;
    for (let vuelta = 0; vuelta < 20; vuelta++) {
      const p = await recepcion.rellenar(g, 'rssi', hasta, { maxTramas: 8, tanda: 3 });
      pasos.push(p);
      if (p.completo) break;
      hasta = new Date(p.desde as string);
    }
    const sumaRevisadas = pasos.reduce((s, p) => s + p.revisadas, 0);
    const sumaRellenadas = pasos.reduce((s, p) => s + p.rellenadas, 0);
    comprobar(!pasos[0].completo && pasos[0].revisadas === 8 && pasos.at(-1)?.completo === true, 'g) con tope de 8 tramas: la primera petición termina con completo false y revisó 8; la última, con completo true',
      JSON.stringify(pasos));
    // El corte de `rellenar_hasta` es inclusivo (29/11/2026): cada continuación vuelve a revisar las tramas de la hora del corte, que cuentan
    // como omitidas (ya estaban). Lo que no puede pasar: saltarse una (rellenadas < NG) ni duplicar (medicion > NG).
    const sumaOmitidas = pasos.reduce((s, p) => s + p.omitidas, 0);
    comprobar(sumaRellenadas === NG && sumaRevisadas - sumaOmitidas === NG && sumaOmitidas >= pasos.length - 1 && await mediciones(g, 'rssi') === NG,
      `g) continuando con rellenar_hasta = desde: ${pasos.length} peticiones, ${NG} de ${NG} rellenadas, sin saltar ni duplicar (medicion: ${await mediciones(g, 'rssi')}; ${sumaOmitidas} vueltas a revisar en los cortes)`, JSON.stringify(pasos));
    const hastaPlazo = await recepcion.rellenar(g, 'rssi', undefined, { ms: 1 }).catch((x: unknown) => x);
    comprobar(typeof hastaPlazo === 'object' && hastaPlazo !== null, 'g) con un plazo de 1 ms responde (completo false con lo que alcanzó, o 503), sin dejar medicion duplicada y sin colgarse', JSON.stringify(hastaPlazo).slice(0, 200));
    comprobar(await mediciones(g, 'rssi') === NG, 'g) tras el plazo cortado la cuenta sigue exacta');

    // ── h) Baja y permisos ──
    const H = '1b1b1b1b1b1b1b1b';
    const h = await lora(H, ['temperatura']);
    await enviar(H, 3, (i) => ({ temperature: 20 + i }));
    r = await rellenar(consulta, h, { magnitud: 'rssi', rellenar: true });
    comprobar(r.estado === 403 && await cuenta('SELECT count(*) AS n FROM canal WHERE dispositivo_id = $1', [h]) === 1, 'h) perfil de consulta → 403 y no se agrega ni se rellena nada', `${r.estado}`);
    await q("UPDATE dispositivo SET estado = 'baja' WHERE id = $1", [h]);
    const antesH = await cuenta('SELECT count(*) AS n FROM medicion');
    r = await rellenar(operador, h, { magnitud: 'rssi', rellenar: true });
    comprobar(r.estado === 409 && await cuenta('SELECT count(*) AS n FROM medicion') === antesH && await cuenta('SELECT count(*) AS n FROM canal WHERE dispositivo_id = $1', [h]) === 1,
      'h) dispositivo de baja → 409 y nada rellenado ni agregado', `${r.estado} ${JSON.stringify(r.cuerpo)}`);
    r = await rellenar(operador, a, { magnitud: 'rssi', rellenar: 'sí' });
    comprobar(r.estado === 400, 'h) rellenar con un valor que no es booleano → 400', `${r.estado}`);
    r = await rellenar(operador, a, { magnitud: 'rssi', rellenar: true, rellenar_hasta: 'ayer' });
    comprobar(r.estado === 400, 'h) rellenar_hasta que no es una hora ISO → 400', `${r.estado}`);

    // ── i) EXPLAIN y tiempo medido con 2 000 tramas ──
    const I = '1c1c1c1c1c1c1c1c';
    const i = await lora(I, ['temperatura']);
    const NI = 2000;
    const t0 = Date.now();
    await enviar(I, NI, (k) => ({ temperature: 20 + (k % 5) }));
    const msPipeline = Date.now() - t0;
    await q('ANALYZE trama');
    await q('ANALYZE cuarentena');
    // Un equipo con pocas tramas entre las 2 000 de otro, y con tramas de días anteriores: para ver el plan con varios chunks (un día cada uno).
    // Las 5 tramas antiguas se INSERTAN A MANO en `trama` (el pipeline siempre pone la hora de ahora); son tramas ChirpStack reales en su forma.
    const J = '1d1d1d1d1d1d1d1d';
    const j = await lora(J, ['temperatura']);
    await enviar(J, 3, (k) => ({ temperature: 21 + k }));
    for (let dia = 2; dia <= 6; dia++) {
      await q(`INSERT INTO trama (dispositivo_id, recibido_en, topico, payload, adaptador) VALUES ($1, now() - $2 * INTERVAL '1 day', $3, $4, 'chirpstack')`,
        [j, dia, tLora(J), up(J, { temperature: 20 }, RX, false)]);
    }
    await q('ANALYZE trama');
    await q('ANALYZE cuarentena');
    const plan = async (id: string, extra: string) => {
      const c = await dueno.connect();
      try {
        await c.query('BEGIN');
        if (extra) await c.query(extra);
        const p = await c.query(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY ON) ${SQL_TRAMAS_RETENIDAS.replace(/\$1/g, `'${id}'::uuid`).replace(/\$2/g, 'NULL').replace(/\$3/g, '500')}`);
        await c.query('ROLLBACK');
        return p.rows.map((x) => x['QUERY PLAN'] as string).join('\n');
      } finally { c.release(); }
    };
    const sangra = (t: string) => t.split('\n').map((l) => `        ${l}`).join('\n');
    const planJ = await plan(j, '');
    const planJSinSeq = await plan(j, 'SET LOCAL enable_seqscan = off');
    const planI = await plan(i, '');
    const chunksTrama = (await q("SELECT count(*)::int AS n FROM timescaledb_information.chunks WHERE hypertable_name = 'trama'")).rows[0].n as number;
    const filasTrama = await cuenta('SELECT count(*) AS n FROM trama');
    console.log(`INFO  i) trama: ${filasTrama} filas en ${chunksTrama} chunks; plan de un equipo con 8 tramas (normal):\n${sangra(planJ)}\nINFO  i) plan de ese equipo con seqscan apagado (el índice que prefiere):\n${sangra(planJSinSeq)}\nINFO  i) plan del equipo que tiene casi todas las filas (2 000):\n${sangra(planI)}`);
    // Con tablas diminutas, el planificador lee a secuencial los chunks de una fila (es lo más barato ahí); con el seqscan apagado se ve qué índice usa.
    comprobar(/idx_trama_dispositivo_id/.test(planJ) && /idx_trama_dispositivo_id/.test(planJSinSeq) && /idx_cuarentena_dispositivo_id/.test(planJSinSeq) && !/Seq Scan/.test(planJSinSeq),
      'i) la lectura usa idx_trama_dispositivo_id (por chunk) y, en cuarentena, idx_cuarentena_dispositivo_id: con el seqscan apagado no queda ningún Seq Scan', planJSinSeq.slice(0, 600));
    comprobar(/ChunkAppend/.test(planI) && /never executed/.test(planI) && !/Seq Scan on _hyper_2_2_chunk/.test(planI),
      `i) con un equipo que tiene casi todas las filas, el plan lee los chunks de la hora más reciente a la más antigua y los antiguos «never executed» (el LIMIT corta antes de tocarlos; trama tiene ${chunksTrama} chunks, ${filasTrama} filas)`, planI.slice(0, 700));
    r = await rellenar(operador, j, { magnitud: 'rssi', rellenar: true });
    comprobar(rel(r)?.revisadas === 8 && rel(r)?.rellenadas === 8 && rel(r)?.completo === true && new Date(rel(r).desde as string).getTime() < Date.now() - 5.9 * 86_400_000,
      'i) un equipo con tramas de hace 2 a 6 días y 3 de ahora: 8 revisadas y 8 rellenadas; «desde» es la más antigua (hace ~6 días)', JSON.stringify(r.cuerpo));
    const antiguas = await cuenta(`SELECT count(*) AS n FROM medicion m JOIN canal c ON c.id = m.canal_id WHERE c.dispositivo_id = $1 AND c.magnitud_codigo = 'rssi' AND m.recibido_en < now() - INTERVAL '1 day' AND m.origen_tiempo = 'recepcion' AND m.tiempo = m.recibido_en`, [j]);
    comprobar(antiguas === 5, 'i) las 5 antiguas (sin hora del emisor) quedan con tiempo = recibido_en de su trama y origen «recepcion»', String(antiguas));
    const t1 = Date.now();
    r = await rellenar(operador, i, { magnitud: 'rssi', rellenar: true });
    const ms = Date.now() - t1;
    console.log(`INFO  i) pipeline de ${NI} tramas: ${msPipeline} ms; relleno de ${NI} tramas por la ruta (${NI / 500} tandas): ${ms} ms; ${JSON.stringify(r.cuerpo.relleno)}`);
    comprobar(rel(r)?.rellenadas === NI && rel(r)?.completo === true && await mediciones(i, 'rssi') === NI, `i) rellenar ${NI} tramas: ${NI} rellenadas y completo, en ${ms} ms`, JSON.stringify(r.cuerpo));

    // ── j) Reaplicar: seguidas y a la vez ──
    r = await rellenar(operador, i, { magnitud: 'rssi', rellenar: true });
    comprobar(rel(r)?.rellenadas === 0 && await mediciones(i, 'rssi') === NI, 'j) dos veces seguidas: la segunda rellena 0 y la cuenta sigue en 2 000');
    const [x, y] = await Promise.all([rellenar(operador, i, { magnitud: 'snr', rellenar: true }), rellenar(operador, i, { magnitud: 'snr', rellenar: true })]);
    const estados = [x.estado, y.estado].sort();
    const rechazada = [x, y].find((z) => z.estado !== 200);
    console.log(`INFO  j) dos relleno a la vez sobre el mismo equipo: estados ${estados.join(' y ')}${rechazada ? ` · la rechazada: ${JSON.stringify(rechazada.cuerpo).slice(0, 160)}` : ''}`);
    comprobar(await mediciones(i, 'snr') === NI, 'j) dos promesas en paralelo sobre el mismo equipo: snr queda en exactamente 2 000 (sin duplicar)', `${await mediciones(i, 'snr')}`);
    comprobar(estados.join() === '200,429' && (rechazada?.cuerpo as { codigo?: string } | undefined)?.codigo === 'relleno_en_curso' || estados.join() === '200,200',
      'j) la segunda responde 429 relleno_en_curso (o, si la primera ya terminó, 200 con 0 rellenadas)', JSON.stringify([x.cuerpo.relleno, y.cuerpo]).slice(0, 300));
    const tras = await rellenar(operador, i, { magnitud: 'snr', rellenar: true });
    comprobar(tras.estado === 200 && rel(tras)?.rellenadas === 0, 'j) la guarda se libera: una petición después vuelve a responder 200');
  } finally {
    await nest.close();
    await dueno.end();
  }
  console.log(`relleno-integracion: ${n - fallos} de ${n} comprobaciones`);
  process.exit(fallos ? 1 : 0);
}
principal().catch((e) => { console.error('FALLA', e); process.exit(1); });
