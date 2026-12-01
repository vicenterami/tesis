// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DispositivoFicha } from './lib/modelo';
import type { Sesion } from './lib/sesion';
import Configurar from './Configurar.svelte';

// «Credencial y baja» en P6 (docs/19 §4 AB, punto 7), por el DOM y contra un servidor de mentira.
const ID = '00000000-0000-4000-8000-000000000001';
const MARCA = '2026-11-11T12:00:00.654321Z';
const CLAVE = 'Clave-nueva-xyz-789';
const sesion = (acciones = ['leer', 'escribir', 'configurar', 'baja'], rol = 'administrador'): Sesion => ({
  sistema: false, usuario: { id: 'u1', nombre: 'Ana', email: 'ana@ejemplo.invalid' }, clave_temporal: false, expira_en: null, inactividad_vence_en: null,
  sitios: [{ sitio_id: 's1', codigo: 'uct', nombre: 'Campus', rol: rol as 'administrador' }], permisos: { [rol]: acciones },
});
const SITIOS = [{ id: 's1', codigo: 'uct', nombre: 'Campus', zona_horaria: 'America/Santiago', rol: 'administrador', zonas: [{ id: 'z-lab', nombre: 'Lab' }] }];

let estado: 'activo' | 'baja';
let via: string;
let pedidos: { metodo: string; ruta: string }[];
let respuesta: ((metodo: string, ruta: string) => Response | Promise<Response> | null) | null;
const json = (x: unknown, status = 200): Response => new Response(JSON.stringify(x), { status });
const de = (metodo: string): typeof pedidos => pedidos.filter((p) => p.metodo === metodo);
const ficha = (): DispositivoFicha => ({
  id: ID, id_fisico: 'dev-0001', nombre: 'Nodo 1', estado, via, formato: 'senml', intervalo_esperado_s: 60, visto_por_ultima_vez: null,
  en_linea: null, en_servicio_desde: '2026-01-01T00:00:00Z', espera_hasta: '2099-01-01T00:00:00Z', zona: 'Lab', sitio: 'Campus', zona_horaria: 'America/Santiago', sitio_codigo: 'uct', zona_id: 'z-lab', creado_en: 'x', intervalo_observado_s: null,
  actualizado_en: MARCA, canales: [], canales_retirados: [],
});
const ROTADA = { id: ID, id_fisico: 'dev-0001', via: 'mqtt', sitio_codigo: 'uct', rotada_en: '2026-11-30T12:00:00.000Z',
  conexion: { via: 'mqtt', usuario: 'dev-0001', credencial: CLAVE, topico: 'uct/dev-0001/senml', ejemplo: { topico: 'x', carga: 'y' } } };
const BAJA = { id: ID, id_fisico: 'dev-0001', estado: 'baja', estado_anterior: 'activo', via: 'mqtt', credenciales_revocadas: 1, condiciones_cerradas: 2, dado_de_baja_en: '2026-11-30T12:00:00.000Z' };

beforeEach(() => {
  estado = 'activo';
  via = 'mqtt';
  pedidos = [];
  respuesta = null;
  vi.stubGlobal('navigator', { clipboard: { writeText: async () => undefined } });
  vi.stubGlobal('fetch', vi.fn(async (ruta: string, init: RequestInit = {}) => {
    const metodo = init.method ?? 'GET';
    pedidos.push({ metodo, ruta });
    const propia = respuesta?.(metodo, ruta);
    if (propia !== null && propia !== undefined) return propia;
    if (metodo === 'GET' && ruta === `/dispositivos/${ID}`) return json(ficha());
    if (ruta === '/magnitudes') return json([]);
    if (metodo === 'POST' && ruta === `/dispositivos/${ID}/credencial`) return json(ROTADA, 201);
    if (metodo === 'DELETE' && ruta === `/dispositivos/${ID}`) { estado = 'baja'; return json(BAJA); }
    return json({ message: 'no' }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const q = <T extends Element>(sel: string): T => document.querySelector(sel) as T;
const texto = (sel: string): string => (q(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const hay = (sel: string): boolean => document.querySelector(sel) !== null;
async function listo(s: Sesion = sesion()): Promise<void> {
  render(Configurar, { id: ID, sesion: s, sitios: SITIOS });
  await waitFor(() => expect(hay('[data-credencial-baja]')).toBe(true));
}
const abrirRotar = async (): Promise<void> => { await fireEvent.click(q('[data-rotar]')); await waitFor(() => expect(hay('[data-confirmar-rotar-aviso]')).toBe(true)); };
const abrirBaja = async (): Promise<void> => { await fireEvent.click(q('[data-dar-de-baja]')); await waitFor(() => expect(hay('[data-confirmar-baja-aviso]')).toBe(true)); };
const rotar = async (): Promise<void> => { await abrirRotar(); await fireEvent.click(q('[data-confirmar-rotar]')); await waitFor(() => expect(hay('[data-credencial-nueva]')).toBe(true)); };
const deshabilitado = (sel: string): boolean => q<HTMLButtonElement>(sel).disabled;

describe('Configurar: rotar la credencial', () => {
  it('no envía al primer clic: abre la confirmación con las consecuencias y el foco va a ella', async () => {
    await listo();
    await abrirRotar();
    expect(de('POST')).toEqual([]);
    const t = texto('[data-confirmar-rotar-aviso]');
    expect(t).toContain('«Nodo 1»');
    expect(t).toContain('deja de valer al confirmar');
    expect(t).toContain('no podrá enviar hasta que le cargues la nueva');
    expect(t).toContain('se muestra una sola vez');
    expect(t).toContain('no se deshace');
    expect(document.activeElement).toBe(q('[data-confirmar-rotar-aviso]'));
  });

  it('«Cancelar» y Escape cierran sin enviar y devuelven el foco al botón que la abrió', async () => {
    await listo();
    await abrirRotar();
    await fireEvent.click(q('[data-cancelar-rotar]'));
    await waitFor(() => expect(document.activeElement).toBe(q('[data-rotar]')));
    expect(hay('[data-confirmar-rotar-aviso]')).toBe(false);
    await abrirRotar();
    await fireEvent.keyDown(q('[data-confirmar-rotar-aviso]'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(q('[data-rotar]')));
    expect(hay('[data-confirmar-rotar-aviso]')).toBe(false);
    expect(de('POST')).toEqual([]);
  });

  it('al confirmar envía `POST /dispositivos/{id}/credencial` y muestra la credencial una vez, oculta por omisión; «Ya la cargué» la quita de la página', async () => {
    await listo();
    await rotar();
    expect(de('POST')).toEqual([{ metodo: 'POST', ruta: `/dispositivos/${ID}/credencial` }]);
    expect(hay('[data-confirmar-rotar-aviso]')).toBe(false);
    expect(document.body.textContent).not.toContain(CLAVE); // oculta hasta pedirla
    await fireEvent.click(q('[data-ver-credencial]'));
    expect(texto('[data-credencial]')).toBe(CLAVE);
    expect(texto('[data-credencial-nueva]')).toContain('No se vuelve a mostrar');
    expect(hay('[data-descargar-ficha]')).toBe(true);
    await fireEvent.click(q('[data-ya-la-cargue]'));
    expect(hay('[data-credencial-nueva]')).toBe(false);
    expect(document.body.textContent).not.toContain(CLAVE);
    await waitFor(() => expect(document.activeElement).toBe(q('[data-rotar]')));
  });

  it('para HTTP muestra el token con su botón de copiar', async () => {
    via = 'http';
    respuesta = (m, r) => (m === 'POST' && r.endsWith('/credencial') ? json({ ...ROTADA, via: 'http', conexion: { via: 'http', token: 'tok-http-123', nota: 'Va en la cabecera.' } }, 201) : null);
    await listo();
    await rotar();
    expect(texto('[data-credencial]')).toBe('tok-http-123');
    expect(hay('[data-ficha-conexion]')).toBe(false);
  });

  it('un nodo LoRaWAN, un equipo dado de baja y una sesión sin permiso: botón desactivado con su motivo, y no abre nada', async () => {
    via = 'lorawan';
    await listo();
    expect(deshabilitado('[data-rotar]')).toBe(true);
    expect(texto('[data-credencial-baja]')).toContain('un nodo LoRaWAN no tiene credencial propia: lo autentica su pasarela');
    cleanup();
    via = 'mqtt';
    estado = 'baja';
    await listo();
    expect(deshabilitado('[data-rotar]')).toBe(true);
    expect(texto('[data-credencial-baja]')).toContain('está dado de baja');
    cleanup();
    estado = 'activo';
    await listo(sesion(['leer'], 'consulta'));
    expect(deshabilitado('[data-rotar]')).toBe(true);
    expect(texto('[data-credencial-baja]')).toContain('rotar la credencial exige el perfil');
    expect(de('POST')).toEqual([]);
  });

  it('un 502 dice que nada cambió y se puede reintentar; no muestra credencial', async () => {
    respuesta = (m, r) => (m === 'POST' && r.endsWith('/credencial') ? json({ message: 'broker' }, 502) : null);
    await listo();
    await abrirRotar();
    await fireEvent.click(q('[data-confirmar-rotar]'));
    await waitFor(() => expect(hay('[data-aviso-credencial]')).toBe(true));
    expect(texto('[data-aviso-credencial]')).toContain('nada cambió');
    expect(texto('[data-aviso-credencial]')).toContain('Reintentar');
    expect(hay('[data-credencial-nueva]')).toBe(false);
    // Reintentar con el servidor ya sano: ahora sí llega la credencial.
    respuesta = null;
    await fireEvent.click(q('[data-aviso-credencial] [data-aviso-accion]'));
    await waitFor(() => expect(hay('[data-credencial-nueva]')).toBe(true));
    expect(de('POST').length).toBe(2);
  });

  it('si la respuesta no llega (sin red), dice que la anterior puede haber dejado de valer y que se repita la rotación', async () => {
    respuesta = (m, r) => { if (m === 'POST' && r.endsWith('/credencial')) throw new TypeError('Failed to fetch'); return null; };
    await listo();
    await abrirRotar();
    await fireEvent.click(q('[data-confirmar-rotar]'));
    await waitFor(() => expect(hay('[data-aviso-credencial]')).toBe(true));
    expect(texto('[data-aviso-credencial]')).toContain('la credencial anterior puede haber dejado de valer');
    expect(texto('[data-aviso-credencial]')).toContain('Repite la rotación');
    expect(hay('[data-credencial-nueva]')).toBe(false);
  });

  it('al salir de la pantalla la credencial se olvida de la página', async () => {
    await listo();
    await rotar();
    await fireEvent.click(q('[data-ver-credencial]')); // visible antes de salir: si no, la comprobación pasaría sola (va oculta por omisión)
    expect(document.body.textContent).toContain(CLAVE);
    cleanup();
    expect(document.body.textContent).not.toContain(CLAVE);
  });
});

describe('Configurar: dar de baja', () => {
  it('no envía al primer clic; la confirmación nombra el equipo y dice que no se deshace; el foco va a ella', async () => {
    await listo();
    await abrirBaja();
    expect(de('DELETE')).toEqual([]);
    const t = texto('[data-confirmar-baja-aviso]');
    expect(t).toContain('«Nodo 1»');
    expect(t).toContain('credencial se revoca');
    expect(t).toContain('condiciones abiertas');
    expect(t).toContain('«dado de baja»');
    expect(t).toContain('historial de mediciones se conserva');
    expect(t).toContain('No se puede deshacer desde el panel');
    expect(q('[data-dar-de-baja]').classList.contains('peligro')).toBe(true);
    expect(document.activeElement).toBe(q('[data-confirmar-baja-aviso]'));
    await fireEvent.keyDown(q('[data-confirmar-baja-aviso]'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(q('[data-dar-de-baja]')));
    expect(de('DELETE')).toEqual([]);
  });

  it('al confirmar envía `DELETE /dispositivos/{id}`, relee la ficha y dice cuántas credenciales se revocaron', async () => {
    await listo();
    await abrirBaja();
    await fireEvent.click(q('[data-confirmar-baja]'));
    await waitFor(() => expect(texto('[data-aviso-credencial]')).toContain('quedó dado de baja'));
    expect(de('DELETE')).toEqual([{ metodo: 'DELETE', ruta: `/dispositivos/${ID}` }]);
    expect(texto('[data-aviso-credencial]')).toContain('Se revocó 1 credencial y se cerraron 2 condiciones abiertas');
    expect(de('GET').filter((p) => p.ruta === `/dispositivos/${ID}`).length).toBe(2); // la carga y la relectura
    expect(deshabilitado('[data-dar-de-baja]')).toBe(true);
    expect(deshabilitado('[data-rotar]')).toBe(true);
    expect(hay('[data-confirmar-baja-aviso]')).toBe(false);
    // El campo Estado dice lo que es: antes mostraba «Activo» en un equipo dado de baja.
    expect((q('[data-campo="estado"]') as HTMLSelectElement).disabled).toBe(true);
    expect(texto('[data-campo="estado"]').trim()).toBe('Dado de baja');
  });

  it('el operador técnico no puede: botón desactivado con su motivo', async () => {
    await listo(sesion(['leer', 'escribir', 'configurar'], 'operador'));
    expect(deshabilitado('[data-dar-de-baja]')).toBe(true);
    expect(texto('[data-credencial-baja]')).toContain('el operador técnico no puede');
    // Activo: el campo Estado ofrece sus dos valores y está habilitado.
    expect((q('[data-campo="estado"]') as HTMLSelectElement).disabled).toBe(false);
    expect(texto('[data-campo="estado"]')).toContain('Activo');
    expect(deshabilitado('[data-rotar]')).toBe(false); // rotar sí
    await fireEvent.click(q('[data-dar-de-baja]'));
    expect(hay('[data-confirmar-baja-aviso]')).toBe(false);
    expect(de('DELETE')).toEqual([]);
  });

  it('un 409 (ya estaba dado de baja) lo dice y relee la pantalla', async () => {
    respuesta = (m) => { if (m === 'DELETE') { estado = 'baja'; return json({ message: 'ya está dado de baja' }, 409); } return null; };
    await listo();
    await abrirBaja();
    await fireEvent.click(q('[data-confirmar-baja]'));
    await waitFor(() => expect(texto('[data-aviso-credencial]')).toContain('Ya estaba dado de baja'));
    await waitFor(() => expect(deshabilitado('[data-dar-de-baja]')).toBe(true));
    expect(de('GET').filter((p) => p.ruta === `/dispositivos/${ID}`).length).toBe(2);
  });
});
