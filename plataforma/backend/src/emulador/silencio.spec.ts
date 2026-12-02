import { describe, expect, it } from 'vitest';
import { Alarma, CaidaRegistrada, clasificar, RegistroCaidas, resumir, wilson } from './silencio.js';

// Corrida de 100 s que empieza en t = 0 ms. Intervalo esperado 4 s → umbral 8 s; barrido 5 s → exigible si el silencio > 13 s.
const P = { barridoS: 5, toleranciaFinS: 2, intervaloS: { 'emu-0003': 4, 'emu-0004': 4 } };
const caida = (id: string, ultimoS: number, finS: number | null, extra: Partial<CaidaRegistrada> = {}): CaidaRegistrada =>
  ({ id, periodoS: 2, ultimoEnvioMs: ultimoS * 1000, inicioMs: (ultimoS + 2) * 1000, finMs: finS === null ? null : finS * 1000, truncada: finS === null, lecturasEnCola: 5, ...extra });
const reg = (caidas: CaidaRegistrada[]): RegistroCaidas => ({ semilla: 1, nodos: 10, inicio_ms: 0, fin_ms: 100_000, duracion_s: 100, caidas });
const alarma = (id: string, s: number): Alarma => ({ id, abiertaEnMs: s * 1000, cerradaEnMs: null, silencioEventoS: null });

describe('clasificar silencios', () => {
  it('caída exigible con alarma dentro de la ventana: un verdadero positivo', () => {
    const r = clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 29)], P);
    expect([r.vp, r.fp, r.fn, r.exigibles]).toEqual([1, 0, 0, 1]);
    expect(r.caidas[0].alarmaAbiertaTrasS).toBe(9);
  });
  it('caída exigible sin alarma: un falso negativo', () => {
    const r = clasificar(reg([caida('emu-0003', 20, 40)]), [], P);
    expect([r.vp, r.fp, r.fn]).toEqual([0, 0, 1]);
    expect(r.falsosNegativos).toEqual(['emu-0003']);
  });
  it('caída sub-umbral sin alarma no es falso negativo; con alarma, la alarma es falsa', () => {
    expect(clasificar(reg([caida('emu-0003', 20, 27)]), [], P)).toMatchObject({ subUmbral: 1, fn: 0, vp: 0, fp: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 27)]), [alarma('emu-0003', 26)], P)).toMatchObject({ fn: 0, vp: 0, fp: 1 });
  });
  it('caída gris (entre el umbral y umbral + barrido) sin alarma no es falso negativo; con alarma, es verdadero positivo', () => {
    expect(clasificar(reg([caida('emu-0003', 20, 31)]), [], P)).toMatchObject({ grises: 1, fn: 0, vp: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 31)]), [alarma('emu-0003', 29)], P)).toMatchObject({ grises: 1, vp: 1, vpExigibles: 0, fp: 0 });
  });
  it('alarma sin caída, o de otro nodo, o fuera de la ventana: falso positivo', () => {
    const r = clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0004', 30), alarma('emu-0003', 60), alarma('emu-0003', 10)], P);
    expect([r.vp, r.fp, r.fn]).toEqual([0, 3, 1]);
    expect(r.nodosConFp).toBe(2);
  });
  it('una segunda alarma en la misma caída es falsa; la tolerancia admite una apertura justo al volver el nodo', () => {
    const r = clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 41.5), alarma('emu-0003', 35)], P);
    expect([r.vp, r.fp]).toEqual([1, 1]);
    expect(r.falsosPositivos[0].motivo).toBe('segunda alarma en la misma caida');
  });
  it('alarma abierta después del fin de la corrida es del artefacto de fin: ni verdadera ni falsa', () => {
    const r = clasificar(reg([]), [alarma('emu-0003', 100.5)], P);
    expect([r.vp, r.fp, r.alarmasDelArtefactoDeFin]).toEqual([0, 0, 1]);
  });
  it('caída truncada por el fin de la corrida: el fin es el de la corrida', () => {
    const r = clasificar(reg([caida('emu-0003', 60, null)]), [alarma('emu-0003', 70)], P);
    expect([r.truncadas, r.exigibles, r.vp]).toEqual([1, 1, 1]);
    expect(r.caidas[0].silencioS).toBe(40);
  });
  it('sin intervalo conocido para el nodo falla en vez de suponer uno', () => {
    expect(() => clasificar(reg([caida('emu-9999', 20, 40)]), [], P)).toThrow(/emu-9999/);
  });
});

describe('bordes de la regla', () => {
  // umbral 8 s, barrido 5 s: exigible solo si el silencio es > 13 s; sub-umbral si es <= 8 s
  it('el silencio exactamente igual al umbral es sub-umbral y el igual a umbral + barrido es gris', () => {
    expect(clasificar(reg([caida('emu-0003', 20, 28)]), [], P)).toMatchObject({ subUmbral: 1, grises: 0, exigibles: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 28.001)]), [], P)).toMatchObject({ subUmbral: 0, grises: 1, exigibles: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 33)]), [], P)).toMatchObject({ grises: 1, exigibles: 0, fn: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 33.001)]), [], P)).toMatchObject({ grises: 0, exigibles: 1, fn: 1 });
  });
  it('los extremos de la ventana cuentan: desde el último envío y hasta el fin + tolerancia', () => {
    expect(clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 20)], P)).toMatchObject({ vp: 1, fp: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 42)], P)).toMatchObject({ vp: 1, fp: 0 });
    expect(clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 42.001)], P)).toMatchObject({ vp: 0, fp: 1 });
    expect(clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 19.999)], P)).toMatchObject({ vp: 0, fp: 1 });
  });
  it('una alarma exactamente en el fin de la corrida no es del artefacto; un milisegundo después sí', () => {
    expect(clasificar(reg([]), [alarma('emu-0003', 100)], P)).toMatchObject({ fp: 1, alarmasDelArtefactoDeFin: 0 });
    expect(clasificar(reg([]), [{ ...alarma('emu-0003', 100), abiertaEnMs: 100_001 }], P)).toMatchObject({ fp: 0, alarmasDelArtefactoDeFin: 1 });
  });
  it('sin envío previo (caída desde el primer tick) la ventana y el silencio parten del inicio de la caída', () => {
    const c = caida('emu-0003', 0, 40, { ultimoEnvioMs: null, inicioMs: 5000 });
    const r = clasificar(reg([c]), [alarma('emu-0003', 14)], P);
    expect(r.caidas[0]).toMatchObject({ silencioS: 35, exigibilidad: 'exigible', detectada: true, alarmaAbiertaTrasS: 9 });
  });
  it('dos caídas del mismo nodo tienen cada una su propia alarma', () => {
    const r = clasificar(reg([caida('emu-0003', 10, 30), caida('emu-0003', 50, 70)]), [alarma('emu-0003', 19), alarma('emu-0003', 59)], P);
    expect([r.vp, r.fp, r.fn, r.exigibles]).toEqual([2, 0, 0, 2]);
  });
  it('las alarmas desordenadas dan el mismo resultado y la primera abierta es la verdadera', () => {
    const r = clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 38), alarma('emu-0003', 29)], P);
    expect(r.caidas[0].alarmaAbiertaTrasS).toBe(9);
    expect(r.falsosPositivos).toHaveLength(1);
    expect(r.falsosPositivos[0].abiertaEnS).toBe(38);
  });
});

describe('resumir y wilson', () => {
  it('resumir sin corridas falla en vez de devolver NaN', () => {
    expect(() => resumir([])).toThrow(/no hay corridas/);
  });
  it('wilson da los límites conocidos', () => {
    const [a, b] = wilson(12, 12)!;
    expect(a).toBeCloseTo(0.7575, 3);
    expect(b).toBe(1);
    const [c, d] = wilson(86, 88)!;
    expect(c).toBeCloseTo(0.9209, 3);
    expect(d).toBeCloseTo(0.9937, 3);
    const [e, f] = wilson(5, 10)!;
    expect(e).toBeCloseTo(0.2366, 3);
    expect(f).toBeCloseTo(0.7634, 3);
  });
  it('media, rango, totales y tasas', () => {
    const a = clasificar(reg([caida('emu-0003', 20, 40)]), [alarma('emu-0003', 29), alarma('emu-0004', 50)], P);
    const b = clasificar(reg([caida('emu-0003', 20, 40)]), [], P);
    const s = resumir([a, b]);
    expect(s.vp).toEqual({ media: 0.5, min: 0, max: 1 });
    expect(s.fp).toEqual({ media: 0.5, min: 0, max: 1 });
    expect(s.totales).toMatchObject({ vp: 1, fp: 1, fn: 1, exigibles: 2 });
    expect(s.tasas.sensibilidadExigibles).toBe(0.5);
    expect(s.tasas.precision).toBe(0.5);
    expect(s.totalEventos).toBe(3);
  });
  it('wilson con cero aciertos no baja de cero y con todos no pasa de uno', () => {
    expect(wilson(0, 10)![0]).toBe(0);
    expect(wilson(10, 10)![1]).toBe(1);
    expect(wilson(0, 0)).toBeNull();
  });
});
