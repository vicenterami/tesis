// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DispositivoFicha } from './lib/modelo';
import type { Sesion } from './lib/sesion';
import { textoRelleno, type Relleno } from './lib/relleno';
import Configurar from './Configurar.svelte';
import TramaSinGuardar from './TramaSinGuardar.svelte';

// «Rellenar» al agregar una magnitud (docs/19 §4 AB, punto 4): la casilla, el botón de las que ya se guardan, el aviso con las cifras del
// servidor, «Seguir rellenando» hasta `completo: true`, los topes (429) y el doble clic, en Configurar y en «Lo que la trama trae…».
const ID = '00000000-0000-4000-8000-000000000001';
const TEMP = '00000000-0000-4000-8000-0000000000c1';
const HUM = '00000000-0000-4000-8000-0000000000c2';
const MARCA = '2026-11-11T12:00:00.654321Z';
const DESDE_1 = '2026-11-21T17:03:00.000Z'; // 14:03 en Santiago (UTC−3 en noviembre)
const DESDE_2 = '2026-11-20T09:00:00.000Z';
const ficha = (): DispositivoFicha => ({
  id: ID, id_fisico: 'dev-0001', nombre: 'Invernadero', estado: 'activo', via: 'mqtt', formato: 'senml', intervalo_esperado_s: 60, visto_por_ultima_vez: null,
  en_linea: null, en_servicio_desde: '2026-01-01T00:00:00Z', espera_hasta: '2099-01-01T00:00:00Z', zona: 'Lab', sitio: 'Campus', zona_horaria: 'America/Santiago', sitio_codigo: 'uct', zona_id: 'z-lab', creado_en: 'x', intervalo_observado_s: null,
  actualizado_en: MARCA,
  canales: [{ id: TEMP, magnitud: 'temperatura', magnitud_nombre: 'Temperatura', unidad: 'Cel', etiqueta: null, actualizado_en: MARCA, reglas: [], ultima_medicion: null }],
});
const CATALOGO = [['temperatura', 'Temperatura', 'Cel'], ['humedad_relativa', 'Humedad relativa', '%']].map(([codigo, nombre, unidad]) => ({ codigo, nombre, unidad,
  rango_min: -40, rango_max: 85, umbral_alto_sugerido: null, umbral_bajo_sugerido: null, histeresis_sugerida: 0, alias: [], actualizado_en: MARCA }));
const sesion = (): Sesion => ({
  sistema: false, usuario: { id: 'u1', nombre: 'Ana', email: 'ana@ejemplo.invalid' }, clave_temporal: false, expira_en: null, inactividad_vence_en: null,
  sitios: [{ sitio_id: 's1', codigo: 'uct', nombre: 'Campus', rol: 'administrador' }], permisos: { administrador: ['leer', 'escribir', 'configurar'] },
});
const SITIOS = [{ id: 's1', codigo: 'uct', nombre: 'Campus', zona_horaria: 'America/Santiago', rol: 'administrador', zonas: [{ id: 'z-lab', nombre: 'Lab' }] }];
const rel = (x: Partial<Relleno>): Relleno => ({ revisadas: 40, rellenadas: 37, omitidas: 3, desde: DESDE_1, hasta: '2026-11-27T10:00:00.000Z', completo: true, ...x });

let pedidos: { metodo: string; ruta: string; cuerpo: Record<string, unknown> | undefined }[] = [];
let postCanales: (cuerpo: Record<string, unknown>) => Promise<Response> | Response;
let conHumedad = false;
const json = (x: unknown, status = 200): Response => new Response(JSON.stringify(x), { status });
const posts = () => pedidos.filter((p) => p.metodo === 'POST').map((p) => p.cuerpo);

beforeEach(() => {
  pedidos = [];
  conHumedad = false;
  postCanales = () => json({ agregada: false, relleno: rel({}) });
  vi.stubGlobal('fetch', vi.fn(async (ruta: string, init: RequestInit = {}) => {
    const metodo = init.method ?? 'GET';
    const cuerpo = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    pedidos.push({ metodo, ruta, cuerpo });
    if (metodo === 'GET' && ruta === `/dispositivos/${ID}`) {
      const f = ficha();
      return json(conHumedad ? { ...f, canales: [...f.canales, { id: HUM, magnitud: 'humedad_relativa', magnitud_nombre: 'Humedad relativa', unidad: '%', etiqueta: null, actualizado_en: MARCA, reglas: [], ultima_medicion: null }] } : f);
    }
    if (ruta === '/magnitudes') return json(CATALOGO);
    if (metodo === 'POST' && ruta === `/dispositivos/${ID}/canales`) return postCanales(cuerpo!);
    return json({ message: 'no' }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const q = <T extends Element>(sel: string): T => document.querySelector(sel) as T;
const texto = (sel: string): string => q(sel)?.textContent ?? '';
async function listoConfigurar(): Promise<void> {
  render(Configurar, { id: ID, sesion: sesion(), sitios: SITIOS });
  await waitFor(() => expect(document.querySelector('[data-campo="nueva-magnitud"] option[value="humedad_relativa"]')).not.toBeNull());
}
async function agregarHumedad(): Promise<void> {
  await fireEvent.change(q('[data-campo="nueva-magnitud"]'), { target: { value: 'humedad_relativa' } });
  await fireEvent.click(q('[data-agregar-magnitud]'));
}

describe('textoRelleno: el aviso en palabras', () => {
  it('con cifras, en plural y en singular, con la hora en la zona del sitio', () => {
    expect(textoRelleno('Humedad relativa', true, rel({}), 'America/Santiago')).toBe('Humedad relativa: agregada y rellenada con 37 lecturas de 40 tramas revisadas, desde el 21 de noviembre de 2026, 14:03.');
    expect(textoRelleno('Humedad relativa', false, rel({ revisadas: 1, rellenadas: 1 }), 'America/Santiago')).toBe('Humedad relativa: rellenada con 1 lectura de 1 trama revisada, desde el 21 de noviembre de 2026, 14:03.');
  });
  it('rellenadas 0, sin tramas y con tramas por revisar', () => {
    expect(textoRelleno('X', true, rel({ rellenadas: 0 }), 'UTC')).toBe('X: agregada; no había nada que rellenar en las 40 tramas retenidas.');
    expect(textoRelleno('X', false, rel({ revisadas: 0, rellenadas: 0, desde: null }), 'UTC')).toBe('X: no hay tramas retenidas de este equipo.');
    expect(textoRelleno('X', false, rel({ completo: false }), 'America/Santiago')).toContain('Quedan tramas más antiguas por revisar.');
  });
});

describe('Configurar: rellenar', () => {
  it('sin marcar la casilla no se envía `rellenar`; marcada, se envía `rellenar: true` y el aviso trae las cifras', async () => {
    postCanales = (c) => json(c.rellenar === true ? { agregada: true, relleno: rel({}) } : { agregada: true, relleno: null });
    await listoConfigurar();
    expect((q('[data-rellenar-al-agregar]') as HTMLInputElement).checked).toBe(false);
    await agregarHumedad();
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('agregada. Se guarda desde la próxima trama; lo anterior se puede rellenar desde las tramas retenidas.'));
    expect(posts()).toEqual([{ magnitud: 'humedad_relativa' }]);
    cleanup();
    pedidos = [];
    await listoConfigurar();
    await fireEvent.click(q('[data-rellenar-al-agregar]'));
    await agregarHumedad();
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('Humedad relativa: agregada y rellenada con 37 lecturas de 40 tramas revisadas, desde el 21 de noviembre de 2026, 14:03.'));
    expect(posts()).toEqual([{ magnitud: 'humedad_relativa', rellenar: true }]);
  });

  it('«Rellenar desde las tramas retenidas» sobre una magnitud que ya guarda: mismo envío con `rellenar: true` y aviso de «rellenada»', async () => {
    await listoConfigurar();
    await fireEvent.click(q('[data-rellenar="temperatura"]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('Temperatura: rellenada con 37 lecturas de 40 tramas revisadas'));
    expect(posts()).toEqual([{ magnitud: 'temperatura', rellenar: true }]);
  });

  it('con `completo: false`, «Seguir rellenando» envía `rellenar_hasta` con el `desde` anterior y, al completar, desaparece', async () => {
    let n = 0;
    postCanales = () => json({ agregada: false, relleno: ++n === 1 ? rel({ completo: false, desde: DESDE_1 }) : n === 2 ? rel({ completo: false, desde: DESDE_2, revisadas: 5000 }) : rel({ revisadas: 12, rellenadas: 10 }) });
    await listoConfigurar();
    await fireEvent.click(q('[data-rellenar="temperatura"]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('Quedan tramas más antiguas por revisar.'));
    await fireEvent.click(q('[data-aviso-accion]'));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({ magnitud: 'temperatura', rellenar: true, rellenar_hasta: DESDE_1 });
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('5000 tramas revisadas'));
    await fireEvent.click(q('[data-aviso-accion]'));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]).toEqual({ magnitud: 'temperatura', rellenar: true, rellenar_hasta: DESDE_2 });
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso]')).toContain('Temperatura: rellenada con 10 lecturas de 12 tramas revisadas'));
    expect(document.querySelector('[data-magnitudes-equipo] [data-aviso-accion]')).toBeNull(); // completo: se acabó
    expect(texto('[data-magnitudes-equipo] [data-aviso]')).not.toContain('Quedan tramas');
  });

  it('429 relleno_en_curso con `reintentar_en_s`: dice cuánto esperar y no pierde lo que se editaba', async () => {
    postCanales = () => json({ statusCode: 429, codigo: 'relleno_en_curso', message: 'ya se está rellenando este equipo: reintenta en 6 s', reintentar_en_s: 6 }, 429);
    await listoConfigurar();
    await fireEvent.input(q('[data-form-dispositivo] [data-campo="nombre"]'), { target: { value: 'Otro nombre' } });
    await fireEvent.click(q('[data-rellenar="temperatura"]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="espera"]')).toContain('Ya hay un relleno en curso para este equipo: espera 6 s y reintenta.'));
    expect((q('[data-form-dispositivo] [data-campo="nombre"]') as HTMLInputElement).value).toBe('Otro nombre');
    expect((q('[data-rellenar="temperatura"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('un doble clic mientras corre no envía dos veces y el botón dice «Rellenando…»', async () => {
    let soltar!: () => void;
    postCanales = () => new Promise<Response>((ok) => { soltar = () => ok(json({ agregada: false, relleno: rel({}) })); });
    await listoConfigurar();
    const boton = q<HTMLButtonElement>('[data-rellenar="temperatura"]');
    await fireEvent.click(boton);
    await fireEvent.click(boton);
    await waitFor(() => expect(boton.textContent).toBe('Rellenando…'));
    expect(posts()).toHaveLength(1);
    soltar();
    await waitFor(() => expect(boton.textContent).toBe('Rellenar desde las tramas retenidas'));
    expect(posts()).toHaveLength(1);
  });
});

describe('TramaSinGuardar: la casilla de la lista aplica al «Agregar»', () => {
  const SIN = { revisadas: 20, claves: [{ clave: 'rssi', magnitud: 'rssi', valor: -87, unidad: 'dBm', visto: '2026-11-11T11:59:00Z', origen: 'enlace' }, { clave: 'snr', magnitud: 'snr', valor: 7, unidad: 'dB', visto: '2026-11-11T11:59:00Z', origen: 'enlace' }] };
  async function revisar(): Promise<void> {
    vi.stubGlobal('fetch', vi.fn(async (ruta: string, init: RequestInit = {}) => {
      const metodo = init.method ?? 'GET';
      const cuerpo = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      pedidos.push({ metodo, ruta, cuerpo });
      if (ruta.endsWith('/sin-guardar')) return json(SIN);
      return postCanales(cuerpo!);
    }));
    render(TramaSinGuardar, { dispositivoId: ID, sitioCodigo: 'uct', sesion: sesion(), zona: 'America/Santiago' });
    await fireEvent.click(q('[data-revisar-tramas]'));
    await waitFor(() => expect(document.querySelectorAll('[data-sin-guardar-clave]')).toHaveLength(2));
  }
  it('sin marcar envía solo la magnitud; marcada, `rellenar: true`, con el aviso de cifras y «Seguir rellenando»', async () => {
    postCanales = (c) => json(c.rellenar === true ? { agregada: true, relleno: rel({ completo: false }) } : { agregada: true, relleno: null });
    await revisar();
    expect((q('[data-rellenar-tambien]') as HTMLInputElement).checked).toBe(false);
    await fireEvent.click(q('[data-agregar-clave="rssi"]'));
    await waitFor(() => expect(texto('[data-sin-guardar] [data-aviso]')).toContain('«rssi»: se guarda desde la próxima trama; lo anterior se puede rellenar'));
    expect(posts()).toEqual([{ magnitud: 'rssi' }]);
    await fireEvent.click(q('[data-rellenar-tambien]'));
    await fireEvent.click(q('[data-agregar-clave="snr"]'));
    await waitFor(() => expect(texto('[data-sin-guardar] [data-aviso]')).toContain('«snr»: agregada y rellenada con 37 lecturas de 40 tramas revisadas, desde el 21 de noviembre de 2026, 14:03. Quedan tramas más antiguas'));
    expect(posts()[1]).toEqual({ magnitud: 'snr', rellenar: true });
    postCanales = () => json({ agregada: false, relleno: rel({ revisadas: 8, rellenadas: 8 }) });
    await fireEvent.click(q('[data-aviso-accion]'));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]).toEqual({ magnitud: 'snr', rellenar: true, rellenar_hasta: DESDE_1 });
    await waitFor(() => expect(document.querySelector('[data-sin-guardar] [data-aviso-accion]')).toBeNull());
  });
});
