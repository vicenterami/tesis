import { ORDEN_ATENCION, type EstadoVisual } from './estado-visual';
import { RANGOS, RESOLUCIONES, type ClaveRango, type ClaveResolucion } from './grafico';
import { VIAS } from './inventario';
import { esRutaPublica } from './publico';
import { instanteDesdeLocal } from './tiempo';
import type { SeccionCatalogo } from './catalogo';

// La vista vive en la URL (docs/19 §4, incremento 1, punto 1): `#/dispositivos/<id>?canal=<uuid>&rango=24h&res=5m[&desde=&hasta=]`,
// `#/inventario?estado=alerta&sitio=&zona=&via=&q=&pagina=2&orden=entrega` y `#/?sitio=&ver=tendencias&rango=7d` (el tablero, P1, con su
// pestaña: sin `ver`, el resumen, docs/19 §4, bloque L, punto 2; el rango, o `&desde=&hasta=` en ISO para el rango a medida, solo en
// Tendencias y Red). La comparación (incremento 2, punto 5), `#/comparar?dispositivos=<uuid>,<uuid>&magnitud=&rango=&res=`.
// Los parámetros van tras el `?` DEL FRAGMENTO, así la ruta del panel sigue siendo `#/…` y nunca llega al servidor. Un valor inválido se
// ignora y rige el valor por defecto; nunca se adivina. Desde el tablero v2 (11/11/2026, A1) `#/` es el tablero y el inventario vive en
// `#/inventario`: un enlace viejo `#/?estado=…` (con algún filtro del inventario) se redirige a `#/inventario?…` (redireccionVieja).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODIGO_SITIO = /^[\w.-]{1,60}$/; // el código del sitio (único); nunca texto libre en la URL de otra persona

export type OrdenInventario = 'atencion' | 'entrega';
export interface FiltrosInventario {
  estado: EstadoVisual | null;
  sitio: string; // código del sitio
  zona: string; // id de la zona
  via: string;
  q: string;
  pagina: number; // desde 1 (docs/19 §6, paginación: la posición va en la URL)
  orden: OrdenInventario;
}
export const SIN_FILTROS: FiltrosInventario = { estado: null, sitio: '', zona: '', via: '', q: '', pagina: 1, orden: 'atencion' };

// Una ventana a medida o acotada por un zoom (HU-07; tablero v2, B1 y D1): un solo mecanismo, `desde` y `hasta` en ISO.
export interface VentanaFija {
  desde: Date;
  hasta: Date;
}
export const MAX_VENTANA_MS = 366 * 86_400_000; // el tope del servidor (docs/19 §4, incremento 2, punto 4)

// El rango «a medida» (HU-07; docs/19 §4, B1 y D6): lo escrito en dos campos datetime-local, en la hora de la zona del sitio, se vuelve una
// ventana o el motivo por el que no sirve. Una sola función para el tablero y la ficha; los textos son los que la persona lee.
export const ERROR_A_MEDIDA_VACIO = 'Escribe la fecha y la hora de inicio y de fin.';
export const ERROR_A_MEDIDA_ORDEN = 'El fin debe ser posterior al inicio.';
export const ERROR_A_MEDIDA_ANCHO = 'Como mucho 366 días.';
// La regla de una ventana (revisión del 15/11/2026: estaba escrita dos veces, aquí y en leerVentanaFija): las dos fechas válidas, el fin
// después del inicio y como mucho 366 días. null = sirve.
export function errorDeVentana(d: Date | null, h: Date | null): string | null {
  if (d === null || h === null || Number.isNaN(d.getTime()) || Number.isNaN(h.getTime())) return ERROR_A_MEDIDA_VACIO;
  if (h.getTime() <= d.getTime()) return ERROR_A_MEDIDA_ORDEN;
  if (h.getTime() - d.getTime() > MAX_VENTANA_MS) return ERROR_A_MEDIDA_ANCHO;
  return null;
}
export function validarAMedida(desdeLocal: string, hastaLocal: string, zona: string): { ventana: VentanaFija; error: null } | { ventana: null; error: string } {
  const d = instanteDesdeLocal(desdeLocal, zona);
  const h = instanteDesdeLocal(hastaLocal, zona);
  const error = errorDeVentana(d, h);
  return error !== null || d === null || h === null ? { ventana: null, error: error ?? ERROR_A_MEDIDA_VACIO } : { ventana: { desde: d, hasta: h }, error: null };
}

export type Vista =
  | { pantalla: 'ficha'; id: string; canal: string | null; rango: ClaveRango | null; res: ClaveResolucion | null; fija: VentanaFija | null }
  | { pantalla: 'comparar'; dispositivos: string[]; magnitud: string | null; rango: ClaveRango | null; res: ClaveResolucion | null }
  | { pantalla: 'usuarios' } // P10, administración de usuarios (docs/19 §4): `#/usuarios`
  | { pantalla: 'legal'; seccion?: SeccionLegal } // P11 (A1): `#/legal[?seccion=terminos]`
  | { pantalla: 'configurar'; id: string } // P6: `#/dispositivos/<id>/configurar`
  | { pantalla: 'alta'; modo: ModoAlta; idFisico: string; sitio: string } // P7: `#/alta?modo=lote|detectados&id_fisico=&sitio=`
  | { pantalla: 'preferencias' } // P13: `#/preferencias`
  | { pantalla: 'actividad'; filtros: FiltrosActividad } // P14: `#/actividad?sitio=&tipo=&usuario=&desde=&hasta=`
  | { pantalla: 'publicar'; sitio: string } // P9, quien publica: `#/publicar?sitio=<código>` (docs/19 §4, O, puntos 3 y 10)
  | { pantalla: 'ajustes'; sitio: string } // P15, ajustes del sitio: `#/sitio/ajustes?sitio=<código>` (docs/19 §4, Q)
  | { pantalla: 'exportar'; sitio: string } // P8, exportar un sitio: `#/exportar?sitio=<código>` (docs/19 §4, R, punto 6)
  | { pantalla: 'sitios' } // P17, sitios: `#/sitios` (docs/19 §4, U, punto 6)
  | { pantalla: 'catalogo'; seccion: SeccionCatalogo } // P16, catálogo: `#/catalogo?seccion=magnitudes|recetas` (docs/19 §4, T, punto 1)
  // P9, quien visita: `#/v/<token>`. La resuelve main.ts antes de montar la aplicación; si App la ve (un cambio de fragmento antes de la
  // recarga), no la trata como ninguna otra pantalla: nunca es «última vista» ni se guarda como vista (punto 5).
  | { pantalla: 'publico' }
  | { pantalla: 'tablero'; sitio: string; ver: VerTablero; rango: ClaveRango | null; fija: VentanaFija | null }
  | { pantalla: 'inventario'; filtros: FiltrosInventario };

// Las tres pestañas del tablero (bloque L, punto 2): el resumen (el presente, sin rango), tendencias (una gráfica por magnitud) y red
// (tramas por cubo y entrega). Son enlaces con la vista en la URL: «atrás» vuelve a la pestaña anterior y una pestaña se comparte.
export const VISTAS_TABLERO = ['resumen', 'tendencias', 'red'] as const;
export type VerTablero = (typeof VISTAS_TABLERO)[number];
const leerVer = (v: string | null): VerTablero => (v === 'tendencias' || v === 'red' ? v : 'resumen');

export const SECCIONES_LEGALES = ['privacidad', 'terminos', 'acerca', 'soporte'] as const;
export type SeccionLegal = (typeof SECCIONES_LEGALES)[number];
export type ModoAlta = 'uno' | 'lote' | 'detectados';
// Los filtros de P14 (docs/19 §4, tablero v2, G2): sitio (código), tipo, persona (id) y la ventana (ISO); la posición es un cursor y
// no va en la URL (keyset: «Más antiguos» suma la página siguiente).
export interface FiltrosActividad {
  sitio: string;
  tipo: string;
  usuario: string;
  fija: VentanaFija | null;
}
const TIPO_ACTIVIDAD = /^[a-z_]{1,40}$/;
export const SIN_FILTROS_ACTIVIDAD: FiltrosActividad = { sitio: '', tipo: '', usuario: '', fija: null };

// Comparar admite de 2 a 6 dispositivos (docs/19 §4, incremento 2, punto 5); la pantalla dice qué hacer con menos.
export const MAX_COMPARAR = 6;
const MAGNITUD = /^[a-z0-9_]{1,40}$/; // el código de la magnitud (catálogo de la base), nunca texto libre

const leerSitio = (v: string | null): string => (v !== null && CODIGO_SITIO.test(v) ? v : '');
const leerRango = (v: string | null): ClaveRango | null => (RANGOS.some((r) => r.clave === v) ? (v as ClaveRango) : null);
// Si la resolución sirve para el rango lo decide la pantalla (resolucionValida): aquí solo se exige que sea de la lista.
const leerRes = (v: string | null): ClaveResolucion | null => (RESOLUCIONES.some((r) => r.clave === v) ? (v as ClaveResolucion) : null);
// Las dos fechas válidas, en orden y dentro del tope del servidor; si no, ninguna (rige el rango).
export function leerVentanaFija(desde: string | null, hasta: string | null): VentanaFija | null {
  if (desde === null || hasta === null) return null;
  const d = new Date(desde);
  const h = new Date(hasta);
  return errorDeVentana(d, h) === null ? { desde: d, hasta: h } : null;
}
const PARAMETROS_INVENTARIO = ['estado', 'zona', 'via', 'q', 'pagina', 'orden'];

function partes(fragmento: string): { ruta: string; q: URLSearchParams } {
  const sinAlmohadilla = fragmento.startsWith('#') ? fragmento.slice(1) : fragmento;
  const i = sinAlmohadilla.indexOf('?');
  return { ruta: i < 0 ? sinAlmohadilla : sinAlmohadilla.slice(0, i), q: new URLSearchParams(i < 0 ? '' : sinAlmohadilla.slice(i + 1)) };
}

// Un enlace guardado antes del tablero v2 (`#/?estado=alerta`, `#/?via=http`) abría el inventario: se lleva a `#/inventario` con los
// mismos parámetros. null si no hace falta.
export function redireccionVieja(fragmento: string): string | null {
  const { ruta, q } = partes(fragmento);
  if (ruta !== '/' && ruta !== '') return null;
  if (!PARAMETROS_INVENTARIO.some((p) => q.has(p))) return null;
  return `#/inventario?${q.toString()}`;
}

export function leerVista(fragmento: string): Vista {
  const nueva = redireccionVieja(fragmento);
  const { ruta, q } = partes(nueva ?? fragmento);
  const ficha = /^\/dispositivos\/([^/]+)$/.exec(ruta);
  if (ficha && UUID.test(ficha[1]!)) {
    const canal = q.get('canal');
    return {
      pantalla: 'ficha',
      id: ficha[1]!,
      canal: canal !== null && UUID.test(canal) ? canal : null,
      rango: leerRango(q.get('rango')),
      res: leerRes(q.get('res')),
      fija: leerVentanaFija(q.get('desde'), q.get('hasta')),
    };
  }
  const configurar = /^\/dispositivos\/([^/]+)\/configurar$/.exec(ruta);
  if (configurar && UUID.test(configurar[1]!)) return { pantalla: 'configurar', id: configurar[1]!.toLowerCase() };
  if (ruta === '/usuarios') return { pantalla: 'usuarios' };
  if (ruta === '/legal') {
    const s = q.get('seccion');
    return (SECCIONES_LEGALES as readonly string[]).includes(s ?? '') ? { pantalla: 'legal', seccion: s as SeccionLegal } : { pantalla: 'legal' };
  }
  if (ruta === '/preferencias') return { pantalla: 'preferencias' };
  // La MISMA regla que main.ts (esRutaPublica): `#/v?x` no es la vista pública en ninguno de los dos (si lo fuera aquí y no allá, la
  // aplicación quedaría en «Abriendo la vista pública…»; revisión del 17/11/2026).
  if (esRutaPublica(`#${(nueva ?? fragmento).replace(/^#/, '')}`)) return { pantalla: 'publico' };
  if (ruta === '/publicar') return { pantalla: 'publicar', sitio: leerSitio(q.get('sitio')) };
  if (ruta === '/sitio/ajustes') return { pantalla: 'ajustes', sitio: leerSitio(q.get('sitio')) };
  if (ruta === '/exportar') return { pantalla: 'exportar', sitio: leerSitio(q.get('sitio')) };
  if (ruta === '/sitios') return { pantalla: 'sitios' };
  // Sin `seccion`, magnitudes; un valor desconocido se ignora (docs/19 §4, T, punto 1).
  if (ruta === '/catalogo') return { pantalla: 'catalogo', seccion: q.get('seccion') === 'recetas' ? 'recetas' : 'magnitudes' };
  if (ruta === '/alta') {
    const m = q.get('modo');
    const idf = (q.get('id_fisico') ?? '').trim().toLowerCase();
    // El identificador que trae un detectado: la forma que exige la base (FORMA_ID_FISICO del backend); otra cosa se ignora.
    return { pantalla: 'alta', modo: m === 'lote' || m === 'detectados' ? m : 'uno', idFisico: /^[a-z0-9][a-z0-9-]{2,62}$/.test(idf) ? idf : '', sitio: leerSitio(q.get('sitio')) };
  }
  if (ruta === '/actividad') {
    const tipo = q.get('tipo') ?? '';
    const usuario = q.get('usuario') ?? '';
    return { pantalla: 'actividad', filtros: { sitio: leerSitio(q.get('sitio')), tipo: TIPO_ACTIVIDAD.test(tipo) ? tipo : '', usuario: UUID.test(usuario) ? usuario.toLowerCase() : '', fija: leerVentanaFija(q.get('desde'), q.get('hasta')) } };
  }
  if (ruta === '/comparar') {
    // Ids válidos, sin repetir, en el orden de la URL (el primero fija la unidad del eje y el primer color); más de 6, se recorta.
    const ids = [...new Set((q.get('dispositivos') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => UUID.test(x)))].slice(0, MAX_COMPARAR);
    const magnitud = q.get('magnitud');
    return { pantalla: 'comparar', dispositivos: ids, magnitud: magnitud !== null && MAGNITUD.test(magnitud) ? magnitud : null, rango: leerRango(q.get('rango')), res: leerRes(q.get('res')) };
  }
  if (ruta === '/inventario') {
    const estado = q.get('estado');
    const pagina = Number(q.get('pagina') ?? '1');
    return {
      pantalla: 'inventario',
      filtros: {
        estado: (ORDEN_ATENCION as readonly string[]).includes(estado ?? '') ? (estado as EstadoVisual) : null,
        // Como el resto: un valor que no tiene la forma esperada se ignora (corrección del 11/11/2026).
        sitio: leerSitio(q.get('sitio')),
        zona: UUID.test(q.get('zona') ?? '') ? q.get('zona')! : '',
        via: (VIAS as readonly string[]).includes(q.get('via') ?? '') ? q.get('via')! : '',
        q: (q.get('q') ?? '').slice(0, 100), // texto libre; acotado para que una URL ajena no arrastre basura
        pagina: Number.isInteger(pagina) && pagina >= 1 && pagina <= 100_000 ? pagina : 1,
        orden: q.get('orden') === 'entrega' ? 'entrega' : 'atencion',
      },
    };
  }
  // Todo lo demás es el tablero (P1), la pantalla de llegada (A1).
  return { pantalla: 'tablero', sitio: leerSitio(q.get('sitio')), ver: leerVer(q.get('ver')), rango: leerRango(q.get('rango')), fija: leerVentanaFija(q.get('desde'), q.get('hasta')) };
}

// Solo se escribe lo que no es el valor por defecto en el inventario; la ficha lleva siempre rango, y canal mientras hay una gráfica grande abierta (docs/19 §4 AE) (un enlace
// compartido abre exactamente esa vista aunque el valor por defecto cambie algún día).
// La resolución va solo cuando no es «auto» (incremento 2, punto 4).
// La ventana fija (zoom o rango a medida) va en `desde` y `hasta`, junto al rango del que salió (al que vuelve «rango completo»).
export function fragmentoFicha(id: string, canal: string | null, rango: ClaveRango, res: ClaveResolucion | null = null, fija: VentanaFija | null = null): string {
  const q = new URLSearchParams();
  if (canal !== null) q.set('canal', canal);
  q.set('rango', rango);
  if (res !== null) q.set('res', res);
  if (fija !== null) {
    q.set('desde', fija.desde.toISOString());
    q.set('hasta', fija.hasta.toISOString());
  }
  return `#/dispositivos/${id}?${q.toString()}`;
}

// El tablero: el sitio (si la persona tiene más de uno), la pestaña y, en Tendencias y Red, el rango o la ventana a medida; el resumen
// no lleva rango (nada de lo que muestra depende de él). «#/» con todo por defecto.
export function fragmentoTablero(sitio: string, ver: VerTablero, rango: ClaveRango | null, fija: VentanaFija | null = null): string {
  const q = new URLSearchParams();
  if (sitio !== '') q.set('sitio', sitio);
  if (ver !== 'resumen') {
    q.set('ver', ver);
    if (fija !== null) {
      q.set('desde', fija.desde.toISOString());
      q.set('hasta', fija.hasta.toISOString());
    } else if (rango !== null) q.set('rango', rango);
  }
  const s = q.toString();
  return s === '' ? '#/' : `#/?${s}`;
}

// La coma entre ids se deja legible (URLSearchParams la escribiría %2C): los ids son UUID y no la contienen.
export function fragmentoComparar(dispositivos: readonly string[], magnitud: string | null, rango: ClaveRango, res: ClaveResolucion | null = null): string {
  const q = new URLSearchParams();
  if (magnitud !== null) q.set('magnitud', magnitud);
  q.set('rango', rango);
  if (res !== null) q.set('res', res);
  return `#/comparar?dispositivos=${dispositivos.join(',')}&${q.toString()}`;
}

export function fragmentoInventario(f: FiltrosInventario): string {
  const q = new URLSearchParams();
  if (f.estado !== null) q.set('estado', f.estado);
  if (f.sitio !== '') q.set('sitio', f.sitio);
  if (f.zona !== '') q.set('zona', f.zona);
  if (f.via !== '') q.set('via', f.via);
  if (f.q !== '') q.set('q', f.q);
  if (f.pagina > 1) q.set('pagina', String(f.pagina));
  if (f.orden !== 'atencion') q.set('orden', f.orden);
  const s = q.toString();
  return s === '' ? '#/inventario' : `#/inventario?${s}`;
}

// P14: solo lo puesto, en un orden fijo.
export function fragmentoActividad(f: FiltrosActividad): string {
  const q = new URLSearchParams();
  if (f.sitio !== '') q.set('sitio', f.sitio);
  if (f.tipo !== '') q.set('tipo', f.tipo);
  if (f.usuario !== '') q.set('usuario', f.usuario);
  if (f.fija !== null) {
    q.set('desde', f.fija.desde.toISOString());
    q.set('hasta', f.fija.hasta.toISOString());
  }
  const s = q.toString();
  return s === '' ? '#/actividad' : `#/actividad?${s}`;
}

// P7: el asistente (con el identificador de un detectado ya escrito), el alta masiva o la bandeja de detectados.
export function fragmentoAlta(modo: ModoAlta, idFisico = '', sitio = ''): string {
  const q = new URLSearchParams();
  if (modo !== 'uno') q.set('modo', modo);
  if (idFisico !== '') q.set('id_fisico', idFisico);
  if (sitio !== '') q.set('sitio', sitio);
  const s = q.toString();
  return s === '' ? '#/alta' : `#/alta?${s}`;
}

// P9, quien publica: el sitio cuyos enlaces se administran (el código; sin él, el primero de los que la persona administra).
export function fragmentoPublicar(sitio: string): string {
  return sitio === '' ? '#/publicar' : `#/publicar?${new URLSearchParams({ sitio }).toString()}`;
}

// P15, ajustes del sitio: el sitio cuyos ajustes se cambian (el código; sin él, el primero de los que la persona puede ajustar).
export function fragmentoAjustes(sitio: string): string {
  return sitio === '' ? '#/sitio/ajustes' : `#/sitio/ajustes?${new URLSearchParams({ sitio }).toString()}`;
}

// P8, exportar un sitio: el sitio que se exporta (el código; sin él, el primero de los que la persona puede exportar).
export function fragmentoExportar(sitio: string): string {
  return sitio === '' ? '#/exportar' : `#/exportar?${new URLSearchParams({ sitio }).toString()}`;
}
