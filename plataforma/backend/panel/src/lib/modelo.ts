// Lo que devuelve la API (consulta.service.ts: la forma la fijan sus consultas; openapi.json describe las rutas pero no el cuerpo de
// cada respuesta) y lo que emite el canal en vivo (eventos.service.ts). Los nombres son los de las columnas: el panel no renombra nada.
// El panel y la API van siempre juntos (el backend sirve el panel desde la misma imagen): no se tolera un backend de otra versión.
import type { Persona } from './persona';

export type EstadoAdministrativo = 'activo' | 'mantenimiento' | 'baja';
export type TipoCondicion = 'sin_comunicacion' | 'umbral' | 'bateria' | 'manipulacion' | 'tope_superado' | 'reloj_desviado';

export interface CanalResumen {
  id: string;
  magnitud: string;
  unidad: string;
}

export interface DispositivoInventario {
  id: string;
  id_fisico: string;
  nombre: string;
  estado: EstadoAdministrativo;
  via: string;
  formato: string;
  intervalo_esperado_s: number;
  visto_por_ultima_vez: string | null;
  en_linea: boolean | null;
  // Desde el 18/11/2026 (docs/19 §2): desde cuándo se espera que reporte (el alta o la última vuelta a activo) y, si aún no envió ninguna
  // trama, hasta cuándo espera la primera (en_servicio_desde + la espera del sitio); null si ya envió alguna.
  en_servicio_desde: string;
  espera_hasta: string | null;
  zona: string;
  sitio: string;
  zona_horaria: string;
  // Para filtrar (docs/19 P2): únicos, a diferencia de los nombres.
  sitio_codigo: string;
  zona_id: string;
  condiciones_abiertas: number;
  canales: CanalResumen[];
  // Tablero v2 (docs/19 §4, C): el estado visual con la regla de §2 escrita en SQL y la entrega del rango (B4c), en porcentaje o null
  // sin intervalo esperado. Opcionales: un backend anterior no los manda, y el panel recalcula el estado igual.
  estado_visual?: 'inactivo' | 'sin_senal' | 'alerta' | 'esperando' | 'normal';
  entrega?: number | null;
}

export interface Condicion {
  id: string;
  tipo: TipoCondicion;
  abierta_en: string;
  cerrada_en: string | null;
  duracion_s: number;
  dispositivo_id: string;
  id_fisico: string;
  dispositivo: string;
  sitio?: string; // nombre del sitio (para el cuerpo genérico de la notificación del navegador); opcional: un backend anterior no lo manda
  umbral_alto: number | null;
  umbral_bajo: number | null;
  magnitud: string | null;
}

export interface Salud {
  estado: string;
  // El detalle llega solo a quien tiene la acción `sistema` (docs/10 §6): sin ella, la respuesta es `{ estado }`.
  base?: string;
  tablas?: number;
}

export type EventoVivo =
  // sitio_id (docs/19 §4, L6): el sitio del dispositivo; null solo para quien alcanza a todos, si el servidor aún no conoce el dispositivo.
  // Opcional: un backend anterior no lo manda.
  | { tipo: 'medicion'; dispositivo_id: string; canal_id: string; valor: number; unidad: string; tiempo: string; porcentaje?: number | null; sitio_id?: string | null } // porcentaje, opcional: un backend anterior no lo manda
  | { tipo: 'visto'; dispositivo_id: string; tiempo: string; sitio_id?: string | null }
  | { tipo: 'condicion'; dispositivo_id: string; condicion: TipoCondicion | string; estado: 'abierta' | 'cerrada'; sitio_id?: string | null }
  | { tipo: 'latido'; tiempo: string };

export interface ReglaUmbral {
  id: string;
  umbral_alto: number | null;
  umbral_bajo: number | null;
  histeresis: number | null;
  retardo_s?: number; // retardo de activación en segundos (RF-14; migración 23): opcional, un backend anterior no lo manda
}

export interface CanalFicha {
  id: string;
  magnitud: string;
  magnitud_nombre: string;
  unidad: string;
  etiqueta: string | null;
  reglas: ReglaUmbral[] | null;
  actualizado_en?: string; // marca del bloqueo optimista de PUT /canales/{id}/reglas (P6), con microsegundos, tal cual
  // porcentaje: con la calibración del canal (docs/10 §8.4 punto 51); null sin calibración
  ultima_medicion: { valor: number; tiempo: string; porcentaje: number | null } | null;
}

// Un canal retirado (docs/19 §4 AB): deja de guardarse y de mostrarse, conserva sus lecturas; va aparte en `canales_retirados` de la ficha.
export interface CanalRetirado {
  id: string;
  magnitud: string;
  nombre: string;
  unidad: string;
  retirado_en: string;
  lecturas: number;
  primera_lectura: string | null;
  ultima_lectura: string | null;
  actualizado_en?: string;
}

// GET /dispositivos/{id}: los campos del inventario más `creado_en`, con los canales ampliados (reglas y última lectura); su
// `condiciones_abiertas` es una lista de filas, no un número, y la ficha no la usa (pide /condiciones): por eso se omite.
export interface DispositivoFicha extends Omit<DispositivoInventario, 'canales' | 'condiciones_abiertas'> {
  creado_en: string;
  // Mediana de los intervalos entre las últimas 20 tramas, en segundos; null con menos de 3 (docs/19 §4, incremento 1, punto 3).
  intervalo_observado_s: number | null;
  canales: CanalFicha[];
  canales_retirados?: CanalRetirado[]; // ausente en un servidor anterior: se trata como ninguno
  actualizado_en?: string; // marca del bloqueo optimista de PATCH /dispositivos/{id} (P6), con microsegundos, tal cual
}

// GET /canales/{id}/historico: columnar, listo para uPlot (tiempos en segundos Unix).
export interface Historico {
  canal_id: string;
  magnitud: string;
  unidad: string;
  zona_horaria: string;
  intervalo: string;
  desde: string;
  hasta: string;
  puntos: number;
  tiempos: number[];
  valores: number[];
  muestras: number[];
  // Tablero v2 (D3): mínimo y máximo por cubo (campos nuevos, compatibles: un backend anterior no los manda).
  minimos?: (number | null)[];
  maximos?: (number | null)[];
}

// ── Tablero v2 (docs/19 §4, I y «Campos»): lo que el panel lee de las rutas nuevas ─────────────────────────────────────────────────
export interface Sitio {
  id: string;
  codigo: string;
  nombre: string;
  zona_horaria: string;
  rol: string;
  descripcion?: string | null;
  zonas: { id: string; nombre: string; activo?: boolean; dispositivos?: number }[]; // activo false = retirada (migración 28)
}

export interface ResumenSitio {
  sitio: { id: string; codigo: string; nombre: string; zona_horaria: string };
  ventana: { desde: string; hasta: string; intervalo: string };
  dispositivos: { total: number; normal: number; alerta: number; sin_senal: number; esperando: number; inactivo: number };
  salud: { reportan: number; supervisados: number; porcentaje: number | null };
  condiciones_abiertas: { tipo: string; n: number }[];
  // cubos[].tiempo en segundos Unix, como `tiempos` de los históricos (lo declara el OpenAPI del resumen).
  tramas: { recibidas: number; rechazadas: number; cubos: { tiempo: number; recibidas: number; rechazadas: number }[] };
  atencion: { id: string; nombre: string; estado_visual: 'sin_senal' | 'alerta'; visto_por_ultima_vez: string | null; tipos: string[] }[];
  magnitudes: { codigo: string; nombre: string; unidad: string; canales: number; salud?: boolean }[]; // salud: desde el 25/11/2026
  entrega: { id: string; nombre: string; recibidas: number; esperadas: number; porcentaje: number | null }[];
  // «Red → Calidad del enlace» (docs/19 §4 AA): la última señal de cada equipo con canal rssi o snr, de peor a mejor (hasta 50).
  enlace?: { id: string; nombre: string; rssi: { valor: number; tiempo: string } | null; snr: { valor: number; tiempo: string } | null }[];
  total_enlace?: number;
}

// GET /sitios/{id}/ahora (docs/19 §4, bloque L, puntos 3 y 6): lo que se mide en este momento. `chispa` (la de arriba y la de cada canal)
// solo viene con `tendencia: true`: 24 promedios por hora alineados a la hora UTC desde `chispa.desde`, el último parcial; null = sin
// lecturas. `tendencia` viene siempre: false si no se pidió o si el servidor la omitió (tiempo máximo o cupo; la respuesta es la misma).
export interface CanalAhora {
  id: string;
  magnitud: string;
  magnitud_nombre: string;
  unidad: string;
  salud: boolean; // batería o señal: van al final de la tarjeta
  ultima: { valor: number; tiempo: string; porcentaje: number | null } | null;
  chispa?: (number | null)[];
}
export interface DispositivoAhora {
  id: string;
  nombre: string;
  zona: string;
  estado_visual: 'normal' | 'alerta';
  visto_por_ultima_vez: string | null;
  intervalo_esperado_s: number;
  canales_total: number;
  canales_ocultos?: number; // los que oculta «Elegir qué ver» de la persona (desde el 25/11/2026; docs/19 §4 AA, punto 7)
  canales: CanalAhora[]; // hasta tres
}
export interface AhoraSitio {
  reportan: number;
  sin_senal: number;
  por_magnitud: { codigo: string; nombre: string; unidad: string; salud: boolean; canales: number; promedio: number; minimo: number; maximo: number }[];
  dispositivos: DispositivoAhora[];
  ocultas?: string[]; // las magnitudes que el servidor dejó fuera por la preferencia de la persona (docs/19 §4 AA, punto 7)
  tendencia: boolean;
  chispa?: { desde: string; intervalo: '1 hour'; puntos: number };
}

// GET /sitios/{id}/historico: la forma de Historico (sin canal) más mínimos, máximos y cuántos canales aportan por cubo.
export interface HistoricoSitio {
  magnitud: string;
  unidad: string;
  zona_horaria: string;
  intervalo: string;
  desde: string;
  hasta: string;
  puntos: number;
  tiempos: number[];
  valores: (number | null)[];
  minimos: (number | null)[];
  maximos: (number | null)[];
  // Desde el bloque M (docs/19 §4): `n`, cuántos dispositivos aportan en cada punto (con lectura propia o vigente); `dispositivos`, cuántos
  // aportan en algún punto de la ventana.
  n: number[];
  dispositivos: number;
}

// GET /dispositivos/{id}/historico: todos los canales alineados por cubo.
export interface HistoricoDispositivo {
  tiempos: number[];
  intervalo?: string;
  canales: { id: string; magnitud: string; magnitud_nombre: string; unidad: string; valores: (number | null)[]; minimos: (number | null)[]; maximos: (number | null)[] }[];
}

export interface EventoDispositivo {
  id: string;
  tipo: string;
  detalle: unknown;
  ocurrido_en: string;
  usuario: Persona | null;
}

// GET/PUT /preferencias (docs/19 §4, tablero v2, H; «Campos»): las propias, con bloqueo optimista.
// `parametros` es un objeto texto → texto en el panel y en el servidor (cuenta/preferencias.ts; docs/19 «Campos»); la ruta del panel va en
// `ruta` (corrección del 11/11/2026: el panel la mandaba como texto suelto y el servidor, que exige un objeto, rechazaba toda vista).
export interface VistaGuardada {
  nombre: string;
  pantalla: string;
  parametros: { ruta?: string } & Record<string, string>;
}
export interface Preferencias {
  unidad_temperatura?: 'C' | 'F';
  unidad_longitud?: 'mm' | 'm' | 'km';
  zona_horaria?: string; // «sitio» o una zona IANA
  tema?: 'sistema' | 'claro' | 'oscuro';
  sitio_predeterminado?: string | null;
  notificar?: string[]; // tipos de condición con notificación del navegador
  vistas?: VistaGuardada[];
  magnitudes_ocultas?: string[]; // «elegir qué ver» (docs/19 §4 AA, punto 7): lo que no quiere ver en el Resumen ni en «Tendencias»
  actualizado_en?: string | null; // null: la persona aún no guardó ninguna (son las de por defecto)
}

export interface TramaRechazada {
  id: string;
  origen: string;
  topico: string | null;
  motivo: 'no_registrado' | 'dado_de_baja' | 'malformada' | 'invalida' | 'tope';
  detalle: string | null;
  dispositivo: string | null;
  recibido_en: string;
  payload: string | null;
  payload_formato: string | null;
}
