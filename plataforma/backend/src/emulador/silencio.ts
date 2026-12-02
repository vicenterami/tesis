// Clasificación de las alarmas de silencio (`sin_comunicacion`) contra las caídas que el emulador programó (docs/16, medición con
// varias semillas). Funciones puras: sin base, sin red ni reloj; las prueba silencio.spec.ts. La parte que lee archivos y la base vive
// en silencio-cli.ts. La regla se fijó por escrito ANTES de correr las diez semillas y no se ajusta después para mejorar la cifra.
//
// Regla de clasificación
//   Silencio real de una caída = fin − último envío publicado antes de callar (la trama perdida emulada no salió: no cuenta como envío).
//     Para una caída que sigue en curso al terminar la corrida, el fin es el fin de la corrida.
//   Umbral del sistema = 2 × intervalo_esperado_s del dispositivo (RF-24); el supervisor barre cada `barridoS` segundos.
//   Caída «exigible»   : silencio > umbral + barrido. Una alarma habría tenido que abrirse antes de que el nodo volviera.
//   Caída «sub-umbral» : silencio ≤ umbral. Por contrato no es un silencio: el sistema no debe alarmar.
//   Caída «gris»       : entre las dos; según la fase del barrido puede o no alcanzar a abrirse. No cuenta como falso negativo.
//   Alarma «del artefacto de fin»: abierta después del fin de la corrida (todos los nodos dejan de emitir a la vez: no es una medición).
//   Verdadero positivo : alarma de un nodo abierta dentro de [último envío, fin + tolerancia] de una caída suya que no sea sub-umbral.
//                        Cada caída admite una; una segunda alarma en la misma ventana cuenta como falso positivo.
//   Falso positivo     : cualquier otra alarma de un emulado abierta dentro de la corrida (incluida la que cae en la ventana de una
//                        caída sub-umbral: esa caída no justifica la alarma).
//   Falso negativo     : caída exigible sin alarma.

export interface CaidaRegistrada { id: string; periodoS: number; ultimoEnvioMs: number | null; inicioMs: number; finMs: number | null; truncada: boolean; lecturasEnCola: number }
export interface RegistroCaidas { semilla: number; nodos: number; inicio_ms: number; fin_ms: number; duracion_s: number; caidas: CaidaRegistrada[] }
export interface Alarma { id: string; abiertaEnMs: number; cerradaEnMs: number | null; silencioEventoS: number | null }
export interface Parametros { barridoS: number; toleranciaFinS: number; intervaloS: Record<string, number> }

export type Exigibilidad = 'exigible' | 'gris' | 'sub_umbral';
export interface CaidaClasificada { id: string; exigibilidad: Exigibilidad; silencioS: number; umbralS: number; detectada: boolean; truncada: boolean; alarmaAbiertaTrasS: number | null }
export interface AlarmaFalsa { id: string; abiertaEnS: number; silencioEventoS: number | null; motivo: 'sin caida en la ventana' | 'caida sub-umbral' | 'segunda alarma en la misma caida' }
export interface Resultado {
  semilla: number; nodos: number; duracionS: number;
  caidasProgramadas: number; exigibles: number; grises: number; subUmbral: number; truncadas: number;
  vp: number; vpExigibles: number; fp: number; fn: number;
  alarmasDelArtefactoDeFin: number;
  nodosConFp: number;
  caidas: CaidaClasificada[]; falsosPositivos: AlarmaFalsa[]; falsosNegativos: string[];
}

export function clasificar(r: RegistroCaidas, alarmas: Alarma[], p: Parametros): Resultado {
  const caidas: CaidaClasificada[] = [];
  const usadas = new Set<number>();
  const ventanas = r.caidas.map((c) => {
    const intervalo = p.intervaloS[c.id];
    if (intervalo === undefined) throw new Error(`falta el intervalo esperado de ${c.id}`);
    const fin = c.finMs ?? r.fin_ms;
    const desde = c.ultimoEnvioMs ?? c.inicioMs;
    const silencioS = (fin - desde) / 1000;
    const umbralS = 2 * intervalo;
    const exigibilidad: Exigibilidad = silencioS > umbralS + p.barridoS ? 'exigible' : silencioS <= umbralS ? 'sub_umbral' : 'gris';
    return { c, desde, hasta: fin + p.toleranciaFinS * 1000, silencioS, umbralS, exigibilidad };
  });
  const falsos: AlarmaFalsa[] = [];
  let artefacto = 0;
  const alarmasEnVentana = ventanas.map(() => [] as number[]);
  // Las alarmas se recorren en orden de apertura: la primera de una ventana es la verdadera, las siguientes son falsas.
  const ordenadas = alarmas.map((a, i) => ({ a, i })).sort((x, y) => x.a.abiertaEnMs - y.a.abiertaEnMs);
  for (const { a, i } of ordenadas) {
    if (a.abiertaEnMs > r.fin_ms) { artefacto++; continue; }
    const k = ventanas.findIndex((v) => v.c.id === a.id && a.abiertaEnMs >= v.desde && a.abiertaEnMs <= v.hasta);
    const falsa = (motivo: AlarmaFalsa['motivo']) => falsos.push({ id: a.id, abiertaEnS: (a.abiertaEnMs - r.inicio_ms) / 1000, silencioEventoS: a.silencioEventoS, motivo });
    if (k < 0) falsa('sin caida en la ventana');
    else if (ventanas[k].exigibilidad === 'sub_umbral') falsa('caida sub-umbral');
    else if (alarmasEnVentana[k].length > 0) falsa('segunda alarma en la misma caida');
    else { alarmasEnVentana[k].push(i); usadas.add(i); }
  }
  ventanas.forEach((v, k) => {
    const detectada = alarmasEnVentana[k].length > 0;
    const abierta = detectada ? alarmas[alarmasEnVentana[k][0]].abiertaEnMs : null;
    caidas.push({ id: v.c.id, exigibilidad: v.exigibilidad, silencioS: Math.round(v.silencioS * 10) / 10, umbralS: v.umbralS, detectada, truncada: v.c.truncada,
      alarmaAbiertaTrasS: abierta === null ? null : Math.round(((abierta - v.desde) / 1000) * 10) / 10 });
  });
  const exigibles = caidas.filter((c) => c.exigibilidad === 'exigible');
  const fns = exigibles.filter((c) => !c.detectada).map((c) => c.id);
  return {
    semilla: r.semilla, nodos: r.nodos, duracionS: r.duracion_s,
    caidasProgramadas: caidas.length, exigibles: exigibles.length,
    grises: caidas.filter((c) => c.exigibilidad === 'gris').length, subUmbral: caidas.filter((c) => c.exigibilidad === 'sub_umbral').length,
    truncadas: caidas.filter((c) => c.truncada).length,
    vp: caidas.filter((c) => c.detectada).length, vpExigibles: exigibles.filter((c) => c.detectada).length,
    fp: falsos.length, fn: fns.length, alarmasDelArtefactoDeFin: artefacto,
    nodosConFp: new Set(falsos.map((f) => f.id)).size,
    caidas, falsosPositivos: falsos, falsosNegativos: fns,
  };
}

// Agregado de varias corridas: media, mínimo y máximo por columna, y las tasas con los totales de eventos evaluados.
export interface Resumen {
  corridas: number; totalEventos: number;
  vp: Estadistica; fp: Estadistica; fn: Estadistica;
  totales: { caidas: number; exigibles: number; vp: number; vpExigibles: number; fp: number; fn: number; grises: number; subUmbral: number; artefactoDeFin: number; nodoHoras: number };
  tasas: { sensibilidadExigibles: number | null; precision: number | null; fpPorNodoHora: number | null; fnSobreExigibles: number | null };
}
export interface Estadistica { media: number; min: number; max: number }
function est(v: number[]): Estadistica { return { media: v.reduce((a, b) => a + b, 0) / v.length, min: Math.min(...v), max: Math.max(...v) }; }
const razon = (a: number, b: number): number | null => (b > 0 ? a / b : null);

export function resumir(rs: Resultado[]): Resumen {
  if (rs.length === 0) throw new Error('resumir: no hay corridas que resumir');
  const suma = (f: (r: Resultado) => number) => rs.reduce((a, r) => a + f(r), 0);
  const t = { caidas: suma((r) => r.caidasProgramadas), exigibles: suma((r) => r.exigibles), vp: suma((r) => r.vp), vpExigibles: suma((r) => r.vpExigibles),
    fp: suma((r) => r.fp), fn: suma((r) => r.fn), grises: suma((r) => r.grises), subUmbral: suma((r) => r.subUmbral),
    artefactoDeFin: suma((r) => r.alarmasDelArtefactoDeFin), nodoHoras: suma((r) => (r.nodos * r.duracionS) / 3600) };
  return {
    corridas: rs.length, totalEventos: t.vp + t.fp + t.fn,
    vp: est(rs.map((r) => r.vp)), fp: est(rs.map((r) => r.fp)), fn: est(rs.map((r) => r.fn)), totales: t,
    tasas: { sensibilidadExigibles: razon(t.vpExigibles, t.exigibles), precision: razon(t.vp, t.vp + t.fp), fpPorNodoHora: razon(t.fp, t.nodoHoras), fnSobreExigibles: razon(t.fn, t.exigibles) },
  };
}

// Intervalo de confianza de Wilson al 95 % para una proporción (sirve con pocos eventos, donde el normal da límites absurdos).
export function wilson(k: number, n: number, z = 1.96): [number, number] | null {
  if (n <= 0) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
