import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claseDeMagnitud, colorDeMagnitud, serieDeMagnitud } from './color-magnitud';
import { SERIES } from './tema';

// Un color por magnitud (docs/19 §4 AC): cada familia a su color de la paleta, los códigos sin familia a uno estable, y el catálogo sembrado
// completo con índice. Los códigos salen de los INSERT de `magnitud` en plataforma/db/init, no de una lista escrita aquí.
function codigosDelCatalogo(): string[] {
  const dir = resolve(process.cwd(), '../../db/init');
  const codigos = new Set<string>();
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql'))) {
    const sql = readFileSync(resolve(dir, f), 'utf-8');
    for (const bloque of sql.matchAll(/INSERT INTO magnitud \(codigo[^)]*\) VALUES([\s\S]*?);/g)) {
      for (const m of bloque[1]!.matchAll(/^\s*\('([a-z0-9_]+)'/gm)) codigos.add(m[1]!);
    }
  }
  return [...codigos];
}

describe('serieDeMagnitud (docs/19 §4 AC, punto 1)', () => {
  it('cada familia a su serie de la paleta', () => {
    expect(['temperatura', 'temperatura_suelo', 'temperatura_agua'].map(serieDeMagnitud)).toEqual([2, 2, 2]);
    expect(['humedad', 'humedad_suelo'].map(serieDeMagnitud)).toEqual([1, 1]);
    expect(['bateria', 'tension'].map(serieDeMagnitud)).toEqual([3, 3]);
    expect(serieDeMagnitud('presion')).toBe(4);
    expect(['pm10', 'pm2_5'].map(serieDeMagnitud)).toEqual([5, 5]);
    expect(['rssi', 'snr'].map(serieDeMagnitud)).toEqual([6, 6]);
  });

  it('temperatura y humedad no comparten color; rssi y snr sí (el celeste)', () => {
    expect(serieDeMagnitud('temperatura')).not.toBe(serieDeMagnitud('humedad'));
    expect(serieDeMagnitud('rssi')).toBe(serieDeMagnitud('snr'));
  });

  it('un código sin familia da siempre el mismo índice, entre 1 y 6, y los valores fijados no cambian entre navegadores', () => {
    for (const c of ['co2', 'luz', 'viento', 'caudal', 'x']) {
      const n = serieDeMagnitud(c);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(6);
      expect(serieDeMagnitud(c)).toBe(n);
    }
    // FNV-1a de 32 bits módulo 6, calculado aparte: si la función cambia, estos valores cambian y el color de una magnitud se movería.
    expect(['co2', 'luz', 'viento'].map(serieDeMagnitud)).toEqual([4, 3, 3]);
  });

  it('todos los códigos del catálogo sembrado tienen índice, y las familias del diseño aparecen en él', () => {
    const codigos = codigosDelCatalogo();
    expect(codigos.length).toBeGreaterThanOrEqual(10);
    for (const c of codigos) expect([1, 2, 3, 4, 5, 6]).toContain(serieDeMagnitud(c));
    expect(codigos).toEqual(expect.arrayContaining(['temperatura', 'humedad', 'presion', 'bateria', 'tension', 'rssi', 'snr', 'pm10', 'pm2_5']));
  });

  it('la clase y el color salen del mismo índice y del tema pedido', () => {
    expect(claseDeMagnitud('temperatura')).toBe('mag-serie-2');
    expect(colorDeMagnitud('temperatura', 'claro')).toBe(SERIES.claro[1]);
    expect(colorDeMagnitud('presion', 'oscuro')).toBe(SERIES.oscuro[3]);
  });
});
