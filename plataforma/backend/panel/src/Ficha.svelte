<script lang="ts">
  // Pantalla P3 (docs/19 §4): identidad, estado visual, una tarjeta por canal, gráfico histórico que sigue en vivo,
  // condiciones del dispositivo y sus tramas rechazadas. Datos: GET /dispositivos/{id}, /canales/{id}/historico,
  // /dispositivos/{id}/historico (todos los canales), /condiciones?dispositivo=, /cuarentena?dispositivo= y el canal en vivo filtrado
  // por dispositivo.
  // Varias gráficas a primera vista y lo secundario plegado (docs/19 §4 AE): la ficha abre con una gráfica pequeña por canal
  // (CuadriculaCanales.svelte, UN pedido para todas) y la de un canal «en grande» —la de siempre, con todo lo que tiene— aparece sobre la
  // cuadrícula cuando la persona elige un canal (su tarjeta o su gráfica pequeña) o cuando la URL trae `canal`. Identificación, eventos,
  // condiciones, tramas rechazadas, lo que la trama trae y no se guarda y exportar van en bloques plegables (Plegable.svelte).
  import { onMount, untrack } from 'svelte';
  import Grafico from './Grafico.svelte';
  import CuadriculaCanales from './CuadriculaCanales.svelte';
  import Plegable from './Plegable.svelte';
  import SelectorRango from './SelectorRango.svelte';
  import ZonaSitio from './ZonaSitio.svelte';
  import TramaSinGuardar from './TramaSinGuardar.svelte';
  import Aviso from './Aviso.svelte';
  import Boton from './Boton.svelte';
  import FormularioAMedida from './FormularioAMedida.svelte';
  import { descargar, esCancelacion, mensajeError, obtener, obtenerPagina, ultimaGana } from './lib/api';
  import { avisoDeError, type DatosAviso } from './lib/avisos';
  import { puedeEn, type Sesion } from './lib/sesion';
  import { canalCallado, estadoVisual, ROTULO, rotuloCondicion } from './lib/estado-visual';
  import { RANGO_POR_DEFECTO, agregarLectura, decimalesParaRecorrido, formatearValor, rango as datosRango, rangoQueContiene, resolucion, resolucionMasFina, resolucionParaVentana, resolucionValida, resumenRango, rotuloIntervalo, seriesDesdeHistorico, urlHistorico, ventana, ventanaDeSeleccion, type ClaveRango, type ClaveResolucion, type Series } from './lib/grafico';
  import type { Condicion, DispositivoFicha, EventoDispositivo, EventoVivo, Historico, HistoricoDispositivo, TramaRechazada } from './lib/modelo';
  import { claseDeMagnitud } from './lib/color-magnitud';
  import { coloresSeries, temaVivo } from './lib/tema';
  import { UNIDADES_POR_DEFECTO, conversion, convertirSerie, type PreferenciaUnidades } from './lib/unidades';
  import { agruparRechazadas, resumenCondiciones, resumenEventos, resumenIdentificacion, resumenRechazadas, rotuloMotivo, textoEvento, verboAutor } from './lib/ficha';
  import Persona from './Persona.svelte';
  import type { VentanaFija } from './lib/vista';
  import { duracion, fechaHora, haceCuanto, haceSegundos, horaLocal } from './lib/tiempo';
  import { fragmentoComparar, fragmentoExportar, fragmentoFicha } from './lib/vista';
  import { avisoDeExportacion, puedeExportarEn } from './lib/exportar';
  import { recordarMarcados } from './lib/comparar';
  import { RECONECTADO, abrirCanal, type EstadoCanal } from './lib/vivo';
  import { antirrebote, porLotes } from './lib/antirrebote';

  // canal y rango: la vista inicial que trae la URL (ya validada por leerVista; null = por defecto). alCambiarVista escribe la
  // vista en la URL (App.svelte); sin él (las pruebas que montan la ficha sola), no se escribe nada.
  let {
    id,
    canal: canalInicial = null,
    rango: rangoInicial = null,
    res: resInicial = null,
    fija: fijaInicial = null,
    sesion = null,
    unidades = UNIDADES_POR_DEFECTO,
    alCambiarVista = () => {},
  }: { id: string; canal?: string | null; rango?: ClaveRango | null; res?: ClaveResolucion | null; fija?: VentanaFija | null; sesion?: Sesion | null; unidades?: PreferenciaUnidades; alCambiarVista?: (fragmento: string) => void } = $props();

  let d = $state<DispositivoFicha | null>(null);
  let condiciones = $state<Condicion[]>([]);
  let rechazadas = $state<TramaRechazada[]>([]);
  let error = $state<string | null>(null);
  let ahora = $state(new Date());
  let canal = $state<EstadoCanal>('conectando');
  let pausado = $state(false);
  // Estado inicial desde la URL: se lee una vez aquí; los cambios posteriores de la URL los aplica el efecto de más abajo.
  let canalElegido = $state<string | null>(untrack(() => canalInicial));
  // La gráfica «en grande» (AE punto 1): sin `canal` en la URL, la ficha abre con la cuadrícula sola; con `canal` (o al elegir uno), también
  // la gráfica del canal. `canalElegido` es siempre el canal del que se pide el histórico propio (por omisión, el primero).
  let enGrande = $state(untrack(() => canalInicial !== null));
  let zonaGrande = $state<HTMLElement | null | undefined>();
  // Al abrir un canal desde la cuadrícula, la gráfica de otro canal (la que ya estaba cargada) no se muestra mientras llega la suya.
  let abriendoGrande = $state(false);
  let enfocarGrande = $state(false); // venía de la cuadrícula: el foco va a la gráfica grande en cuanto exista
  $effect(() => {
    // `bind:this` deja null al desmontar la gráfica (no undefined): se mira que exista, no que esté definida (corregido el 29/11/2026).
    if (enfocarGrande && zonaGrande) {
      zonaGrande.focus();
      enfocarGrande = false;
    }
  });
  let rangoElegido = $state<ClaveRango>(untrack(() => rangoInicial) ?? RANGO_POR_DEFECTO);
  // Resolución (incremento 2, punto 4): null = «auto»; una que no sirve para el rango vuelve a «auto».
  let resElegida = $state<ClaveResolucion | null>(untrack(() => resolucionValida(rangoInicial ?? RANGO_POR_DEFECTO, resInicial)));
  let listo = $state(false); // la ficha cargó y el canal elegido está validado contra sus canales
  // Zoom por arrastre que refina (docs/19 §4, tablero v2, D1): una ventana fija (`desde`/`hasta` en la URL, también el rango a medida)
  // con la resolución más fina admisible; «Volver» deshace el último zoom (la pila vive en memoria) y el doble clic vuelve al rango.
  let fijaElegida = $state<VentanaFija | null>(untrack(() => fijaInicial));
  let zooms = $state<{ fija: VentanaFija | null; res: ClaveResolucion | null }[]>([]);
  // El rango a medida por fechas (HU-07; docs/19 §4, D1b): el mismo formulario que el tablero; la ventana que elige es una `fija` más.
  let aMedidaAbierto = $state(false);
  let aperturasAMedida = $state(0); // volver a pulsar «A medida» con el formulario abierto lo reinicia con lo mostrado
  let inicialAMedida = $state<VentanaFija | null>(null);
  // Mín–máx (D3), la cuadrícula de todos los canales (D2 y AE), condiciones del canal en la ventana (D4), eventos (D5) y rechazadas por cursor (D6).
  let mostrarMinMax = $state(false);
  let historicoTodos = $state<HistoricoDispositivo | null>(null);
  let ventanaTodos = $state<{ desde: number; hasta: number } | null>(null); // la ventana de la cuadrícula, en segundos: el mismo eje en todas
  let errorTodos = $state<string | null>(null);
  let condicionesVentana = $state<Condicion[]>([]);
  // Tope de condiciones por ventana: el servidor manda las más recientes primero; si llegan todas las pedidas, puede haber más, y se
  // dice (corrección del 11/11/2026): nunca un recorte en silencio.
  const LIMITE_CONDICIONES_VENTANA = 500;
  let eventos = $state<EventoDispositivo[]>([]);
  let eventosSiguiente = $state<string | null>(null);
  let eventosCargando = $state(false);
  let errorEventos = $state<string | null>(null);
  let rechazadasSiguiente = $state<string | null>(null);
  let rechazadasCargando = $state(false);
  // «En vivo» con prueba (punto 5): cuándo pasó el canal a en_vivo y cuándo llegó (reloj local) la última lectura de cada canal.
  let enVivoDesde = $state<number | null>(null);
  let llegadas = $state<Record<string, number>>({});
  let series = $state<Series>([[], [], []]);
  let historico = $state<Historico | null>(null);
  let errorHistorico = $state<string | null>(null);
  // Cambio de rango sin pantalla en blanco (incremento 2, punto 2): canal, rango y resolución ELEGIDOS son lo que se pidió (los
  // botones los marcan); `mostrada` es lo que el gráfico dibuja, de la última respuesta buena. Mientras llega la nueva, el gráfico
  // conserva la anterior y dice «cargando…»; con error, la conserva y la URL sigue diciendo lo que se ve.
  let mostrada = $state<{ canal: string; rango: ClaveRango; res: ClaveResolucion | null; fija: VentanaFija | null; desde: Date; hasta: Date } | null>(null);
  let cargando = $state(false);
  let descargando = $state(false);
  let avisoDescarga = $state<DatosAviso | null>(null);
  // Exportar exige el perfil de administrador o de investigador en el sitio del dispositivo (docs/20 §6): se sabe por la matriz de la sesión; si el panel no lo
  // sabe (montado sin sesión, en las pruebas), deja la decisión al servidor y muestra su 403.
  const motivoExportar = $derived(d === null || puedeEn(sesion, 'exportar', d.sitio_codigo) ? null : 'exportar exige el perfil de administrador o de investigador en este sitio');

  const abiertas = $derived(condiciones.filter((c) => c.cerrada_en === null));
  const ordenadas = $derived([...abiertas, ...condiciones.filter((c) => c.cerrada_en !== null)]);
  const estado = $derived(
    d === null ? null : estadoVisual(d, abiertas.map((c) => c.tipo), ahora),
  );
  const canalActual = $derived(d?.canales.find((c) => c.id === canalElegido) ?? null);
  const canalMostrado = $derived(mostrada === null ? null : (d?.canales.find((c) => c.id === mostrada!.canal) ?? null));
  const resumen = $derived(historico === null ? null : resumenRango(historico.valores));
  // Unidades para personas (D7): la del canal dibujado según la preferencia; se convierte solo al mostrar.
  const conv = $derived(canalMostrado === null ? null : conversion(canalMostrado.unidad, unidades, canalMostrado.magnitud));
  const valorDe = (v: number | null, unidad: string, magnitud: string | null = null, decimales = 3): string => {
    const c = conversion(unidad, unidades, magnitud);
    return formatearValor(v === null ? null : c.desdeBase(v), c.simbolo, decimales);
  };
  // Los decimales del resumen del rango: los que distinguen dos valores del recorrido dibujado, en la unidad de la persona («60 %RH» y
  // no «60,023 %RH» cuando el rango va de 45 a 75); el valor exacto está en «Ver los datos» y en el CSV.
  const decimalesResumen = $derived.by(() => {
    if (resumen === null || conv === null) return 3;
    const a = conv.desdeBase(resumen.min);
    const b = conv.desdeBase(resumen.max);
    return decimalesParaRecorrido(Math.min(a, b), Math.max(a, b));
  });
  // Los datos del gráfico: [tiempos, promedio, lectura actual] y, con «mostrar mín–máx», el mínimo y el máximo de cada cubo alineados a
  // los mismos instantes (un punto en vivo no tiene banda). Convertidos a la unidad de la persona.
  const datosGrafico = $derived.by(() => {
    const c = conv;
    if (c === null) return series as (number | null)[][];
    const base: (number | null)[][] = [series[0], convertirSerie(series[1], c), convertirSerie(series[2], c)];
    if (!mostrarMinMax || historico === null) return base;
    const indice = new Map(historico.tiempos.map((t, i) => [t, i]));
    const de = (col: (number | null)[] | undefined): (number | null)[] =>
      series[0].map((t, i) => (series[1][i] === null || col === undefined ? null : (col[indice.get(t) ?? -1] ?? null)));
    return [...base, convertirSerie(de(historico.minimos), c), convertirSerie(de(historico.maximos), c)];
  });
  const tieneMinMax = $derived(historico !== null && Array.isArray(historico.minimos) && Array.isArray(historico.maximos));
  // Umbrales como líneas con etiqueta y la banda de histéresis sombreada (D4), en la unidad de la persona.
  const umbralesDibujados = $derived.by(() => {
    const c = conv;
    if (canalMostrado === null || c === null) return { lineas: [], bandas: [] };
    const lineas: { valor: number; etiqueta: string }[] = [];
    const bandas: { baja: number; alta: number }[] = [];
    for (const r of canalMostrado.reglas ?? []) {
      const h = r.histeresis ?? 0;
      if (r.umbral_alto !== null) {
        lineas.push({ valor: c.desdeBase(r.umbral_alto), etiqueta: `alto ${valorDe(r.umbral_alto, canalMostrado.unidad, canalMostrado.magnitud)}` });
        if (h > 0) bandas.push({ baja: c.desdeBase(r.umbral_alto - h), alta: c.desdeBase(r.umbral_alto) });
      }
      if (r.umbral_bajo !== null) {
        lineas.push({ valor: c.desdeBase(r.umbral_bajo), etiqueta: `bajo ${valorDe(r.umbral_bajo, canalMostrado.unidad, canalMostrado.magnitud)}` });
        if (h > 0) bandas.push({ baja: c.desdeBase(r.umbral_bajo), alta: c.desdeBase(r.umbral_bajo + h) });
      }
    }
    return { lineas, bandas };
  });
  // Las condiciones de ESE canal (su magnitud) dentro de la ventana, como franjas de `abierta_en` a `cerrada_en` o hasta ahora (D4).
  const franjas = $derived(
    canalMostrado === null || mostrada === null
      ? []
      : condicionesVentana
          .filter((c) => c.magnitud === canalMostrado!.magnitud)
          .map((c) => ({ desde: Date.parse(c.abierta_en) / 1000, hasta: (c.cerrada_en === null ? ahora.getTime() : Date.parse(c.cerrada_en)) / 1000, etiqueta: rotuloCondicion(c.tipo) })),
  );
  const rechazadasAgrupadas = $derived(agruparRechazadas(rechazadas));
  const colores = $derived(coloresSeries($temaVivo));
  const ventanaGrafico = $derived(mostrada === null ? null : { desde: mostrada.desde.getTime() / 1000, hasta: mostrada.hasta.getTime() / 1000 });
  // Reloj de pasarela desviado (punto 4): la condición abierta, en palabras, con su hace cuánto. Al cerrarse, el aviso `condicion`
  // vuelve a pedir las condiciones y desaparece sin recargar.
  const relojDesviado = $derived(abiertas.find((c) => c.tipo === 'reloj_desviado') ?? null);
  // Intervalo observado frente al esperado (punto 3): informa, no decide (la alarma de silencio usa solo el esperado).
  // Canales que callan con el equipo en línea (docs/19 §4): se recalculan con el reloj de la ficha y con cada lectura en vivo.
  const callados = $derived(
    d === null ? new Set<string>() : new Set(d.canales.filter((c) => canalCallado(c.ultima_medicion?.tiempo ?? null, d!.visto_por_ultima_vez, d!.intervalo_esperado_s, ahora)).map((c) => c.id)),
  );
  const avisoIntervalo = $derived.by(() => {
    if (d === null || d.intervalo_observado_s === null) return null;
    if (d.intervalo_observado_s < d.intervalo_esperado_s / 2) return 'más seguido de lo declarado: revisa el intervalo esperado';
    if (d.intervalo_observado_s > d.intervalo_esperado_s * 2) return 'más lento de lo declarado: revisa el intervalo esperado';
    return null;
  });
  // Rango vacío (punto 2): el menor rango que contiene la última medición del canal; null si tiene más de 30 días.
  const rangoConLaUltima = $derived(canalMostrado?.ultima_medicion ? rangoQueContiene(canalMostrado.ultima_medicion.tiempo, ahora) : null);
  // «Conectado, sin lecturas»: con el canal en vivo, más de 2 intervalos esperados sin una lectura del canal visible (contados con
  // el reloj del navegador desde que el canal está en vivo o desde la última lectura llegada, lo más reciente).
  const sinLecturas = $derived.by(() => {
    if (canal !== 'en_vivo' || pausado || d === null || enVivoDesde === null || canalElegido === null) return false;
    const desde = Math.max(enVivoDesde, llegadas[canalElegido] ?? 0);
    return ahora.getTime() - desde > d.intervalo_esperado_s * 2 * 1000;
  });

  // Las condiciones ABIERTAS se piden completas (hasta 500), aparte de las 50 más recientes: una sin_comunicacion vieja no
  // puede quedar fuera por 50 cierres y aperturas de umbral posteriores (12/10). Se unen sin repetir.
  async function cargarCondiciones(senal?: AbortSignal): Promise<Condicion[]> {
    const [abiertasTodas, recientes] = await Promise.all([
      obtener<Condicion[]>(`/condiciones?dispositivo=${encodeURIComponent(id)}&abiertas=true&limite=500`, senal),
      obtener<Condicion[]>(`/condiciones?dispositivo=${encodeURIComponent(id)}&limite=50`, senal),
    ]);
    const vistas = new Set(abiertasTodas.map((c) => c.id));
    return [...abiertasTodas, ...recientes.filter((c) => !vistas.has(c.id))];
  }
  const repedirCondiciones = antirrebote(() => cargarCondiciones().then((c) => (condiciones = c)).catch(() => undefined));
  // Las lecturas en vivo se aplican por lotes: un redibujo del gráfico cada 250 ms como mucho, no uno por lectura.
  const lecturas = porLotes<{ tiempo: string; valor: number }>((lote) => {
    let s = series;
    for (const l of lote) s = agregarLectura(s, l.tiempo, l.valor);
    series = s;
  });

  // Gana la última (docs/19 §6): la recarga al reconectar cancela la anterior; al salir de la ficha se cancela la que esté en vuelo.
  const carga = ultimaGana();
  async function cargar(): Promise<void> {
    const senal = carga.senal();
    try {
      const [ficha, conds, rech] = await Promise.all([
        obtener<DispositivoFicha>(`/dispositivos/${encodeURIComponent(id)}`, senal),
        cargarCondiciones(senal),
        obtenerPagina<TramaRechazada>(`/cuarentena?dispositivo=${encodeURIComponent(id)}&limite=20`, senal),
      ]);
      d = ficha;
      condiciones = conds;
      rechazadas = rech.filas;
      rechazadasSiguiente = rech.siguiente;
      // Un canal de la URL que no es de este dispositivo se ignora: rige el primero.
      if (canalElegido === null || !ficha.canales.some((c) => c.id === canalElegido)) canalElegido = ficha.canales[0]?.id ?? null;
      error = null;
      listo = true;
    } catch (e) {
      if (esCancelacion(e)) return;
      error = mensajeError(e);
    }
  }

  // Dos clics seguidos de rango o canal pueden responder en orden inverso: solo la última petición pedida escribe (12/10).
  let generacion = 0;
  let abortarHistorico: AbortController | null = null; // la petición anterior se cancela, no solo se ignora (revisión del 22/10)
  async function cargarHistorico(conCuadricula = true): Promise<void> {
    if (canalElegido === null) return;
    const pedido = { canal: canalElegido, rango: rangoElegido, res: resElegida, fija: fijaElegida };
    // Con una ventana fija (zoom o a medida), su resolución: la elegida al hacer zoom (la más fina admisible) o, si no, la más fina.
    const v = pedido.fija === null
      ? ventana(pedido.rango, new Date(), pedido.res)
      : { ...pedido.fija, intervalo: resolucion(pedido.res ?? resolucionMasFina(pedido.fija.hasta.getTime() - pedido.fija.desde.getTime())).intervalo };
    // La cuadrícula comparte rango y resolución: un pedido para todos los canales, en paralelo con el del canal en grande. Elegir otro canal
    // no cambia la ventana ni la resolución y no la vuelve a pedir.
    if (conCuadricula) void cargarTodos(v);
    const mia = ++generacion;
    abortarHistorico?.abort();
    const ctl = new AbortController();
    abortarHistorico = ctl;
    cargando = true;
    try {
      const qv = new URLSearchParams({ desde: v.desde.toISOString(), hasta: v.hasta.toISOString() }).toString();
      const [h, cv] = await Promise.all([
        obtener<Historico>(urlHistorico(pedido.canal, v.desde, v.hasta, v.intervalo), ctl.signal),
        // Las condiciones del dispositivo en la ventana, para dibujar las del canal como franjas (D4); si la ruta falla, sin franjas.
        obtener<Condicion[]>(`/condiciones?dispositivo=${encodeURIComponent(id)}&${qv}&limite=${LIMITE_CONDICIONES_VENTANA}`, ctl.signal).catch((e: unknown) => {
          if (esCancelacion(e)) throw e;
          return [] as Condicion[];
        }),
      ]);
      if (mia !== generacion) return;
      historico = h;
      condicionesVentana = cv;
      series = seriesDesdeHistorico(h);
      mostrada = { ...pedido, desde: v.desde, hasta: v.hasta };
      abriendoGrande = false;
      errorHistorico = null;
      void cargarEventos(true);
    } catch (e) {
      if (mia !== generacion) return;
      errorHistorico = mensajeError(e); // la serie anterior se queda: el error se dice, no se dibuja como vacío
    } finally {
      if (mia === generacion) cargando = false;
    }
  }

  // Al reconectar se vuelve a pedir el histórico del rango visible: el canal no guarda cola (docs/19 F4).
  function alEstadoCanal(s: EstadoCanal, motivo?: string): void {
    canal = s;
    enVivoDesde = s === 'en_vivo' ? Date.now() : null;
    if (s === 'en_vivo' && motivo === RECONECTADO) void cargar().then(() => cargarHistorico());
  }

  function alEvento(e: EventoVivo): void {
    if (pausado || d === null) return;
    if (e.tipo !== 'latido' && e.dispositivo_id !== id) return; // el canal viene filtrado, pero no se confía en eso
    if (e.tipo === 'visto') {
      d = { ...d, visto_por_ultima_vez: e.tiempo };
    } else if (e.tipo === 'medicion') {
      d = { ...d, canales: d.canales.map((c) => (c.id === e.canal_id ? { ...c, ultima_medicion: { valor: e.valor, tiempo: e.tiempo, porcentaje: e.porcentaje ?? null } } : c)) };
      llegadas = { ...llegadas, [e.canal_id]: Date.now() };
      // La serie es la del canal dibujado; con una ventana fija es historia (D1): la tarjeta se mueve, el gráfico no.
      if (e.canal_id === mostrada?.canal && mostrada.fija === null) lecturas.agregar({ tiempo: e.tiempo, valor: e.valor });
    } else if (e.tipo === 'condicion') {
      repedirCondiciones.pedir();
    }
  }

  // «Reanudar» vuelve a pedir una vez lo que se muestra, como al reconectar (F4): en pausa los avisos se descartan y, sin esto, lo que
  // llegó mientras tanto no aparecía nunca (docs/19 §4, bloque L, punto 4a; corrección del 13/11/2026).
  function alternarPausa(): void {
    pausado = !pausado;
    if (!pausado) void cargar().then(() => cargarHistorico());
  }

  // La tarjeta o la gráfica pequeña de un canal lo abre en grande. Desde la cuadrícula, la gráfica grande queda arriba: el foco va a ella
  // en cuanto llega su histórico (y con él, la vista), para que tocar una pequeña no parezca no hacer nada.
  function elegirCanal(cid: string, desdeCuadricula = false): void {
    abriendoGrande = !enGrande && mostrada?.canal !== cid;
    enGrande = true;
    canalElegido = cid;
    void cargarHistorico(false);
    if (desdeCuadricula) enfocarGrande = true;
  }
  function cerrarGrande(): void {
    enGrande = false;
    abriendoGrande = false;
    enfocarGrande = false;
  }
  function elegirRango(r: ClaveRango): void {
    rangoElegido = r;
    fijaElegida = null; // un preajuste vuelve a «ahora»
    aMedidaAbierto = false;
    zooms = [];
    resElegida = resolucionValida(r, mostrada?.fija === null ? resElegida : null); // la elegida se conserva si sirve (y no venía de un zoom)
    void cargarHistorico();
  }
  function abrirAMedida(): void {
    const m = mostrada;
    const fin = m?.hasta ?? new Date();
    inicialAMedida = m !== null ? { desde: m.desde, hasta: m.hasta } : { desde: new Date(fin.getTime() - 86_400_000), hasta: fin };
    aperturasAMedida += 1;
    aMedidaAbierto = true;
  }
  // El formulario ya validó (lib/vista.ts): la ventana vale como cualquier otra `fija`, con la resolución que el tablero daría a ese ancho.
  function aplicarAMedida(v: VentanaFija): void {
    zooms = [];
    fijaElegida = v;
    resElegida = resolucionParaVentana(v.hasta.getTime() - v.desde.getTime());
    void cargarHistorico();
  }
  function elegirRes(r: ClaveResolucion | null): void {
    resElegida = resolucionValida(rangoElegido, r);
    void cargarHistorico();
  }
  // Zoom por arrastre (D1): la selección del gráfico (segundos) se vuelve la ventana nueva, con la resolución más fina admisible.
  function zoom(desdeS: number, hastaS: number): void {
    const v = ventanaDeSeleccion(desdeS, hastaS);
    if (v === null) return; // selección sin extremos válidos: no hay zoom
    zooms = [...zooms, { fija: fijaElegida, res: resElegida }];
    fijaElegida = v;
    resElegida = resolucionMasFina(v.hasta.getTime() - v.desde.getTime());
    void cargarHistorico();
  }
  function volverZoom(): void {
    const previo = zooms.at(-1);
    if (previo === undefined) return;
    zooms = zooms.slice(0, -1);
    fijaElegida = previo.fija;
    resElegida = previo.fija === null ? resolucionValida(rangoElegido, previo.res) : previo.res;
    void cargarHistorico();
  }
  // Doble clic y «Volver a ahora»: el rango completo, terminando en ahora, con su resolución automática.
  function rangoCompleto(): void {
    zooms = [];
    aMedidaAbierto = false;
    fijaElegida = null;
    resElegida = null;
    void cargarHistorico();
  }
  // Todos los canales del dispositivo en una sola respuesta (D2), con la misma ventana e intervalo que el pedido del canal en grande: la
  // cuadrícula de la ficha (AE punto 1). Gana la última: un cambio de rango o de resolución cancela el pedido anterior.
  const cargaTodos = ultimaGana();
  async function cargarTodos(v: { desde: Date; hasta: Date; intervalo: string }): Promise<void> {
    const senal = cargaTodos.senal();
    const q = new URLSearchParams({ desde: v.desde.toISOString(), hasta: v.hasta.toISOString(), intervalo: v.intervalo });
    try {
      const h = await obtener<HistoricoDispositivo>(`/dispositivos/${encodeURIComponent(id)}/historico?${q.toString()}`, senal);
      historicoTodos = h;
      ventanaTodos = { desde: v.desde.getTime() / 1000, hasta: v.hasta.getTime() / 1000 };
      errorTodos = null;
    } catch (e) {
      if (esCancelacion(e)) return;
      errorTodos = mensajeError(e); // lo que ya se dibujaba se queda: el error se dice, no se borra la cuadrícula
    }
  }
  // Historial de eventos del rango (D5), por cursor: «Más antiguos» pide la página siguiente con `X-Siguiente`.
  let abortarEventos: AbortController | null = null;
  async function cargarEventos(desdeElPrincipio: boolean): Promise<void> {
    if (mostrada === null) return;
    abortarEventos?.abort();
    const ctl = new AbortController();
    abortarEventos = ctl;
    const q = new URLSearchParams({ desde: mostrada.desde.toISOString(), hasta: mostrada.hasta.toISOString() });
    if (!desdeElPrincipio && eventosSiguiente !== null) q.set('cursor', eventosSiguiente);
    eventosCargando = true;
    try {
      const p = await obtenerPagina<EventoDispositivo>(`/dispositivos/${encodeURIComponent(id)}/eventos?${q.toString()}`, ctl.signal);
      eventos = desdeElPrincipio ? p.filas : [...eventos, ...p.filas];
      eventosSiguiente = p.siguiente;
      errorEventos = null;
    } catch (e) {
      if (esCancelacion(e)) return;
      errorEventos = mensajeError(e);
    } finally {
      if (abortarEventos === ctl) eventosCargando = false;
    }
  }
  // Tramas rechazadas por cursor (D6): «Más antiguas» suma la página siguiente; se muestran agrupadas.
  async function masRechazadas(): Promise<void> {
    if (rechazadasSiguiente === null || rechazadasCargando) return;
    rechazadasCargando = true;
    try {
      const q = new URLSearchParams({ dispositivo: id, limite: '20', cursor: rechazadasSiguiente });
      const p = await obtenerPagina<TramaRechazada>(`/cuarentena?${q.toString()}`);
      rechazadas = [...rechazadas, ...p.filas.filter((t) => !rechazadas.some((x) => x.id === t.id))];
      rechazadasSiguiente = p.siguiente;
    } catch (e) {
      avisoDescarga = avisoDeError(e);
    } finally {
      rechazadasCargando = false;
    }
  }

  // La vista va a la URL (punto 1) cuando cambia lo que el gráfico MUESTRA (incremento 2, punto 2: con error, la URL no se toca). Depende
  // solo de `mostrada` y de `listo`: ni de `d` (los eventos en vivo lo reescriben) ni de las props, que vienen de la URL; si dependiera
  // de ellas, un cambio externo del fragmento lo haría reescribir la vista anterior antes de que el efecto siguiente aplicara la nueva.
  // Desde AE, la URL lleva `canal` solo cuando hay un canal en grande (y el que se ve es el elegido): sin él, la ficha abre con la cuadrícula.
  $effect(() => {
    const m = mostrada;
    const grande = enGrande;
    if (!listo || m === null) return;
    if (grande && m.canal !== untrack(() => canalElegido)) return; // el canal elegido aún no llegó: la URL sigue diciendo lo que se ve
    const f = fragmentoFicha(untrack(() => id), grande ? m.canal : null, m.rango, m.res, m.fija);
    untrack(() => alCambiarVista(f));
  });
  // La URL cambió desde fuera (atrás, un enlace): se reaplica. Si coincide con lo que ya se muestra (la escribió esta misma
  // pantalla), no se hace nada.
  $effect(() => {
    const r = rangoInicial ?? RANGO_POR_DEFECTO;
    const c = canalInicial;
    const fx = fijaInicial;
    const x = fx === null ? resolucionValida(r, resInicial) : resInicial;
    untrack(() => {
      if (!listo || d === null) return;
      // Un `canal` en la URL abre ese canal en grande (uno que no es de este dispositivo se ignora: rige el primero, también en grande);
      // sin `canal`, la cuadrícula sola y el canal elegido no cambia.
      const canalNuevo = c !== null && d.canales.some((k) => k.id === c) ? c : c !== null ? (d.canales[0]?.id ?? null) : (canalElegido ?? d.canales[0]?.id ?? null);
      const mismaFija = (fx === null && fijaElegida === null) || (fx !== null && fijaElegida !== null && fx.desde.getTime() === fijaElegida.desde.getTime() && fx.hasta.getTime() === fijaElegida.hasta.getTime());
      if ((c !== null) !== enGrande) enGrande = c !== null;
      if (r === rangoElegido && canalNuevo === canalElegido && x === resElegida && mismaFija) return;
      rangoElegido = r;
      canalElegido = canalNuevo;
      resElegida = x;
      if (!mismaFija) zooms = [];
      fijaElegida = fx;
      void cargarHistorico();
    });
  });

  // Descarga por fetch con la sesión y un Blob (lib/api.ts, `descargar`; docs/19 §6): nunca un enlace directo a la API, que con la
  // sesión vencida abriría el JSON del 401 en una pestaña. Un 401 lleva al inicio de sesión (manejo central); otro error, al aviso.
  // «Incluir canales retirados» (docs/19 §4 AB, punto 1): sin marcar por omisión; solo se ofrece si el equipo tiene retirados.
  let incluirRetirados = $state(false);
  const retirados = $derived(d?.canales_retirados ?? []);
  async function exportar(ruta: string): Promise<void> {
    if (descargando) return;
    descargando = true;
    avisoDescarga = null;
    try {
      const r = await descargar(ruta, `${d?.id_fisico ?? 'dispositivo'}.csv`);
      avisoDescarga = { tipo: 'exito', texto: `Descargado ${r.nombre} (${r.bytes.toLocaleString('es-CL')} bytes).` };
    } catch (e) {
      // Los mismos avisos que la exportación del sitio (comparten el cupo del servidor desde el 19/11/2026): el 429 por su código, el 503 y
      // el corte a mitad, en llano.
      avisoDescarga = avisoDeExportacion(e);
    } finally {
      descargando = false;
    }
  }

  // La exportación por API alrededor de la última medición (P8; la pantalla es de la Etapa 4): la semana que la precede.
  function urlExportar(tiempo: string): string {
    const hasta = new Date(Date.parse(tiempo) + 1000);
    const q = new URLSearchParams({ formato: 'csv', desde: new Date(hasta.getTime() - 7 * 86_400_000).toISOString(), hasta: hasta.toISOString() });
    return `/dispositivos/${encodeURIComponent(id)}/exportar?${q.toString()}`;
  }
  // «Descargar CSV de este rango» (incremento 2, punto 6): la ventana que el gráfico muestra, tal cual. Se descarga con
  // `descargar()` (fetch con la sesión y un Blob, §6), no con un enlace a la API; no es la pantalla P8 (Etapa 4).
  function urlExportarVentana(desde: Date, hasta: Date): string {
    const q = new URLSearchParams({ formato: 'csv', desde: desde.toISOString(), hasta: hasta.toISOString() });
    if (incluirRetirados && retirados.length > 0) q.set('retirados', 'si');
    return `/dispositivos/${encodeURIComponent(id)}/exportar?${q.toString()}`;
  }
  // P3b con este dispositivo marcado y la magnitud del canal visible (incremento 2, punto 5).
  function irAComparar(): void {
    recordarMarcados([id]);
  }

  onMount(() => {
    void cargar().then(() => cargarHistorico());
    const reloj = setInterval(() => (ahora = new Date()), 10_000);
    const c = abrirCanal(`/eventos?dispositivo=${encodeURIComponent(id)}`, alEvento, alEstadoCanal);
    return () => {
      clearInterval(reloj);
      carga.cancelar();
      abortarHistorico?.abort();
      cargaTodos.cancelar();
      abortarEventos?.abort();
      repedirCondiciones.cancelar();
      lecturas.cancelar();
      c.cerrar();
    };
  });
</script>

<p><a href="#/inventario">← Inventario</a></p>
{#if error !== null}
  <p class="error" role="alert">{error}</p>
{:else if d === null || estado === null}
  <p class="vacio">Cargando…</p>
{:else}
  <header class="ficha-cabecera">
    <h2>{d.nombre} <span class="estado {estado}" data-estado={estado}>{ROTULO[estado]}</span></h2>
    <p class="vivo {canal}" data-canal={canal}>
      <span data-en-vivo>en vivo: {canal === 'en_vivo' ? (pausado ? 'en pausa' : sinLecturas ? 'conectado, sin lecturas' : 'conectado') : canal === 'conectando' ? 'conectando…' : 'reconectando'}</span>
      {#if canalActual !== null}
        <span data-ultima-lectura title={canalActual.ultima_medicion === null ? '' : horaLocal(canalActual.ultima_medicion.tiempo, d.zona_horaria)}>
          · última lectura {canalActual.ultima_medicion === null ? 'ninguna aún' : haceSegundos(canalActual.ultima_medicion.tiempo, ahora)}
        </span>
      {/if}
      <Boton etiqueta={pausado ? 'Reanudar' : 'Pausar'} icono={pausado ? 'reanudar' : 'pausa'} presionado={pausado}
        ayuda={pausado ? 'Vuelve a pedir la ficha y el gráfico, y sigue con las lecturas en vivo' : 'Congela las lecturas en vivo de esta ficha; el gráfico y las tarjetas dejan de moverse'}
        onclick={alternarPausa} data-pausar />
      {#if mostrada !== null && mostrada.fija !== null}
        <!-- Ventana que no termina en «ahora» (D1): es historia; el vivo no le agrega puntos -->
        <span data-rango-fijo>· rango fijo</span>
        <Boton etiqueta="Volver a ahora" variante="discreto" ayuda="Vuelve al rango completo que termina ahora, con las lecturas en vivo" onclick={rangoCompleto} data-volver-a-ahora />
      {/if}
    </p>
    <p class="vivo" data-intervalo>
      {#if d.intervalo_observado_s === null}
        intervalo observado: sin datos suficientes (esperado {duracion(d.intervalo_esperado_s)})
      {:else}
        reporta cada ≈ {duracion(d.intervalo_observado_s)} (esperado {duracion(d.intervalo_esperado_s)}){#if avisoIntervalo !== null}; <strong data-aviso-intervalo>{avisoIntervalo}</strong>{/if}
      {/if}
    </p>
    {#if callados.size > 0}
      <p class="aviso" data-callados>{callados.size === 1 ? '1 canal callado' : `${callados.size} canales callados`}: el equipo reporta, pero sin lecturas de esa magnitud dentro de 2 × su intervalo esperado</p>
    {/if}
    <div class="zona-sitio"><ZonaSitio zona={d.zona_horaria} /></div>
    {#if estado === 'esperando' && d.espera_hasta !== null}
      <!-- docs/19 §2 y §4, P: desde cuándo espera y cuándo pasaría a «Sin señal», en la zona del sitio (el UTC al pasar el cursor) -->
      <p class="vivo" data-espera>
        Esperando primera trama desde el <span title={horaLocal(d.en_servicio_desde, d.zona_horaria)}>{fechaHora(d.en_servicio_desde, d.zona_horaria)}</span>
        (pasa a «Sin señal» el <span title={horaLocal(d.espera_hasta, d.zona_horaria)}>{fechaHora(d.espera_hasta, d.zona_horaria)}</span>)
      </p>
    {:else if d.estado === 'activo' && d.visto_por_ultima_vez === null && d.espera_hasta !== null}
      <p class="vivo" data-espera-vencida>
        Nunca envió una trama: el plazo de su primera trama venció el <span title={horaLocal(d.espera_hasta, d.zona_horaria)}>{fechaHora(d.espera_hasta, d.zona_horaria)}</span>
      </p>
    {/if}
    {#if abiertas.length > 0}
      <!-- AE punto 2: una condición abierta se lee sin abrir nada; el bloque «Condiciones» además nace abierto -->
      <p class="aviso" data-condiciones-abiertas>{abiertas.length === 1 ? '1 condición abierta' : `${abiertas.length} condiciones abiertas`}: {[...new Set(abiertas.map((c) => rotuloCondicion(c.tipo)))].join(', ')}</p>
    {/if}
    {#if relojDesviado !== null}
      <p class="error" role="status" data-reloj-desviado>
        Reloj de pasarela desviado: las mediciones se fechan al llegar · <span title={horaLocal(relojDesviado.abierta_en, d.zona_horaria)}>{haceCuanto(relojDesviado.abierta_en, ahora)}</span>
      </p>
    {/if}
  </header>
  {#if puedeEn(sesion, 'configurar', d.sitio_codigo) && d.estado !== 'baja'}
    <!-- P6 (docs/19 §4, tablero v2, E): desde la ficha, para quien puede configurar en el sitio -->
    <p><a href={`#/dispositivos/${d.id}/configurar`} data-ir-configurar>Configurar el dispositivo y sus umbrales</a></p>
  {/if}
  <h3>Canales</h3>
  {#if d.canales.length === 0}
    <p class="vacio">Sin canales: este dispositivo no declara magnitudes todavía.</p>
  {:else}
    <ul class="canales">
      {#each d.canales as c (c.id)}
        <li>
          <button type="button" class="canal {claseDeMagnitud(c.magnitud)}" class:callado={callados.has(c.id)} aria-pressed={enGrande && c.id === canalElegido} onclick={() => elegirCanal(c.id)} data-canal-id={c.id}>
            <strong>{c.magnitud_nombre}{c.etiqueta === null ? '' : ` · ${c.etiqueta}`}</strong>
            <span class="lectura" data-ultima>{valorDe(c.ultima_medicion?.valor ?? null, c.unidad, c.magnitud)}</span>
            <!-- «es un número», no «no es null»: un evento sin el campo (un backend anterior) no debe romper la tarjeta -->
            {#if typeof c.ultima_medicion?.porcentaje === 'number'}
              <span class="porcentaje" data-porcentaje>{c.ultima_medicion.porcentaje.toLocaleString('es-CL')} % según su calibración</span>
            {/if}
            <span class="vivo">{c.ultima_medicion === null ? 'sin lecturas' : haceCuanto(c.ultima_medicion.tiempo, ahora)}{#if callados.has(c.id)}{' · '}<strong data-callado>callado</strong>{/if}</span>
            {#if c.reglas !== null && c.reglas.length > 0}
              {@const k = conversion(c.unidad, unidades, c.magnitud)}
              <span class="reglas">umbrales: {c.reglas.map((r) => `${valorDe(r.umbral_bajo, c.unidad, c.magnitud)} a ${valorDe(r.umbral_alto, c.unidad, c.magnitud)} (histéresis ${formatearValor(k.desdeBase(r.histeresis ?? 0) - k.desdeBase(0), k.simbolo)})`).join('; ')}</span>
            {:else}
              <span class="reglas">sin umbrales</span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if retirados.length > 0}
    <!-- docs/19 §4 AB, punto 6: los canales retirados no se dibujan; una línea discreta dice cuáles y dónde se vuelven a ofrecer -->
    <p class="vivo" data-canales-retirados>{retirados.length === 1 ? '1 magnitud retirada' : `${retirados.length} magnitudes retiradas`} ({retirados.map((c) => c.nombre).join(', ')}):
      {#if puedeEn(sesion, 'configurar', d.sitio_codigo) && d.estado !== 'baja'}se vuelve a ofrecer en <a href={`#/dispositivos/${d.id}/configurar`} data-ir-retiradas>Configurar</a>{:else}quien configura el equipo puede volver a ofrecerla{/if}</p>
  {/if}

  {#if canalActual !== null}
    <!-- Rango y resolución (incremento 2, puntos 2 y 4): mientras llega el histórico, el grupo queda ocupado y el texto dice «cargando…» -->
    <div class="filtros" role="group" aria-label="Rango del gráfico" aria-busy={cargando} data-cargando={cargando}>
      <SelectorRango rango={fijaElegida === null ? rangoElegido : null} res={resElegida} alElegirRango={elegirRango} alElegirRes={elegirRes} />
      <Boton etiqueta="A medida" presionado={fijaElegida !== null} ayuda="Elige la fecha y la hora de inicio y de fin, en la hora del sitio" onclick={abrirAMedida} data-a-medida />
      {#if zooms.length > 0}<Boton etiqueta="Volver" ayuda="Deshace el último zoom" onclick={volverZoom} data-volver-zoom />{/if}
      {#if enGrande && tieneMinMax}<Boton etiqueta="Mostrar mín–máx" presionado={mostrarMinMax} ayuda="Dibuja, alrededor del promedio, la banda entre el mínimo y el máximo de cada intervalo" onclick={() => (mostrarMinMax = !mostrarMinMax)} data-min-max />{/if}
      {#if cargando}
        <span class="vivo" data-cargando-texto>cargando…</span>
      {:else if historico !== null}
        <span class="vivo" data-historico>{enGrande ? `${historico.puntos} puntos, ` : ''}promedio por {rotuloIntervalo(historico.intervalo)}{enGrande && mostrada?.fija === null ? '; en vivo, cada lectura aparte' : ''}{#if mostrada !== null && mostrada.fija !== null}; del {fechaHora(mostrada.desde.toISOString(), d.zona_horaria)} al {fechaHora(mostrada.hasta.toISOString(), d.zona_horaria)}{/if}</span>
      {/if}
      {#if enGrande}<span class="vivo">Arrastra sobre el gráfico para acercar; doble clic para el rango completo.</span>{/if}
      <a href={fragmentoComparar([id], canalActual.magnitud, rangoElegido, resElegida)} onclick={irAComparar} data-ir-comparar>Comparar con otros dispositivos</a>
    </div>
    {#if aMedidaAbierto && inicialAMedida !== null}
      {#key aperturasAMedida}<FormularioAMedida zona={d.zona_horaria} inicial={inicialAMedida} idBase="a-medida-ficha" alAplicar={aplicarAMedida} />{/key}
    {/if}
    {#if errorHistorico !== null}
      <p class="error" role="alert">{errorHistorico} <Boton etiqueta="Reintentar" onclick={() => void cargarHistorico()} data-reintentar /></p>
    {/if}
    {#if enGrande && !abriendoGrande && canalMostrado !== null && mostrada !== null && historico !== null && historico.puntos === 0 && series[0].length === 0}
      {#if canalMostrado.ultima_medicion === null}
        <p class="vacio" data-rango-vacio>Sin mediciones en este rango.</p>
      {:else}
        <!-- Un rango sin datos lo dice y lleva al dato (incremento 1, punto 2); nunca se amplía solo: el rango cambia con el clic -->
        <p class="vacio" data-rango-vacio>
          Sin mediciones en este rango; la última es de {haceCuanto(canalMostrado.ultima_medicion.tiempo, ahora)}
          (<span title={horaLocal(canalMostrado.ultima_medicion.tiempo, d.zona_horaria)}>{fechaHora(canalMostrado.ultima_medicion.tiempo, d.zona_horaria)}</span>).
          {#if rangoConLaUltima === null}
            El panel no dibuja más de 30 días: para verla, exporta sus mediciones.
            <Boton etiqueta="Exportar la semana de la última medición" cargando={descargando} etiquetaCargando="Descargando…" motivoDesactivado={motivoExportar}
              onclick={() => canalMostrado?.ultima_medicion && void exportar(urlExportar(canalMostrado.ultima_medicion.tiempo))} data-exportar-ultima />
          {:else if rangoConLaUltima !== mostrada.rango}
            <Boton etiqueta="Ver la última medición" onclick={() => rangoConLaUltima !== null && elegirRango(rangoConLaUltima)} data-ver-ultima />
            <span class="vivo">({datosRango(rangoConLaUltima).rotulo})</span>
          {/if}
        </p>
      {/if}
    {/if}
    {#if enGrande && !abriendoGrande && canalMostrado !== null && mostrada !== null}
     <!-- La gráfica de un canal «en grande» (AE punto 1): la de siempre, sobre la cuadrícula; el foco llega aquí al tocar una pequeña -->
     <section class="grafico-grande" aria-label={`${canalMostrado.magnitud_nombre} en grande`} tabindex="-1" bind:this={zonaGrande} data-grafico-grande>
      <p><Boton etiqueta="Volver a las gráficas pequeñas" variante="discreto" ayuda="Oculta la gráfica grande y deja solo la cuadrícula" onclick={cerrarGrande} data-cerrar-grande /></p>
      <!-- {#key}: el gráfico se crea una vez por canal DIBUJADO; al llegar el histórico de otro canal se recrea con su título y unidad -->
      {#key `${canalMostrado.id}|${mostrarMinMax}|${conv?.simbolo}`}
        <Grafico tituloVisible series={datosGrafico} unidad={conv?.simbolo ?? canalMostrado.unidad} zona={d.zona_horaria} titulo={`${canalMostrado.magnitud_nombre} (${conv?.simbolo ?? canalMostrado.unidad})`} ventana={ventanaGrafico}
          lineas={mostrarMinMax ? [
            { label: 'promedio', stroke: colores[0]!, width: 2 },
            { label: 'lectura actual', stroke: colores[1]!, width: 0, puntos: true },
            { label: 'mínimo', stroke: colores[0]!, width: 0 },
            { label: 'máximo', stroke: colores[0]!, width: 0 },
          ] : null}
          banda={mostrarMinMax ? { alta: 4, baja: 3, color: colores[0]! } : null}
          umbrales={umbralesDibujados.lineas} histeresis={umbralesDibujados.bandas} {franjas}
          alSeleccionar={zoom} alDobleClic={rangoCompleto} sincronizar={`ficha-${id}`} />
      {/key}
      {#if condicionesVentana.length >= LIMITE_CONDICIONES_VENTANA}
        <Aviso tipo="info" texto={`Se muestran las ${LIMITE_CONDICIONES_VENTANA} condiciones más recientes de esta ventana: acorta el rango para ver las anteriores.`} />
      {/if}
      {#if franjas.length > 0}
        <p class="vivo" data-franjas-texto>En la ventana: {franjas.map((f) => f.etiqueta).join(', ')} (franjas sombreadas).</p>
      {/if}
      <!-- Lo que el rango ya sabe (incremento 2, punto 6): sobre los promedios recibidos, y así se nombra -->
      <p class="resumen-rango vivo">
        {#if resumen !== null}
          <span data-resumen-rango>en este rango: mín {valorDe(resumen.min, canalMostrado.unidad, canalMostrado.magnitud, decimalesResumen)} · máx {valorDe(resumen.max, canalMostrado.unidad, canalMostrado.magnitud, decimalesResumen)} · promedio de los {resumen.n} promedios dibujados {valorDe(resumen.promedio, canalMostrado.unidad, canalMostrado.magnitud, decimalesResumen)}</span>
        {/if}
      </p>
     </section>
    {/if}
    <CuadriculaCanales canales={d.canales} historico={historicoTodos} error={errorTodos} ventana={ventanaTodos} {unidades} zona={d.zona_horaria} sincronizar={`ficha-${id}`}
      alElegir={(cid) => elegirCanal(cid, true)} alReintentar={() => void cargarHistorico()} />
  {/if}
  <!-- Lo secundario, plegado (docs/19 §4 AE, puntos 2 y 4): cada bloque con su título y un resumen de una línea; lo que se abrió o cerró se
       recuerda en este navegador (por bloque). Nada esencial queda solo aquí dentro: el estado, «en vivo», la última lectura, el aviso de
       intervalo y las condiciones abiertas se leen arriba. -->
  {#if avisoDescarga !== null}<Aviso tipo={avisoDescarga.tipo} texto={avisoDescarga.texto} alCerrar={() => (avisoDescarga = null)} />{/if}

  <Plegable clave="ficha-condiciones" titulo="Condiciones" resumen={resumenCondiciones(condiciones.length, abiertas.length)} abiertoPorOmision={abiertas.length > 0}>
    {#if condiciones.length === 0}
      <p class="vacio">Sin condiciones registradas.</p>
    {:else}
      <div class="tabla">
        <table>
          <thead><tr><th scope="col">Tipo</th><th scope="col">Magnitud</th><th scope="col">Abierta</th><th scope="col">Duración</th><th scope="col">Estado</th></tr></thead>
          <tbody>
            {#each ordenadas as c (c.id)}
              <tr data-condicion={c.cerrada_en === null ? 'abierta' : 'cerrada'}>
                <td>{rotuloCondicion(c.tipo)}</td>
                <td>{c.magnitud ?? '—'}</td>
                <td title={horaLocal(c.abierta_en, d.zona_horaria)}>{haceCuanto(c.abierta_en, ahora)}</td>
                <td>{Math.round(c.duracion_s / 60)} min</td>
                <td>{c.cerrada_en === null ? 'abierta' : 'cerrada'}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </Plegable>

  <Plegable clave="ficha-eventos" titulo="Eventos del rango" resumen={resumenEventos(eventos.length, eventosSiguiente !== null, errorEventos !== null ? 'error' : eventosCargando ? 'cargando' : 'listo')}>
    {#if errorEventos !== null}
      <p class="error" role="alert" data-error-eventos>{errorEventos} <Boton etiqueta="Reintentar" onclick={() => void cargarEventos(true)} /></p>
    {:else if eventos.length === 0}
      <p class="vacio" data-eventos-vacio>{eventosCargando ? 'Cargando…' : 'Sin eventos en este rango (altas, cambios de configuración, mantenimiento).'}</p>
    {:else}
      <ul class="eventos" data-eventos>
        {#each eventos as e (e.id)}
          <li data-evento={e.id}><span title={horaLocal(e.ocurrido_en, d.zona_horaria)}>{fechaHora(e.ocurrido_en, d.zona_horaria)}</span> · {textoEvento(e)}{#if e.usuario !== null}{' '}· {verboAutor(e)} por <Persona persona={e.usuario} />{/if}</li>
        {/each}
      </ul>
      {#if eventosSiguiente !== null}
        <Boton etiqueta="Más antiguos" cargando={eventosCargando} etiquetaCargando="Cargando…" onclick={() => void cargarEventos(false)} data-eventos-mas />
      {/if}
    {/if}
  </Plegable>

  <Plegable clave="ficha-rechazadas" titulo="Tramas rechazadas" resumen={resumenRechazadas(rechazadas.length, rechazadasSiguiente !== null)}>
    {#if rechazadas.length === 0}
      <p class="vacio">Ninguna trama de este dispositivo fue a cuarentena.</p>
    {:else}
      <!-- Agrupadas (D6): filas iguales (motivo y detalle) una vez, con «× N» y la última; la trama cruda es la de la última -->
      <ul class="rechazadas">
        {#each rechazadasAgrupadas as g (g.clave)}
          <li data-grupo-rechazadas={g.n}>
            <span title={horaLocal(g.ultima.recibido_en, d.zona_horaria)}>{haceCuanto(g.ultima.recibido_en, ahora)}</span> · <strong>{rotuloMotivo(g.motivo)}</strong>
            {#if g.detalle !== null}· {g.detalle}{/if}
            {#if g.n > 1}<strong data-veces>× {g.n}</strong> <span class="vivo">(la última)</span>{/if}
            {#if g.ultima.payload !== null}
              <details><summary>trama ({g.ultima.payload_formato ?? 'texto'})</summary><pre>{g.ultima.payload}</pre></details>
            {/if}
          </li>
        {/each}
      </ul>
      {#if rechazadasSiguiente !== null}
        <Boton etiqueta="Más antiguas" cargando={rechazadasCargando} etiquetaCargando="Cargando…" onclick={() => void masRechazadas()} data-rechazadas-mas />
      {/if}
    {/if}
  </Plegable>

  {#if d.estado !== 'baja'}
    <!-- docs/19 §4 AA, punto 6: lo que sus tramas traen y no guarda; solo con «escribir» (el componente lo decide) -->
    <TramaSinGuardar plegable dispositivoId={d.id} sitioCodigo={d.sitio_codigo} {sesion} administraCatalogo={sesion !== null && (sesion.sistema || sesion.administrador_sistema === true)} zona={d.zona_horaria} alAgregar={() => void cargar()} />
  {/if}

  <Plegable clave="ficha-identificacion" titulo="Identificación y registro" resumen={resumenIdentificacion(d)}>
    <dl class="identidad">
      <div><dt>Identificador</dt><dd><code>{d.id_fisico}</code></dd></div>
      <div><dt>Vía · formato</dt><dd>{d.via} · {d.formato}</dd></div>
      <div><dt>Sitio · zona</dt><dd>{d.sitio} · {d.zona}</dd></div>
      <div><dt>Intervalo esperado</dt><dd>{duracion(d.intervalo_esperado_s)}</dd></div>
      <div><dt>Última trama</dt><dd title={d.visto_por_ultima_vez === null ? '' : horaLocal(d.visto_por_ultima_vez, d.zona_horaria)}>{haceCuanto(d.visto_por_ultima_vez, ahora)}</dd></div>
      <div><dt>Registrado</dt><dd title={horaLocal(d.creado_en, d.zona_horaria)}>{haceCuanto(d.creado_en, ahora)}</dd></div>
      <div><dt>En servicio desde</dt><dd title={horaLocal(d.en_servicio_desde, d.zona_horaria)} data-en-servicio>{haceCuanto(d.en_servicio_desde, ahora)}</dd></div>
    </dl>
  </Plegable>

  <!-- Nace abierto: las pruebas de navegador (e2e/sesion.mjs, e2e/exportar.mjs) buscan estos controles al abrir la ficha; la persona puede plegarlo y se recuerda -->
  <Plegable clave="ficha-exportar" titulo="Exportar" resumen={puedeExportarEn(sesion, d.sitio_codigo) ? 'CSV del rango y todo el sitio' : 'CSV del rango'} abiertoPorOmision>
    {#if puedeExportarEn(sesion, d.sitio_codigo)}
      <!-- P8 (docs/19 §4, R, punto 6): todo el sitio del dispositivo, con mediciones, tramas y eventos -->
      <p><a href={fragmentoExportar(d.sitio_codigo)} data-exportar-sitio>Exportar todo el sitio</a></p>
    {/if}
    {#if mostrada !== null}
      {#if retirados.length > 0}
        <label class="marcar"><input type="checkbox" bind:checked={incluirRetirados} data-incluir-retirados /> Incluir canales retirados ({retirados.map((c) => c.nombre).join(', ')})</label>
      {/if}
      <p>
        <Boton etiqueta="Descargar CSV de este rango" etiquetaCargando="Descargando…" cargando={descargando} motivoDesactivado={motivoExportar}
          ayuda="Las mediciones crudas de la ventana que muestra el gráfico, en CSV (coma y punto decimal)"
          onclick={() => mostrada !== null && void exportar(urlExportarVentana(mostrada.desde, mostrada.hasta))} data-csv-rango />

      </p>
    {/if}
  </Plegable>
{/if}
