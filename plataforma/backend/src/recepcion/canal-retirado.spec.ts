import { describe, expect, it, vi } from 'vitest';
import { HttpException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import type { AlertasService } from '../alertas/alertas.service.js';
import type { BrokerService } from '../broker/broker.service.js';
import type { SupervisionService } from '../supervision/supervision.service.js';
import { EventosService } from '../tiempo-real/eventos.service.js';
import { ChirpstackAdaptador } from './adaptadores/chirpstack.adaptador.js';
import { ALIAS_SEMILLA } from './adaptadores/catalogo-semilla.prueba.js';
import type { Adaptador } from './adaptadores/adaptador.js';
import { MilesightAdaptador } from './adaptadores/milesight.adaptador.js';
import { PlanoAdaptador } from './adaptadores/plano.adaptador.js';
import { SenmlAdaptador } from './adaptadores/senml.adaptador.js';
import { RecepcionService } from './recepcion.service.js';
import { EquipoSinGuardar, FilaRetenida, magnitudesQueNoVienen, revisarTramas } from './sin-guardar.js';

// La lectura de un canal RETIRADO no es una trama inválida (docs/10 §8.4 punto 73 iii; migración 31): se omite con su motivo propio, sin cuarentena,
// y el resto de la trama se guarda como siempre. Con la base simulada: qué sentencias salen y cuáles no. La base real, en canal-retirado-integracion.sh.
const TOPICO = 'sitio/uct/dispositivo/dev-0001/temperatura';
const T_BASE = new Date('2026-11-27T15:00:00.123456Z');
const pack = (...nombres: [string, string, number][]): Buffer => Buffer.from(JSON.stringify(nombres.map(([n, u, v]) => ({ n, u, v }))));
const TEMP: [string, string, number] = ['temperatura', 'Cel', 21];
const HUM: [string, string, number] = ['humedad', '%', 50];
const PRES: [string, string, number] = ['presion', 'hPa', 1013];

function armar(o: { enUso?: string[]; retiradas?: string[]; falla23503?: boolean } = {}) {
  const enUso = o.enUso ?? ['temperatura'];
  const retiradas = o.retiradas ?? ['humedad'];
  const consultas: [string, unknown[]][] = [];
  const query = vi.fn((sql: string, params: unknown[] = []) => {
    consultas.push([sql.replace(/\s+/g, ' ').trim(), params]);
    if (sql.startsWith('SELECT d.id, d.estado, d.formato')) {
      return Promise.resolve({ rows: [{ id: 'd1', estado: 'activo', formato: 'senml', pasarela_id: null, sitio_codigo: 'uct', decodificador: null, ultimo_fcnt: null, intervalo_esperado_s: 60,
        canales: enUso.length, ventana_inicio: null, ventana_lecturas: 0, ventana_cuarentena: 0, ventana_sobre_tope: 0, ventana_omitidas: 0, reloj_desviado: false, receta: null, alias: null, magnitudes: enUso }], rowCount: 1 });
    }
    if (sql.trimStart().startsWith('SELECT c.id, m.codigo AS magnitud')) {
      const m = params[1] as string;
      const fila = { id: `k-${m}`, magnitud: m, unidad_canonica: m === 'temperatura' ? 'Cel' : '%', rango_min: -40, rango_max: 200, escala_cero: null, escala_cien: null };
      return Promise.resolve({ rows: enUso.includes(m) ? [fila] : [], rowCount: enUso.includes(m) ? 1 : 0 });
    }
    if (sql.startsWith('SELECT 1 FROM canal c WHERE c.dispositivo_id')) {
      const hay = retiradas.includes(params[1] as string);
      return Promise.resolve({ rows: hay ? [{ '?column?': 1 }] : [], rowCount: hay ? 1 : 0 });
    }
    if (sql.trimStart().startsWith('INSERT INTO medicion')) {
      if (o.falla23503) return Promise.reject(Object.assign(new Error('fk'), { code: '23503' }));
      return Promise.resolve({ rows: [{ tiempo: T_BASE }], rowCount: 1 });
    }
    if (sql.startsWith('INSERT INTO estado_dispositivo')) return Promise.resolve({ rows: [{ visto_por_ultima_vez: T_BASE }], rowCount: 1 });
    return Promise.resolve({ rows: [], rowCount: 1 });
  });
  const evaluar = vi.fn();
  const marcarVivo = vi.fn();
  const servicio = new RecepcionService({ query } as unknown as Pool, { alRecibir: vi.fn() } as unknown as BrokerService, { evaluar } as unknown as AlertasService,
    { marcarVivo, abrirTope: vi.fn(), cerrarTope: vi.fn(), abrirRelojDesviado: vi.fn(), cerrarRelojDesviado: vi.fn() } as unknown as SupervisionService,
    new EventosService(), new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador(), { get: () => undefined } as unknown as ConfigService);
  return { servicio, query, consultas, evaluar, marcarVivo };
}
const cuarentenas = (c: [string, unknown[]][]) => c.filter(([s]) => s.startsWith('INSERT INTO cuarentena')).map(([, p]) => ({ motivo: p[2] as string, detalle: p[4] as string }));
const sentencias = (c: [string, unknown[]][], inicio: string) => c.filter(([s]) => s.startsWith(inicio));

describe('RecepcionService: lectura de un canal retirado', () => {
  it('trama mixta (temperatura en uso, humedad retirada): se guarda la temperatura, la humedad se omite SIN cuarentena, la trama cruda queda y el equipo se marca vivo', async () => {
    const { servicio, consultas, evaluar, marcarVivo } = armar();
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await servicio.procesar(TOPICO, pack(TEMP, HUM));
      expect(sentencias(consultas, 'INSERT INTO medicion')).toHaveLength(1);
      expect(sentencias(consultas, 'INSERT INTO medicion')[0][1][0]).toBe('k-temperatura');
      expect(cuarentenas(consultas)).toEqual([]); // el canal retirado no es un error del equipo
      expect(sentencias(consultas, 'INSERT INTO trama')).toHaveLength(1);
      expect(evaluar).toHaveBeenCalledTimes(1);
      expect(marcarVivo).toHaveBeenCalledWith('d1', 'dev-0001');
      // El log nombra lo omitido y el contador de guardadas sigue siendo el de lo guardado (1/2).
      const linea = log.mock.calls.map(([m]) => String(m)).find((m) => m.includes('lecturas guardadas'));
      expect(linea).toContain('1/2 lecturas guardadas');
      expect(linea).toContain('1 lectura(s) de canal retirado omitida(s) (sin cuarentena): humedad');
    } finally { log.mockRestore(); }
  });
  it('trama SOLO de canales retirados: no es inválida (sin cuarentena), se conserva la trama cruda, el equipo se marca vivo y visto se actualiza; no se evalúa ningún umbral', async () => {
    const { servicio, consultas, evaluar, marcarVivo } = armar();
    await servicio.procesar(TOPICO, pack(HUM));
    expect(sentencias(consultas, 'INSERT INTO medicion')).toHaveLength(0);
    expect(cuarentenas(consultas)).toEqual([]);
    expect(sentencias(consultas, 'INSERT INTO trama')).toHaveLength(1); // para que «volver a ofrecer» con rellenar la encuentre y la revisión la vea
    const estado = sentencias(consultas, 'INSERT INTO estado_dispositivo');
    expect(estado).toHaveLength(1); // visto_por_ultima_vez = now() en ese INSERT, igual que con cualquier trama del equipo
    expect(estado[0][1][7]).toBe(true); // «dejó huella»: el contador de trama avanza
    expect(marcarVivo).toHaveBeenCalledWith('d1', 'dev-0001');
    expect(evaluar).not.toHaveBeenCalled();
  });
  it('los rechazos de verdad no se pierden: una magnitud sin canal (ni retirado) sigue yendo a cuarentena «invalida», y la retirada no aparece en su detalle', async () => {
    const { servicio, consultas } = armar();
    await servicio.procesar(TOPICO, pack(TEMP, HUM, PRES));
    const c = cuarentenas(consultas);
    expect(c).toHaveLength(1);
    expect(c[0].motivo).toBe('invalida');
    expect(c[0].detalle).toBe('presion: canal no declarado para este dispositivo');
    expect(sentencias(consultas, 'INSERT INTO medicion')).toHaveLength(1);
  });
  it('retirada y una magnitud sin declarar, sin nada guardado: la cuarentena es por la no declarada, y la trama cruda queda también en `trama` (punto 73 viii)', async () => {
    const { servicio, consultas } = armar();
    await servicio.procesar(TOPICO, pack(HUM, PRES));
    expect(cuarentenas(consultas).map((x) => x.detalle)).toEqual(['presion: canal no declarado para este dispositivo']);
    expect(sentencias(consultas, 'INSERT INTO trama')).toHaveLength(1);
  });
  it('la búsqueda del canal y las magnitudes declaradas excluyen los retirados; el conteo de canales del presupuesto NO (retirar no achica el tope)', async () => {
    const { servicio, consultas } = armar();
    await servicio.procesar(TOPICO, pack(TEMP));
    const dispositivo = consultas.find(([s]) => s.startsWith('SELECT d.id, d.estado'))?.[0] ?? '';
    expect(dispositivo).toContain('(SELECT count(*)::int FROM canal c WHERE c.dispositivo_id = d.id) AS canales');
    expect(dispositivo).toContain('ARRAY(SELECT c.magnitud_codigo FROM canal c WHERE c.dispositivo_id = d.id AND c.retirado_en IS NULL) AS magnitudes');
    expect(consultas.find(([s]) => s.startsWith('SELECT c.id, m.codigo AS magnitud'))?.[0]).toContain('AND c.retirado_en IS NULL');
  });
  it('un canal en uso no paga la consulta de «¿está retirado?»: solo se hace cuando no hay canal en uso', async () => {
    const { servicio, consultas } = armar();
    await servicio.procesar(TOPICO, pack(TEMP));
    expect(sentencias(consultas, 'SELECT 1 FROM canal c WHERE c.dispositivo_id')).toHaveLength(0);
  });
  it('el canal se borró entre buscarlo y guardar la lectura (23503): rechazo normal con su motivo, no un error que corte el pipeline', async () => {
    const { servicio, consultas } = armar({ falla23503: true });
    await expect(servicio.procesar(TOPICO, pack(TEMP))).resolves.toBeUndefined();
    expect(cuarentenas(consultas).map((x) => x.motivo)).toEqual(['invalida']);
    expect(cuarentenas(consultas)[0].detalle).toContain('se borró mientras llegaba la lectura');
  });
  it('por HTTP: una trama solo de canales retirados no es inválida (el resumen trae `retiradas`; el controlador responde 202, no 422)', async () => {
    const { servicio } = armar();
    const r = await servicio.procesarHttp('dev-0001', pack(HUM), undefined);
    expect(r).toMatchObject({ guardadas: 0, duplicadas: 0, rechazos: [], malformada: null, retiradas: ['humedad'] });
  });
  it('rellenar una magnitud retirada → 409 canal_retirado (no 404): se vuelve a ofrecer primero', async () => {
    const { query } = armar();
    const cliente = { query, release: vi.fn(), on: vi.fn(), off: vi.fn() };
    const q = vi.fn((sql: string, p?: unknown[]) => (sql.startsWith('SELECT id_fisico FROM dispositivo') ? Promise.resolve({ rows: [{ id_fisico: 'dev-0001' }] }) : query(sql, p)));
    const pool = { query: q, connect: () => Promise.resolve({ ...cliente, query: q }) } as unknown as Pool;
    const servicio = new RecepcionService(pool, { alRecibir: vi.fn() } as unknown as BrokerService, {} as AlertasService, {} as SupervisionService, new EventosService(),
      new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador(), { get: () => undefined } as unknown as ConfigService);
    const e = await servicio.rellenar('d1', 'humedad').catch((x: unknown) => x as HttpException);
    expect((e as HttpException).getStatus()).toBe(409);
    expect((e as HttpException).getResponse()).toMatchObject({ codigo: 'canal_retirado' });
    const noExiste = await servicio.rellenar('d1', 'presion').catch((x: unknown) => x as HttpException);
    expect((noExiste as HttpException).getStatus()).toBe(404);
  });
});

// «Lo que la trama trae y no se guarda»: la marca de lo retirado (docs/19 §4 AB, punto 5d) y lo que no viene (punto 5c).
const ADAPTADORES = new Map<string, Adaptador>([new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador()].map((a) => [a.nombre, a]));
const DEVEUI = '0101010101010101';
const CATALOGO = new Set(['temperatura', 'humedad', 'presion', 'bateria', 'rssi', 'snr']);
const nodo = (extra: Partial<EquipoSinGuardar> = {}): EquipoSinGuardar => ({
  formato: 'chirpstack', idFisico: DEVEUI, declaradas: ['temperatura'], catalogo: CATALOGO, decodificador: null, receta: null, alias: ALIAS_SEMILLA, ...extra,
});
const up = (objeto: object, rxInfo: unknown = [{ gatewayId: 'aaaaaaaaaaaaaaaa', rssi: -87, snr: 7.5 }]): Buffer =>
  Buffer.from(JSON.stringify({ time: '2026-11-25T12:00:00Z', deviceInfo: { devEui: DEVEUI }, object: objeto, rxInfo }));
const fila = (payload: Buffer, minuto: number): FilaRetenida => ({ payload, topico: `sitio/uct/pasarela/p/${DEVEUI}/up`, recibido_en: new Date(Date.UTC(2026, 10, 25, 12, minuto)) });

describe('revisarTramas: magnitudes retiradas y lo que no viene', () => {
  it('una magnitud retirada que el equipo sigue enviando sale marcada `retirada: true` con el `canal_id` (el que se vuelve a ofrecer); una sin canal, sin la marca; la señal retirada, también', () => {
    const r = revisarTramas([fila(up({ temperature: 21, humidity: 55, pressure: 1013 }), 1)],
      nodo({ retiradas: new Map([['humedad', 'k-hum'], ['rssi', 'k-rssi']]) }), ADAPTADORES);
    const por = (m: string) => r.claves.find((c) => c.magnitud === m);
    expect(por('humedad')).toMatchObject({ retirada: true, canal_id: 'k-hum', valor: 55 });
    expect(por('rssi')).toMatchObject({ retirada: true, canal_id: 'k-rssi', origen: 'enlace' });
    expect(por('snr')?.retirada).toBeUndefined();
    expect(por('presion')?.retirada).toBeUndefined();
    expect(Object.keys(por('presion') ?? {})).not.toContain('canal_id');
    expect(por('temperatura')).toBeUndefined(); // la declarada (en uso) no es «sin guardar»
  });
  it('vienen: lo que trae el sensor, y rssi y snr cuando la trama trae rxInfo (cuentan como «viene»); sin rxInfo, no', () => {
    const con = revisarTramas([fila(up({ temperature: 21 }), 1)], nodo(), ADAPTADORES);
    expect([...con.vienen].sort()).toEqual(['rssi', 'snr', 'temperatura']);
    const sin = revisarTramas([fila(up({ temperature: 21 }, []), 1)], nodo(), ADAPTADORES);
    expect([...sin.vienen]).toEqual(['temperatura']);
    expect(con.entendidas).toBe(1);
  });
  it('no_vienen: los canales EN USO que ninguna trama trae (con su nombre); lo que sí viene no aparece', () => {
    const enUso = [{ canal_id: 'k1', magnitud: 'temperatura', nombre: 'Temperatura' }, { canal_id: 'k2', magnitud: 'bateria', nombre: 'Nivel de batería' }, { canal_id: 'k3', magnitud: 'rssi', nombre: 'Intensidad de señal' }];
    const r = revisarTramas([fila(up({ temperature: 21 }), 1), fila(up({ temperature: 22 }), 2)], nodo({ declaradas: ['temperatura', 'bateria', 'rssi'] }), ADAPTADORES);
    expect(magnitudesQueNoVienen(enUso, r)).toEqual([{ canal_id: 'k2', magnitud: 'bateria', nombre: 'Nivel de batería' }]);
  });
  it('sin ninguna trama entendida (vacío o ilegibles) no se concluye nada: no_vienen queda vacía', () => {
    const enUso = [{ canal_id: 'k1', magnitud: 'temperatura', nombre: 'Temperatura' }];
    expect(magnitudesQueNoVienen(enUso, revisarTramas([], nodo(), ADAPTADORES))).toEqual([]);
    expect(magnitudesQueNoVienen(enUso, revisarTramas([fila(Buffer.from('{"roto'), 1)], nodo(), ADAPTADORES))).toEqual([]);
  });
  it('clavesSinGuardar sigue devolviendo solo la lista (los llamadores de antes no cambian)', async () => {
    const { clavesSinGuardar } = await import('./sin-guardar.js');
    expect(Array.isArray(clavesSinGuardar([fila(up({ temperature: 21 }), 1)], nodo(), ADAPTADORES))).toBe(true);
  });
});

