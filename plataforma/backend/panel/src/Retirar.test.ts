// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanalFicha, CanalRetirado, DispositivoFicha } from './lib/modelo';
import type { Sesion } from './lib/sesion';
import { resumenSinGuardar } from './lib/ficha';
import { rotuloTipoActividad } from './lib/actividad';
import { textoEvento } from './lib/ficha';
import { textoRelleno } from './lib/relleno';
import { textoConserva, textoRetirada } from './lib/canales';
import Configurar from './Configurar.svelte';
import TramaSinGuardar from './TramaSinGuardar.svelte';

// Retirar, volver a ofrecer y borrar una magnitud (docs/19 §4 AB, puntos 1 a 6), por el DOM, contra un servidor de mentira con estado: retirar mueve
// el canal a `canales_retirados`, volver a ofrecer lo devuelve y borrar lo quita, como lo hace el servidor real.
const ID = '00000000-0000-4000-8000-000000000001';
const TEMP = '00000000-0000-4000-8000-0000000000c1';
const BAT = '00000000-0000-4000-8000-0000000000c2';
const MARCA = '2026-11-11T12:00:00.654321Z';
const MUCHAS = 12_345;
const cifra = (n: number): string => n.toLocaleString('es-CL');
const canal = (id: string, magnitud: string, nombre: string, unidad: string): CanalFicha => ({ id, magnitud, magnitud_nombre: nombre, unidad, etiqueta: null, actualizado_en: MARCA, reglas: [], ultima_medicion: null });
const retirado = (id: string, magnitud: string, nombre: string, lecturas: number): CanalRetirado => ({
  id, magnitud, nombre, unidad: '%', retirado_en: '2026-11-27T17:03:00.000Z', lecturas, primera_lectura: lecturas === 0 ? null : '2026-10-01T12:00:00.000Z',
  ultima_lectura: lecturas === 0 ? null : '2026-11-26T12:00:00.000Z', actualizado_en: MARCA,
});
const CATALOGO = [['temperatura', 'Temperatura', 'Cel'], ['bateria', 'Nivel de batería', '%'], ['humedad_relativa', 'Humedad relativa', '%']].map(([codigo, nombre, unidad]) => ({ codigo, nombre, unidad,
  rango_min: 0, rango_max: 100, umbral_alto_sugerido: null, umbral_bajo_sugerido: null, histeresis_sugerida: 0, alias: [], actualizado_en: MARCA }));
const sesion = (acciones = ['leer', 'escribir', 'configurar']): Sesion => ({
  sistema: false, usuario: { id: 'u1', nombre: 'Ana', email: 'ana@ejemplo.invalid' }, clave_temporal: false, expira_en: null, inactividad_vence_en: null,
  sitios: [{ sitio_id: 's1', codigo: 'uct', nombre: 'Campus', rol: 'administrador' }], permisos: { administrador: acciones },
});
const SITIOS = [{ id: 's1', codigo: 'uct', nombre: 'Campus', zona_horaria: 'America/Santiago', rol: 'administrador', zonas: [{ id: 'z-lab', nombre: 'Lab' }] }];

// El estado del servidor de mentira y lo que se le pidió.
let uso: CanalFicha[];
let fuera: CanalRetirado[];
let pedidos: { metodo: string; ruta: string; cuerpo: Record<string, unknown> | undefined }[];
let respuesta: ((metodo: string, ruta: string, cuerpo: Record<string, unknown> | undefined) => Response | Promise<Response> | null) | null;
let sinGuardar: object;
const json = (x: unknown, status = 200): Response => new Response(JSON.stringify(x), { status });
const de = (metodo: string): typeof pedidos => pedidos.filter((p) => p.metodo === metodo);
const ficha = (): DispositivoFicha => ({
  id: ID, id_fisico: 'dev-0001', nombre: 'Nodo 1', estado: 'activo', via: 'mqtt', formato: 'senml', intervalo_esperado_s: 60, visto_por_ultima_vez: null,
  en_linea: null, en_servicio_desde: '2026-01-01T00:00:00Z', espera_hasta: '2099-01-01T00:00:00Z', zona: 'Lab', sitio: 'Campus', zona_horaria: 'America/Santiago', sitio_codigo: 'uct', zona_id: 'z-lab', creado_en: 'x', intervalo_observado_s: null,
  actualizado_en: MARCA, canales: uso, canales_retirados: fuera,
});

beforeEach(() => {
  uso = [canal(TEMP, 'temperatura', 'Temperatura', 'Cel'), canal(BAT, 'bateria', 'Nivel de batería', '%')];
  fuera = [];
  pedidos = [];
  respuesta = null;
  sinGuardar = { revisadas: 40, claves: [], no_vienen: [] };
  vi.stubGlobal('fetch', vi.fn(async (ruta: string, init: RequestInit = {}) => {
    const metodo = init.method ?? 'GET';
    const cuerpo = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    pedidos.push({ metodo, ruta, cuerpo });
    const propia = respuesta?.(metodo, ruta, cuerpo);
    if (propia !== null && propia !== undefined) return propia;
    if (metodo === 'GET' && ruta === `/dispositivos/${ID}`) return json(ficha());
    if (ruta === '/magnitudes') return json(CATALOGO);
    if (metodo === 'GET' && ruta === `/dispositivos/${ID}/sin-guardar`) return json(sinGuardar);
    const m = /^\/canales\/([^/]+)$/.exec(ruta);
    if (metodo === 'PATCH' && m && cuerpo?.retirado === true) {
      const c = uso.find((x) => x.id === m[1])!;
      uso = uso.filter((x) => x !== c);
      fuera = [...fuera, retirado(c.id, c.magnitud, c.magnitud_nombre, c.magnitud === 'bateria' ? MUCHAS : 0)];
      return json({ id: c.id, magnitud: c.magnitud, retirado_en: '2026-11-27T17:03:00.000Z', actualizado_en: MARCA, cambio: true, lecturas: c.magnitud === 'bateria' ? MUCHAS : 0, condiciones_cerradas: 2 });
    }
    if (metodo === 'DELETE' && m) {
      fuera = fuera.filter((x) => x.id !== m[1]);
      return json({ id: m[1], dispositivo_id: ID, magnitud: 'x', borrado: true });
    }
    if (metodo === 'POST' && ruta === `/dispositivos/${ID}/canales`) {
      const r = fuera.find((x) => x.magnitud === cuerpo?.magnitud);
      if (r === undefined) return json({ agregada: false, reofrecida: false, relleno: null });
      fuera = fuera.filter((x) => x !== r);
      uso = [...uso, canal(r.id, r.magnitud, r.nombre, r.unidad)];
      return json({ agregada: true, reofrecida: true, relleno: cuerpo?.rellenar === true ? { revisadas: 40, rellenadas: 37, omitidas: 3, desde: '2026-11-21T17:03:00.000Z', hasta: '2026-11-27T10:00:00.000Z', completo: true } : null });
    }
    return json({ message: 'no' }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const q = <T extends Element>(sel: string): T => document.querySelector(sel) as T;
const texto = (sel: string): string => (q(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const hay = (sel: string): boolean => document.querySelector(sel) !== null;
async function listo(acciones?: string[]): Promise<void> {
  render(Configurar, { id: ID, sesion: sesion(acciones), sitios: SITIOS });
  await waitFor(() => expect(hay('[data-magnitudes-equipo]')).toBe(true));
}
const abrirRetiro = async (m = 'bateria'): Promise<void> => { await fireEvent.click(q(`[data-retirar="${m}"]`)); await waitFor(() => expect(hay('[data-confirmar-retiro-aviso]')).toBe(true)); };
const retirar = async (m = 'bateria'): Promise<void> => {
  await abrirRetiro(m);
  await fireEvent.click(q('[data-confirmar-retiro]'));
  await waitFor(() => expect(hay('[data-retirada-de]')).toBe(true));
};

describe('Configurar: retirar una magnitud (docs/19 §4 AB, punto 1)', () => {
  it('no envía nada al primer clic: abre la confirmación en el mismo lugar con las consecuencias escritas, y el foco va a ella', async () => {
    await listo();
    await abrirRetiro();
    expect(de('PATCH')).toEqual([]);
    expect(texto('[data-confirmar-retiro-aviso]')).toContain('Vas a retirar «Nivel de batería» de «Nodo 1». Deja de guardarse y de mostrarse; lo ya guardado se conserva y puedes volver a ofrecerla. Se cierran sus alertas abiertas y sus reglas quedan guardadas, sin efecto.');
    expect(document.activeElement).toBe(q('[data-confirmar-retiro-aviso]'));
    expect(q('[data-confirmar-retiro-aviso]').closest('[data-rellenar-de="bateria"]')).not.toBeNull(); // en la fila de la magnitud, no en una ventana aparte
    expect(q('[data-confirmar-retiro]').classList.contains('peligro')).toBe(true);
  });

  it('«Cancelar» (y Escape) no envía nada y devuelve el foco al botón «Retirar»', async () => {
    await listo();
    await abrirRetiro();
    await fireEvent.click(q('[data-cancelar-retiro]'));
    await waitFor(() => expect(document.activeElement).toBe(q('[data-retirar="bateria"]')));
    expect(hay('[data-confirmar-retiro-aviso]')).toBe(false);
    await abrirRetiro();
    await fireEvent.keyDown(q('[data-confirmar-retiro-aviso]'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(q('[data-retirar="bateria"]')));
    expect(de('PATCH')).toEqual([]);
  });

  it('confirmar envía `PATCH /canales/{id}` con `{retirado: true, actualizado_en}`; tras la respuesta la magnitud pasa a «Retiradas» con sus cifras y pierde su editor de reglas', async () => {
    await listo();
    expect(hay(`[data-config-canal="${BAT}"]`)).toBe(true);
    await retirar();
    expect(de('PATCH')).toEqual([{ metodo: 'PATCH', ruta: `/canales/${BAT}`, cuerpo: { retirado: true, actualizado_en: MARCA } }]);
    expect(texto('[data-magnitudes-equipo] [data-aviso="exito"] .aviso-texto')).toContain(`Nivel de batería: retirada. Conserva ${cifra(MUCHAS)} lecturas; se cerraron 2 alertas.`);
    expect(hay(`[data-config-canal="${BAT}"]`)).toBe(false);
    expect(hay('[data-rellenar-de="bateria"]')).toBe(false); // ya no está en uso
    const fila = `[data-retirada-de="${BAT}"]`;
    expect(texto(fila)).toContain('Nivel de batería');
    expect(texto(`${fila} [data-retirada-cuando]`)).toBe('retirada el 27 de noviembre de 2026, 14:03'); // en la zona del sitio (UTC−3)
    // las fechas de lo que conserva llegan con la relectura de la ficha, un instante después de la respuesta
    await waitFor(() => expect(texto(`${fila} [data-retirada-conserva]`)).toBe(`conserva ${cifra(MUCHAS)} lecturas (del 1 de octubre de 2026 al 26 de noviembre de 2026)`));
    expect(hay(`${fila} [data-borrar]`)).toBe(false); // con lecturas no se borra
    expect(hay(`${fila} [data-reofrecer="bateria"]`)).toBe(true);
    expect(hay(`[data-config-canal="${TEMP}"]`)).toBe(true); // las demás siguen como estaban
    // El botón pulsado ya no existe: el foco queda en el título de la sección, no en el cuerpo de la página.
    await waitFor(() => expect(document.activeElement?.hasAttribute("data-titulo-magnitudes")).toBe(true));
  });

  it('la pantalla no cambia hasta que el servidor responde (nunca optimista) y un doble clic en confirmar envía una sola vez', async () => {
    let soltar = (): void => undefined;
    const espera = new Promise<void>((ok) => (soltar = ok));
    respuesta = (metodo) => (metodo === 'PATCH' ? espera.then(() => json({ id: BAT, magnitud: 'bateria', retirado_en: '2026-11-27T17:03:00.000Z', actualizado_en: MARCA, cambio: true, lecturas: 3, condiciones_cerradas: 0 })) : null);
    await listo();
    await abrirRetiro();
    const boton = q<HTMLButtonElement>('[data-confirmar-retiro]');
    await fireEvent.click(boton);
    await fireEvent.click(boton);
    await fireEvent.submit(q('[data-confirmar-retiro-aviso]'));
    expect(de('PATCH')).toHaveLength(1);
    expect(boton.disabled).toBe(true);
    expect(hay(`[data-config-canal="${BAT}"]`)).toBe(true); // sigue en uso mientras el servidor no responde
    expect(hay('[data-retiradas]')).toBe(false);
    soltar();
    await waitFor(() => expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true));
    expect(de('PATCH')).toHaveLength(1);
  });

  it('sin lecturas: el aviso lo dice y ofrece «Borrarla» (que abre la confirmación del borrado)', async () => {
    await listo();
    await retirar('temperatura');
    expect(texto('[data-magnitudes-equipo] [data-aviso="exito"] .aviso-texto')).toContain('Temperatura: retirada. No tiene lecturas guardadas; se cerraron 2 alertas. Puedes borrarla.');
    expect(texto(`[data-retirada-de="${TEMP}"] [data-retirada-conserva]`)).toBe('sin lecturas');
    await fireEvent.click(q('[data-aviso-accion]'));
    await waitFor(() => expect(hay('[data-confirmar-borrado-aviso]')).toBe(true));
    expect(de('DELETE')).toEqual([]);
  });

  it('quien no tiene `escribir` no ve «Retirar» ni «Volver a ofrecer», pero sí lo retirado', async () => {
    fuera = [retirado(BAT, 'bateria', 'Nivel de batería', 5)];
    uso = [uso[0]!];
    await listo(['leer', 'configurar']);
    expect(hay('[data-retirar]')).toBe(false);
    expect(hay('[data-reofrecer]')).toBe(false);
    expect(texto(`[data-retirada-de="${BAT}"]`)).toContain('Nivel de batería');
  });

  it('un 409 por el bloqueo optimista dice que otra persona cambió el canal, y relee la ficha', async () => {
    respuesta = (metodo) => (metodo === 'PATCH' ? json({ statusCode: 409, message: 'alguien lo cambió a las 12:00 UTC (2026-11-27T12:00:00.000000Z); recarga', actualizado_en: '2026-11-27T12:00:00.000000Z' }, 409) : null);
    await listo();
    const antes = pedidos.filter((p) => p.metodo === 'GET' && p.ruta === `/dispositivos/${ID}`).length;
    await abrirRetiro();
    await fireEvent.click(q('[data-confirmar-retiro]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toBe('Otra persona cambió este canal: se recargó. Vuelve a intentarlo.'));
    expect(hay('[data-confirmar-retiro-aviso]')).toBe(false);
    await waitFor(() => expect(pedidos.filter((p) => p.metodo === 'GET' && p.ruta === `/dispositivos/${ID}`).length).toBeGreaterThan(antes));
  });

  it('guardar reglas de un canal que otra persona retiró entretanto (409 `canal_retirado`): avisa, relee y el editor desaparece', async () => {
    await listo();
    // otra persona lo retira: el servidor ya lo tiene fuera, la pantalla aún no
    fuera = [retirado(BAT, 'bateria', 'Nivel de batería', 5)];
    uso = [uso[0]!];
    respuesta = (metodo, ruta) => (metodo === 'PUT' && ruta === `/canales/${BAT}/reglas` ? json({ statusCode: 409, codigo: 'canal_retirado', message: 'el canal está retirado' }, 409) : null);
    await fireEvent.input(q(`[data-config-canal="${BAT}"] [data-campo="etiqueta"]`), { target: { value: 'Pila' } });
    await fireEvent.submit(q(`[data-config-canal="${BAT}"] form`));
    await waitFor(() => expect(hay(`[data-config-canal="${BAT}"]`)).toBe(false));
    expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true);
    expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toBe('Otra persona retiró esta magnitud entretanto: se recargó. Vuelve a ofrecerla para editar sus reglas.');
  });
});

describe('Configurar: «Retiradas», volver a ofrecer y borrar (docs/19 §4 AB, puntos 2 y 3)', () => {
  beforeEach(() => {
    uso = [uso[0]!]; // la batería y la humedad están retiradas, no en uso
    fuera = [retirado(BAT, 'bateria', 'Nivel de batería', 5), retirado('00000000-0000-4000-8000-0000000000c3', 'humedad_relativa', 'Humedad relativa', 0)];
  });

  it('el selector «Agregar una magnitud» no ofrece una retirada como nueva y la ayuda manda a «Retiradas»', async () => {
    await listo();
    await waitFor(() => expect(hay('[data-sin-disponibles]')).toBe(true)); // el catálogo ya llegó
    const opciones = [...document.querySelectorAll('[data-campo="nueva-magnitud"] option')].map((o) => (o as HTMLOptionElement).value);
    expect(opciones).toEqual([]); // temperatura está en uso; batería y humedad, retiradas: no queda nada nuevo, y el formulario ni se dibuja
    expect(hay('[data-form-magnitud]')).toBe(false);
    expect(texto('[data-sin-disponibles]')).toContain('las retiradas se vuelven a ofrecer más abajo');
    cleanup();
    fuera = [retirado(BAT, 'bateria', 'Nivel de batería', 5)];
    await listo();
    await waitFor(() => expect(hay('[data-campo="nueva-magnitud"] option[value="humedad_relativa"]')).toBe(true));
    expect(hay('[data-campo="nueva-magnitud"] option[value="bateria"]')).toBe(false);
    expect(texto('#' + q('[data-campo="nueva-magnitud"]').getAttribute('aria-describedby'))).toContain('Las retiradas se vuelven a ofrecer más abajo.');
  });

  it('«Volver a ofrecer» sin la casilla: `POST …/canales` con solo `{magnitud}`; la magnitud vuelve a la lista en uso con su editor de reglas', async () => {
    await listo();
    expect((q('[data-rellenar-al-reofrecer]') as HTMLInputElement).checked).toBe(false);
    await fireEvent.click(q('[data-reofrecer="bateria"]'));
    await waitFor(() => expect(hay('[data-rellenar-de="bateria"]')).toBe(true));
    expect(de('POST')).toEqual([{ metodo: 'POST', ruta: `/dispositivos/${ID}/canales`, cuerpo: { magnitud: 'bateria' } }]);
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso] .aviso-texto')).toContain('Nivel de batería: vuelta a ofrecer.'));
    expect(hay(`[data-config-canal="${BAT}"]`)).toBe(true);
    expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(false);
  });

  it('«Volver a ofrecer» con la casilla de rellenar marcada: `rellenar: true` y el aviso trae las cifras del servidor', async () => {
    await listo();
    await fireEvent.click(q('[data-rellenar-al-reofrecer]'));
    await fireEvent.click(q('[data-reofrecer="bateria"]'));
    await waitFor(() => expect(hay('[data-rellenar-de="bateria"]')).toBe(true));
    expect(de('POST')[0]!.cuerpo).toEqual({ magnitud: 'bateria', rellenar: true });
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso] .aviso-texto')).toContain('Nivel de batería: vuelta a ofrecer y rellenada con 37 lecturas de 40 tramas revisadas'));
  });

  it('si el equipo ya tiene el máximo de canales, el aviso es el mensaje del servidor', async () => {
    respuesta = (metodo, ruta) => (metodo === 'POST' && ruta === `/dispositivos/${ID}/canales` ? json({ statusCode: 409, message: 'ya tiene 20 canales, el máximo por dispositivo' }, 409) : null);
    await listo();
    await fireEvent.click(q('[data-reofrecer="bateria"]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toBe('Ya tiene 20 canales, el máximo por dispositivo.'));
    expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true); // sigue retirada
  });

  it('«Borrar» solo aparece con 0 lecturas; pide su confirmación, envía `DELETE` y la quita', async () => {
    await listo();
    const HUM = '00000000-0000-4000-8000-0000000000c3';
    expect(hay(`[data-retirada-de="${BAT}"] [data-borrar]`)).toBe(false);
    await fireEvent.click(q(`[data-retirada-de="${HUM}"] [data-borrar]`));
    await waitFor(() => expect(hay('[data-confirmar-borrado-aviso]')).toBe(true));
    expect(de('DELETE')).toEqual([]);
    expect(texto('[data-confirmar-borrado-aviso]')).toContain('Vas a borrar «Humedad relativa» de «Nodo 1». No tiene lecturas; se quita del todo y no se puede deshacer.');
    expect(document.activeElement).toBe(q('[data-confirmar-borrado-aviso]'));
    await fireEvent.click(q('[data-cancelar-borrado]'));
    await waitFor(() => expect(document.activeElement).toBe(q(`[data-retirada-de="${HUM}"] [data-borrar]`)));
    expect(de('DELETE')).toEqual([]);
    await fireEvent.click(q(`[data-retirada-de="${HUM}"] [data-borrar]`));
    await waitFor(() => expect(hay('[data-confirmar-borrado]')).toBe(true));
    await fireEvent.click(q('[data-confirmar-borrado]'));
    await waitFor(() => expect(hay(`[data-retirada-de="${HUM}"]`)).toBe(false));
    expect(de('DELETE')).toEqual([{ metodo: 'DELETE', ruta: `/canales/${HUM}`, cuerpo: undefined }]);
    expect(texto('[data-magnitudes-equipo] [data-aviso="exito"] .aviso-texto')).toBe('Humedad relativa: borrada.');
    expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true);
  });

  it('409 `canal_con_lecturas` al borrar: «Tiene lecturas guardadas: no se borra. Puedes retirarla.»; sigue en «Retiradas» y se relee', async () => {
    respuesta = (metodo) => (metodo === 'DELETE' ? json({ statusCode: 409, codigo: 'canal_con_lecturas', message: 'el canal tiene lecturas guardadas y no se borra: retíralo' }, 409) : null);
    await listo();
    const HUM = '00000000-0000-4000-8000-0000000000c3';
    await fireEvent.click(q(`[data-retirada-de="${HUM}"] [data-borrar]`));
    await waitFor(() => expect(hay('[data-confirmar-borrado]')).toBe(true));
    await fireEvent.click(q('[data-confirmar-borrado]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toBe('Tiene lecturas guardadas: no se borra. Puedes retirarla.'));
    expect(hay(`[data-retirada-de="${HUM}"]`)).toBe(true);
    expect(hay('[data-confirmar-borrado-aviso]')).toBe(false);
  });
});

describe('«Lo que la trama trae y no se guarda»: retiradas y lo que no viene (docs/19 §4 AB, puntos 5c y 5d)', () => {
  const montar = (extra: Record<string, unknown> = {}) => render(TramaSinGuardar, { dispositivoId: ID, sitioCodigo: 'uct', sesion: sesion(), bajoDemanda: false, ...extra });

  it('una clave de una magnitud retirada pide «Volver a ofrecer» (no «Agregar») y dice que el equipo la sigue enviando; con la casilla envía `rellenar: true`', async () => {
    fuera = [retirado(BAT, 'bateria', 'Nivel de batería', 5)];
    sinGuardar = { revisadas: 40, no_vienen: [], claves: [
      { clave: 'bat', magnitud: 'bateria', valor: 87, unidad: '%', visto: '2026-11-27T15:00:00Z', origen: 'carga', retirada: true, canal_id: BAT },
      { clave: 'co2', magnitud: 'humedad_relativa', valor: 40, unidad: '%', visto: '2026-11-27T15:00:00Z', origen: 'carga' },
    ] };
    const agregadas = vi.fn();
    montar({ alAgregar: agregadas });
    await waitFor(() => expect(hay('[data-sin-guardar-clave="bat"]')).toBe(true));
    expect(texto('[data-sin-guardar-clave="bat"] [data-clave-retirada]')).toBe('retirada; el equipo la sigue enviando');
    expect(hay('[data-agregar-clave="bateria"]')).toBe(false);
    expect(q('[data-reofrecer-clave="bateria"]').textContent).toContain('Volver a ofrecer bateria');
    expect(q('[data-agregar-clave="humedad_relativa"]').textContent).toContain('Agregar humedad_relativa'); // lo que no estaba retirado sigue igual
    await fireEvent.click(q('[data-rellenar-tambien]'));
    await fireEvent.click(q('[data-reofrecer-clave="bateria"]'));
    await waitFor(() => expect(agregadas).toHaveBeenCalledWith('bateria'));
    expect(de('POST')[0]!.cuerpo).toEqual({ magnitud: 'bateria', rellenar: true });
    expect(texto('[data-sin-guardar] [data-aviso] .aviso-texto')).toContain('«bateria»: vuelta a ofrecer y rellenada con 37 lecturas');
    expect(hay('[data-sin-guardar-clave="bat"]')).toBe(false);
  });

  it('`no_vienen`: «Ninguna de las N tramas revisadas trae «X»: puedes retirarla» con un botón que llama a `alRetirar` con el canal', async () => {
    sinGuardar = { revisadas: 40, claves: [], no_vienen: [{ canal_id: BAT, magnitud: 'bateria', nombre: 'Nivel de batería' }] };
    const alRetirar = vi.fn();
    montar({ alRetirar });
    await waitFor(() => expect(hay('[data-no-viene="bateria"]')).toBe(true));
    expect(texto('[data-no-viene="bateria"]')).toContain('Ninguna de las 40 tramas revisadas trae «Nivel de batería»: puedes retirarla.');
    expect(texto('[data-sin-guardar-vacio]')).toContain('Nada que agregar'); // lo de agregar y lo de retirar son listas distintas
    await fireEvent.click(q('[data-retirar-no-viene="bateria"]'));
    expect(alRetirar).toHaveBeenCalledWith(BAT);
    expect(de('PATCH')).toEqual([]); // el botón abre la confirmación; no retira
  });

  it('sin `alRetirar` (la ficha), la acción es un enlace a Configurar', async () => {
    sinGuardar = { revisadas: 1, claves: [], no_vienen: [{ canal_id: BAT, magnitud: 'bateria', nombre: 'Nivel de batería' }] };
    montar();
    await waitFor(() => expect(hay('[data-no-viene="bateria"]')).toBe(true));
    expect(texto('[data-no-viene="bateria"]')).toContain('Ninguna de la única trama revisada trae «Nivel de batería»');
    expect(q<HTMLAnchorElement>('[data-ir-retirar="bateria"]').getAttribute('href')).toBe(`#/dispositivos/${ID}/configurar`);
  });

  it('un servidor anterior (sin `no_vienen`) sigue funcionando', async () => {
    sinGuardar = { revisadas: 3, claves: [] };
    montar();
    await waitFor(() => expect(hay('[data-sin-guardar-vacio]')).toBe(true));
    expect(hay('[data-no-viene-lista]')).toBe(false);
  });

  it('en Configurar, el botón de lo que no viene abre la confirmación de retirar esa magnitud', async () => {
    sinGuardar = { revisadas: 40, claves: [], no_vienen: [{ canal_id: BAT, magnitud: 'bateria', nombre: 'Nivel de batería' }] };
    await listo();
    await fireEvent.click(q('[data-revisar-tramas]'));
    await waitFor(() => expect(hay('[data-retirar-no-viene="bateria"]')).toBe(true));
    await fireEvent.click(q('[data-retirar-no-viene="bateria"]'));
    await waitFor(() => expect(hay('[data-confirmar-retiro-aviso]')).toBe(true));
    expect(texto('[data-confirmar-retiro-aviso]')).toContain('Vas a retirar «Nivel de batería»');
    expect(de('PATCH')).toEqual([]);
  });
  it('tras retirarla, la magnitud sale de «lo que no viene»: no queda una fila con un «Retirar» que ya no hace nada', async () => {
    sinGuardar = { revisadas: 40, claves: [], no_vienen: [{ canal_id: BAT, magnitud: 'bateria', nombre: 'Nivel de batería' }, { canal_id: TEMP, magnitud: 'temperatura', nombre: 'Temperatura' }] };
    await listo();
    await fireEvent.click(q('[data-revisar-tramas]'));
    await waitFor(() => expect(hay('[data-retirar-no-viene="bateria"]')).toBe(true));
    await fireEvent.click(q('[data-retirar-no-viene="bateria"]'));
    await waitFor(() => expect(hay('[data-confirmar-retiro]')).toBe(true));
    await fireEvent.click(q('[data-confirmar-retiro]'));
    await waitFor(() => expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true));
    await waitFor(() => expect(hay('[data-no-viene="bateria"]')).toBe(false));
    expect(hay('[data-no-viene="temperatura"]')).toBe(true); // la que sigue en uso, sigue en la lista
  });
  it('agregar con 409 (máximo de magnitudes) dice el motivo del servidor, no «alguien lo cambió entretanto»', async () => {
    respuesta = (metodo, ruta) => (metodo === 'POST' && ruta === `/dispositivos/${ID}/canales` ? json({ statusCode: 409, message: 'ya tiene 20 canales, el máximo por dispositivo' }, 409) : null);
    await listo();
    await fireEvent.change(q('[data-campo="nueva-magnitud"]'), { target: { value: 'humedad_relativa' } });
    await fireEvent.click(q('[data-agregar-magnitud]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toBe('Ya tiene 20 canales, el máximo por dispositivo.'));
  });
  it('rellenar una magnitud que otra persona retiró entretanto (409 `canal_retirado`): lo dice y relee, de modo que pasa a «Retiradas»', async () => {
    await listo();
    respuesta = (metodo, ruta) => {
      if (metodo !== 'POST' || ruta !== `/dispositivos/${ID}/canales`) return null;
      const c = uso.find((x) => x.id === BAT)!;
      uso = uso.filter((x) => x !== c);
      fuera = [retirado(BAT, 'bateria', 'Nivel de batería', MUCHAS)];
      return json({ statusCode: 409, codigo: 'canal_retirado', message: 'el canal de «bateria» está retirado: vuelve a ofrecerlo primero' }, 409);
    };
    await fireEvent.click(q('[data-rellenar="bateria"]'));
    await waitFor(() => expect(texto('[data-magnitudes-equipo] [data-aviso="conflicto"] .aviso-texto')).toContain('Otra persona retiró esta magnitud entretanto'));
    await waitFor(() => expect(hay(`[data-retirada-de="${BAT}"]`)).toBe(true));
  });
});

describe('resumen del bloque y etiquetas de los eventos (docs/19 §4 AB, puntos 5 y 6)', () => {
  it('el resumen del bloque plegado cuenta también lo que no viene', () => {
    expect(resumenSinGuardar({ revisando: false, error: false, claves: 2, noVienen: 1 })).toBe('trae 2 datos que no guardas · 1 magnitud que no viene');
    expect(resumenSinGuardar({ revisando: false, error: false, claves: 0, noVienen: 2 })).toBe('2 magnitudes que no vienen');
    expect(resumenSinGuardar({ revisando: false, error: false, claves: 0, noVienen: 0 })).toBe('nada que agregar');
    expect(resumenSinGuardar({ revisando: false, error: false, claves: 1 })).toBe('trae 1 dato que no guardas');
  });
  it('los eventos canal_retirado, canal_reofrecido, canal_borrado y canal_rellenado tienen rótulo legible, en el filtro de Actividad y en la ficha', () => {
    expect(['canal_retirado', 'canal_reofrecido', 'canal_borrado', 'canal_rellenado'].map(rotuloTipoActividad)).toEqual([
      'Magnitudes retiradas', 'Magnitudes vueltas a ofrecer', 'Magnitudes borradas', 'Magnitudes rellenadas con lecturas de las tramas']);
    const e = (tipo: string) => ({ id: '1', tipo, detalle: null, ocurrido_en: 'x', usuario: null });
    expect(['canal_retirado', 'canal_reofrecido', 'canal_borrado', 'canal_rellenado'].map((t) => textoEvento(e(t)))).toEqual([
      'Magnitud retirada', 'Magnitud vuelta a ofrecer', 'Magnitud borrada', 'Magnitud rellenada']);
  });
  it('textoRelleno dice «vuelta a ofrecer» donde diría «agregada»', () => {
    expect(textoRelleno('X', true, null, 'UTC', true)).toBe('X: vuelta a ofrecer.');
    expect(textoRelleno('X', true, null, 'UTC')).toBe('X: agregada.');
  });
  it('lo que conserva una retirada: el servidor cuenta hasta 100.000; con más (responde 100.001) se dice «más de», nunca la cifra tope como exacta', () => {
    expect(textoConserva(retirado(BAT, 'bateria', 'Nivel de batería', 100_000), 'UTC')).toContain(`conserva ${cifra(100_000)} lecturas (`);
    expect(textoConserva(retirado(BAT, 'bateria', 'Nivel de batería', 100_001), 'UTC')).toContain(`conserva más de ${cifra(100_000)} lecturas (`);
    expect(textoRetirada('X', { cambio: true, lecturas: 100_001, condiciones_cerradas: 0 } as Parameters<typeof textoRetirada>[1])).toBe(`X: retirada. Conserva más de ${cifra(100_000)} lecturas; no había alertas abiertas.`);
  });
});
