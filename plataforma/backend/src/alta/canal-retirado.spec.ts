import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { DynsecService } from '../broker/dynsec.service.js';
import { MAX_CANALES } from './alta.dto.js';
import { AltaService } from './alta.service.js';
import { pideRetiro, validarRetiro } from './calibracion.dto.js';
import { ConfiguracionService } from './configuracion.service.js';
import { CanalesAdminController } from './canales.controller.js';
import type { AlcanceService } from '../sesion/alcance.service.js';
import { usuarioSistema } from '../sesion/permisos.js';

// Retirar, volver a ofrecer y borrar un canal (docs/10 §8.4 punto 73; docs/19 §4 AB; migración 31), con una base falsa: qué sentencias salen,
// en qué orden, con qué eventos y qué respuestas. Lo que solo una base real puede decir (el bloqueo, las consultas, los permisos) lo comprueba
// plataforma/pruebas/canal-retirado-integracion.sh.
const C = '77777777-7777-4777-8777-777777777777';
const D = '88888888-8888-4888-8888-888888888888';
const MARCA = '2026-11-27T12:00:00.123456Z';
const RETIRADO = '2026-11-27T13:00:00.654321Z';
const motivos = (c: unknown): string[] => {
  try { validarRetiro(c); return []; } catch (e) { return ((e as BadRequestException).getResponse() as { message: string[] }).message; }
};

describe('validarRetiro: el cuerpo de PATCH /canales/{id} con `retirado`', () => {
  it('retirado boolean, solo o con actualizado_en tal cual; la clave `retirado` decide qué validación corre', () => {
    expect(validarRetiro({ retirado: true })).toEqual({ retirado: true });
    expect(validarRetiro({ retirado: false, actualizado_en: MARCA })).toEqual({ retirado: false, actualizado_en: MARCA });
    expect(pideRetiro({ retirado: false })).toBe(true);
    expect(pideRetiro({ escala_cero: 1, escala_cien: 2, actualizado_en: MARCA })).toBe(false);
    expect(pideRetiro([1]) || pideRetiro(null) || pideRetiro('retirado')).toBe(false);
  });
  it('un cuerpo con solo `retirado` NO exige los campos de calibración', () => {
    expect(motivos({ retirado: true })).toEqual([]);
  });
  it('no booleano, con las escalas, con campos ajenos o con un actualizado_en malformado → 400 con el motivo', () => {
    expect(motivos({ retirado: 'sí' })).toEqual([expect.stringContaining('retirado debe ser verdadero')]);
    expect(motivos({ retirado: 1 })).toHaveLength(1);
    expect(motivos({ retirado: true, escala_cero: 1, escala_cien: 2 })).toEqual([expect.stringContaining('escala_cero: retirado no se combina'), expect.stringContaining('escala_cien: retirado no se combina')]);
    expect(motivos({ retirado: true, etiqueta: 'x' })).toEqual(['campo no admitido: etiqueta']);
    expect(motivos({ retirado: true, actualizado_en: 'ayer' })).toEqual([expect.stringContaining('actualizado_en, si viene')]);
    expect(motivos({ retirado: true, actualizado_en: '2026-01-01T24:00:00Z' })).toHaveLength(1);
    expect(motivos([true])).toEqual(['el cuerpo debe ser un objeto JSON']);
  });
});

interface Opc {
  existe?: boolean; estado?: string; retirado?: boolean; retiradoEn?: string | null; lecturas?: number; cerradas?: string[]; enUso?: number;
  igual?: boolean; conLecturas?: boolean; fkFalla?: boolean; canales?: { id: string; magnitud: string; retirado: boolean }[];
}
function armar(o: Opc = {}) {
  const sql: string[] = [];
  const params: unknown[][] = [];
  const publicados: unknown[] = [];
  const retirado = o.retirado ?? false;
  let ahoraRetirado = retirado;
  const cliente = {
    query: async (texto: string, p: unknown[] = []) => {
      await Promise.resolve();
      const t = texto.replace(/\s+/g, ' ').trim();
      sql.push(t);
      params.push(p);
      if (t.startsWith('SELECT dispositivo_id FROM canal')) return { rows: o.existe === false ? [] : [{ dispositivo_id: D }] };
      if (t.startsWith('SELECT d.id, d.id_fisico, d.estado')) return { rows: [{ id: D, id_fisico: 'nodo-de-prueba', estado: o.estado ?? 'activo', via: 'lorawan', pasarela_id: 'p1', sitio_codigo: 'uct' }] };
      if (t.startsWith('SELECT c.id, c.dispositivo_id, c.magnitud_codigo AS magnitud')) {
        return { rows: [{ id: C, dispositivo_id: D, magnitud: 'humedad', unidad: '%', etiqueta: null, escala_cero: null, escala_cien: null, retirado, retirado_en: o.retiradoEn ?? (retirado ? RETIRADO : null), actualizado_en: MARCA }] };
      }
      if (t.startsWith('SELECT $1::timestamptz = $2::timestamptz')) return { rows: [{ igual: o.igual ?? true }] };
      if (t.startsWith('SELECT count(*)::int AS n FROM (SELECT 1 FROM medicion WHERE canal_id = $1 LIMIT $2)')) return { rows: [{ n: o.lecturas ?? 0 }] };
      if (t.startsWith('SELECT count(*)::int AS n FROM canal')) return { rows: [{ n: o.enUso ?? 1 }] };
      if (t.startsWith('UPDATE condicion')) return { rows: (o.cerradas ?? []).map((id) => ({ id })), rowCount: (o.cerradas ?? []).length };
      if (t.startsWith('UPDATE canal SET retirado_en = now()')) { ahoraRetirado = true; return { rows: [], rowCount: 1 }; }
      if (t.startsWith('UPDATE canal SET retirado_en = NULL')) { ahoraRetirado = false; return { rows: [], rowCount: 1 }; }
      if (t.startsWith('SELECT to_char(retirado_en')) return { rows: [{ retirado_en: ahoraRetirado ? RETIRADO : null, actualizado_en: '2026-11-27T13:00:00.700000Z' }] };
      if (t.startsWith('SELECT magnitud_codigo AS magnitud FROM canal WHERE id = $1 FOR UPDATE')) return { rows: [{ magnitud: 'humedad' }] };
      if (t.startsWith('SELECT fn_borrar_canal_vacio') && o.fkFalla) throw Object.assign(new Error('fk'), { code: '23503', constraint: 'fk_medicion_canal' });
      if (t.startsWith('SELECT fn_borrar_canal_vacio')) return { rows: [{ borrado: !(o.conLecturas ?? false) }] };
      if (t.startsWith('SELECT unidad_canonica AS unidad FROM magnitud')) return { rows: [{ unidad: '%' }] };
      if (t.startsWith('SELECT c.id, c.magnitud_codigo AS magnitud')) {
        return { rows: (o.canales ?? []).map((k) => ({ ...k, unidad: '%', etiqueta: null, escala_cero: null, escala_cien: null })) };
      }
      if (t.startsWith('INSERT INTO canal')) return { rows: [{ id: 'k-nuevo' }], rowCount: 1 };
      if (t.startsWith('INSERT INTO evento')) return { rows: [{ ocurrido_en: new Date() }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: vi.fn(), on: vi.fn(), off: vi.fn(),
  };
  const pool = { connect: () => Promise.resolve(cliente), query: cliente.query } as unknown as Pool;
  const eventos = { publicar: (e: unknown) => { publicados.push(e); } };
  const servicio = new AltaService(pool, { disponible: true } as unknown as DynsecService, eventos as never);
  return { servicio, sql, params, publicados, cliente, pool };
}
// Los eventos que salen, de a uno (registrarEvento) o varios en una sentencia (registrarEventos: arreglos paralelos con unnest).
const eventosEscritos = (sql: string[], params: unknown[][]) => sql.flatMap((s, i) => {
  if (!s.startsWith('INSERT INTO evento')) return [];
  const [, tipo, detalle, usuario] = params[i];
  if (Array.isArray(tipo)) return (tipo as string[]).map((t, k) => ({ tipo: t, detalle: JSON.parse((detalle as string[])[k]) as Record<string, unknown>, usuario: (usuario as unknown[])[k] }));
  return [{ tipo: tipo as string, detalle: JSON.parse(detalle as string) as Record<string, unknown>, usuario }];
});

describe('AltaService.cambiarRetiro: retirar', () => {
  it('retirar: bloquea el dispositivo y luego el canal, cuenta lo que conserva, cierra las condiciones de umbral abiertas, borra la marca del retardo, fecha el canal y deja los eventos con quién', async () => {
    const { servicio, sql, params, publicados } = armar({ lecturas: 42, cerradas: ['q1', 'q2'] });
    const r = await servicio.cambiarRetiro(C, true, undefined, 'u1');
    expect(r).toMatchObject({ id: C, dispositivo_id: D, magnitud: 'humedad', retirado_en: RETIRADO, cambio: true, lecturas: 42, condiciones_cerradas: 2 });
    const orden = (p: string) => sql.findIndex((s) => s.startsWith(p));
    expect(orden('SELECT d.id, d.id_fisico, d.estado')).toBeLessThan(orden('SELECT c.id, c.dispositivo_id')); // primero el dispositivo, después el canal (sin ciclos con agregar y la baja)
    expect(sql[orden('SELECT c.id, c.dispositivo_id')]).toContain('FOR NO KEY UPDATE OF c'); // la lectura que entra no espera; la condición que se abre, sí
    expect(sql[orden('UPDATE condicion')]).toMatch(/tipo = 'umbral' AND cerrada_en IS NULL AND regla_id IN \(SELECT r\.id FROM regla_umbral r WHERE r\.canal_id = \$1\)/);
    expect(sql.some((s) => s.startsWith('UPDATE regla_umbral SET fuera_de_banda_desde = NULL'))).toBe(true);
    expect(sql.filter((s) => s.startsWith('DELETE')).length).toBe(0); // las reglas se conservan
    expect(sql.at(-1)).toBe('COMMIT');
    // Un evento condicion_cerrada por cada una y el canal_retirado, todos con quién; el detalle de la retirada, con la magnitud y lo que conserva.
    const todos = eventosEscritos(sql, params);
    const cierres = todos.filter((e) => e.tipo === 'condicion_cerrada');
    expect(cierres.map((e) => e.detalle)).toEqual([
      { tipo: 'umbral', condicion_id: 'q1', motivo: 'canal retirado', canal_id: C }, { tipo: 'umbral', condicion_id: 'q2', motivo: 'canal retirado', canal_id: C },
    ]);
    expect(cierres.every((e) => e.usuario === 'u1')).toBe(true);
    const ev = eventosEscritos(sql, params).find((e) => e.tipo === 'canal_retirado');
    expect(ev?.detalle).toEqual({ canal_id: C, magnitud: 'humedad', lecturas: 42, condiciones_cerradas: 2, origen: 'api' });
    expect(ev?.usuario).toBe('u1');
    expect(publicados).toHaveLength(2); // el aviso al canal en vivo, por cada condición cerrada, después del COMMIT
  });
  it('sin condiciones abiertas: cierra 0, un solo evento (canal_retirado) y ningún aviso en vivo', async () => {
    const { servicio, sql, params, publicados } = armar({ lecturas: 0 });
    const r = await servicio.cambiarRetiro(C, true, undefined, 'u1');
    expect(r.condiciones_cerradas).toBe(0);
    expect(eventosEscritos(sql, params).map((e) => e.tipo)).toEqual(['canal_retirado']);
    expect(publicados).toEqual([]);
  });
  it('idempotente: retirar lo ya retirado responde cambio false, sin UPDATE, sin evento y sin cerrar nada', async () => {
    const { servicio, sql } = armar({ retirado: true });
    const r = await servicio.cambiarRetiro(C, true, undefined, 'u1');
    expect(r).toMatchObject({ cambio: false, retirado_en: RETIRADO, lecturas: null, condiciones_cerradas: 0 });
    expect(sql.some((s) => s.startsWith('UPDATE') || s.startsWith('INSERT'))).toBe(false);
    expect(sql.at(-1)).toBe('COMMIT');
  });
  it('dispositivo de baja → 409, sin tocar nada', async () => {
    const { servicio, sql } = armar({ estado: 'baja' });
    await expect(servicio.cambiarRetiro(C, true, undefined, 'u1')).rejects.toBeInstanceOf(ConflictException);
    expect(sql.some((s) => s.startsWith('UPDATE') || s.startsWith('INSERT'))).toBe(false);
    expect(sql.at(-1)).toBe('ROLLBACK');
  });
  it('canal inexistente → 404', async () => {
    const { servicio } = armar({ existe: false });
    await expect(servicio.cambiarRetiro(C, true, undefined, null)).rejects.toBeInstanceOf(NotFoundException);
  });
  it('con actualizado_en de otra marca → 409 con la vigente, y nada se cambia; con la vigente, avanza', async () => {
    const malo = armar({ igual: false });
    const e = await malo.servicio.cambiarRetiro(C, true, '2026-11-27T11:00:00Z', 'u1').catch((x: unknown) => x as ConflictException);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toMatchObject({ actualizado_en: MARCA });
    expect(malo.sql.some((s) => s.startsWith('UPDATE'))).toBe(false);
    const bueno = armar({ igual: true });
    await expect(bueno.servicio.cambiarRetiro(C, true, '2026-11-27T11:00:00Z', 'u1')).resolves.toMatchObject({ cambio: true });
  });
  it('sin actualizado_en no hay bloqueo optimista (la acción es su propia inversa): no pregunta por la marca', async () => {
    const { servicio, sql } = armar();
    await servicio.cambiarRetiro(C, true, undefined, 'u1');
    expect(sql.some((s) => s.includes('::timestamptz = $2::timestamptz'))).toBe(false);
  });
});

describe('AltaService.cambiarRetiro: volver a ofrecer', () => {
  it('reactiva la MISMA fila (retirado_en = NULL, sin INSERT) y deja canal_reofrecido con quién; sin lecturas ni condiciones tocadas', async () => {
    const { servicio, sql, params } = armar({ retirado: true, enUso: 3 });
    const r = await servicio.cambiarRetiro(C, false, undefined, 'u2');
    expect(r).toMatchObject({ id: C, retirado_en: null, cambio: true, lecturas: null, condiciones_cerradas: 0 });
    expect(sql.some((s) => s.startsWith('INSERT INTO canal'))).toBe(false);
    expect(sql.filter((s) => s.startsWith('UPDATE canal SET retirado_en = NULL'))).toHaveLength(1);
    expect(eventosEscritos(sql, params)).toEqual([{ tipo: 'canal_reofrecido', detalle: { canal_id: C, magnitud: 'humedad', origen: 'api' }, usuario: 'u2' }]);
    expect(sql.some((s) => s.startsWith('UPDATE condicion'))).toBe(false);
  });
  it('idempotente: ofrecer lo que está en uso responde cambio false, sin evento', async () => {
    const { servicio, sql } = armar({ retirado: false });
    await expect(servicio.cambiarRetiro(C, false, undefined, 'u2')).resolves.toMatchObject({ cambio: false, retirado_en: null });
    expect(sql.some((s) => s.startsWith('UPDATE') || s.startsWith('INSERT'))).toBe(false);
  });
  it(`con ${MAX_CANALES} canales en uso, volver a ofrecer uno más → 409 (el máximo cuenta solo los que están en uso)`, async () => {
    const { servicio, sql } = armar({ retirado: true, enUso: MAX_CANALES });
    await expect(servicio.cambiarRetiro(C, false, undefined, 'u2')).rejects.toBeInstanceOf(ConflictException);
    expect(sql.some((s) => s.startsWith('UPDATE canal SET retirado_en'))).toBe(false);
  });
});

describe('AltaService.agregarCanal sobre una magnitud retirada', () => {
  it('reactiva la misma fila: agregada y reofrecida true, evento canal_reofrecido (no canal_alta), ningún INSERT en canal', async () => {
    const { servicio, sql, params } = armar({ canales: [{ id: C, magnitud: 'humedad', retirado: true }] });
    const r = await servicio.agregarCanal(D, 'humedad', 'u1');
    expect(r).toMatchObject({ agregada: true, reofrecida: true, dispositivo_id: D, canal: { id: C, magnitud: 'humedad' }, relleno: null });
    expect(sql.some((s) => s.startsWith('INSERT INTO canal'))).toBe(false);
    expect(sql.some((s) => s.startsWith('UPDATE canal SET retirado_en = NULL'))).toBe(true);
    expect(eventosEscritos(sql, params).map((e) => e.tipo)).toEqual(['canal_reofrecido']);
    expect(Object.keys(r.canal)).not.toContain('retirado'); // la forma de CanalCreado
  });
  it(`el máximo cuenta solo los canales en uso: con ${MAX_CANALES} en total pero uno retirado, agregar una magnitud NUEVA entra; con ${MAX_CANALES} en uso, 409`, async () => {
    const todos = Array.from({ length: MAX_CANALES }, (_, i) => ({ id: `k${i}`, magnitud: `m${i}`, retirado: i === 0 }));
    const { servicio, sql } = armar({ canales: todos });
    await expect(servicio.agregarCanal(D, 'temperatura', 'u1')).resolves.toMatchObject({ agregada: true, reofrecida: false });
    expect(sql.some((s) => s.startsWith('INSERT INTO canal'))).toBe(true);
    const llenos = armar({ canales: todos.map((k) => ({ ...k, retirado: false })) });
    await expect(llenos.servicio.agregarCanal(D, 'temperatura', 'u1')).rejects.toBeInstanceOf(ConflictException);
  });
  it('reofrecer con el equipo al máximo en uso → 409 aunque la magnitud ya tenga su fila', async () => {
    const todos = [...Array.from({ length: MAX_CANALES }, (_, i) => ({ id: `k${i}`, magnitud: `m${i}`, retirado: false })), { id: C, magnitud: 'humedad', retirado: true }];
    const { servicio } = armar({ canales: todos });
    await expect(servicio.agregarCanal(D, 'humedad', 'u1')).rejects.toBeInstanceOf(ConflictException);
  });
  it('al agregar, la consulta de los canales pide también los retirados (segundo parámetro true): sin eso, la unicidad chocaría con la fila retirada', async () => {
    const { servicio, sql, params } = armar({ canales: [] });
    await servicio.agregarCanal(D, 'humedad', 'u1');
    const i = sql.findIndex((s) => s.startsWith('SELECT c.id, c.magnitud_codigo AS magnitud'));
    expect(sql[i]).toContain('($2::boolean OR c.retirado_en IS NULL)');
    expect(params[i]).toEqual([D, true]);
  });
});

describe('AltaService.borrarCanal', () => {
  it('sin lecturas: bloquea dispositivo y canal, llama a fn_borrar_canal_vacio, deja canal_borrado con la magnitud y quién; nunca DELETE directo', async () => {
    const { servicio, sql, params } = armar();
    await expect(servicio.borrarCanal(C, 'u1')).resolves.toEqual({ id: C, dispositivo_id: D, magnitud: 'humedad', borrado: true });
    expect(sql.some((s) => s.startsWith('DELETE'))).toBe(false); // la aplicación no tiene DELETE sobre canal: solo la función
    expect(sql.findIndex((s) => s.startsWith('SELECT d.id, d.id_fisico'))).toBeLessThan(sql.findIndex((s) => s.includes('FOR UPDATE')));
    expect(eventosEscritos(sql, params)).toEqual([{ tipo: 'canal_borrado', detalle: { canal_id: C, magnitud: 'humedad', origen: 'api' }, usuario: 'u1' }]);
    expect(sql.at(-1)).toBe('COMMIT');
  });
  it('con lecturas: 409 con codigo canal_con_lecturas y un mensaje en español que propone retirarlo; sin evento; ROLLBACK', async () => {
    const { servicio, sql, params } = armar({ conLecturas: true });
    const e = await servicio.borrarCanal(C, 'u1').catch((x: unknown) => x as ConflictException);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toMatchObject({ statusCode: 409, codigo: 'canal_con_lecturas', message: expect.stringContaining('retíralo') });
    expect(eventosEscritos(sql, params)).toEqual([]);
    expect(sql.at(-1)).toBe('ROLLBACK');
  });
  it('la segunda guarda: si la clave foránea de medicion rechaza el borrado (23503), es el mismo 409 canal_con_lecturas, no «zona o pasarela no existe»', async () => {
    const e = await armar({ fkFalla: true }).servicio.borrarCanal(C, 'u1').catch((x: unknown) => x as ConflictException);
    expect(e).toBeInstanceOf(ConflictException);
    expect((e as ConflictException).getResponse()).toMatchObject({ codigo: 'canal_con_lecturas' });
  });
  it('canal inexistente → 404; dispositivo de baja → 409', async () => {
    await expect(armar({ existe: false }).servicio.borrarCanal(C, null)).rejects.toBeInstanceOf(NotFoundException);
    await expect(armar({ estado: 'baja' }).servicio.borrarCanal(C, null)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Lo que no se hace sobre un canal retirado: 409 con codigo canal_retirado', () => {
  it('calibrar un canal retirado (también un reintento idéntico) → 409 canal_retirado, sin UPDATE', async () => {
    const { servicio, sql } = armar({ retirado: true });
    const e = await servicio.calibrar(C, { escala_cero: null, escala_cien: null, actualizado_en: MARCA }, 'u1').catch((x: unknown) => x as HttpException);
    expect(e).toBeInstanceOf(HttpException);
    expect((e as HttpException).getStatus()).toBe(409);
    expect((e as HttpException).getResponse()).toMatchObject({ codigo: 'canal_retirado' });
    expect(sql.some((s) => s.startsWith('UPDATE'))).toBe(false);
  });
  it('PUT /canales/{id}/reglas de un canal retirado → 409 canal_retirado antes de validar el cuerpo ni tocar nada', async () => {
    const llamadas: string[] = [];
    const cliente = {
      query: vi.fn((t: string) => {
        llamadas.push(t.replace(/\s+/g, ' ').trim());
        if (t.includes('FROM canal c JOIN magnitud')) return Promise.resolve({ rows: [{ id: C, dispositivo_id: D, magnitud: 'humedad', unidad: '%', etiqueta: null, rango_min: 0, rango_max: 100, retirado: true, actualizado_en: MARCA }] });
        return Promise.resolve({ rows: [], rowCount: 1 });
      }),
      release: vi.fn(), on: vi.fn(), off: vi.fn(),
    };
    const servicio = new ConfiguracionService({ connect: () => Promise.resolve(cliente) } as unknown as Pool, { publicar() {} } as never);
    const e = await servicio.reemplazarReglas(C, { actualizado_en: MARCA, reglas: [] }, 'u1').catch((x: unknown) => x as HttpException);
    expect((e as HttpException).getStatus()).toBe(409);
    expect((e as HttpException).getResponse()).toMatchObject({ codigo: 'canal_retirado' });
    expect(llamadas.some((s) => s.startsWith('UPDATE') || s.includes('fn_quitar_reglas'))).toBe(false);
  });
});

describe('CanalesAdminController: PATCH con `retirado` y DELETE', () => {
  const armarControlador = () => {
    const alta = {
      cambiarRetiro: vi.fn(() => Promise.resolve({ cambio: true })), calibrar: vi.fn(() => Promise.resolve({ id: C })), borrarCanal: vi.fn(() => Promise.resolve({ borrado: true })),
    };
    const alcance = { exigirCanal: vi.fn(() => Promise.resolve('s1')) };
    return { alta, alcance, c: new CanalesAdminController(alta as unknown as AltaService, alcance as unknown as AlcanceService, {} as never) };
  };
  it('un cuerpo con `retirado` va a cambiarRetiro (acción escribir) y NO a calibrar; uno sin él, a calibrar', async () => {
    const { alta, alcance, c } = armarControlador();
    await c.calibrar(usuarioSistema(), C, { retirado: true });
    expect(alta.cambiarRetiro).toHaveBeenCalledWith(C, true, undefined, null);
    expect(alta.calibrar).not.toHaveBeenCalled();
    expect(alcance.exigirCanal).toHaveBeenCalledWith(expect.anything(), 'escribir', C);
    await c.calibrar(usuarioSistema(), C, { escala_cero: 1, escala_cien: 2, actualizado_en: MARCA });
    expect(alta.calibrar).toHaveBeenCalledTimes(1);
  });
  it('retirado con escalas → 400 sin tocar el servicio', async () => {
    const { alta, c } = armarControlador();
    await expect(c.calibrar(usuarioSistema(), C, { retirado: true, escala_cero: 1, escala_cien: 2 })).rejects.toBeInstanceOf(BadRequestException);
    expect(alta.cambiarRetiro).not.toHaveBeenCalled();
  });
  it('DELETE: permiso escribir sobre el canal (404 si es de otro sitio, lo decide el alcance) y luego borrarCanal', async () => {
    const { alta, alcance, c } = armarControlador();
    await c.borrar(usuarioSistema(), C);
    expect(alcance.exigirCanal).toHaveBeenCalledWith(expect.anything(), 'escribir', C);
    expect(alta.borrarCanal).toHaveBeenCalledWith(C, null);
    await expect(c.borrar(usuarioSistema(), 'no-es-uuid')).rejects.toBeInstanceOf(BadRequestException);
  });
});
