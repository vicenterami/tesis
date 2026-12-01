<script lang="ts">
  // P6 Configurar (docs/19 §4, tablero v2, E; flujo F2; HU-06, HU-13, RF-14): el dispositivo (nombre, estado, intervalo esperado, zona
  // dentro del sitio) y, por canal, la etiqueta y sus reglas (umbral alto, bajo, histéresis y retardo de activación). Reglas de la pantalla:
  //  - validación en vivo con la MISMA función que arma el cuerpo (lib/configurar.ts, espejo de la del servidor), el error junto al campo;
  //  - bloqueo optimista: cada guardado lleva el `actualizado_en` leído; un 409 dice «alguien lo cambió a las HH:MM: recarga» con el
  //    botón «Recargar» y no pisa nada (lo escrito queda en el formulario hasta recargar);
  //  - nunca optimista en pantalla: lo guardado se muestra cuando el servidor responde, con el botón en «Guardando…»;
  //  - «Agregar una magnitud» (docs/19 §4 AA, punto 3): un canal más del catálogo, sin tocar lo que se edita en los demás canales; con la
  //    casilla «Rellenar…» (sin marcar) o con el botón de cada magnitud que ya guarda, se rellena desde las tramas retenidas (docs/19 §4 AB, punto 4);
  //  - «Retirar», «Volver a ofrecer» y «Borrar» una magnitud (docs/19 §4 AB, puntos 1 a 3): retirar y borrar piden confirmación en la misma fila, con
  //    sus consecuencias escritas, y la pantalla cambia cuando el servidor responde (retirar cierra alertas; borrar no se deshace);
  //  - los umbrales se escriben en la unidad en que se guardan (la del catálogo, escrita al lado): convertirlos a la preferencia de la
  //    persona sumaría un redondeo a cada guardado (decidido al implementar, 11/11/2026).
  import { onMount, tick } from 'svelte';
  import Aviso from './Aviso.svelte';
  import Boton from './Boton.svelte';
  import CredencialUnaVez from './CredencialUnaVez.svelte';
  import TramaSinGuardar from './TramaSinGuardar.svelte';
  import { ErrorApi, alPerderSesion, esCancelacion, obtener, pedir, ultimaGana } from './lib/api';
  import { avisoDeError, type DatosAviso } from './lib/avisos';
  import {
    MOTIVO_LORAWAN, avisoDeBaja, avisoDeRotacion, reintentableRotar, textoBajaHecha, textoConfirmarBaja, textoConfirmarRotar,
    type RespuestaBaja, type RespuestaRotacion,
  } from './lib/credencial-baja';
  import {
    avisoDeCanal, hayQueRecargar, pedirBorrado, pedirRetiro, textoConfirmarBorrado, textoConfirmarRetiro, textoConserva, textoRetirada, textoRetiradoEn,
  } from './lib/canales';
  import { avisoDeRelleno, cuerpoCanal, hayMas, pedirCanal, textoRelleno, type AvisoRelleno, type RespuestaCanal } from './lib/relleno';
  import {
    ESTADOS_CONFIGURABLES, MAX_REGLAS, REGLA_NUEVA, reglaSugerida, cuerpoDispositivo, cuerpoReglas, erroresDeDispositivo, erroresPorCampo, formularioDe,
    horaDelConflicto, motivoDe, reglasDe, validarReglas, type ErrorCampo, type FormularioDispositivo, type ReglaFormulario,
  } from './lib/configurar';
  import type { CanalFicha, CanalRetirado, DispositivoFicha, ReglaUmbral, Sitio } from './lib/modelo';
  import { puedeEn, type Sesion } from './lib/sesion';
  import { simbolo } from './lib/unidades';
  import { fragmentoFicha } from './lib/vista';
  import { textoSugerido, type Magnitud } from './lib/catalogo';

  let { id, sesion = null, sitios = null }: { id: string; sesion?: Sesion | null; sitios?: Sitio[] | null } = $props();
  const uid = $props.id();

  let d = $state<DispositivoFicha | null>(null);
  let error = $state<string | null>(null);
  let form = $state<FormularioDispositivo>({ nombre: '', estado: 'activo', intervalo: '', zona_id: '' });
  let erroresServidor = $state<ErrorCampo[]>([]);
  let guardando = $state(false);
  let aviso = $state<DatosAviso | null>(null);
  // Por canal: la etiqueta y las reglas que se editan, los errores del servidor y el aviso propio.
  let canales = $state<Record<string, { etiqueta: string; reglas: ReglaFormulario[]; servidor: ErrorCampo[]; guardando: boolean; aviso: DatosAviso | null }>>({});
  let confirmando = $state<'rotar' | 'baja' | null>(null);
  let credencialOBaja = $state<'rotar' | 'baja' | null>(null);
  let credencialNueva = $state<RespuestaRotacion | null>(null); // en memoria hasta «Ya la cargué», salir de la pantalla o perder la sesión
  let avisoCredencial = $state<(DatosAviso & { accion?: { etiqueta: string; alHacer: () => void } }) | null>(null);
  const carga = ultimaGana();
  // El catálogo de magnitudes, solo para «Usar el sugerido» (docs/19 §4, T, punto 8): cualquier sesión puede leerlo; si falla, el botón no aparece.
  let catalogo = $state<Magnitud[]>([]);
  const cargaCatalogo = ultimaGana();
  const sugeridaDe = (magnitud: string): Magnitud | null => {
    const m = catalogo.find((x) => x.codigo === magnitud);
    return m !== undefined && reglaSugerida(m) !== null ? m : null;
  };

  async function cargar(): Promise<void> {
    try {
      const x = await obtener<DispositivoFicha>(`/dispositivos/${encodeURIComponent(id)}`, carga.senal());
      d = x;
      error = null;
      form = formularioDe(x);
      erroresServidor = [];
      canales = Object.fromEntries(x.canales.map((c) => [c.id, { etiqueta: c.etiqueta ?? '', reglas: reglasDe(c), servidor: [], guardando: false, aviso: null }]));
    } catch (e) {
      if (esCancelacion(e)) return;
      error = avisoDeError(e).texto;
    }
  }
  // La credencial nueva solo vive en memoria: se olvida al salir de la pantalla y al perder la sesión (como la del alta).
  onMount(() => {
    void cargar();
    obtener<Magnitud[]>('/magnitudes', cargaCatalogo.senal()).then((m) => (catalogo = m), () => undefined);
    const dejar = alPerderSesion((m) => { if (m === 'sin_sesion') credencialNueva = null; });
    return () => { carga.cancelar(); cargaCatalogo.cancelar(); dejar(); credencialNueva = null; };
  });

  // Una zona retirada no recibe dispositivos (migración 28); la actual se sigue mostrando aunque lo esté.
  const zonas = $derived((sitios?.find((s) => s.codigo === d?.sitio_codigo)?.zonas ?? (d === null ? [] : [{ id: d.zona_id, nombre: d.zona }]))
    .filter((z) => z.activo !== false || z.id === d?.zona_id));
  const motivoPermiso = $derived(d === null || puedeEn(sesion, 'configurar', d.sitio_codigo) ? null : 'configurar exige el perfil de operador técnico o de administrador en este sitio');
  const erroresVivos = $derived(erroresDeDispositivo(form));
  const errores = $derived([...erroresVivos, ...erroresServidor]);
  const cuerpo = $derived(d === null || d.actualizado_en === undefined ? null : cuerpoDispositivo(d as DispositivoFicha & { actualizado_en: string }, form));
  const motivoGuardar = $derived(motivoPermiso ?? (d?.estado === 'baja' ? 'está dado de baja: no se configura' : erroresVivos[0] ? `${erroresVivos[0].campo}: ${erroresVivos[0].motivo}` : cuerpo === null ? 'sin cambios' : null));

  // 409 (bloqueo optimista) y 400 (por campo), iguales en las dos partes del formulario.
  function avisoDeGuardado(e: unknown, zona: string): DatosAviso {
    if (e instanceof ErrorApi && e.codigo === 409) {
      const hora = horaDelConflicto(e, zona);
      return { tipo: 'conflicto', texto: `Alguien lo cambió${hora === null ? '' : ` a las ${hora}`} entretanto: recarga para ver el valor nuevo. No se guardó nada de lo tuyo.` };
    }
    return avisoDeError(e);
  }

  async function guardarDispositivo(ev: SubmitEvent): Promise<void> {
    ev.preventDefault();
    if (d === null || cuerpo === null || motivoGuardar !== null || guardando) return;
    guardando = true;
    aviso = null;
    erroresServidor = [];
    try {
      const x = await pedir<DispositivoFicha>('PATCH', `/dispositivos/${encodeURIComponent(id)}`, { cuerpo });
      // Lo guardado llega del servidor (nunca optimista): la ficha nueva, con su actualizado_en; las reglas en edición no se tocan.
      d = { ...x, canales: d.canales.map((c) => x.canales.find((k) => k.id === c.id) ?? c) };
      form = formularioDe(x);
      aviso = { tipo: 'exito', texto: 'Dispositivo guardado.' };
    } catch (e) {
      erroresServidor = erroresPorCampo(e);
      aviso = avisoDeGuardado(e, d.zona_horaria);
    } finally {
      guardando = false;
    }
  }

  function validacionCanal(c: CanalFicha) {
    const k = canales[c.id];
    return k === undefined ? { errores: [] as ErrorCampo[] } : validarReglas(k.etiqueta, k.reglas);
  }
  async function guardarReglas(c: CanalFicha): Promise<void> {
    const k = canales[c.id];
    if (k === undefined || d === null || c.actualizado_en === undefined || k.guardando) return;
    const { cuerpo: cr, errores: ec } = cuerpoReglas(c.actualizado_en, k.etiqueta, k.reglas);
    if (cr === null || ec.length > 0) return;
    k.guardando = true;
    k.aviso = null;
    k.servidor = [];
    try {
      const r = await pedir<{ id: string; etiqueta: string | null; actualizado_en: string; reglas: ReglaUmbral[] }>('PUT', `/canales/${encodeURIComponent(c.id)}/reglas`, { cuerpo: cr });
      // Las reglas vigentes que devuelve el servidor, con sus ids: la próxima edición las empareja por id.
      d = { ...d, canales: d.canales.map((x) => (x.id === c.id ? { ...x, etiqueta: r.etiqueta, reglas: r.reglas, actualizado_en: r.actualizado_en } : x)) };
      const nuevo = d.canales.find((x) => x.id === c.id)!;
      canales[c.id] = { etiqueta: nuevo.etiqueta ?? '', reglas: reglasDe(nuevo), servidor: [], guardando: false, aviso: { tipo: 'exito', texto: 'Reglas guardadas: rigen desde la próxima trama.' } };
    } catch (e) {
      k.guardando = false;
      // Otra persona retiró el canal entretanto (409 `canal_retirado`): el editor ya no corresponde; se dice en la sección y se relee (docs/19 §4 AB, punto 1).
      if (e instanceof ErrorApi && e.codigo === 409 && e.cuerpo.codigo === 'canal_retirado') {
        await alFallar(e);
        return;
      }
      k.servidor = erroresPorCampo(e);
      k.aviso = avisoDeGuardado(e, d.zona_horaria);
    }
  }
  const quitarRegla = (cid: string, i: number): void => {
    canales[cid]!.reglas = canales[cid]!.reglas.filter((_, j) => j !== i);
  };
  const agregarRegla = (cid: string): void => {
    canales[cid]!.reglas = [...canales[cid]!.reglas, { ...REGLA_NUEVA }];
  };
  const usarSugerido = (cid: string, m: Magnitud): void => {
    const r = reglaSugerida(m);
    if (r !== null) canales[cid]!.reglas = [...canales[cid]!.reglas, r];
  };
  // «Agregar una magnitud» (docs/19 §4 AA, punto 3; acción `escribir`): las del catálogo que el equipo aún no tiene. Lo guardado llega del
  // servidor; la ficha se relee y solo se suman los canales nuevos al formulario (lo que se edita en los demás no se pierde).
  let nuevaMagnitud = $state('');
  let rellenarAlAgregar = $state(false); // sin marcar por omisión (docs/19 §4 AB, punto 4)
  let agregando = $state(false);
  let rellenando = $state<string | null>(null); // la magnitud que se está rellenando desde su botón o desde «Seguir rellenando»
  let avisoMagnitud = $state<AvisoRelleno | null>(null);
  // Una magnitud retirada no se ofrece como nueva: elegirla es volver a ofrecerla, y eso se hace en «Retiradas» (docs/19 §4 AB, punto 2).
  const retirados = $derived(d?.canales_retirados ?? []);
  const disponibles = $derived(d === null ? [] : catalogo.filter((m) => !d!.canales.some((c) => c.magnitud === m.codigo) && !retirados.some((c) => c.magnitud === m.codigo)));
  const motivoEscribir = $derived(d === null || puedeEn(sesion, 'escribir', d.sitio_codigo) ? null : 'agregar una magnitud exige el perfil de operador técnico o de administrador en este sitio');
  const motivoAgregar = $derived(motivoEscribir ?? (d?.estado === 'baja' ? 'está dado de baja' : nuevaMagnitud === '' ? 'elige la magnitud' : null));
  // Relee la ficha y suma solo los canales nuevos al formulario (también tras «Agregar» desde «Lo que la trama trae y no se guarda») y pone al día
  // los retirados.
  // Con su propia señal (corrección del 25/11/2026): con `carga.senal()` cancelaba una carga principal en vuelo, y su falla no es la del POST.
  async function sumarCanalesNuevos(): Promise<void> {
    const x = await obtener<DispositivoFicha>(`/dispositivos/${encodeURIComponent(id)}`, new AbortController().signal);
    if (d === null) return;
    for (const c of x.canales) if (canales[c.id] === undefined) canales[c.id] = { etiqueta: c.etiqueta ?? '', reglas: reglasDe(c), servidor: [], guardando: false, aviso: null };
    // Un canal que otra persona retiró ya no está en uso: su editor se va, y si lo vuelven a ofrecer vuelve con las reglas de entonces, no con lo escrito antes.
    for (const k of Object.keys(canales)) if (!x.canales.some((c) => c.id === k)) delete canales[k];
    d = { ...d, canales: x.canales.map((c) => d!.canales.find((k) => k.id === c.id) ?? c), canales_retirados: x.canales_retirados ?? [] };
  }
  const administraCatalogo = $derived(sesion !== null && (sesion.sistema || sesion.administrador_sistema === true));
  const nombreDe = (magnitud: string): string => d?.canales.find((c) => c.magnitud === magnitud)?.magnitud_nombre ?? catalogo.find((m) => m.codigo === magnitud)?.nombre ?? magnitud;
  // Las fallas de red o de tope se pueden repetir tal cual: el aviso ofrece «Reintentar» (el 429 dice además cuánto esperar).
  const reintentable = (e: unknown): boolean => e instanceof ErrorApi && (e.codigo === 0 || e.codigo === 429 || e.codigo === 503);
  // Un relleno largo se corta por su tope: con `completo: false`, «Seguir rellenando» repite la petición con `rellenar_hasta` = el `desde` anterior.
  function avisoDeExito(magnitud: string, r: RespuestaCanal, hecho: string): AvisoRelleno {
    const aviso: AvisoRelleno = { tipo: r.agregada === true || r.relleno ? 'exito' : 'info', texto: hecho };
    if (hayMas(r.relleno)) {
      const hasta = r.relleno.desde;
      aviso.accion = { etiqueta: 'Seguir rellenando', alHacer: () => void rellenar(magnitud, hasta) };
    }
    return aviso;
  }
  // Rellenar una magnitud que el equipo ya guarda (o seguir un relleno cortado): mismo POST con `rellenar: true`; el servidor responde
  // `agregada: false` y rellena (docs/19 §4 AB, punto 4). Un doble clic no envía dos veces.
  async function rellenar(magnitud: string, hasta: string | null = null): Promise<void> {
    if (d === null || rellenando !== null || agregando || motivoEscribir !== null) return;
    rellenando = magnitud;
    avisoMagnitud = null;
    try {
      const r = await pedirCanal(id, cuerpoCanal(magnitud, true, hasta));
      avisoMagnitud = avisoDeExito(magnitud, r, textoRelleno(nombreDe(magnitud), r.agregada === true, r.relleno, d.zona_horaria));
      rellenando = null; // antes de releer: «Seguir rellenando» debe poder pulsarse en cuanto aparece
      if (r.relleno && r.relleno.rellenadas > 0) await sumarCanalesNuevos().catch(() => undefined);
    } catch (e) {
      // Un 409 (baja, magnitud retirada entretanto) se dice con su motivo y, si lo que se ve ya no es lo que hay, se relee (corregido el 29/11/2026).
      if (esCancelacion(e)) return;
      if (e instanceof ErrorApi && e.codigo === 409) await alFallar(e);
      else avisoMagnitud = { ...avisoDeRelleno(e), ...(reintentable(e) ? { accion: { etiqueta: 'Reintentar', alHacer: () => void rellenar(magnitud, hasta) } } : {}) };
    } finally {
      rellenando = null;
    }
  }
  async function agregar(magnitud: string, rellenarTambien: boolean): Promise<void> {
    if (d === null || agregando || rellenando !== null) return;
    agregando = true;
    avisoMagnitud = null;
    let r: RespuestaCanal;
    try {
      r = await pedirCanal(id, cuerpoCanal(magnitud, rellenarTambien));
    } catch (e) {
      // Un 409 (baja, máximo de magnitudes, retirada entretanto) con su motivo, no como «alguien lo cambió» (corregido el 29/11/2026).
      if (!esCancelacion(e)) {
        if (e instanceof ErrorApi && e.codigo === 409) await alFallar(e);
        else avisoMagnitud = { ...avisoDeRelleno(e), ...(reintentable(e) ? { accion: { etiqueta: 'Reintentar', alHacer: () => void agregar(magnitud, rellenarTambien) } } : {}) };
      }
      agregando = false;
      return;
    }
    // El canal ya quedó (o ya estaba): lo que falle después es la relectura, y se dice como tal (no invita a reintentar el POST).
    const nombre = catalogo.find((m) => m.codigo === magnitud)?.nombre ?? magnitud;
    const agregada = r.agregada === true;
    const hecho = r.relleno
      ? textoRelleno(nombre, agregada, r.relleno, d!.zona_horaria)
      : agregada ? `${nombre}: agregada. Se guarda desde la próxima trama; lo anterior se puede rellenar desde las tramas retenidas.` : `${nombre}: el equipo ya la tenía.`;
    nuevaMagnitud = '';
    try {
      await sumarCanalesNuevos();
      avisoMagnitud = avisoDeExito(magnitud, r, hecho);
    } catch {
      avisoMagnitud = { tipo: 'info', texto: `${hecho} No se pudo releer el equipo: recarga la pantalla para ver su editor de reglas.` };
    } finally {
      agregando = false;
    }
  }
  function agregarMagnitud(ev: SubmitEvent): void {
    ev.preventDefault();
    if (motivoAgregar !== null) return;
    void agregar(nuevaMagnitud, rellenarAlAgregar);
  }

  // ── Retirar, volver a ofrecer y borrar (docs/19 §4 AB, puntos 1 a 3) ────────────────────────────────────────────────────────────
  // Una sola confirmación abierta a la vez; `ocupadoCanal` es el canal con una petición en vuelo (un doble clic no envía dos veces).
  let retirandoDe = $state<string | null>(null);
  let borrandoDe = $state<string | null>(null);
  let ocupadoCanal = $state<string | null>(null);
  let rellenarAlReofrecer = $state(false); // sin marcar por omisión, como la del alta de una magnitud
  const motivoCanal = $derived(motivoEscribir ?? (d?.estado === 'baja' ? 'está dado de baja' : ocupadoCanal !== null || agregando || rellenando !== null || credencialOBaja !== null ? 'hay otra acción en curso' : null));
  // Al abrir, el foco va a la confirmación (un formulario con `tabindex=-1`); al cancelar, vuelve al botón que la abrió.
  const enfocar = (sel: string): void => void tick().then(() => document.querySelector<HTMLElement>(sel)?.focus());
  function abrirRetiro(c: CanalFicha): void {
    borrandoDe = null;
    retirandoDe = c.id;
    enfocar(`[data-confirmar-retiro-aviso="${CSS.escape(c.id)}"]`);
  }
  function cerrarRetiro(c: CanalFicha): void {
    retirandoDe = null;
    enfocar(`[data-rellenar-de="${CSS.escape(c.magnitud)}"] [data-retirar]`);
  }
  function abrirBorrado(canalId: string): void {
    retirandoDe = null;
    borrandoDe = canalId;
    enfocar(`[data-confirmar-borrado-aviso="${CSS.escape(canalId)}"]`);
  }
  function cerrarBorrado(canalId: string): void {
    borrandoDe = null;
    enfocar(`[data-retirada-de="${CSS.escape(canalId)}"] [data-borrar]`);
  }
  // Tras un error que dice que lo que se ve ya no es lo que hay (otra persona lo cambió o lo retiró): se cierra la confirmación y se relee.
  async function alFallar(e: unknown): Promise<void> {
    avisoMagnitud = avisoDeCanal(e);
    if (!hayQueRecargar(e)) return;
    retirandoDe = null;
    borrandoDe = null;
    await sumarCanalesNuevos().catch(() => undefined);
  }
  async function confirmarRetiro(c: CanalFicha): Promise<void> {
    if (d === null || ocupadoCanal !== null || motivoCanal !== null) return;
    ocupadoCanal = c.id;
    avisoMagnitud = null;
    try {
      const r = await pedirRetiro(c.id, c.actualizado_en);
      retirandoDe = null;
      const nombre = c.magnitud_nombre;
      if (r.cambio) {
        // Con lo que el servidor dijo, ya: pasa a «Retiradas» (sin las fechas de sus lecturas, que trae la relectura de abajo) y pierde su editor.
        delete canales[c.id];
        const fila: CanalRetirado = { id: c.id, magnitud: c.magnitud, nombre, unidad: c.unidad, retirado_en: r.retirado_en ?? new Date().toISOString(), lecturas: r.lecturas ?? 0,
          primera_lectura: null, ultima_lectura: null, actualizado_en: r.actualizado_en };
        d = { ...d, canales: d.canales.filter((k) => k.id !== c.id), canales_retirados: [...retirados.filter((k) => k.id !== c.id), fila] };
      }
      avisoMagnitud = { tipo: r.cambio ? 'exito' : 'info', texto: textoRetirada(nombre, r) };
      enfocar('[data-titulo-magnitudes]'); // el botón pulsado ya no existe: el foco no queda en el cuerpo de la página
      if (r.cambio && r.lecturas === 0) avisoMagnitud.accion = { etiqueta: 'Borrarla', alHacer: () => abrirBorrado(c.id) };
      await sumarCanalesNuevos().catch(() => undefined);
    } catch (e) {
      if (!esCancelacion(e)) await alFallar(e);
    } finally {
      ocupadoCanal = null;
    }
  }
  async function confirmarBorrado(c: CanalRetirado): Promise<void> {
    if (d === null || ocupadoCanal !== null || motivoCanal !== null) return;
    ocupadoCanal = c.id;
    avisoMagnitud = null;
    try {
      await pedirBorrado(c.id);
      borrandoDe = null;
      d = { ...d, canales_retirados: retirados.filter((k) => k.id !== c.id) };
      avisoMagnitud = { tipo: 'exito', texto: `${c.nombre}: borrada.` };
      enfocar('[data-titulo-magnitudes]');
    } catch (e) {
      if (!esCancelacion(e)) await alFallar(e);
    } finally {
      ocupadoCanal = null;
    }
  }
  // Volver a ofrecer: el mismo `POST …/canales` del alta (reactiva la misma fila, con su historia; con la casilla, además rellena): una sola ruta para
  // las dos variantes, y sin `actualizado_en` porque la llamada es idempotente.
  async function reofrecer(c: CanalRetirado): Promise<void> {
    if (d === null || ocupadoCanal !== null || motivoCanal !== null) return;
    ocupadoCanal = c.id;
    avisoMagnitud = null;
    let r: RespuestaCanal;
    try {
      r = await pedirCanal(id, cuerpoCanal(c.magnitud, rellenarAlReofrecer));
    } catch (e) {
      if (!esCancelacion(e)) avisoMagnitud = e instanceof ErrorApi && e.codigo === 409 ? avisoDeCanal(e) : { ...avisoDeRelleno(e), ...(reintentable(e) ? { accion: { etiqueta: 'Reintentar', alHacer: () => void reofrecer(c) } } : {}) };
      ocupadoCanal = null;
      return;
    }
    const hecho = textoRelleno(c.nombre, r.agregada === true, r.relleno, d.zona_horaria, r.reofrecida === true);
    try {
      await sumarCanalesNuevos();
      avisoMagnitud = avisoDeExito(c.magnitud, r, hecho);
    } catch {
      avisoMagnitud = { tipo: 'info', texto: `${hecho} No se pudo releer el equipo: recarga la pantalla para ver su editor de reglas.` };
    } finally {
      ocupadoCanal = null;
      enfocar('[data-titulo-magnitudes]');
    }
  }

  // ── Credencial y baja (docs/19 §4 AB, punto 7) ─────────────────────────────────────────────────────────────────────────────────
  // Una sola confirmación abierta a la vez; `credencialOBaja` es la acción con una petición en vuelo (un doble clic no envía dos veces).
  const enCursoOtra = $derived(ocupadoCanal !== null || agregando || rellenando !== null || credencialOBaja !== null);
  const motivoRotar = $derived(d === null ? null
    : !puedeEn(sesion, 'escribir', d.sitio_codigo) ? 'rotar la credencial exige el perfil de operador técnico o de administrador en este sitio'
      : d.estado === 'baja' ? 'está dado de baja'
        : d.via === 'lorawan' ? MOTIVO_LORAWAN
          : enCursoOtra ? 'hay otra acción en curso' : null);
  const motivoBaja = $derived(d === null ? null
    : !puedeEn(sesion, 'baja', d.sitio_codigo) ? 'dar de baja exige el perfil de administrador del sitio: el operador técnico no puede'
      : d.estado === 'baja' ? 'ya está dado de baja'
        : enCursoOtra ? 'hay otra acción en curso' : null);
  function abrirConfirmacion(cual: 'rotar' | 'baja'): void {
    if ((cual === 'rotar' ? motivoRotar : motivoBaja) !== null) return;
    confirmando = cual;
    enfocar(`[data-confirmar-${cual === 'rotar' ? 'rotar' : 'baja'}-aviso]`);
  }
  function cerrarConfirmacion(cual: 'rotar' | 'baja'): void {
    confirmando = null;
    enfocar(cual === 'rotar' ? '[data-rotar]' : '[data-dar-de-baja]');
  }
  async function confirmarRotar(): Promise<void> {
    if (d === null || credencialOBaja !== null || motivoRotar !== null) return;
    credencialOBaja = 'rotar';
    avisoCredencial = null;
    try {
      // La credencial que estuviera a la vista (una rotación anterior aún sin cargar) se conserva hasta tener la nueva: si esta rotación
      // falla sin cambiar nada (502, 503, 429), sigue siendo la vigente y no se volvería a mostrar.
      credencialNueva = await pedir<RespuestaRotacion>('POST', `/dispositivos/${encodeURIComponent(id)}/credencial`);
      confirmando = null;
      enfocar('[data-credencial-nueva]');
    } catch (e) {
      if (esCancelacion(e)) return;
      confirmando = null;
      if (e instanceof ErrorApi && e.codigo === 0) credencialNueva = null; // sin respuesta no se sabe si la que se veía sigue valiendo
      avisoCredencial = { ...avisoDeRotacion(e), ...(reintentableRotar(e) ? { accion: { etiqueta: 'Reintentar', alHacer: () => void confirmarRotar() } } : {}) };
      if (e instanceof ErrorApi && e.codigo === 409) await cargar();
      enfocar('[data-aviso-credencial]');
    } finally {
      credencialOBaja = null;
    }
  }
  const yaLaCargue = (): void => {
    credencialNueva = null; // la credencial deja la memoria de la página
    enfocar('[data-rotar]');
  };
  async function confirmarBaja(): Promise<void> {
    if (d === null || credencialOBaja !== null || motivoBaja !== null) return;
    credencialOBaja = 'baja';
    avisoCredencial = null;
    const nombre = d.nombre;
    try {
      const r = await pedir<RespuestaBaja>('DELETE', `/dispositivos/${encodeURIComponent(id)}`);
      confirmando = null;
      credencialNueva = null;
      await cargar(); // la pantalla deshabilita todo con `estado === 'baja'`
      avisoCredencial = { tipo: 'exito', texto: textoBajaHecha(nombre, r) };
      enfocar('[data-aviso-credencial]');
    } catch (e) {
      if (esCancelacion(e)) return;
      confirmando = null;
      avisoCredencial = avisoDeBaja(e);
      if (e instanceof ErrorApi && e.codigo === 409) await cargar();
      enfocar('[data-aviso-credencial]');
    } finally {
      credencialOBaja = null;
    }
  }

  const recargar = (): void => {
    aviso = null;
    void cargar();
  };
</script>

{#if error !== null}
  <p class="error" role="alert" data-error-configurar>No se pudo leer el dispositivo: {error} <Boton etiqueta="Reintentar" onclick={() => void cargar()} /></p>
{:else if d === null}
  <p class="vacio">Cargando…</p>
{:else}
  {@const dd = d}
  <div class="configurar" data-configurar>
    <h2>Configurar: {dd.nombre}</h2>
    <p><a href={fragmentoFicha(dd.id, null, '24h')} data-volver-ficha>Volver a la ficha</a></p>
    {#if motivoPermiso !== null}<p class="vivo" data-sin-permiso>{motivoPermiso}: puedes ver la configuración, no cambiarla.</p>{/if}
    {#if aviso !== null}
      <Aviso tipo={aviso.tipo} texto={aviso.texto} accion={aviso.tipo === 'conflicto' ? { etiqueta: 'Recargar', alHacer: recargar } : undefined} alCerrar={() => (aviso = null)} />
    {/if}

    <section class="panel-seccion" aria-labelledby="{uid}-titulo-disp">
      <h3 id="{uid}-titulo-disp">Dispositivo</h3>
      <form class="formulario-configurar" onsubmit={guardarDispositivo} novalidate data-form-dispositivo>
        <div class="campo">
          <label for="{uid}-nombre">Nombre</label>
          <input id="{uid}-nombre" type="text" maxlength="80" bind:value={form.nombre} aria-invalid={motivoDe(errores, 'nombre') !== null} aria-describedby="{uid}-nombre-error" data-campo="nombre" />
          <span class="error-campo" id="{uid}-nombre-error" data-error-campo="nombre">{motivoDe(errores, 'nombre') ?? ''}</span>
        </div>
        <div class="campo">
          <label for="{uid}-estado">Estado</label>
          {#if dd.estado === 'baja'}
            <!-- Dado de baja: el formulario solo sabe «activo» y «mantenimiento», y mostrar «Activo» aquí sería falso (visto en el servidor el 30/11/2026). -->
            <select id="{uid}-estado" disabled aria-describedby="{uid}-estado-ayuda" data-campo="estado">
              <option selected>Dado de baja</option>
            </select>
            <span class="ayuda-campo" id="{uid}-estado-ayuda">Dado de baja: no se configura ni se vuelve a activar desde el panel; su historial se conserva.</span>
          {:else}
            <select id="{uid}-estado" bind:value={form.estado} aria-describedby="{uid}-estado-ayuda" data-campo="estado">
              {#each ESTADOS_CONFIGURABLES as e (e)}<option value={e}>{e === 'activo' ? 'Activo' : 'En mantenimiento'}</option>{/each}
            </select>
            <span class="ayuda-campo" id="{uid}-estado-ayuda">En mantenimiento no genera alertas ni se espera de él (RF-22); la baja está más abajo en esta pantalla, en «Credencial y baja».</span>
          {/if}
        </div>
        <div class="campo">
          <label for="{uid}-intervalo">Intervalo esperado (segundos)</label>
          <input id="{uid}-intervalo" type="text" inputmode="numeric" bind:value={form.intervalo} aria-invalid={motivoDe(errores, 'intervalo_esperado_s') !== null}
            aria-describedby="{uid}-intervalo-ayuda {uid}-intervalo-error" data-campo="intervalo" />
          <span class="ayuda-campo" id="{uid}-intervalo-ayuda">Cada cuánto debe reportar; sin trama en dos intervalos, pasa a «Sin señal».</span>
          <span class="error-campo" id="{uid}-intervalo-error" data-error-campo="intervalo_esperado_s">{motivoDe(errores, 'intervalo_esperado_s') ?? ''}</span>
        </div>
        <div class="campo">
          <label for="{uid}-zona">Zona</label>
          <select id="{uid}-zona" bind:value={form.zona_id} aria-describedby="{uid}-zona-ayuda {uid}-zona-error" data-campo="zona">
            {#each zonas as z (z.id)}<option value={z.id}>{z.nombre}</option>{/each}
          </select>
          <span class="ayuda-campo" id="{uid}-zona-ayuda">Solo zonas de su mismo sitio ({dd.sitio}).</span>
          <span class="error-campo" id="{uid}-zona-error" data-error-campo="zona_id">{motivoDe(errores, 'zona_id') ?? ''}</span>
        </div>
        <Boton tipo="submit" variante="principal" etiqueta="Guardar el dispositivo" etiquetaCargando="Guardando…" cargando={guardando}
          motivoDesactivado={guardando ? null : motivoGuardar} data-guardar-dispositivo />
      </form>
    </section>

    <section class="panel-seccion" aria-labelledby="{uid}-titulo-magnitudes" data-magnitudes-equipo>
      <h3 id="{uid}-titulo-magnitudes" tabindex="-1" data-titulo-magnitudes>Magnitudes que guarda</h3>
      {#if motivoEscribir === null}
        <!-- Lista compacta: cada magnitud con su botón de rellenar, sin recargar las secciones de cada canal (docs/19 §4 AB, punto 4). -->
        <ul class="lista-sin-guardar" data-magnitudes-actuales data-rellenar-lista>
          {#each dd.canales as c (c.id)}
            <li data-rellenar-de={c.magnitud}>
              <span>{c.magnitud_nombre}</span>
              <Boton etiqueta="Rellenar desde las tramas retenidas" aria-label="Rellenar desde las tramas retenidas: {c.magnitud_nombre}" etiquetaCargando="Rellenando…" cargando={rellenando === c.magnitud} variante="discreto"
                motivoDesactivado={dd.estado === 'baja' ? 'está dado de baja' : (rellenando !== null && rellenando !== c.magnitud) || agregando ? 'otro relleno en curso' : null}
                ayuda="Vuelve a leer las tramas retenidas de este equipo y crea las lecturas de esta magnitud que faltan; repetirlo no duplica nada"
                onclick={() => void rellenar(c.magnitud)} data-rellenar={c.magnitud} />
              <Boton etiqueta="Retirar" variante="discreto" cargando={ocupadoCanal === c.id} etiquetaCargando="Retirando…" motivoDesactivado={ocupadoCanal === c.id ? null : motivoCanal}
                ayuda="Deja de guardarse y de mostrarse; lo guardado se conserva y puedes volver a ofrecerla" aria-label="Retirar {c.magnitud_nombre}"
                onclick={() => abrirRetiro(c)} data-retirar={c.magnitud} />
              {#if retirandoDe === c.id}
                <!-- svelte-ignore a11y_no_noninteractive_element_interactions: Escape se escucha en el formulario, no en un control propio -->
                <form class="confirmar-canal" tabindex="-1" aria-labelledby="{uid}-retiro-{c.id}" onsubmit={(ev) => { ev.preventDefault(); void confirmarRetiro(c); }}
                  onkeydown={(ev) => { if (ev.key === 'Escape') cerrarRetiro(c); }} novalidate data-confirmar-retiro-aviso={c.id}>
                  <p id="{uid}-retiro-{c.id}">{textoConfirmarRetiro(c.magnitud_nombre, dd.nombre)}</p>
                  <span class="acciones">
                    <Boton variante="peligro" tipo="submit" etiqueta="Retirar" etiquetaCargando="Retirando…" cargando={ocupadoCanal === c.id} motivoDesactivado={ocupadoCanal === c.id ? null : motivoCanal} data-confirmar-retiro />
                    <Boton etiqueta="Cancelar" onclick={() => cerrarRetiro(c)} data-cancelar-retiro />
                  </span>
                </form>
              {/if}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="vivo" data-magnitudes-actuales>{dd.canales.map((c) => c.magnitud_nombre).join(', ')}.</p>
      {/if}
      {#if avisoMagnitud !== null}<Aviso tipo={avisoMagnitud.tipo} texto={avisoMagnitud.texto} accion={avisoMagnitud.accion} alCerrar={() => (avisoMagnitud = null)} />{/if}
      {#if disponibles.length > 0}
        <form class="formulario-configurar" onsubmit={agregarMagnitud} novalidate data-form-magnitud>
          <div class="campo">
            <label for="{uid}-nueva-magnitud">Magnitud del catálogo</label>
            <select id="{uid}-nueva-magnitud" bind:value={nuevaMagnitud} aria-describedby="{uid}-nueva-magnitud-ayuda" data-campo="nueva-magnitud">
              <option value="">Elige una…</option>
              {#each disponibles as m (m.codigo)}<option value={m.codigo}>{m.nombre} ({m.codigo}, {simbolo(m.unidad)})</option>{/each}
            </select>
            <span class="ayuda-campo" id="{uid}-nueva-magnitud-ayuda">En un nodo LoRaWAN, «rssi» y «snr» guardan la señal de cada trama. Se guarda desde la próxima trama; lo anterior se puede rellenar desde las tramas retenidas.{#if retirados.length > 0} Las retiradas se vuelven a ofrecer más abajo.{/if}</span>
          </div>
          <label class="marcar"><input type="checkbox" bind:checked={rellenarAlAgregar} data-rellenar-al-agregar /> Rellenar con lo que ya traían las tramas retenidas</label>
          <Boton tipo="submit" etiqueta="Agregar una magnitud" etiquetaCargando="Agregando…" cargando={agregando}
            motivoDesactivado={agregando ? null : rellenando !== null ? 'hay un relleno en curso' : motivoAgregar} data-agregar-magnitud />
        </form>
      {:else if catalogo.length > 0}
        <p class="vivo" data-sin-disponibles>{retirados.length > 0 ? 'No quedan magnitudes nuevas del catálogo: las retiradas se vuelven a ofrecer más abajo.' : 'Ya guarda todas las magnitudes del catálogo.'}</p>
      {/if}
      {#if retirados.length > 0}
        <h4 id="{uid}-titulo-retiradas">Retiradas</h4>
        <p class="ayuda-campo">No se guardan ni se muestran, pero conservan lo guardado: al volver a ofrecerlas siguen con su historia y sus reglas.</p>
        {#if motivoEscribir === null}
          <label class="marcar"><input type="checkbox" bind:checked={rellenarAlReofrecer} data-rellenar-al-reofrecer /> Rellenar con lo que ya traían las tramas retenidas al volver a ofrecer</label>
        {/if}
        <ul class="lista-sin-guardar" aria-labelledby="{uid}-titulo-retiradas" data-retiradas>
          {#each retirados as c (c.id)}
            <li class="retirada" data-retirada-de={c.id} data-retirada-magnitud={c.magnitud}>
              <span class="nombre-canal"><strong>{c.nombre}</strong> · <span data-retirada-cuando>{textoRetiradoEn(c, dd.zona_horaria)}</span> · <span data-retirada-conserva>{textoConserva(c, dd.zona_horaria)}</span></span>
              {#if motivoEscribir === null}
                <Boton etiqueta="Volver a ofrecer" variante="discreto" cargando={ocupadoCanal === c.id && borrandoDe !== c.id} etiquetaCargando="Volviendo a ofrecer…"
                  motivoDesactivado={ocupadoCanal === c.id ? null : motivoCanal} aria-label="Volver a ofrecer {c.nombre}"
                  ayuda="Reactiva esta misma magnitud, con su historia; se guarda desde la próxima trama" onclick={() => void reofrecer(c)} data-reofrecer={c.magnitud} />
                {#if c.lecturas === 0}
                  <Boton etiqueta="Borrar" variante="discreto" motivoDesactivado={ocupadoCanal === c.id ? null : motivoCanal} aria-label="Borrar {c.nombre}"
                    ayuda="No tiene lecturas: se quita del todo, sin vuelta atrás" onclick={() => abrirBorrado(c.id)} data-borrar={c.magnitud} />
                {/if}
                {#if borrandoDe === c.id}
                  <!-- svelte-ignore a11y_no_noninteractive_element_interactions: Escape se escucha en el formulario, no en un control propio -->
                  <form class="confirmar-canal" tabindex="-1" aria-labelledby="{uid}-borrado-{c.id}" onsubmit={(ev) => { ev.preventDefault(); void confirmarBorrado(c); }}
                    onkeydown={(ev) => { if (ev.key === 'Escape') cerrarBorrado(c.id); }} novalidate data-confirmar-borrado-aviso={c.id}>
                    <p id="{uid}-borrado-{c.id}">{textoConfirmarBorrado(c.nombre, dd.nombre)}</p>
                    <span class="acciones">
                      <Boton variante="peligro" tipo="submit" etiqueta="Borrar" etiquetaCargando="Borrando…" cargando={ocupadoCanal === c.id} motivoDesactivado={ocupadoCanal === c.id ? null : motivoCanal} data-confirmar-borrado />
                      <Boton etiqueta="Cancelar" onclick={() => cerrarBorrado(c.id)} data-cancelar-borrado />
                    </span>
                  </form>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
    <TramaSinGuardar dispositivoId={dd.id} sitioCodigo={dd.sitio_codigo} {sesion} {administraCatalogo} zona={dd.zona_horaria} alAgregar={() => void sumarCanalesNuevos().catch(() => undefined)}
      canalesEnUso={dd.canales.map((k) => k.id)} motivoRetirar={motivoCanal}
      alRetirar={(canalId) => { const c = dd.canales.find((k) => k.id === canalId); if (c !== undefined && motivoCanal === null) abrirRetiro(c); }} />

    {#each dd.canales as c (c.id)}
      {@const k = canales[c.id]}
      {#if k !== undefined}
        {@const v = validacionCanal(c)}
        {@const errs = [...v.errores, ...k.servidor]}
        {@const u = simbolo(c.unidad)}
        <section class="panel-seccion" aria-labelledby="{uid}-canal-{c.id}" data-config-canal={c.id}>
          <h3 id="{uid}-canal-{c.id}">{c.magnitud_nombre} <span class="vivo">({u})</span></h3>
          {#if k.aviso !== null}
            <Aviso tipo={k.aviso.tipo} texto={k.aviso.texto} accion={k.aviso.tipo === 'conflicto' ? { etiqueta: 'Recargar', alHacer: recargar } : undefined} alCerrar={() => (k.aviso = null)} />
          {/if}
          <form class="formulario-configurar" onsubmit={(ev) => { ev.preventDefault(); void guardarReglas(c); }} novalidate>
            <div class="campo">
              <label for="{uid}-{c.id}-etiqueta">Etiqueta</label>
              <input id="{uid}-{c.id}-etiqueta" type="text" maxlength="40" bind:value={k.etiqueta} aria-describedby="{uid}-{c.id}-etiqueta-error" data-campo="etiqueta" />
              <span class="error-campo" id="{uid}-{c.id}-etiqueta-error">{motivoDe(errs, 'etiqueta') ?? ''}</span>
            </div>
            {#if k.reglas.length === 0}<p class="vacio" data-sin-reglas>Sin reglas de umbral: este canal no abre condiciones. Agrega una para que avise.</p>{/if}
            {#each k.reglas as r, i (i)}
              <fieldset class="regla" data-regla={i}>
                <legend>Regla {i + 1}{r.id === undefined ? ' (nueva)' : ''}</legend>
                {#each [['umbral_alto', `Umbral alto (${u})`, 'Sobre este valor se abre la condición'], ['umbral_bajo', `Umbral bajo (${u})`, 'Bajo este valor se abre la condición'], ['histeresis', `Histéresis (${u})`, 'Cuánto debe volver dentro de la banda para cerrarla; menos que la mitad de la banda'], ['retardo_s', 'Retardo de activación (segundos)', 'La condición se abre si la medición sigue fuera de la banda al menos este tiempo (0: de inmediato)']] as const as [campo, rotulo, ayuda] (campo)}
                  {@const nombreCampo = `reglas[${i}].${campo}`}
                  <div class="campo">
                    <label for="{uid}-{c.id}-{i}-{campo}">{rotulo}</label>
                    <input id="{uid}-{c.id}-{i}-{campo}" type="text" inputmode="decimal" bind:value={r[campo]} aria-invalid={motivoDe(errs, nombreCampo) !== null}
                      aria-describedby="{uid}-{c.id}-{i}-{campo}-ayuda {uid}-{c.id}-{i}-{campo}-error" data-campo={campo} />
                    <span class="ayuda-campo" id="{uid}-{c.id}-{i}-{campo}-ayuda">{ayuda}</span>
                    <span class="error-campo" id="{uid}-{c.id}-{i}-{campo}-error" data-error-campo={nombreCampo}>{motivoDe(errs, nombreCampo) ?? ''}</span>
                  </div>
                {/each}
                <span class="error-campo" data-error-campo="reglas[{i}]">{motivoDe(errs, `reglas[${i}]`) ?? ''}</span>
                <Boton etiqueta="Quitar esta regla" variante="discreto" onclick={() => quitarRegla(c.id, i)} />
              </fieldset>
            {/each}
            <span class="acciones">
              <Boton etiqueta="Agregar una regla" motivoDesactivado={k.reglas.length >= MAX_REGLAS ? `como mucho ${MAX_REGLAS} reglas por canal` : null} onclick={() => agregarRegla(c.id)} />
              {#if sugeridaDe(c.magnitud) !== null}
                {@const ms = sugeridaDe(c.magnitud)!}
                <Boton etiqueta={`Usar el sugerido (${textoSugerido(ms)})`} motivoDesactivado={k.reglas.length >= MAX_REGLAS ? `el canal ya tiene ${MAX_REGLAS} reglas` : null}
                  ayuda="Llena una regla nueva con el umbral sugerido del catálogo; revísala y guarda" onclick={() => usarSugerido(c.id, ms)} data-usar-sugerido={c.id} />
              {/if}
              <Boton tipo="submit" variante="principal" etiqueta="Guardar las reglas" etiquetaCargando="Guardando…" cargando={k.guardando}
                motivoDesactivado={k.guardando ? null : motivoPermiso ?? (c.actualizado_en === undefined ? 'el servidor no entregó la marca de este canal: recarga' : v.errores[0] ? `${v.errores[0].campo}: ${v.errores[0].motivo}` : null)}
                ayuda="Reemplaza las reglas de este canal; las que quitaste dejan de regir" data-guardar-reglas />
            </span>
            {#if motivoDe(errs, '(formulario)') !== null}<p class="error-campo">{motivoDe(errs, '(formulario)')}</p>{/if}
          </form>
        </section>
      {/if}
    {/each}

    <section class="panel-seccion credencial-baja" aria-labelledby="{uid}-titulo-credencial" data-credencial-baja>
      <h3 id="{uid}-titulo-credencial">Credencial y baja</h3>
      <p class="ayuda-campo">La credencial perdida no se recupera: se reemplaza. La baja retira al equipo del servicio y conserva su historial.</p>
      {#if avisoCredencial !== null}
        <div tabindex="-1" data-aviso-credencial>
          <Aviso tipo={avisoCredencial.tipo} texto={avisoCredencial.texto} accion={avisoCredencial.accion} alCerrar={() => (avisoCredencial = null)} />
        </div>
      {/if}
      {#if credencialNueva !== null}
        <div tabindex="-1" data-credencial-nueva>
          <CredencialUnaVez id={dd.id} idFisico={dd.id_fisico} conexion={credencialNueva.conexion} formato={dd.formato} sitio={dd.sitio_codigo}>
            {#snippet intro()}
              <p role="status"><strong>Credencial nueva de {dd.nombre}.</strong> <strong>No se vuelve a mostrar</strong>: cárgala ahora en el equipo (por USB o copiándola).
                La anterior ya no vale; una sesión abierta del equipo sigue hasta que reconecte.</p>
            {/snippet}
          </CredencialUnaVez>
          <span class="acciones"><Boton etiqueta="Ya la cargué" variante="principal" onclick={yaLaCargue} data-ya-la-cargue /></span>
        </div>
      {/if}
      <div class="acciones">
        <Boton etiqueta="Rotar la credencial" motivoDesactivado={motivoRotar}
          ayuda="Reemplaza la credencial del equipo; la actual deja de valer" onclick={() => abrirConfirmacion('rotar')} data-rotar />
        <Boton etiqueta="Dar de baja" variante="peligro" motivoDesactivado={motivoBaja}
          ayuda="Retira al equipo del servicio; su historial se conserva y no se deshace desde el panel" onclick={() => abrirConfirmacion('baja')} data-dar-de-baja />
      </div>
      {#if confirmando === 'rotar'}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions: Escape se escucha en el formulario, no en un control propio -->
        <form class="confirmar-canal" tabindex="-1" aria-labelledby="{uid}-conf-rotar" onsubmit={(ev) => { ev.preventDefault(); void confirmarRotar(); }}
          onkeydown={(ev) => { if (ev.key === 'Escape') cerrarConfirmacion('rotar'); }} novalidate data-confirmar-rotar-aviso>
          <p id="{uid}-conf-rotar">{textoConfirmarRotar(dd.nombre)}</p>
          <span class="acciones">
            <Boton variante="peligro" tipo="submit" etiqueta="Rotar la credencial" etiquetaCargando="Rotando…" cargando={credencialOBaja === 'rotar'} motivoDesactivado={credencialOBaja === 'rotar' ? null : motivoRotar} data-confirmar-rotar />
            <Boton etiqueta="Cancelar" onclick={() => cerrarConfirmacion('rotar')} data-cancelar-rotar />
          </span>
        </form>
      {/if}
      {#if confirmando === 'baja'}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions: Escape se escucha en el formulario, no en un control propio -->
        <form class="confirmar-canal" tabindex="-1" aria-labelledby="{uid}-conf-baja" onsubmit={(ev) => { ev.preventDefault(); void confirmarBaja(); }}
          onkeydown={(ev) => { if (ev.key === 'Escape') cerrarConfirmacion('baja'); }} novalidate data-confirmar-baja-aviso>
          <p id="{uid}-conf-baja">{textoConfirmarBaja(dd.nombre)}</p>
          <span class="acciones">
            <Boton variante="peligro" tipo="submit" etiqueta="Dar de baja" etiquetaCargando="Dando de baja…" cargando={credencialOBaja === 'baja'} motivoDesactivado={credencialOBaja === 'baja' ? null : motivoBaja} data-confirmar-baja />
            <Boton etiqueta="Cancelar" onclick={() => cerrarConfirmacion('baja')} data-cancelar-baja />
          </span>
        </form>
      {/if}
    </section>
  </div>
{/if}
