import { describe, expect, it, vi, type Mock } from 'vitest';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { AlertasService } from '../alertas/alertas.service.js';
import { BrokerService } from '../broker/broker.service.js';
import { SupervisionService } from '../supervision/supervision.service.js';
import { EventoPanel, EventosService } from '../tiempo-real/eventos.service.js';
import { ChirpstackAdaptador } from './adaptadores/chirpstack.adaptador.js';
import { ALIAS_SEMILLA, recetaSiSembrada } from './adaptadores/catalogo-semilla.prueba.js';
import { MilesightAdaptador } from './adaptadores/milesight.adaptador.js';
import { PlanoAdaptador } from './adaptadores/plano.adaptador.js';
import { SenmlAdaptador } from './adaptadores/senml.adaptador.js';
import { inicioDeVentana } from './cuota.js';
import { RecepcionService } from './recepcion.service.js';

// Prueba el CONTRATO del pipeline con la base y los módulos vecinos simulados (docs/10 §4):
// «vivo» es salud del enlace, no calidad del dato. Un dispositivo autenticado que manda una trama
// que ningún adaptador entiende va a cuarentena Y se marca vivo; uno no registrado, ni lo uno ni lo otro.
describe('RecepcionService: filtro 6 (supervisar) corre siempre tras autenticar', () => {
  // Las cuarentenas que esta prueba provoca a propósito escriben WARN en el registro. Se dejan ver a
  // propósito (decisión del 23/09): el ruido de un rechazo es evidencia de que el filtro actúa; silenciarlo
  // esconde comportamiento.
  const TOPICO = 'sitio/uct/dispositivo/dev-0001/temperatura';
  const T_BASE = new Date('2026-10-09T15:00:00.123456Z'); // la marca que «pone la base» en los RETURNING

  // El dispositivo de prueba declara «plano» salvo que la prueba diga otro formato (despacho por formato: docs/10 §8.4 punto 47).
  type Disp = { id: string; estado: string; sitio_codigo?: string; formato?: string; pasarela_id?: string | null; decodificador?: string | null; ultimo_fcnt?: string | null;
    intervalo_esperado_s?: number; canales?: number; ventana_inicio?: Date | null; ventana_lecturas?: number; ventana_cuarentena?: number; ventana_sobre_tope?: number; ventana_omitidas?: number;
    reloj_desviado?: boolean };
  type Pas = { id: string; activo: boolean; sitio_codigo: string };
  // escala: la calibración del canal (migración 18); por defecto, sin calibración.
  // topes: las variables del tope por emisor (docs/10 §8.4 punto 53); por defecto, los valores de producción.
  function armar(dispositivo: Disp | undefined, duplicada = false, pasarela?: Pas, escala: { cero: number; cien: number } | null = null, topes: Record<string, string> = {}) {
    const canal = { id: 'k1', magnitud: 'temperatura', unidad_canonica: 'Cel', rango_min: -40, rango_max: 85, escala_cero: escala?.cero ?? null, escala_cien: escala?.cien ?? null };
    const query = vi.fn((sql: string, params?: unknown[]) => {
      // El dispositivo de prueba está registrado en el sitio «uct», el mismo del tópico, salvo que la prueba diga otro.
      if (sql.startsWith('SELECT d.id, d.estado, d.formato, d.pasarela_id, s.codigo AS sitio_codigo, d.decodificador, e.ultimo_fcnt, d.intervalo_esperado_s')) {
        const base = { sitio_codigo: 'uct', formato: 'plano', pasarela_id: null, decodificador: null as string | null | undefined, ultimo_fcnt: null, intervalo_esperado_s: 60, canales: 1,
          ventana_inicio: null, ventana_lecturas: 0, ventana_cuarentena: 0, ventana_sobre_tope: 0, ventana_omitidas: 0, reloj_desviado: false, ...dispositivo };
        // Con la forma que devuelve la consulta real (migración 27): la receta si el nodo tiene una, y los alias solo en los formatos de
        // pasarela. El SQL de esa consulta no corre aquí: lo prueban el banco (lorawan, vias, puente) y su EXPLAIN (docs/16 §97).
        const fila = { ...base, receta: recetaSiSembrada(base.decodificador), alias: ['milesight', 'chirpstack'].includes(base.formato) ? ALIAS_SEMILLA : null };
        return Promise.resolve({ rows: dispositivo ? [fila] : [], rowCount: dispositivo ? 1 : 0 });
      }
      if (sql.startsWith('SELECT p.id, p.activo, s.codigo AS sitio_codigo FROM pasarela')) {
        return Promise.resolve({ rows: pasarela ? [pasarela] : [], rowCount: pasarela ? 1 : 0 });
      }
      // Solo el canal «temperatura» está declarado para el dispositivo de prueba; cualquier otro, no.
      if (sql.trimStart().startsWith('SELECT c.id, m.codigo AS magnitud')) return Promise.resolve({ rows: params?.[1] === 'temperatura' ? [canal] : [], rowCount: params?.[1] === 'temperatura' ? 1 : 0 });
      // Una lectura repetida (mismo canal y tiempo) no inserta nada: ON CONFLICT DO NOTHING devuelve 0 filas.
      if (sql.trimStart().startsWith('INSERT INTO medicion')) {
        return Promise.resolve(duplicada ? { rows: [], rowCount: 0 } : { rows: [{ tiempo: T_BASE }], rowCount: 1 });
      }
      if (sql.startsWith('INSERT INTO estado_dispositivo')) return Promise.resolve({ rows: [{ visto_por_ultima_vez: T_BASE }], rowCount: 1 });
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const pool = { query } as unknown as Pool;
    const broker = { alRecibir: vi.fn() } as unknown as BrokerService;
    const evaluar = vi.fn();
    const marcarVivo = vi.fn();
    const abrirTope = vi.fn();
    const cerrarTope = vi.fn();
    const abrirRelojDesviado = vi.fn();
    const cerrarRelojDesviado = vi.fn();
    const alertas = { evaluar } as unknown as AlertasService;
    const supervision = { marcarVivo, abrirTope, cerrarTope, abrirRelojDesviado, cerrarRelojDesviado } as unknown as SupervisionService;
    // Lo que el pipeline anuncia al panel en vivo (TT-39), en orden.
    const eventos = new EventosService();
    const publicados: EventoPanel[] = [];
    eventos.flujo().subscribe((e) => publicados.push(e));
    const config = { get: (clave: string) => topes[clave] } as unknown as ConfigService;
    const servicio = new RecepcionService(pool, broker, alertas, supervision, eventos, new SenmlAdaptador(), new PlanoAdaptador(),
      new ChirpstackAdaptador(), new MilesightAdaptador(), config);
    return { servicio, query, marcarVivo, abrirTope, cerrarTope, abrirRelojDesviado, cerrarRelojDesviado, evaluar, publicados };
  }

  const cuarentenas = (query: Mock) =>
    query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO cuarentena')).map(([, params]) => (params as unknown[])[2]);
  const marcoVisto = (query: Mock) => query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO estado_dispositivo'));

  it('trama malformada de un dispositivo conocido → cuarentena "malformada" Y marcado vivo', async () => {
    const { servicio, query, marcarVivo, evaluar } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.from('hola')); // ni SenML, ni JSON, ni número

    expect(cuarentenas(query)).toEqual(['malformada']);
    expect(marcoVisto(query)).toBe(true);
    expect(marcarVivo).toHaveBeenCalledWith('d1', 'dev-0001');
    expect(evaluar).not.toHaveBeenCalled(); // sin lecturas no hay umbral que evaluar
  });

  it('un adaptador que lanza algo que no es TramaMalformada: la trama termina en cuarentena «malformada» con un motivo genérico, el mensaje se confirma (procesar no lanza) y el registro no lleva el texto del error', async () => {
    const { servicio, query, marcarVivo } = armar({ id: 'd1', estado: 'activo' });
    const analizar = vi.spyOn(PlanoAdaptador.prototype, 'analizar').mockImplementation(() => { throw new TypeError('x.toLowerCase is not a function: «secreto-de-la-trama»'); });
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(servicio.procesar(TOPICO, Buffer.from('21.5'))).resolves.not.toThrow();
      expect(cuarentenas(query)).toEqual(['malformada']);
      const detalle = query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[];
      expect(JSON.stringify(detalle)).toContain('la trama no se pudo interpretar');
      expect(JSON.stringify(detalle)).not.toContain('secreto-de-la-trama');
      expect(error).toHaveBeenCalledWith('adaptador plano: error imprevisto (TypeError); la trama va a cuarentena como malformada');
      expect(JSON.stringify(error.mock.calls)).not.toContain('secreto-de-la-trama');
      expect(marcarVivo).toHaveBeenCalledWith('d1', 'dev-0001'); // por su tópico directo, autenticado: se marca vivo como cualquier malformada
      // La misma trama otra vez: va a cuarentena de nuevo, pero el registro no repite el ERROR dentro del minuto.
      await servicio.procesar(TOPICO, Buffer.from('21.5'));
      expect(cuarentenas(query)).toEqual(['malformada', 'malformada']);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      analizar.mockRestore();
      error.mockRestore();
    }
  });

  it('dispositivo no registrado → cuarentena "no_registrado" y NO se marca vivo (no pasó el filtro 1)', async () => {
    const { servicio, query, marcarVivo } = armar(undefined);
    await servicio.procesar(TOPICO, Buffer.from('hola'));

    expect(cuarentenas(query)).toEqual(['no_registrado']);
    expect(marcoVisto(query)).toBe(false);
    expect(marcarVivo).not.toHaveBeenCalled();
  });

  it('filtro 1: tópico con el sitio de otra sede → cuarentena "no_registrado" que lo explica, y NO se marca vivo', async () => {
    const { servicio, query, marcarVivo, evaluar } = armar({ id: 'd1', estado: 'activo', sitio_codigo: 'otra-sede' });
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    expect(cuarentenas(query)).toEqual(['no_registrado']);
    const detalle = query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[];
    expect(detalle).toContainEqual(expect.stringContaining('registrado en el sitio «otra-sede», no en «uct»'));
    expect(marcoVisto(query)).toBe(false);
    expect(marcarVivo).not.toHaveBeenCalled();
    expect(evaluar).not.toHaveBeenCalled();
  });

  it('filtro 3: canal no declarado → cuarentena "invalida", pero el dispositivo se marca vivo', async () => {
    const { servicio, query, marcarVivo, evaluar } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar('sitio/uct/dispositivo/dev-0001/presion', Buffer.from('1013'));
    expect(cuarentenas(query)).toEqual(['invalida']);
    expect(marcarVivo).toHaveBeenCalledTimes(1);
    expect(evaluar).not.toHaveBeenCalled();
  });

  // docs/10 §8.4 punto 73 (viii): la trama entendida cuyo único reparo es «canal no declarado» queda además cruda en `trama`.
  it('filtro 3: la trama con solo magnitudes sin canal declarado se guarda cruda en `trama` además de la fila de cuarentena', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar('sitio/uct/dispositivo/dev-0001/presion', Buffer.from('1013'));
    expect(cuarentenas(query)).toEqual(['invalida']);
    const guardadas = query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO trama'));
    expect(guardadas).toHaveLength(1);
    expect((guardadas[0][1] as unknown[])[0]).toBe('d1');
    expect((guardadas[0][1] as unknown[])[3]).toEqual(Buffer.from('1013'));
  });

  it('filtro 3: con el cupo de cuarentena de la hora lleno, esa trama no deja fila de cuarentena pero sí queda cruda en `trama`', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo', ventana_inicio: new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000), ventana_cuarentena: 2 },
      false, undefined, null, { TOPE_CUARENTENA_HORA: '2' });
    await servicio.procesar('sitio/uct/dispositivo/dev-0001/presion', Buffer.from('1013'));
    expect(cuarentenas(query)).toEqual([]);
    expect(query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO trama'))).toHaveLength(1);
  });

  it('filtro 3: unidad no convertible a la canónica → cuarentena "invalida"', async () => {
    const { servicio, query, evaluar } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.from('{"v":300,"u":"furlongs"}'));
    expect(cuarentenas(query)).toEqual(['invalida']);
    expect(evaluar).not.toHaveBeenCalled();
  });

  it('filtro 3: valor fuera del rango físico del canal → cuarentena "invalida"', async () => {
    const { servicio, query, evaluar } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.from('500'));
    expect(cuarentenas(query)).toEqual(['invalida']);
    expect(evaluar).not.toHaveBeenCalled();
  });

  it('lectura válida → INSERT en medicion, alerta evaluada una vez, vivo una vez', async () => {
    const { servicio, query, marcarVivo, evaluar } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    expect(cuarentenas(query)).toEqual([]);
    expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(true);
    expect(evaluar).toHaveBeenCalledTimes(1);
    expect(marcarVivo).toHaveBeenCalledTimes(1);
  });

  // Migración 09: una fila de cuarentena por trama, con detalle y dispositivo; trama cruda si guardó algo.
  const filasCuarentena = (query: Mock) =>
    query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO cuarentena')).map(([, p]) => {
      const [, , motivo, , detalle, dispositivoId, recibidoEn] = p as unknown[];
      return { motivo, detalle: detalle as string, dispositivoId, recibidoEn };
    });
  const tramas = (query: Mock) =>
    query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO trama')).map(([, p]) => p as unknown[]);

  it('dos lecturas inválidas en una trama → UNA fila "invalida" con los dos porqués y el dispositivo', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo', formato: 'senml' });
    await servicio.procesar(TOPICO, Buffer.from('[{"n":"temperatura","v":500},{"n":"presion","v":1013}]'));
    const filas = filasCuarentena(query);
    expect(filas).toHaveLength(1);
    expect(filas[0].motivo).toBe('invalida');
    expect(filas[0].detalle).toBe('temperatura: 500 Cel fuera del rango físico [-40, 85]; presion: canal no declarado para este dispositivo');
    expect(filas[0].dispositivoId).toBe('d1');
    expect(filas[0].recibidoEn).toBeInstanceOf(Date);
    expect(tramas(query)).toHaveLength(0); // una lectura fuera de rango es un error del equipo: la trama va solo a las rechazadas (punto 73 viii)
  });

  it('no registrado → sin dispositivo_id; dado de baja → identificado y con la pista de revocar la credencial', async () => {
    const noRegistrado = armar(undefined);
    await noRegistrado.servicio.procesar(TOPICO, Buffer.from('21.5'));
    expect(filasCuarentena(noRegistrado.query)[0]).toMatchObject({ motivo: 'no_registrado', dispositivoId: null });

    const deBaja = armar({ id: 'd9', estado: 'baja' });
    await deBaja.servicio.procesar(TOPICO, Buffer.from('21.5'));
    const fila = filasCuarentena(deBaja.query)[0];
    expect(fila).toMatchObject({ motivo: 'dado_de_baja', dispositivoId: 'd9' });
    expect(fila.detalle).toContain('revocar su credencial');
  });

  it('una lectura buena y una mala → se guarda la trama cruda Y la mala va a cuarentena', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo', formato: 'senml' });
    await servicio.procesar(TOPICO, Buffer.from('[{"n":"temperatura","v":21},{"n":"presion","v":1013}]'));
    expect(filasCuarentena(query).map((f) => f.motivo)).toEqual(['invalida']);
    const t = tramas(query);
    expect(t).toHaveLength(1);
    const [dispositivoId, recibidoEn, topico, , adaptador] = t[0];
    expect({ dispositivoId, topico, adaptador }).toEqual({ dispositivoId: 'd1', topico: TOPICO, adaptador: 'senml' });
    expect(recibidoEn).toBeInstanceOf(Date);
  });

  // Migración 08: cada medición dice cuándo llegó y quién puso su marca de tiempo (docs/10 §8.4 punto 12).
  const insertMedicion = (query: Mock) =>
    query.mock.calls.find(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))?.[1] as unknown[];

  it('sin marca del emisor → origen_tiempo "recepcion", tiempo lo pone la base y recibido_en es la llegada', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo' });
    const antes = Date.now();
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    const [, tiempo, , , recibidoEn, origen] = insertMedicion(query);
    expect(tiempo).toBeNull();
    expect(origen).toBe('recepcion');
    expect((recibidoEn as Date).getTime()).toBeGreaterThanOrEqual(antes);
  });

  it('marca del emisor plausible → origen_tiempo el que declara el adaptador ("dispositivo")', async () => {
    const { servicio, query } = armar({ id: 'd1', estado: 'activo' });
    const hace1min = Math.floor(Date.now() / 1000) - 60;
    await servicio.procesar(TOPICO, Buffer.from(`{"valor":21.5,"tiempo":${hace1min}}`));
    const [, tiempo, , , recibidoEn, origen] = insertMedicion(query);
    expect((tiempo as Date).getTime()).toBe(hace1min * 1000);
    expect(origen).toBe('dispositivo');
    expect((recibidoEn as Date).getTime()).toBeGreaterThan((tiempo as Date).getTime()); // deriva medible
  });

  it('tópico fuera del patrón → cuarentena "malformada" ANTES del filtro 1: sin identidad no hay a quién marcar vivo', async () => {
    const { servicio, query, marcarVivo } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar('otra/cosa', Buffer.from('22.4'));
    expect(cuarentenas(query)).toEqual(['malformada']);
    expect(marcoVisto(query)).toBe(false);
    expect(marcarVivo).not.toHaveBeenCalled();
  });

  it('cuerpo vacío → ningún adaptador lo reconoce → cuarentena "malformada", y vivo (el dispositivo sí se autenticó)', async () => {
    const { servicio, query, marcarVivo } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.alloc(0));
    expect(cuarentenas(query)).toEqual(['malformada']);
    expect(marcarVivo).toHaveBeenCalledTimes(1);
  });

  it('RF-22: en mantenimiento la lectura se guarda y se marca vivo; el filtro 5 recibe la señal de no abrir alertas', async () => {
    const { servicio, query, marcarVivo, evaluar } = armar({ id: 'd1', estado: 'mantenimiento' });
    await servicio.procesar(TOPICO, Buffer.from('35'));
    expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(true);
    // y la hora de la lectura (la que devolvió la base) con el intervalo esperado: el retardo se cuenta con ese reloj (alertas.service.ts).
    expect(evaluar).toHaveBeenCalledWith('d1', 'k1', 'dev-0001', 35, 'Cel', true, { tiempo: expect.any(Date), intervaloS: expect.any(Number) });
    expect(marcarVivo).toHaveBeenCalledTimes(1);
  });

  it('dispositivo dado de baja → cuarentena "dado_de_baja", no se marca vivo', async () => {
    const { servicio, query, marcarVivo } = armar({ id: 'd9', estado: 'baja' });
    await servicio.procesar(TOPICO, Buffer.from('21.5'));

    expect(cuarentenas(query)).toEqual(['dado_de_baja']);
    expect(marcarVivo).not.toHaveBeenCalled();
  });

  // TT-39: el panel se entera solo de lo que ya está guardado, con la marca de tiempo que puso la base.
  it('TT-39: lectura guardada → evento "medicion" con la marca de la base, y después "visto"', async () => {
    const { servicio, publicados } = armar({ id: 'd1', estado: 'activo' });
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    expect(publicados).toEqual([
      { tipo: 'medicion', dispositivo_id: 'd1', canal_id: 'k1', valor: 22.4, unidad: 'Cel', tiempo: T_BASE.toISOString(), porcentaje: null },
      { tipo: 'visto', dispositivo_id: 'd1', tiempo: T_BASE.toISOString() },
    ]);
  });

  it('el evento «medicion» trae el porcentaje con la calibración del canal (docs/10 §8.4 punto 51), con la misma función que la API', async () => {
    const { servicio, publicados, query } = armar({ id: 'd1', estado: 'activo' }, false, undefined, { cero: 0, cien: 50 });
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    expect(publicados[0]).toMatchObject({ tipo: 'medicion', valor: 22.4, porcentaje: 44.8 });
    // El simulador entrega las escalas aunque la consulta no las pida: se exige que la consulta real las pida (revisión del 16/10).
    const sqlCanal = query.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.trimStart().startsWith('SELECT c.id, m.codigo AS magnitud'));
    expect(sqlCanal).toMatch(/c\.escala_cero, c\.escala_cien/);
  });
  it('TT-39: lectura repetida → sin evento "medicion" (no hay nada nuevo que dibujar), pero sí "visto"', async () => {
    const { servicio, publicados } = armar({ id: 'd1', estado: 'activo' }, true);
    await servicio.procesar(TOPICO, Buffer.from('22.4'));
    expect(publicados.map((e) => e.tipo)).toEqual(['visto']);
  });

  it('TT-39: trama en cuarentena → solo "visto"; no registrado o dado de baja → ningún evento', async () => {
    const malformada = armar({ id: 'd1', estado: 'activo' });
    await malformada.servicio.procesar(TOPICO, Buffer.from('hola'));
    expect(malformada.publicados.map((e) => e.tipo)).toEqual(['visto']);
    for (const dispositivo of [undefined, { id: 'd9', estado: 'baja' }]) {
      const { servicio, publicados } = armar(dispositivo);
      await servicio.procesar(TOPICO, Buffer.from('22.4'));
      expect(publicados).toEqual([]);
    }
  });
  describe('filtro 2: despacho por el formato declarado (docs/10 §8.4 puntos 25 y 47)', () => {
    const detalleCuarentena = (query: Mock) =>
      (query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[])?.[4];
    it('SenML a un dispositivo que declaró plano → malformada «la trama no tiene esa forma», sin lecturas, y vivo', async () => {
      const { servicio, query, marcarVivo } = armar({ id: 'd1', estado: 'activo', formato: 'plano' });
      await servicio.procesar(TOPICO, Buffer.from('[{"n":"temperatura","v":21}]'));
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(detalleCuarentena(query)).toBe('formato declarado plano: la trama no tiene esa forma');
      expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(false);
      expect(marcarVivo).toHaveBeenCalledWith('d1', 'dev-0001');
    });
    it('plano a un dispositivo que declaró senml → malformada, aunque el adaptador plano la habría entendido', async () => {
      const { servicio, query } = armar({ id: 'd1', estado: 'activo', formato: 'senml' });
      await servicio.procesar(TOPICO, Buffer.from('22.4'));
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(detalleCuarentena(query)).toBe('formato declarado senml: la trama no tiene esa forma');
    });
    it('el mismo SenML a un dispositivo que declaró senml → guardado', async () => {
      const { servicio, query } = armar({ id: 'd1', estado: 'activo', formato: 'senml' });
      await servicio.procesar(TOPICO, Buffer.from('[{"n":"temperatura","v":21}]'));
      expect(cuarentenas(query)).toEqual([]);
      expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(true);
    });
    it('un formato de pasarela por el tópico de un dispositivo directo → malformada «no se recibe por este tópico»', async () => {
      const { servicio, query } = armar({ id: 'd1', estado: 'activo', formato: 'milesight' });
      await servicio.procesar(TOPICO, Buffer.from('{"devEUI":"x","temperature":21}'));
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(detalleCuarentena(query)).toBe('formato declarado milesight: no se recibe por este tópico');
    });
  });
  describe('tópico de pasarela: rutas B y C (docs/10 §8.4 punto 47 y §4.1)', () => {
    const PAS: Pas = { id: 'p1', activo: true, sitio_codigo: 'uct' };
    const NODO: Disp = { id: 'n1', estado: 'activo', formato: 'chirpstack', pasarela_id: 'p1' };
    const T_UP = 'sitio/uct/pasarela/chirpstack-campus/0101010101010101/up';
    const up = (devEui = '0101010101010101', objeto: object = { temperature: 21.5 }) =>
      Buffer.from(JSON.stringify({ time: '2026-10-15T12:00:00Z', deviceInfo: { devEui }, object: objeto }));
    const escrituras = (query: Mock) => query.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE)/.test(String(sql)));
    const detalle = (query: Mock) => (query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[])?.[4];

    it('un «up» de un nodo asociado → lectura guardada, trama cruda con su adaptador y nodo vivo', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      await servicio.procesar(T_UP, up());
      expect(cuarentenas(query)).toEqual([]);
      expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(true);
      const trama = query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO trama'))?.[1] as unknown[];
      expect(trama[4]).toBe('chirpstack');
      expect(marcarVivo).toHaveBeenCalledWith('n1', '0101010101010101');
    });
    it('un error imprevisto del adaptador por el tópico de la pasarela: cuarentena malformada y el nodo NO se marca vivo (nada verificó el DevEUI)', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      const analizar = vi.spyOn(ChirpstackAdaptador.prototype, 'analizar').mockImplementation(() => { throw new RangeError('fuera de rango'); });
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await servicio.procesar(T_UP, up());
        expect(cuarentenas(query)).toEqual(['malformada']);
        expect(detalle(query)).toBe('formato declarado chirpstack: la trama no se pudo interpretar');
        expect(marcarVivo).not.toHaveBeenCalled();
      } finally {
        analizar.mockRestore();
        error.mockRestore();
      }
    });
    it('la vía de pasarela pasa por el mismo tope por emisor: con el presupuesto de la hora agotado, el «up» se rechaza entero con «tope»', async () => {
      const { servicio, query, marcarVivo, abrirTope } = armar({ ...NODO, intervalo_esperado_s: 3600, canales: 1, ventana_inicio: inicioDeVentana(new Date()), ventana_lecturas: 600 }, false, PAS);
      await servicio.procesar(T_UP, up());
      expect(cuarentenas(query)).toEqual(['tope']);
      expect(query.mock.calls.some(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))).toBe(false);
      expect(abrirTope).toHaveBeenCalledWith('n1', '0101010101010101', expect.objectContaining({ tope: 600 }));
      expect(marcarVivo).toHaveBeenCalled();
    });
    it('las tres salidas sin DevEUI verificado (JSON roto, DevEUI distinto del tópico, formato directo bajo la pasarela) cuentan en la cuota de la pasarela, no en la fila del nodo: con cuota 2, la tercera no se guarda y el nodo no se marca vivo', async () => {
      const casos: [Disp, Buffer][] = [
        [NODO, Buffer.from('{no es json')], // la trama no tiene la forma del formato
        [NODO, up('0202020202020202')], // el adaptador la entiende, pero el DevEUI del cuerpo no es el del tópico
        [{ ...NODO, formato: 'senml' }, Buffer.from('[{"n":"temperatura","v":1}]')], // un formato directo no se recibe por este tópico
      ];
      for (const [nodo, cuerpo] of casos) {
        const { servicio, query, marcarVivo } = armar(nodo, false, PAS, null, { TOPE_CUARENTENA_HORA: '2' });
        for (let i = 0; i < 3; i++) await servicio.procesar(T_UP, cuerpo);
        expect(cuarentenas(query)).toEqual(['malformada', 'malformada']);
        expect(marcarVivo).not.toHaveBeenCalled();
        expect(query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO estado_dispositivo'))).toBe(false);
      }
    });
    it('un DevEUI desconocido tiene cuota en memoria por pasarela: con cuota 2, la tercera trama no se guarda', async () => {
      const { servicio, query } = armar({ ...NODO, pasarela_id: 'otra' }, false, PAS, null, { TOPE_CUARENTENA_HORA: '2' });
      for (let i = 0; i < 3; i++) await servicio.procesar(T_UP, up());
      expect(cuarentenas(query)).toEqual(['no_registrado', 'no_registrado']);
    });
    it('un evento distinto de «up» (join) se anota y termina: no escribe nada en la base (punto 27)', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      await servicio.procesar('sitio/uct/pasarela/chirpstack-campus/0101010101010101/join', Buffer.from('{}'));
      expect(escrituras(query)).toEqual([]);
      expect(marcarVivo).not.toHaveBeenCalled();
    });
    it('pasarela sin alta, inactiva o de otro sitio → no_registrado con cualquier evento, y nadie vivo', async () => {
      for (const [pas, texto] of [[undefined, 'sin alta'], [{ ...PAS, activo: false }, 'inactiva'], [{ ...PAS, sitio_codigo: 'otra' }, 'registrada en el sitio «otra»']] as const) {
        const { servicio, query, marcarVivo } = armar(NODO, false, pas);
        await servicio.procesar('sitio/uct/pasarela/chirpstack-campus/0101010101010101/join', up());
        expect(cuarentenas(query)).toEqual(['no_registrado']);
        expect(detalle(query)).toContain(texto);
        expect(marcarVivo).not.toHaveBeenCalled();
      }
    });
    it('DevEUI no asociado a esa pasarela (o un dispositivo directo con ese id) → no_registrado', async () => {
      for (const ajeno of [{ ...NODO, pasarela_id: 'otra' }, { ...NODO, formato: 'senml', pasarela_id: null }]) {
        const { servicio, query } = armar(ajeno, false, PAS);
        await servicio.procesar(T_UP, up());
        expect(cuarentenas(query)).toEqual(['no_registrado']);
        expect(detalle(query)).toBe('DevEUI 0101010101010101 no está asociado a la pasarela chirpstack-campus');
      }
    });
    it('el DevEUI del tópico se busca en minúsculas, la forma de id_fisico', async () => {
      const { servicio, query } = armar(NODO, false, PAS);
      // Un DevEUI con letras (sintético): en mayúsculas en el tópico y en minúsculas en el cuerpo, es el mismo nodo.
      await servicio.procesar('sitio/uct/pasarela/chirpstack-campus/A1B2C3D4E5F60708/up', up('a1b2c3d4e5f60708'));
      const busqueda = query.mock.calls.find(([sql]) => String(sql).startsWith('SELECT d.id'))?.[1] as unknown[];
      expect(busqueda[0]).toBe('a1b2c3d4e5f60708');
      expect(cuarentenas(query)).toEqual([]);
    });
    it('DevEUI del cuerpo distinto del tópico → malformada y el nodo NO se marca vivo', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      await servicio.procesar(T_UP, up('ffffffffffffffff'));
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(marcarVivo).not.toHaveBeenCalled();
    });
    it('un «up» sin ninguna clave del mapa → malformada, y el nodo vivo (es un dispositivo autenticado)', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      await servicio.procesar(T_UP, up(undefined, { battery_voltage: 3.6 }));
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(marcarVivo).toHaveBeenCalledWith('n1', '0101010101010101');
    });
    it('nodo dado de baja por el tópico de su pasarela → dado_de_baja, y no vivo', async () => {
      const { servicio, query, marcarVivo } = armar({ ...NODO, estado: 'baja' }, false, PAS);
      await servicio.procesar(T_UP, up());
      expect(cuarentenas(query)).toEqual(['dado_de_baja']);
      expect(marcarVivo).not.toHaveBeenCalled();
    });
    it('nodo de otro sitio que el del tópico → no_registrado (defensa en profundidad)', async () => {
      const { servicio, query } = armar({ ...NODO, sitio_codigo: 'otra' }, false, PAS);
      await servicio.procesar(T_UP, up());
      expect(cuarentenas(query)).toEqual(['no_registrado']);
      expect(detalle(query)).toContain('registrado en el sitio «otra»');
    });
    it('cuerpo sin DevEUI, JSON roto o sin la forma del formato → malformada y el nodo NO se marca vivo (revisiones del 15/10)', async () => {
      for (const cuerpo of [JSON.stringify({ deviceInfo: {}, object: { temperature: 20 } }), '[1]', '{"deviceInfo": roto']) {
        const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
        await servicio.procesar(T_UP, Buffer.from(cuerpo));
        expect(cuarentenas(query)).toEqual(['malformada']);
        expect(marcarVivo).not.toHaveBeenCalled();
      }
    });
    it('también el id del tópico directo y la línea del registro de la cuarentena se limpian (revisión del 15/10)', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const { servicio, query } = armar(undefined);
        await servicio.procesar('sitio/uct/dispositivo/de\u202Ev-0001/temperatura', Buffer.from('21.5'));
        expect(detalle(query)).toBe('id_fisico=de?v-0001 sin alta en la plataforma');
        const linea = warn.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('cuarentena'));
        expect(linea).toBeDefined();
        expect(linea).not.toMatch(/\u202E/);
      } finally {
        warn.mockRestore();
      }
    });
    it('los segmentos del tópico se limpian antes de ir al detalle o al registro (revisión del 15/10)', async () => {
      const { servicio, query } = armar(NODO, false, PAS);
      await servicio.procesar('sitio/u\u202Ect/pasarela/chirpstack-campus/0101010101010101/up', up());
      expect(cuarentenas(query)).toEqual(['no_registrado']);
      expect(detalle(query)).toContain('no en «u?ct»');
    });
    // Forma nativa de la pasarela Milesight bajo nuestro árbol (16/10): lo que deja el puente de Mosquitto al cambiar el prefijo.
    const T_NATIVO = 'sitio/uct/pasarela/ug65-campus/device/0101010101010101/event/up';
    const conFcnt = (fCnt: number) => Buffer.from(JSON.stringify({ time: '2026-10-15T12:00:00Z', fCnt, deviceInfo: { devEui: '0101010101010101' }, object: { temperature: 21.5 } }));
    const medicionesDe = (query: Mock) => query.mock.calls.filter(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'));
    // Lo que el INSERT de estado deja en ultimo_fcnt: el valor si la trama dejó huella ($8), «borrado» si la dejó sin contador, «sin cambio» si no.
    const fcntGuardado = (query: Mock) => {
      const p = query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO estado_dispositivo'))?.[1] as unknown[] | undefined;
      return p === undefined || !p[7] ? 'sin cambio' : (p[1] ?? 'borrado');
    };
    it('sufijo nativo device/<deveui>/event/up → el mismo filtro 1 y la lectura guardada; event/join → nada escrito', async () => {
      const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
      await servicio.procesar(T_NATIVO, up());
      expect(cuarentenas(query)).toEqual([]);
      expect(medicionesDe(query)).toHaveLength(1);
      const busqueda = query.mock.calls.find(([sql]) => String(sql).startsWith('SELECT d.id'))?.[1] as unknown[];
      expect(busqueda[0]).toBe('0101010101010101');
      expect(marcarVivo).toHaveBeenCalledWith('n1', '0101010101010101');
      const join = armar(NODO, false, PAS);
      await join.servicio.procesar(T_NATIVO.replace('/event/up', '/event/join'), Buffer.from('{}'));
      expect(escrituras(join.query)).toEqual([]);
    });
    it('una forma a medias (device/<deveui>/up, o <deveui>/event/up) → malformada «tópico fuera de los dos patrones»', async () => {
      for (const t of ['sitio/uct/pasarela/ug65-campus/device/0101010101010101/up', 'sitio/uct/pasarela/ug65-campus/0101010101010101/event/up']) {
        const { servicio, query, marcarVivo } = armar(NODO, false, PAS);
        await servicio.procesar(t, up());
        expect(cuarentenas(query)).toEqual(['malformada']);
        expect(detalle(query)).toContain('tópico fuera de los dos patrones');
        expect(marcarVivo).not.toHaveBeenCalled();
      }
    });
    it('el mismo fCnt que la última trama guardada → descartada sin cuarentena ni lecturas, nodo vivo y contador intacto', async () => {
      const { servicio, query, marcarVivo, evaluar } = armar({ ...NODO, ultimo_fcnt: '142' }, false, PAS);
      await servicio.procesar(T_UP, conFcnt(142));
      expect(medicionesDe(query)).toHaveLength(0);
      expect(cuarentenas(query)).toEqual([]);
      expect(query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO trama'))).toBe(false);
      expect(evaluar).not.toHaveBeenCalled();
      expect(marcarVivo).toHaveBeenCalledWith('n1', '0101010101010101');
      expect(fcntGuardado(query)).toBe('sin cambio'); // el SQL conserva el que había
    });
    it('una trama que repite el fCnt pero el adaptador no entiende → malformada, y NO se anota como repetida (revisión del 16/10)', async () => {
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      try {
        const corta = { devEUI: '0101010101010101', fCnt: 142, fPort: 1, data: 'AgAAAI8HGBmY', rxInfo: [] }; // 9 bytes
        const { servicio, query, marcarVivo } = armar({ ...NODO, formato: 'milesight', decodificador: 'campus-heltec-v3-v1', ultimo_fcnt: '142' }, false, PAS);
        await servicio.procesar(T_NATIVO, Buffer.from(JSON.stringify(corta)));
        expect(cuarentenas(query)).toEqual(['malformada']);
        expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('trama repetida'))).toBe(false);
        expect(marcarVivo).toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    });
    it('un fCnt menor (re-unión a la red) o mayor → se guarda y el contador pasa a ser el de esta trama', async () => {
      for (const fCnt of [3, 143]) {
        const { servicio, query } = armar({ ...NODO, ultimo_fcnt: '142' }, false, PAS);
        await servicio.procesar(T_UP, conFcnt(fCnt));
        expect(medicionesDe(query)).toHaveLength(1);
        expect(fcntGuardado(query)).toBe(fCnt);
      }
    });
    it('el contador se escribe cuando la trama dejó huella: con fCnt, ese valor (también si las lecturas ya estaban: reentrega tras un corte); sin fCnt, se borra; rechazada entera, no cambia', async () => {
      const dup = armar({ ...NODO, ultimo_fcnt: '10' }, true, PAS); // ON CONFLICT DO NOTHING: ya estaban, pero la trama es la 11
      await dup.servicio.procesar(T_UP, conFcnt(11));
      expect(fcntGuardado(dup.query)).toBe(11);
      const sinFcnt = armar({ ...NODO, ultimo_fcnt: '10' }, false, PAS); // un emisor que no manda fCnt (p. ej. Milesight con Metadata): sin contador
      await sinFcnt.servicio.procesar(T_UP, up());
      expect(fcntGuardado(sinFcnt.query)).toBe('borrado');
      const primera = armar(NODO, false, PAS); // nodo sin contador guardado todavía
      await primera.servicio.procesar(T_UP, conFcnt(0));
      expect(fcntGuardado(primera.query)).toBe(0);
      const rechazada = armar({ ...NODO, ultimo_fcnt: '10' }, false, PAS); // 999 Cel: fuera de rango, ninguna lectura guardada
      await rechazada.servicio.procesar(T_UP, up('0101010101010101', { temperature: 999 }));
      expect(cuarentenas(rechazada.query)).toEqual(['invalida']);
      expect(fcntGuardado(rechazada.query)).toBe('sin cambio');
    });
    // ChirpStack v4 SÍ emite «fCnt»: 0 (su UplinkEvent se serializa con emit_fields(), api/rust/build.rs; docs/10 §4.1): la sesión nueva
    // llega con el 0 presente, no ausente. Se guarda, el contador pasa a 0 y la trama 1 siguiente no se descarta.
    it('re-unión en ChirpStack v4: tras la 10, la trama con fCnt 0 presente se guarda y deja el contador en 0; la 1 siguiente también entra', async () => {
      const cero = armar({ ...NODO, ultimo_fcnt: '10' }, false, PAS);
      await cero.servicio.procesar(T_UP, conFcnt(0));
      expect(medicionesDe(cero.query)).toHaveLength(1);
      expect(fcntGuardado(cero.query)).toBe(0);
      const una = armar({ ...NODO, ultimo_fcnt: '0' }, false, PAS);
      await una.servicio.procesar(T_UP, conFcnt(1));
      expect(medicionesDe(una.query)).toHaveLength(1);
      expect(fcntGuardado(una.query)).toBe(1);
    });
    it('el fCnt 0 nunca se compara: tras una re-unión, la trama 0 se guarda aunque la última guardada también fuera la 0 (revisión del 17/10)', async () => {
      const { servicio, query, marcarVivo } = armar({ ...NODO, ultimo_fcnt: '0' }, false, PAS);
      await servicio.procesar(T_UP, conFcnt(0));
      expect(medicionesDe(query)).toHaveLength(1);
      expect(fcntGuardado(query)).toBe(0);
      expect(marcarVivo).toHaveBeenCalled();
    });
    it('el perfil del alta llega al adaptador: la captura saneada de la UG65 por el sufijo nativo → 18,16 °C guardados con su marca', async () => {
      const captura = { devEUI: '0101010101010101', fCnt: 142, fPort: 1, data: 'AgAAAI8HGBmYrw==', rxInfo: [], time: '2026-10-15T15:34:56.340333Z' };
      const { servicio, query, marcarVivo } = armar({ ...NODO, formato: 'milesight', decodificador: 'campus-heltec-v3-v1' }, false, PAS);
      // La captura es del 15/10: el reloj de la prueba se fija a su minuto, porque una marca de pasarela a más de 10 min de la llegada ya
      // no se respeta (docs/13 regla 18). Solo se finge la fecha; temporizadores y promesas siguen siendo los reales.
      vi.useFakeTimers({ now: new Date('2026-10-15T15:35:00Z'), toFake: ['Date'] });
      try {
        await servicio.procesar(T_NATIVO, Buffer.from(JSON.stringify(captura)));
      } finally {
        vi.useRealTimers();
      }
      const [fila] = medicionesDe(query).map(([, params]) => params as unknown[]);
      expect(fila.slice(1, 4)).toEqual([new Date('2026-10-15T15:34:56.340Z'), 18.16, 'Cel']);
      expect(fila[5]).toBe('pasarela');
      // El canal de prueba solo declara temperatura: humedad y tensión van a «invalida», que es lo que haría un alta incompleta.
      expect(cuarentenas(query)).toEqual(['invalida']);
      expect(fcntGuardado(query)).toBe(142);
      expect(marcarVivo).toHaveBeenCalled();
      const sinPerfil = armar({ ...NODO, formato: 'milesight' }, false, PAS);
      await sinPerfil.servicio.procesar(T_NATIVO, Buffer.from(JSON.stringify(captura)));
      expect(detalle(sinPerfil.query)).toContain('declarar el perfil de decodificación del nodo');
      expect(sinPerfil.marcarVivo).toHaveBeenCalled(); // su DevEUI se verificó
    });
    it('un formato directo por el tópico de pasarela → malformada «no se recibe por este tópico», y el nodo NO se marca vivo', async () => {
      // Hoy la clave foránea compuesta de la migración 15 lo impide; si se relajara, el filtro 2 no debe abrir una señal de vida.
      const { servicio, query, marcarVivo } = armar({ ...NODO, formato: 'senml' }, false, PAS);
      await servicio.procesar(T_UP, Buffer.from('[{"n":"temperatura","v":1}]'));
      expect(detalle(query)).toBe('formato declarado senml: no se recibe por este tópico');
      expect(marcarVivo).not.toHaveBeenCalled();
    });
  });

  describe('tope por emisor (docs/10 §8.4 punto 53): presupuesto de lecturas por hora y cuota de cuarentena, en todas las vías', () => {
    // La ventana es la hora del reloj en que corre la prueba (el pipeline usa «ahora»); solo en el instante exacto del cambio de hora
    // esta fila quedaría en la hora anterior, y entonces la prueba se repite.
    const VENTANA = inicioDeVentana(new Date());
    const HORA_ANTERIOR = new Date(VENTANA.getTime() - 3_600_000);
    const DOS = Buffer.from('[{"n":"temperatura","v":21},{"n":"temperatura","v":22}]');
    const UNA = Buffer.from('[{"n":"temperatura","v":21}]');
    const estado = (query: Mock) => query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO estado_dispositivo'))?.[1] as unknown[];
    const mediciones = (query: Mock) => query.mock.calls.filter(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion')).length;
    // Un dispositivo SenML con 1 canal cada 3600 s: presupuesto = max(600, 10 × 1 × 1) = 600 lecturas por hora.
    const LENTO: Disp = { id: 'd1', estado: 'activo', formato: 'senml', intervalo_esperado_s: 3600, canales: 1 };

    it('la trama que no cabe en el presupuesto se rechaza entera: cuarentena «tope», condición abierta, ninguna medición, vivo igual, y el INSERT de estado suma 1 sobre el tope', async () => {
      const { servicio, query, marcarVivo, abrirTope, cerrarTope } = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 599 });
      await servicio.procesar(TOPICO, DOS);
      expect(cuarentenas(query)).toEqual(['tope']);
      expect(mediciones(query)).toBe(0);
      expect(abrirTope).toHaveBeenCalledWith('d1', 'dev-0001', expect.objectContaining({ tope: 600, aceptadas: 599, trama: 2 }));
      expect(cerrarTope).not.toHaveBeenCalled();
      expect(marcarVivo).toHaveBeenCalled();
      expect(estado(query).slice(2, 7)).toEqual([VENTANA, 0, 1, 1, 0]); // ventana, lecturas, cuarentena (la fila «tope»), sobre el tope, omitidas
    });
    it('dentro del presupuesto se guarda y el INSERT de estado suma las lecturas aceptadas; con el tope ya superado en la hora no se abre otra condición', async () => {
      const dentro = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 599 });
      await dentro.servicio.procesar(TOPICO, UNA);
      expect(cuarentenas(dentro.query)).toEqual([]);
      expect(mediciones(dentro.query)).toBe(1);
      expect(estado(dentro.query).slice(2, 7)).toEqual([VENTANA, 1, 0, 0, 0]);
      const otraVez = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 600, ventana_sobre_tope: 1 });
      await otraVez.servicio.procesar(TOPICO, UNA);
      expect(cuarentenas(otraVez.query)).toEqual(['tope']);
      expect(otraVez.abrirTope).not.toHaveBeenCalled(); // ya estaba abierta en esta ventana
    });
    it('en una hora nueva los contadores viejos no cuentan y, si había tope superado, la condición se cierra', async () => {
      const { servicio, query, cerrarTope, abrirTope } = armar({ ...LENTO, ventana_inicio: HORA_ANTERIOR, ventana_lecturas: 999, ventana_sobre_tope: 2 });
      await servicio.procesar(TOPICO, UNA);
      expect(mediciones(query)).toBe(1);
      expect(cerrarTope).toHaveBeenCalledWith('d1', 'dev-0001', expect.objectContaining({ rechazadas_hora_anterior: 2 }));
      expect(abrirTope).not.toHaveBeenCalled();
      expect(estado(query).slice(2, 7)).toEqual([VENTANA, 1, 0, 0, 0]); // la ventana nueva reemplaza a la vieja (lo decide el SQL)
    });
    it('las lecturas inválidas también consumen presupuesto (cada una costó una consulta): dos de un canal no declarado suman 2 examinadas y 1 fila de cuarentena', async () => {
      const { servicio, query } = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 10 });
      await servicio.procesar(TOPICO, Buffer.from('[{"n":"humedad","v":50},{"n":"humedad","v":51}]'));
      expect(cuarentenas(query)).toEqual(['invalida']);
      expect(mediciones(query)).toBe(0);
      expect(estado(query).slice(2, 7)).toEqual([VENTANA, 2, 1, 0, 0]);
    });
    it('si la hora nueva empieza con una trama sin lecturas, el pipeline no cierra la condición (la cerrará el barrido de supervisión)', async () => {
      const { servicio, query, cerrarTope } = armar({ ...LENTO, ventana_inicio: HORA_ANTERIOR, ventana_sobre_tope: 2 });
      await servicio.procesar(TOPICO, Buffer.from('hola')); // formato senml: no es JSON
      expect(cuarentenas(query)).toEqual(['malformada']);
      expect(cerrarTope).not.toHaveBeenCalled();
      expect(estado(query).slice(2, 7)).toEqual([VENTANA, 0, 1, 0, 0]); // la fila ya no dice «sobre el tope»
    });
    it('el presupuesto sale del dispositivo: 3 canales cada 60 s → 10 × 3 × 60 = 1800; con el mínimo bajo, 1799 + 2 no cabe y 1798 + 2 sí', async () => {
      const RAPIDO: Disp = { id: 'd1', estado: 'activo', formato: 'senml', intervalo_esperado_s: 60, canales: 3 };
      const no = armar({ ...RAPIDO, ventana_inicio: VENTANA, ventana_lecturas: 1799 }, false, undefined, null, { TOPE_LECTURAS_MINIMO: '1' });
      await no.servicio.procesar(TOPICO, DOS);
      expect(cuarentenas(no.query)).toEqual(['tope']);
      const si = armar({ ...RAPIDO, ventana_inicio: VENTANA, ventana_lecturas: 1798 }, false, undefined, null, { TOPE_LECTURAS_MINIMO: '1' });
      await si.servicio.procesar(TOPICO, DOS);
      expect(cuarentenas(si.query)).toEqual([]);
      expect(mediciones(si.query)).toBe(2);
    });
    it('cuota de cuarentena: con la cuota de la hora llena, una trama rechazada solo se cuenta (ninguna fila) y queda en omitidas; vivo igual', async () => {
      const llena = armar({ id: 'd1', estado: 'activo', ventana_inicio: VENTANA, ventana_cuarentena: 2 }, false, undefined, null, { TOPE_CUARENTENA_HORA: '2' });
      await llena.servicio.procesar(TOPICO, Buffer.from('hola')); // formato plano: no es un número
      expect(cuarentenas(llena.query)).toEqual([]);
      expect(estado(llena.query).slice(2, 7)).toEqual([VENTANA, 0, 0, 0, 1]);
      expect(llena.marcarVivo).toHaveBeenCalled();
      const conSitio = armar({ id: 'd1', estado: 'activo', ventana_inicio: VENTANA, ventana_cuarentena: 1 }, false, undefined, null, { TOPE_CUARENTENA_HORA: '2' });
      await conSitio.servicio.procesar(TOPICO, Buffer.from('hola'));
      expect(cuarentenas(conSitio.query)).toEqual(['malformada']);
      expect(estado(conSitio.query).slice(2, 7)).toEqual([VENTANA, 0, 1, 0, 0]);
    });
    it('por HTTP, dos tramas del mismo identificador van de a una: la segunda lee la fila de estado recién cuando la primera terminó', async () => {
      const { servicio, query } = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 0 });
      let soltar!: () => void;
      const traba = new Promise<void>((r) => (soltar = r));
      const original = query.getMockImplementation() as (sql: string, params?: unknown[]) => Promise<unknown>;
      let primeraInsercion = true;
      (query as Mock).mockImplementation((sql: string, params?: unknown[]) => {
        if (String(sql).trimStart().startsWith('INSERT INTO medicion') && primeraInsercion) { primeraInsercion = false; return traba.then(() => original(sql, params)); }
        return original(sql, params);
      });
      const a = servicio.procesarHttp('dev-0001', UNA, undefined);
      await new Promise((r) => setImmediate(r));
      const b = servicio.procesarHttp('dev-0001', UNA, undefined);
      await new Promise((r) => setImmediate(r));
      const lecturasDeEstado = () => query.mock.calls.filter(([sql]) => String(sql).startsWith('SELECT d.id, d.estado, d.formato')).length;
      expect(lecturasDeEstado()).toBe(1); // la segunda todavía no leyó: espera a la primera
      soltar();
      await Promise.all([a, b]);
      expect(lecturasDeEstado()).toBe(2);
      expect(mediciones(query)).toBe(2);
    });
    it('la vía HTTP pasa por el mismo tope: el resumen trae el motivo para el 422', async () => {
      const { servicio, query } = armar({ ...LENTO, ventana_inicio: VENTANA, ventana_lecturas: 599 });
      const r = await servicio.procesarHttp('dev-0001', DOS, undefined);
      expect(r?.guardadas).toBe(0);
      expect(r?.rechazos[0]).toMatch(/^tope de 600 lecturas por hora superado: 599 ya aceptadas/);
      expect(cuarentenas(query)).toEqual(['tope']);
    });
    it('lo que el filtro 1 rechaza tiene cuota en memoria por emisor: con cuota 2, la tercera trama de un identificador sin alta no se guarda', async () => {
      const { servicio, query } = armar(undefined, false, undefined, null, { TOPE_CUARENTENA_HORA: '2' });
      for (let i = 0; i < 3; i++) await servicio.procesar(TOPICO, UNA);
      expect(cuarentenas(query)).toEqual(['no_registrado', 'no_registrado']);
      await servicio.procesar('sitio/uct/dispositivo/dev-0002/temperatura', UNA); // otro emisor, otra cuota
      expect(cuarentenas(query)).toHaveLength(3);
    });
  });

  describe('desvío del reloj de la pasarela (docs/10 §8.4 punto 54; docs/13 regla 18)', () => {
    const PAS: Pas = { id: 'p1', activo: true, sitio_codigo: 'uct' };
    const NODO: Disp = { id: 'n1', estado: 'activo', formato: 'chirpstack', pasarela_id: 'p1' };
    const T_UP = 'sitio/uct/pasarela/chirpstack-campus/0101010101010101/up';
    const DIA = 86_400_000;
    const up = (time: string) => Buffer.from(JSON.stringify({ time, deviceInfo: { devEui: '0101010101010101' }, object: { temperature: 21.5 } }));
    const medicion = (query: Mock) =>
      query.mock.calls.find(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))?.[1] as unknown[];

    it('marca de pasarela 4 días atrasada → tiempo de la base, origen «recepcion» y se abre reloj_desviado con pasarela, desvío y marca', async () => {
      const { servicio, query, abrirRelojDesviado, cerrarRelojDesviado } = armar(NODO, false, PAS);
      const marca = new Date(Date.now() - 4 * DIA).toISOString();
      await servicio.procesar(T_UP, up(marca));
      const fila = medicion(query);
      expect(fila[1]).toBeNull(); // COALESCE($2, clock_timestamp()): la hora la pone la base
      expect(fila[5]).toBe('recepcion');
      expect(abrirRelojDesviado).toHaveBeenCalledTimes(1);
      const [id, idFisico, detalle] = abrirRelojDesviado.mock.calls[0] as [string, string, { pasarela: string; desvio_s: number; marca_pasarela: string }];
      expect([id, idFisico, detalle.pasarela, detalle.marca_pasarela]).toEqual(['n1', '0101010101010101', 'chirpstack-campus', marca]);
      expect(Number.isInteger(detalle.desvio_s)).toBe(true);
      expect(Math.abs(detalle.desvio_s + 4 * 86_400)).toBeLessThanOrEqual(1); // negativo: atrasada
      expect(cerrarRelojDesviado).not.toHaveBeenCalled();
    });
    it('con reloj_desviado ya abierta, otra marca desviada → no vuelve a escribir la condición (solo en la transición)', async () => {
      const { servicio, query, abrirRelojDesviado, cerrarRelojDesviado } = armar({ ...NODO, reloj_desviado: true }, false, PAS);
      await servicio.procesar(T_UP, up(new Date(Date.now() - 4 * DIA).toISOString()));
      expect(medicion(query)[5]).toBe('recepcion');
      expect(abrirRelojDesviado).not.toHaveBeenCalled();
      expect(cerrarRelojDesviado).not.toHaveBeenCalled();
    });
    it('marca de pasarela 9 min atrás → se respeta con origen «pasarela» y no abre nada', async () => {
      const { servicio, query, abrirRelojDesviado, cerrarRelojDesviado } = armar(NODO, false, PAS);
      const marca = new Date(Date.now() - 9 * 60_000);
      await servicio.procesar(T_UP, up(marca.toISOString()));
      expect(medicion(query).slice(1, 2)).toEqual([marca]);
      expect(medicion(query)[5]).toBe('pasarela');
      expect(abrirRelojDesviado).not.toHaveBeenCalled();
      expect(cerrarRelojDesviado).not.toHaveBeenCalled(); // no había ninguna abierta: ni una consulta
    });
    it('con reloj_desviado abierta, una marca de pasarela plausible → la cierra', async () => {
      const { servicio, query, abrirRelojDesviado, cerrarRelojDesviado } = armar({ ...NODO, reloj_desviado: true }, false, PAS);
      await servicio.procesar(T_UP, up(new Date(Date.now() - 5_000).toISOString()));
      expect(medicion(query)[5]).toBe('pasarela');
      expect(cerrarRelojDesviado).toHaveBeenCalledWith('n1', '0101010101010101', { pasarela: 'chirpstack-campus' });
      expect(abrirRelojDesviado).not.toHaveBeenCalled();
    });
    it('una marca de DISPOSITIVO 4 días atrás → se respeta (cola sin cobertura) y no toca reloj_desviado', async () => {
      const { servicio, query, abrirRelojDesviado, cerrarRelojDesviado } = armar({ id: 'd1', estado: 'activo', formato: 'senml', reloj_desviado: true });
      const t = Math.floor((Date.now() - 4 * DIA) / 1000);
      await servicio.procesar('sitio/uct/dispositivo/dev-0001/temperatura', Buffer.from(JSON.stringify([{ n: 'temperatura', u: 'Cel', v: 21.5, t }])));
      expect(medicion(query)[1]).toEqual(new Date(t * 1000));
      expect(medicion(query)[5]).toBe('dispositivo');
      expect(abrirRelojDesviado).not.toHaveBeenCalled();
      expect(cerrarRelojDesviado).not.toHaveBeenCalled();
    });
  });
});

// La señal del enlace (docs/10 §8.4 punto 71): del adaptador como salida lateral (ctx.enlace); el pipeline la guarda solo si el nodo declaró
// el canal, la cuenta en el tope antes de decidir, la guarda al final y solo con una lectura del sensor guardada, y fuera de rango la omite
// sin cuarentena, nombrándola en la línea de registro.
describe('RecepcionService: la señal del enlace LoRaWAN como canal declarado', () => {
  const T_BASE = new Date('2026-10-09T15:00:00.123456Z');
  const PAS = { id: 'p1', activo: true, sitio_codigo: 'uct' };
  const T_UP = 'sitio/uct/pasarela/chirpstack-campus/0101010101010101/up';
  const VENTANA = inicioDeVentana(new Date());
  const up = (rxInfo: unknown, objeto: object = { temperature: 21.5 }, extra: object = {}) =>
    Buffer.from(JSON.stringify({ time: new Date().toISOString(), deviceInfo: { devEui: '0101010101010101' }, object: objeto, rxInfo, ...extra }));
  const RX = [{ gatewayId: 'aaaaaaaaaaaaaaaa', rssi: -87, snr: 7.5 }];
  type DispE = { id: string; estado: string; formato: string; pasarela_id: string; magnitudes?: string[]; ultimo_fcnt?: string | null;
    intervalo_esperado_s?: number; canales?: number; ventana_inicio?: Date | null; ventana_lecturas?: number };
  // El mismo andamiaje que arriba, reducido: el nodo chirpstack de la pasarela p1, con las magnitudes que declare la prueba.
  function armarE(d: DispE, duplicada = false, unidadSnr = 'dB') {
    const temp = { id: 'k1', magnitud: 'temperatura', unidad_canonica: 'Cel', rango_min: -40, rango_max: 85, escala_cero: null, escala_cien: null };
    const enlace: Record<string, object> = {
      rssi: { id: 'k-rssi', magnitud: 'rssi', unidad_canonica: 'dBm', rango_min: -150, rango_max: 0, escala_cero: null, escala_cien: null },
      snr: { id: 'k-snr', magnitud: 'snr', unidad_canonica: unidadSnr, rango_min: -32, rango_max: 32, escala_cero: null, escala_cien: null },
    };
    const query = vi.fn((sql: string, params?: unknown[]) => {
      if (sql.startsWith('SELECT d.id, d.estado, d.formato')) {
        const fila = { sitio_codigo: 'uct', decodificador: null, ultimo_fcnt: null, intervalo_esperado_s: 60, canales: 1, ventana_inicio: null,
          ventana_lecturas: 0, ventana_cuarentena: 0, ventana_sobre_tope: 0, ventana_omitidas: 0, reloj_desviado: false, receta: null, alias: ALIAS_SEMILLA,
          magnitudes: ['temperatura'], ...d };
        return Promise.resolve({ rows: [fila], rowCount: 1 });
      }
      if (sql.startsWith('SELECT p.id, p.activo, s.codigo AS sitio_codigo FROM pasarela')) return Promise.resolve({ rows: [PAS], rowCount: 1 });
      if (sql.trimStart().startsWith('SELECT c.id, m.codigo AS magnitud')) {
        const m = params?.[1] as string;
        const k = m === 'temperatura' ? temp : (d.magnitudes ?? []).includes(m) ? enlace[m] : undefined;
        return Promise.resolve({ rows: k ? [k] : [], rowCount: k ? 1 : 0 });
      }
      if (sql.trimStart().startsWith('INSERT INTO medicion')) return Promise.resolve(duplicada ? { rows: [], rowCount: 0 } : { rows: [{ tiempo: T_BASE }], rowCount: 1 });
      if (sql.startsWith('INSERT INTO estado_dispositivo')) return Promise.resolve({ rows: [{ visto_por_ultima_vez: T_BASE }], rowCount: 1 });
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const evaluar = vi.fn();
    const abrirTope = vi.fn();
    const supervision = { marcarVivo: vi.fn(), abrirTope, cerrarTope: vi.fn(), abrirRelojDesviado: vi.fn(), cerrarRelojDesviado: vi.fn() } as unknown as SupervisionService;
    const eventos = new EventosService();
    const publicados: EventoPanel[] = [];
    eventos.flujo().subscribe((e) => publicados.push(e));
    const servicio = new RecepcionService({ query } as unknown as Pool, { alRecibir: vi.fn() } as unknown as BrokerService, { evaluar } as unknown as AlertasService,
      supervision, eventos, new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador());
    return { servicio, query, evaluar, publicados, abrirTope };
  }
  const NODO: DispE = { id: 'n1', estado: 'activo', formato: 'chirpstack', pasarela_id: 'p1' };
  const CON_ENLACE: DispE = { ...NODO, magnitudes: ['temperatura', 'rssi', 'snr'], canales: 3 };
  // Los canales de las mediciones insertadas, en orden, y su valor.
  const insertadas = (query: Mock) => query.mock.calls.filter(([sql]) => String(sql).trimStart().startsWith('INSERT INTO medicion'))
    .map(([, p]) => [(p as unknown[])[0], (p as unknown[])[2]]);
  const cuarentenasE = (query: Mock) => query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO cuarentena')).map(([, p]) => (p as unknown[])[2]);
  const estadoE = (query: Mock) => query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO estado_dispositivo'))?.[1] as unknown[];

  it('un nodo SIN los canales del enlace: exactamente lo de antes (una medición, ninguna cuarentena, 1 lectura en la ventana)', async () => {
    const { servicio, query } = armarE(NODO);
    await servicio.procesar(T_UP, up(RX));
    expect(insertadas(query)).toEqual([['k1', 21.5]]);
    expect(cuarentenasE(query)).toEqual([]);
    expect(estadoE(query)[3]).toBe(1);
  });
  it('con rssi y snr declarados: se guardan DESPUÉS de la del sensor, cuentan en la ventana, publican su evento y evalúan umbrales', async () => {
    const { servicio, query, evaluar, publicados } = armarE(CON_ENLACE);
    await servicio.procesar(T_UP, up(RX));
    expect(insertadas(query)).toEqual([['k1', 21.5], ['k-rssi', -87], ['k-snr', 7.5]]);
    expect(estadoE(query)[3]).toBe(3);
    expect(evaluar).toHaveBeenCalledTimes(3);
    expect(publicados.filter((e) => e.tipo === 'medicion')).toHaveLength(3);
    expect(query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO trama'))).toHaveLength(1);
  });
  // Corrección del 25/11/2026: la lectura del enlace no traía unidad y se guardaba sin convertir con la canónica que dijera el catálogo.
  it('la señal lleva su unidad (dBm, dB): si el catálogo dice otra para snr, se omite sin cuarentena en vez de guardarse mal etiquetada', async () => {
    const { servicio, query } = armarE(CON_ENLACE, false, 'Cel');
    await servicio.procesar(T_UP, up(RX));
    expect(insertadas(query)).toEqual([['k1', 21.5], ['k-rssi', -87]]);
    expect(cuarentenasE(query)).toEqual([]);
  });
  it('solo lo declarado: con snr y sin rssi, se guarda el snr', async () => {
    const { servicio, query } = armarE({ ...NODO, magnitudes: ['temperatura', 'snr'] });
    await servicio.procesar(T_UP, up(RX));
    expect(insertadas(query)).toEqual([['k1', 21.5], ['k-snr', 7.5]]);
  });
  // Corrección del 25/11/2026: declarar la señal no puede hacer rechazar una trama que sin ella entraba. Si las del sensor caben y con las del
  // enlace no, se guardan las del sensor y la señal se omite (sin cuarentena, nombrada en el registro); si las del sensor no caben, como antes.
  it('tope: si las del sensor caben y con la señal no, entra la del sensor y la señal se omite; si la del sensor no cabe, se rechaza entera', async () => {
    const lento = { ...CON_ENLACE, intervalo_esperado_s: 3600, canales: 1, ventana_inicio: VENTANA };
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const borde = armarE({ ...lento, ventana_lecturas: 598 });
      await borde.servicio.procesar(T_UP, up(RX));
      expect(cuarentenasE(borde.query)).toEqual([]);
      expect(insertadas(borde.query)).toEqual([['k1', 21.5]]);
      expect(borde.abrirTope).not.toHaveBeenCalled();
      expect(estadoE(borde.query)[3]).toBe(1);
      expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('señal omitida por el tope'))).toBe(true);
      const lleno = armarE({ ...lento, ventana_lecturas: 600 });
      await lleno.servicio.procesar(T_UP, up(RX));
      expect(cuarentenasE(lleno.query)).toEqual(['tope']);
      expect(insertadas(lleno.query)).toEqual([]);
      // Lo que trae la trama es lo del sensor; la señal no se intentó (corrección del 25/11/2026: antes contaba 3).
      expect(lleno.abrirTope).toHaveBeenCalledWith('n1', '0101010101010101', expect.objectContaining({ tope: 600, aceptadas: 600, trama: 1 }));
      const detalle = lleno.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[];
      expect(String(detalle[4])).toContain('la trama trae 1 del sensor');
      const holgado = armarE({ ...lento, ventana_lecturas: 597 });
      await holgado.servicio.procesar(T_UP, up(RX));
      expect(cuarentenasE(holgado.query)).toEqual([]);
      expect(insertadas(holgado.query)).toHaveLength(3);
      // El mismo borde sin los canales del enlace: entra igual (lo de antes).
      const sinCanal = armarE({ ...NODO, intervalo_esperado_s: 3600, canales: 1, ventana_inicio: VENTANA, ventana_lecturas: 598 });
      await sinCanal.servicio.procesar(T_UP, up(RX));
      expect(insertadas(sinCanal.query)).toEqual([['k1', 21.5]]);
    } finally {
      log.mockRestore();
    }
  });
  it('sin una lectura del sensor guardada, la señal no se guarda: la cuarentena nombra solo al sensor', async () => {
    const { servicio, query } = armarE(CON_ENLACE);
    await servicio.procesar(T_UP, up(RX, { temperature: 999 }));
    expect(insertadas(query)).toEqual([]);
    expect(cuarentenasE(query)).toEqual(['invalida']);
    expect(estadoE(query)[3]).toBe(1); // la señal no se intentó: no consume presupuesto (corrección del 25/11/2026)
    const detalle = query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO cuarentena'))?.[1] as unknown[];
    expect(String(detalle[4])).toContain('temperatura');
    expect(String(detalle[4])).not.toMatch(/rssi|snr/);
  });
  it('una reentrega (lecturas ya guardadas) no intenta la señal', async () => {
    const { servicio, query } = armarE(CON_ENLACE, true);
    await servicio.procesar(T_UP, up(RX));
    expect(insertadas(query)).toEqual([['k1', 21.5]]);
  });
  it('una trama que repite el fCnt no deja la señal ni la cuenta', async () => {
    const { servicio, query } = armarE({ ...CON_ENLACE, ultimo_fcnt: '42' });
    await servicio.procesar(T_UP, up(RX, { temperature: 21.5 }, { fCnt: 42 }));
    expect(insertadas(query)).toEqual([]);
    expect(estadoE(query)[3]).toBe(0);
  });
  it('fuera del rango del catálogo: se omite SIN cuarentena y la línea de registro de la trama la nombra', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const { servicio, query } = armarE(CON_ENLACE);
      await servicio.procesar(T_UP, up([{ rssi: -87, snr: 40 }]));
      expect(insertadas(query)).toEqual([['k1', 21.5], ['k-rssi', -87]]);
      expect(cuarentenasE(query)).toEqual([]);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/enlace 1\/2 · enlace omitido \(sin cuarentena\): snr: 40 dB fuera del rango físico \[-32, 32\]/));
    } finally {
      log.mockRestore();
    }
  });
  it('si el sensor ya manda rssi en su carga, el derivado de rssi no se agrega (el de snr sí)', async () => {
    const analizar = vi.spyOn(ChirpstackAdaptador.prototype, 'analizar').mockImplementation(function (this: unknown, c) {
      c.enlace = { rssi: -87, snr: 7.5 };
      return [{ magnitud: 'temperatura', valor: 20 }, { magnitud: 'rssi', valor: -30, unidad: 'dBm' }];
    });
    try {
      const { servicio, query } = armarE(CON_ENLACE);
      await servicio.procesar(T_UP, up(RX));
      expect(insertadas(query)).toEqual([['k1', 20], ['k-rssi', -30], ['k-snr', 7.5]]);
    } finally {
      analizar.mockRestore();
    }
  });
});

// «Lo que la trama trae y no se guarda» (docs/10 §8.4 punto 72 i). Corrección del 25/11/2026: el costo por petición estaba acotado, pero no
// el de varias a la vez. Una relectura a la vez por proceso, una cada 10 s por persona y equipo, y todo en UNA conexión del grupo con
// `statement_timeout` (lo cancela la base, no solo el cliente).
describe('RecepcionService.sinGuardar: cupo, espera y una sola conexión con tiempo máximo', () => {
  const D1 = '11111111-1111-4111-8111-111111111111';
  const D2 = '22222222-2222-4222-8222-222222222222';
  function armarS(opciones: { tarda?: Promise<void>; vence?: boolean; sinEquipo?: boolean; sinConexion?: boolean; alLeerEquipo?: () => void } = {}) {
    const enCliente: string[] = [];
    const delGrupo = vi.fn(() => Promise.reject(new Error('no debe usar el grupo directo')));
    const release = vi.fn();
    const cliente = {
      on: vi.fn(), off: vi.fn(), release,
      query: vi.fn(async (c: string | { text: string }) => {
        const sql = typeof c === 'string' ? c : c.text;
        enCliente.push(sql.trim().replace(/\s+/g, ' ').slice(0, 40));
        if (sql.startsWith('SELECT id_fisico FROM dispositivo')) {
          if (opciones.tarda) await opciones.tarda;
          opciones.alLeerEquipo?.();
          if (opciones.sinEquipo) return { rows: [], rowCount: 0 };
          if (opciones.vence) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
          return { rows: [{ id_fisico: 'n1' }], rowCount: 1 };
        }
        if (sql.startsWith('SELECT d.id, d.estado, d.formato')) {
          return { rows: [{ id: 'd1', formato: 'plano', magnitudes: ['temperatura'], decodificador: null, receta: null, alias: null }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const connect = vi.fn(() => (opciones.sinConexion ? new Promise<never>(() => undefined) : Promise.resolve(cliente)));
    const servicio = new RecepcionService({ query: delGrupo, connect } as unknown as Pool, { alRecibir: vi.fn() } as unknown as BrokerService, {} as AlertasService,
      {} as SupervisionService, new EventosService(), new SenmlAdaptador(), new PlanoAdaptador(), new ChirpstackAdaptador(), new MilesightAdaptador(),
      { get: () => undefined } as unknown as ConfigService);
    return { servicio, enCliente, connect, delGrupo, release };
  }
  const estado = (e: unknown) => [(e as { getStatus?: () => number }).getStatus?.(), ((e as { getResponse?: () => { codigo?: string; reintentar_en_s?: number } }).getResponse?.() ?? {})];
  it('todo en UNA conexión del grupo, de solo lectura y con statement_timeout de 5 s; ninguna consulta directa al grupo', async () => {
    const { servicio, enCliente, connect, delGrupo, release } = armarS();
    expect(await servicio.sinGuardar(D1, 'u1')).toEqual({ revisadas: 0, claves: [], no_vienen: [] });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(delGrupo).not.toHaveBeenCalled();
    expect(enCliente[0]).toBe('BEGIN READ ONLY');
    // Antes de cada sentencia (cinco desde el 27/11/2026: la de los canales del equipo, retirados y en uso), el tiempo que QUEDA del plazo total de 5 s (no 5 s por sentencia).
    const topes = enCliente.filter((x) => x.startsWith('SET LOCAL statement_timeout')).map((x) => Number(/'(\d+)ms'/.exec(x)?.[1]));
    expect(topes.length).toBe(5);
    expect(topes.every((ms, i) => ms > 0 && ms <= 5000 && (i === 0 || ms <= (topes[i - 1] ?? 0)))).toBe(true);
    expect(enCliente.at(-1)).toBe('COMMIT');
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('otra relectura simultánea → 429 sin_guardar_ocupado; la misma persona y equipo antes de 10 s → 429 sin_guardar_espera; otra persona u otro equipo, sí', async () => {
    let soltar!: () => void;
    const { servicio } = armarS({ tarda: new Promise<void>((r) => { soltar = r; }) });
    const primera = servicio.sinGuardar(D1, 'u1');
    const [st, cuerpo] = estado(await servicio.sinGuardar(D2, 'u2').catch((e: unknown) => e));
    expect([st, (cuerpo as { codigo?: string }).codigo, (cuerpo as { reintentar_en_s?: number }).reintentar_en_s]).toEqual([429, 'sin_guardar_ocupado', 5]);
    soltar();
    await primera;
    const [st2, c2] = estado(await servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e));
    expect([st2, (c2 as { codigo?: string }).codigo]).toEqual([429, 'sin_guardar_espera']);
    expect((c2 as { reintentar_en_s?: number }).reintentar_en_s).toBeGreaterThan(0);
    await expect(servicio.sinGuardar(D1, 'u2')).resolves.toEqual({ revisadas: 0, claves: [], no_vienen: [] });
    await expect(servicio.sinGuardar(D2, 'u1')).resolves.toEqual({ revisadas: 0, claves: [], no_vienen: [] });
  });
  // Corrección del 25/11/2026: el plazo es TOTAL (obtener la conexión incluido), y la espera de 10 s solo la consume una relectura que terminó bien.
  it('plazo total: con el grupo agotado (la conexión no llega) → 503 a los 5 s, y el cupo queda libre', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { servicio } = armarS({ sinConexion: true });
      const p = servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_001);
      const [st, cuerpo] = estado(await p);
      expect([st, (cuerpo as { codigo?: string }).codigo]).toEqual([503, 'sin_guardar_tiempo']);
      expect((servicio as unknown as { sinGuardarEnCurso: number }).sinGuardarEnCurso).toBe(0); // no quedó «otra relectura en curso»
    } finally {
      vi.useRealTimers();
    }
  });
  it('plazo total: si entre sentencias ya pasaron 5 s, no se lanza la siguiente → 503, la transacción se deshace y la conexión vuelve', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { servicio, enCliente, release } = armarS({ alLeerEquipo: () => vi.setSystemTime(Date.now() + 6_000) });
      const [st, cuerpo] = estado(await servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e));
      expect([st, (cuerpo as { codigo?: string }).codigo]).toEqual([503, 'sin_guardar_tiempo']);
      expect(enCliente.some((x) => x.startsWith('SELECT d.id, d.estado'))).toBe(false);
      expect(enCliente.at(-1)).toBe('ROLLBACK');
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('un 404 o un 503 no consumen la espera de 10 s: la misma persona puede volver a intentarlo enseguida', async () => {
    const nada = armarS({ sinEquipo: true });
    expect(await nada.servicio.sinGuardar(D1, 'u1')).toBeUndefined();
    expect(await nada.servicio.sinGuardar(D1, 'u1')).toBeUndefined();
    const vence = armarS({ vence: true });
    for (let i = 0; i < 2; i++) expect(estado(await vence.servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e))[0]).toBe(503);
  });
  it('vencido el tiempo en la base (57014) → 503 sin_guardar_tiempo, la transacción se deshace y la conexión vuelve; el cupo se libera', async () => {
    const { servicio, enCliente, release } = armarS({ vence: true });
    const [st, cuerpo] = estado(await servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e));
    expect([st, (cuerpo as { codigo?: string }).codigo]).toEqual([503, 'sin_guardar_tiempo']);
    expect(enCliente.at(-1)).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
    const [st2] = estado(await servicio.sinGuardar(D1, 'u1').catch((e: unknown) => e));
    expect(st2).toBe(503); // ni el cupo ni la espera quedaron tomados: vuelve a intentar (y vuelve a vencer en esta base falsa)
  });
});
