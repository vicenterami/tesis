import { describe, expect, it, vi, type Mock } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { AlertasService } from '../alertas/alertas.service.js';
import type { BrokerService } from '../broker/broker.service.js';
import type { SupervisionService } from '../supervision/supervision.service.js';
import { EventoPanel, EventosService } from '../tiempo-real/eventos.service.js';
import { ALIAS_SEMILLA } from './adaptadores/catalogo-semilla.prueba.js';
import { ChirpstackAdaptador } from './adaptadores/chirpstack.adaptador.js';
import { MilesightAdaptador } from './adaptadores/milesight.adaptador.js';
import { PlanoAdaptador } from './adaptadores/plano.adaptador.js';
import { SenmlAdaptador } from './adaptadores/senml.adaptador.js';
import { RecepcionService } from './recepcion.service.js';
import { MAX_TRAMAS_RELLENO, TANDA_RELLENO } from './relleno.js';
import { CanalValidable, validarLectura } from './validar-lectura.js';

// Rellenar una magnitud desde las tramas retenidas (docs/10 §8.4 punto 73 (vi) y (vii); docs/19 §4 AB, punto 4), con la base simulada.
const DEVEUI = '0101010101010101';
const D = '99999999-9999-4999-8999-999999999999';
const BASE = Date.UTC(2026, 10, 25, 12, 0, 0);
const CANALES: Record<string, object> = {
  temperatura: { id: 'k-temp', magnitud: 'temperatura', unidad_canonica: 'Cel', rango_min: -40, rango_max: 85, escala_cero: null, escala_cien: null },
  presion: { id: 'k-pres', magnitud: 'presion', unidad_canonica: 'hPa', rango_min: 300, rango_max: 1100, escala_cero: null, escala_cien: null },
  rssi: { id: 'k-rssi', magnitud: 'rssi', unidad_canonica: 'dBm', rango_min: -150, rango_max: 0, escala_cero: null, escala_cien: null },
  snr: { id: 'k-snr', magnitud: 'snr', unidad_canonica: 'dB', rango_min: -32, rango_max: 32, escala_cero: null, escala_cien: null },
};
interface Retenida { payload: Buffer; topico: string; recibido_en: Date }
const RX = [{ gatewayId: 'aaaaaaaaaaaaaaaa', rssi: -87, snr: 7.5 }];
const T_UP = `sitio/uct/pasarela/chirpstack-campus/${DEVEUI}/up`;
// Una trama ChirpStack: la hora del servidor de red es la de recepción salvo que la prueba la quite o la cambie.
const up = (i: number, objeto: object = { temperature: 20 + (i % 5) }, time: string | null = new Date(BASE + i * 1000).toISOString()): Retenida => ({
  payload: Buffer.from(JSON.stringify({ ...(time === null ? {} : { time }), deviceInfo: { devEui: DEVEUI }, object: objeto, rxInfo: RX })),
  topico: T_UP, recibido_en: new Date(BASE + i * 1000),
});

function armar(o: { formato?: string; magnitudes?: string[]; estado?: string; tramas?: Retenida[]; cuarentena?: Retenida[]; retiradoTrasTandas?: number; borrado?: boolean } = {}) {
  const tramas = o.tramas ?? [];
  const cuarentena = o.cuarentena ?? [];
  const existentes = new Set<string>(); // (canal, tiempo) ya guardados: la restricción única de la base
  const query: Mock = vi.fn((sql: string, params: unknown[] = []) => {
    const s = sql.trimStart();
    if (s.startsWith('SELECT id_fisico FROM dispositivo')) return Promise.resolve({ rows: [{ id_fisico: DEVEUI }], rowCount: 1 });
    if (s.startsWith('SELECT d.id, d.estado, d.formato')) {
      return Promise.resolve({ rows: [{ id: D, estado: o.estado ?? 'activo', formato: o.formato ?? 'chirpstack', pasarela_id: 'p1', sitio_codigo: 'uct', decodificador: null,
        ultimo_fcnt: null, intervalo_esperado_s: 60, canales: 3, ventana_inicio: null, ventana_lecturas: 0, ventana_cuarentena: 0, ventana_sobre_tope: 0,
        ventana_omitidas: 0, reloj_desviado: false, receta: null, alias: ALIAS_SEMILLA, magnitudes: o.magnitudes ?? ['temperatura', 'rssi', 'snr'] }], rowCount: 1 });
    }
    if (s.startsWith('SELECT c.id, m.codigo AS magnitud')) {
      const k = (o.magnitudes ?? ['temperatura', 'rssi', 'snr']).includes(params[1] as string) ? CANALES[params[1] as string] : undefined;
      return Promise.resolve({ rows: k ? [k] : [], rowCount: k ? 1 : 0 });
    }
    if (s.startsWith('SELECT payload, topico, recibido_en FROM (')) {
      const antes = params[1] === null ? Infinity : (params[1] as Date).getTime();
      const todas = [...tramas, ...cuarentena].filter((f) => f.recibido_en.getTime() <= antes).sort((a, b) => b.recibido_en.getTime() - a.recibido_en.getTime());
      return Promise.resolve({ rows: todas.slice(0, params[2] as number), rowCount: 0 });
    }
    if (s.startsWith('SELECT 1 FROM canal WHERE id = $1 AND retirado_en IS NULL FOR SHARE')) {
      const sigue = o.retiradoTrasTandas === undefined || query.mock.calls.filter(([x]) => String(x).trimStart().startsWith('INSERT INTO medicion')).length < o.retiradoTrasTandas;
      return Promise.resolve({ rows: sigue ? [{ '?column?': 1 }] : [], rowCount: sigue ? 1 : 0 });
    }
    if (s === 'SELECT 1 FROM canal WHERE id = $1') return Promise.resolve(o.borrado ? { rows: [], rowCount: 0 } : { rows: [{ '?column?': 1 }], rowCount: 1 });
    if (s.startsWith('INSERT INTO medicion')) {
      const canal = params[0] as string;
      const ts = params[2] as string[];
      let n = 0;
      for (const t of ts) if (!existentes.has(`${canal}|${t}`)) { existentes.add(`${canal}|${t}`); n++; }
      return Promise.resolve({ rows: [], rowCount: n });
    }
    return Promise.resolve({ rows: [], rowCount: 0 });
  });
  const evaluar = vi.fn();
  const eventos = new EventosService();
  const publicados: EventoPanel[] = [];
  eventos.flujo().subscribe((e) => publicados.push(e));
  const cliente = { query, on: vi.fn(), off: vi.fn(), release: vi.fn() };
  const pool = { query, connect: () => Promise.resolve(cliente) } as unknown as Pool;
  const servicio = new RecepcionService(pool, { alRecibir: vi.fn() } as unknown as BrokerService, { evaluar } as unknown as AlertasService,
    { marcarVivo: vi.fn() } as unknown as SupervisionService, eventos, new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador());
  return { servicio, query, evaluar, publicados, cliente };
}
// El INSERT de medicion de cada tanda: sus parámetros son [canal, unidad, tiempos, valores, recibidas, orígenes, ventana].
const inserts = (query: Mock) => query.mock.calls.filter(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'));

describe('validarLectura: la validación de la recepción, sin base', () => {
  const temp: CanalValidable = { unidad_canonica: 'Cel', rango_min: -40, rango_max: 85 };
  const R = new Date('2026-11-25T12:00:00Z');
  it('convierte la unidad a la canónica y guarda -0 como 0', () => {
    expect(validarLectura({ magnitud: 'temperatura', valor: 293.15, unidad: 'K' }, temp, R, 'dispositivo')).toMatchObject({ valor: 20 });
    const cero = validarLectura({ magnitud: 'temperatura', valor: -0 }, temp, R, 'dispositivo');
    expect(Object.is((cero as { valor: number }).valor, 0)).toBe(true);
  });
  it('unidad no convertible, valor que deja de ser finito al convertir y fuera de rango: rechazo con su motivo', () => {
    expect(validarLectura({ magnitud: 'temperatura', valor: 1, unidad: 'm' }, temp, R, 'dispositivo')).toEqual({ rechazo: 'temperatura: unidad m no convertible a Cel' });
    expect(validarLectura({ magnitud: 'presion', valor: 1e306, unidad: 'bar' }, { unidad_canonica: 'hPa', rango_min: null, rango_max: null }, R, 'dispositivo'))
      .toMatchObject({ rechazo: expect.stringContaining('no cabe en un número finito') });
    expect(validarLectura({ magnitud: 'temperatura', valor: 90 }, temp, R, 'dispositivo')).toEqual({ rechazo: 'temperatura: 90 Cel fuera del rango físico [-40, 85]' });
  });
  it('hora: la del emisor si es plausible; sin marca, anterior a 2000 o muy en el futuro, la de recepción (la misma referencia)', () => {
    const ok = new Date('2026-11-25T11:59:00Z');
    expect(validarLectura({ magnitud: 'temperatura', valor: 1, tiempo: ok }, temp, R, 'dispositivo')).toMatchObject({ tiempo: ok, tiempoDelEmisor: true });
    for (const t of [undefined, new Date(0), new Date('2026-11-25T13:00:00Z')]) {
      const v = validarLectura({ magnitud: 'temperatura', valor: 1, tiempo: t }, temp, R, 'dispositivo') as { tiempo: Date; tiempoDelEmisor: boolean };
      expect(v.tiempo).toBe(R);
      expect(v.tiempoDelEmisor).toBe(false);
    }
  });
});

describe('RecepcionService.rellenar: una magnitud desde las tramas retenidas', () => {
  it('SenML directo: solo la magnitud pedida, de las tramas retenidas, con la hora de recepción de cada una', async () => {
    const pack = (i: number) => ({ payload: Buffer.from(JSON.stringify([{ n: 'temperatura', u: 'Cel', v: 20 }, { n: 'presion', u: 'hPa', v: 1000 + i }])),
      topico: 'sitio/uct/dispositivo/nodo-1/temperatura', recibido_en: new Date(BASE + i * 1000) });
    const { servicio, query } = armar({ formato: 'senml', magnitudes: ['temperatura', 'presion'], tramas: [pack(0), pack(1), pack(2)] });
    const r = await servicio.rellenar(D, 'presion');
    expect(r).toEqual({ revisadas: 3, rellenadas: 3, omitidas: 0, desde: new Date(BASE).toISOString(), hasta: new Date(BASE + 2000).toISOString(), completo: true });
    const [[, p]] = inserts(query);
    expect(p[0]).toBe('k-pres');
    expect(p[3]).toEqual([1002, 1001, 1000]); // de la más reciente a la más antigua
    expect(p[4]).toEqual([2000, 1000, 0].map((ms) => new Date(BASE + ms).toISOString())); // recibido_en = el de su trama
  });
  it('rssi y snr salen del camino lateral del enlace (rxInfo), no del adaptador, y se validan con el rango de su magnitud', async () => {
    const { servicio, query } = armar({ tramas: [up(0), up(1)] });
    expect(await servicio.rellenar(D, 'rssi')).toMatchObject({ revisadas: 2, rellenadas: 2, omitidas: 0, completo: true });
    expect(await servicio.rellenar(D, 'snr')).toMatchObject({ rellenadas: 2 });
    const [[, rssi], [, snr]] = inserts(query);
    expect([rssi[0], rssi[3]]).toEqual(['k-rssi', [-87, -87]]);
    expect([snr[0], snr[3]]).toEqual(['k-snr', [7.5, 7.5]]);
    expect(rssi[5]).toEqual(['pasarela', 'pasarela']); // la hora del servidor de red, como la recepción
  });
  it('una lectura que la validación rechaza cuenta como omitida y no se inserta; las rechazadas (cuarentena) también se releen', async () => {
    const fuera = up(1, { temperature: 120 }); // fuera de [-40, 85]
    const rechazada = up(2, { temperature: 21 });
    const { servicio, query } = armar({ tramas: [up(0, { temperature: 20 }), fuera], cuarentena: [rechazada] });
    const r = await servicio.rellenar(D, 'temperatura');
    expect(r).toMatchObject({ revisadas: 3, rellenadas: 2, omitidas: 1 });
    expect(inserts(query)[0][1][3]).toEqual([21, 20]);
  });
  // Visto en la base real (integracion/relleno.ts): una trama con una magnitud declarada y otra no entra a `trama` Y a `cuarentena` con la misma
  // hora y la misma carga; es una sola trama y se revisa una vez.
  it('una trama que está en trama y en cuarentena (misma hora, misma carga) se revisa y se cuenta una sola vez', async () => {
    const t = up(0);
    const { servicio, query } = armar({ tramas: [t], cuarentena: [{ ...t }, up(1)] });
    const r = await servicio.rellenar(D, 'rssi');
    expect(r).toMatchObject({ revisadas: 2, rellenadas: 2, omitidas: 0, completo: true });
    expect(inserts(query)[0][1][3]).toEqual([-87, -87]);
  });
  it('sin hora del emisor, la hora del dato es la de recepción de la trama (estable) y el origen es «recepcion»', async () => {
    const { servicio, query } = armar({ tramas: [up(0, { temperature: 20 }, null)] });
    await servicio.rellenar(D, 'temperatura');
    const [[sql, p]] = inserts(query);
    expect(p[2]).toEqual([new Date(BASE).toISOString()]);
    expect(p[5]).toEqual(['recepcion']);
    // y no repite lo que la recepción ya guardó con clock_timestamp(): busca la fila de ese canal con el mismo recibido_en
    expect(String(sql)).toContain('NOT EXISTS');
    expect(String(sql)).not.toContain('clock_timestamp');
  });
  it('idempotente: la segunda corrida con las mismas tramas inserta 0, con exactamente las mismas horas', async () => {
    const { servicio, query } = armar({ tramas: [up(0), up(1, { temperature: 22 }, null), up(2)] });
    const a = await servicio.rellenar(D, 'temperatura');
    const b = await servicio.rellenar(D, 'temperatura');
    expect([a.rellenadas, a.omitidas]).toEqual([3, 0]);
    expect([b.rellenadas, b.omitidas, b.revisadas]).toEqual([0, 3, 3]);
    const [[sql, p1], [, p2]] = inserts(query);
    expect(p2).toEqual(p1); // la misma hora y valor por lectura: es lo que hace repetible el relleno
    expect(String(sql)).toContain('ON CONFLICT (canal_id, tiempo) DO NOTHING');
  });
  it('no alerta, no publica en vivo, no toca el estado del equipo ni la cuarentena, y no mantiene una transacción abierta con el equipo bloqueado', async () => {
    const { servicio, query, evaluar, publicados } = armar({ tramas: [up(0), up(1)] });
    await servicio.rellenar(D, 'temperatura');
    await servicio.rellenar(D, 'rssi');
    expect(evaluar).not.toHaveBeenCalled();
    expect(publicados).toEqual([]);
    const sqls = query.mock.calls.map(([s]) => String(s).trimStart());
    expect(sqls.filter((s) => /^(INSERT INTO (estado_dispositivo|cuarentena|trama|evento)|UPDATE|DELETE)/.test(s))).toEqual([]);
    // El único bloqueo es compartido y sobre el canal (para que no lo retiren ni lo borren a mitad de una tanda): nada sobre el equipo.
    expect(sqls.some((s) => s.includes('FOR NO KEY UPDATE') || s.includes('FOR UPDATE'))).toBe(false);
    expect(sqls.filter((s) => s.includes('FOR SHARE')).every((s) => s.startsWith('SELECT 1 FROM canal WHERE id = $1'))).toBe(true);
  });
  it(`tope de ${MAX_TRAMAS_RELLENO} tramas: completo false y desde = la hora de la más antigua revisada; con rellenar_hasta = ese desde, sigue y termina`, async () => {
    const tramas = Array.from({ length: MAX_TRAMAS_RELLENO + 100 }, (_, i) => up(i));
    const { servicio, query } = armar({ tramas });
    const a = await servicio.rellenar(D, 'rssi');
    expect(a).toMatchObject({ revisadas: MAX_TRAMAS_RELLENO, rellenadas: MAX_TRAMAS_RELLENO, completo: false,
      desde: new Date(BASE + 100 * 1000).toISOString(), hasta: new Date(BASE + (MAX_TRAMAS_RELLENO + 99) * 1000).toISOString() });
    expect(inserts(query)).toHaveLength(MAX_TRAMAS_RELLENO / TANDA_RELLENO); // una transacción corta por tanda
    const b = await servicio.rellenar(D, 'rssi', new Date(a.desde as string));
    // El corte es inclusivo: la trama de la hora `desde` se vuelve a revisar y no se duplica (cuenta como omitida).
    expect(b).toMatchObject({ revisadas: 101, rellenadas: 100, omitidas: 1, completo: true, desde: new Date(BASE).toISOString() });
  });
  it('tramas con la MISMA hora de recepción a los dos lados del corte de una tanda: ninguna se pierde y ninguna se cuenta dos veces', async () => {
    // 7 tramas distintas; la 3.ª, la 4.ª y la 5.ª más recientes comparten el milisegundo: con tandas de 4, el corte cae entre ellas.
    const misma = (i: number, grados: number): Retenida => ({ ...up(i, { temperature: grados }, new Date(BASE + 2000 + grados).toISOString()), recibido_en: new Date(BASE + 3000) });
    const tramas = [up(6), up(5), misma(3, 31), misma(3, 32), misma(3, 33), up(1), up(0)];
    const { servicio, query } = armar({ tramas });
    const r = await servicio.rellenar(D, 'temperatura', undefined, { tanda: 4 });
    expect(r).toMatchObject({ revisadas: 7, rellenadas: 7, omitidas: 0, completo: true, desde: new Date(BASE).toISOString() });
    const valores = inserts(query).flatMap(([, p]) => (p as unknown[])[3] as number[]);
    expect([...valores].sort((a, b) => a - b)).toEqual([20, 20, 21, 31, 32, 33, 21].sort((a, b) => a - b));
  });
  it('el canal se retira (o se borra) entre dos tandas: el relleno se detiene con 409 canal_retirado y no inserta nada más', async () => {
    const { servicio, query } = armar({ tramas: Array.from({ length: 10 }, (_, i) => up(i)), retiradoTrasTandas: 1 });
    await expect(servicio.rellenar(D, 'temperatura', undefined, { tanda: 4 })).rejects.toMatchObject({ response: expect.objectContaining({ statusCode: 409, codigo: 'canal_retirado' }) });
    expect(inserts(query)).toHaveLength(1); // la primera tanda quedó confirmada; la segunda no llegó a insertar
    expect(query.mock.calls.map(([s]) => String(s)).filter((s) => s === 'ROLLBACK')).toHaveLength(1);
    // Si lo que pasó es que lo BORRARON, no se le dice «vuelve a ofrecerlo» (ya no existe): 404
    const b = armar({ tramas: Array.from({ length: 10 }, (_, i) => up(i)), retiradoTrasTandas: 1, borrado: true });
    await expect(b.servicio.rellenar(D, 'temperatura', undefined, { tanda: 4 })).rejects.toBeInstanceOf(NotFoundException);
  });
  it('tope de tiempo: pasado el plazo no empieza otra tanda y responde completo false con lo ya confirmado', async () => {
    const { servicio, query } = armar({ tramas: Array.from({ length: 3 * TANDA_RELLENO }, (_, i) => up(i)) });
    const ahora = Date.now();
    const reloj = vi.spyOn(Date, 'now').mockImplementation(() => ahora + (inserts(query).length >= 1 ? 60_000 : 0)); // pasada la primera tanda, el plazo venció
    try {
      const r = await servicio.rellenar(D, 'rssi');
      expect(r).toMatchObject({ revisadas: TANDA_RELLENO, rellenadas: TANDA_RELLENO, completo: false });
    } finally {
      reloj.mockRestore();
    }
  });
  it('sin tramas retenidas: ceros, sin horas y completo; un equipo de baja → 409; sin ese canal → 404; dos a la vez → 429', async () => {
    expect(await armar().servicio.rellenar(D, 'rssi')).toEqual({ revisadas: 0, rellenadas: 0, omitidas: 0, desde: null, hasta: null, completo: true });
    await expect(armar({ estado: 'baja' }).servicio.rellenar(D, 'rssi')).rejects.toBeInstanceOf(ConflictException);
    await expect(armar({ magnitudes: ['temperatura'] }).servicio.rellenar(D, 'rssi')).rejects.toBeInstanceOf(NotFoundException);
    const { servicio } = armar({ tramas: [up(0)] });
    const primera = servicio.rellenar(D, 'rssi');
    await expect(servicio.rellenar(D, 'snr')).rejects.toMatchObject({ response: expect.objectContaining({ statusCode: 429, codigo: 'relleno_en_curso' }) });
    await primera;
    expect((await servicio.rellenar(D, 'snr')).rellenadas).toBe(1); // y libera su lugar al terminar
  });
});
