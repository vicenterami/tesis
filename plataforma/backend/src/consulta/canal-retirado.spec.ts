import { describe, expect, it, vi } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { ConsultaService } from './consulta.service.js';
import { SQL_HISTORICO_SITIO, SQL_PUBLICO_LECTURA_VIGENTE, SQL_PUBLICO_SERIES } from './tablero.js';

// Un solo criterio en cada consulta (docs/10 §8.4 punto 73 ii; migración 31): lo que muestran la ficha, el tablero, la vista pública y la
// exportación excluye los canales retirados; lo que es historia o permiso los incluye. Aquí, con una base simulada, el texto y los parámetros;
// los resultados contra datos reales, en canal-retirado-integracion.sh.
const ID = '00000000-0000-4000-8000-000000000001';

describe('ConsultaService.dispositivo: canales en uso y canales_retirados', () => {
  it('UNA consulta para todos los canales (sin una ida más a la base): los retirados salen en `canales_retirados` con sus campos y no en `canales`; los de uso, sin los campos de lo retirado', async () => {
    const consultas: string[] = [];
    const query = vi.fn((sql: string) => {
      consultas.push(sql);
      if (sql.includes('FROM dispositivo d')) return Promise.resolve({ rows: [{ id: ID }] });
      if (sql.includes('FROM canal c JOIN magnitud m')) {
        return Promise.resolve({ rows: [
          { id: 'k1', magnitud: 'temperatura', magnitud_nombre: 'Temperatura', unidad: 'Cel', etiqueta: null, escala_cero: null, escala_cien: null, actualizado_en: 'A', reglas: null, ultima_medicion: { valor: 20, tiempo: 'T' },
            retirado_en: null, lecturas: null, primera_lectura: null, ultima_lectura: null },
          { id: 'k2', magnitud: 'humedad', magnitud_nombre: 'Humedad relativa', unidad: '%', etiqueta: null, escala_cero: null, escala_cien: null, actualizado_en: 'B', reglas: null, ultima_medicion: null,
            retirado_en: '2026-11-27T10:00:00.000001Z', lecturas: 12, primera_lectura: '2026-11-01T00:00:00.000000Z', ultima_lectura: '2026-11-27T09:59:00.000000Z' },
        ] });
      }
      return Promise.resolve({ rows: [] });
    });
    const f = await new ConsultaService({ query } as unknown as Pool).dispositivo(ID);
    expect(consultas).toHaveLength(3);
    expect((f.canales as { id: string }[]).map((k) => k.id)).toEqual(['k1']);
    expect(Object.keys(f.canales[0] as object)).not.toContain('retirado_en');
    expect(Object.keys(f.canales[0] as object)).not.toContain('lecturas');
    expect(f.canales_retirados).toEqual([{ id: 'k2', magnitud: 'humedad', nombre: 'Humedad relativa', unidad: '%', retirado_en: '2026-11-27T10:00:00.000001Z', actualizado_en: 'B',
      lecturas: 12, primera_lectura: '2026-11-01T00:00:00.000000Z', ultima_lectura: '2026-11-27T09:59:00.000000Z' }]);
    // El LATERAL de las lecturas solo se evalúa para los retirados (ON c.retirado_en IS NOT NULL): los canales en uso no pagan el conteo.
    expect(consultas.find((s) => s.includes('FROM canal c JOIN magnitud m'))?.replace(/\s+/g, ' ')).toContain('WHERE x.canal_id = c.id) AS ultima) l ON c.retirado_en IS NOT NULL');
    // El conteo de lo que conserva está acotado: no recorre la historia entera de cada canal retirado en cada ficha.
    expect(consultas.find((s) => s.includes('FROM canal c JOIN magnitud m'))?.replace(/\s+/g, ' ')).toContain('FROM (SELECT 1 FROM medicion y WHERE y.canal_id = c.id LIMIT 100001) z) AS lecturas');
  });
  it('una ficha sin retirados trae `canales_retirados: []`', async () => {
    const query = vi.fn((sql: string) => Promise.resolve({ rows: sql.includes('FROM dispositivo d') ? [{ id: ID }] : [] }));
    expect((await new ConsultaService({ query } as unknown as Pool).dispositivo(ID)).canales_retirados).toEqual([]);
  });
});

describe('las consultas compartidas excluyen los canales retirados', () => {
  it('SQL_HISTORICO_SITIO, SQL_PUBLICO_SERIES y SQL_PUBLICO_LECTURA_VIGENTE (que reusan tres lugares, a propósito) filtran retirado_en IS NULL', () => {
    for (const sql of [SQL_HISTORICO_SITIO, SQL_PUBLICO_SERIES, SQL_PUBLICO_LECTURA_VIGENTE]) expect(sql.replace(/\s+/g, ' ')).toContain('c.retirado_en IS NULL');
  });
});

describe('exportación por dispositivo y por sitio, y su estimación: la misma regla de los retirados', () => {
  const desde = new Date('2026-11-01T00:00:00Z');
  const hasta = new Date('2026-11-27T00:00:00Z');
  function conexion() {
    const llamadas: [string, unknown[]][] = [];
    const query = vi.fn((sql: string, p: unknown[] = []) => { llamadas.push([sql.replace(/\s+/g, ' ').trim(), p]); return Promise.resolve({ rows: [{ n: 0 }] }); });
    return { c: { query } as unknown as Pick<PoolClient, 'query'>, llamadas };
  }
  it('la descarga del sitio pasa `retirados` (false por omisión) y filtra con él; la estimación, lo mismo', async () => {
    for (const retirados of [false, true]) {
      const a = conexion();
      for await (const f of new ConsultaService({} as Pool).medicionesSitio(a.c, 's1', desde, hasta, 10, retirados)) void f;
      expect(a.llamadas[0][0]).toContain('($2::boolean OR ca.retirado_en IS NULL)');
      expect(a.llamadas[0][1]).toEqual(['s1', retirados]);
      const b = conexion();
      await new ConsultaService({} as Pool).estimarSitio(b.c, 's1', desde, hasta, 100, retirados);
      const m = b.llamadas.find(([s]) => s.includes('FROM canal ca'));
      expect(m?.[0]).toContain('($5::boolean OR ca.retirado_en IS NULL)');
      expect(m?.[1]).toEqual(['s1', desde, hasta, 101, retirados]);
    }
  });
  it('la estimación no cambia las otras cuentas (tramas, eventos): siguen con sus cuatro parámetros', async () => {
    const b = conexion();
    await new ConsultaService({} as Pool).estimarSitio(b.c, 's1', desde, hasta, 100);
    const tramas = b.llamadas.find(([s]) => s.includes('FROM trama t'));
    expect(tramas?.[1]).toEqual(['s1', desde, hasta, 101]);
  });
});
