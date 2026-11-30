<script lang="ts">
  // «Lo que la trama trae y no se guarda» (docs/19 §4 AA, punto 6; docs/10 §8.4 punto 72 i), en P6 Configurar y en la ficha. Solo con la
  // acción `escribir`: lee cargas crudas, que no son públicas. Cada clave con su magnitud del catálogo (o «sin magnitud en el catálogo»), su
  // último valor y hace cuánto; con magnitud, «Agregar» crea el canal (`POST /dispositivos/{id}/canales`) y la clave sale de la lista.
  // Una casilla para toda la lista, sin marcar, ofrece «Rellenar también lo que ya llegó» desde las tramas retenidas (docs/19 §4 AB, punto 4).
  // Una clave de una magnitud RETIRADA (`retirada`, con su `canal_id`) pide «Volver a ofrecer» en vez de «Agregar» (docs/19 §4 AB, puntos 2 y 5d), y la lista
// inversa (`no_vienen`, punto 5c) dice qué magnitudes en uso no trae ninguna de las tramas revisadas, con la acción de retirarlas: un botón que abre la
// confirmación en Configurar (`alRetirar`) o, donde no hay una (la ficha), un enlace a Configurar.
// Bajo demanda (por omisión): no relee las tramas al abrir la pantalla, sino al pulsar «Revisar las tramas»; releer 20 cargas en cada
  // visita a la ficha o a P6 no se justifica (`bajoDemanda={false}` revisa al montar).
  import { onMount } from 'svelte';
  import Aviso from './Aviso.svelte';
  import Boton from './Boton.svelte';
  import { ErrorApi, esCancelacion, obtener, ultimaGana } from './lib/api';
  import { avisoDeError } from './lib/avisos';
  import { avisoDeCanal } from './lib/canales';
  import { avisoDeRelleno, cuerpoCanal, hayMas, pedirCanal, textoRelleno, type AvisoRelleno } from './lib/relleno';
  import { puedeEn, type Sesion } from './lib/sesion';
  import { haceCuanto } from './lib/tiempo';
  import { simbolo } from './lib/unidades';
  import { errorSinGuardar } from './lib/senal';
  import { resumenSinGuardar } from './lib/ficha';
  import Plegable from './Plegable.svelte';

  interface Clave { clave: string; magnitud: string | null; valor: number | null; unidad: string | null; visto: string; origen: 'carga' | 'enlace'; retirada?: boolean; canal_id?: string }
  interface NoViene { canal_id: string; magnitud: string; nombre: string }
  let {
    dispositivoId,
    sitioCodigo,
    sesion = null,
    administraCatalogo = false,
    zona = 'UTC',
    alAgregar = () => {},
    alRetirar = undefined,
    canalesEnUso = undefined,
    motivoRetirar = null,
    bajoDemanda = true,
    plegable = false,
  }: { dispositivoId: string; sitioCodigo: string; sesion?: Sesion | null; administraCatalogo?: boolean; zona?: string; alAgregar?: (magnitud: string) => void; alRetirar?: (canalId: string) => void; canalesEnUso?: string[]; motivoRetirar?: string | null; bajoDemanda?: boolean; plegable?: boolean } = $props();
  const uid = $props.id();

  const puede = $derived(puedeEn(sesion, 'escribir', sitioCodigo));
  let datos = $state<{ revisadas: number; claves: Clave[]; no_vienen: NoViene[] } | null>(null);
  // Lo que no viene y SIGUE en uso: quien muestra esta lista junto a los canales (Configurar) dice cuáles quedan, y una magnitud recién retirada
  // sale de la lista en vez de quedarse con un «Retirar» que ya no hace nada (corregido el 29/11/2026).
  const noVienen = $derived(datos === null ? [] : canalesEnUso === undefined ? datos.no_vienen : datos.no_vienen.filter((n) => canalesEnUso.includes(n.canal_id)));
  let error = $state<string | null>(null);
  let agregando = $state<string | null>(null);
  let aviso = $state<AvisoRelleno | null>(null);
  let rellenarTambien = $state(false); // una casilla para toda la lista, sin marcar por omisión (docs/19 §4 AB, punto 4)
  let pedido = $state(false);
  // En la ficha (`plegable`, docs/19 §4 AE, punto 2) el bloque nace plegado, con su resumen de una línea, y se abre solo cuando la revisión
  // encuentra algo que agregar; en P6 Configurar sigue como sección abierta.
  const resumen = $derived(resumenSinGuardar({ revisando: pedido && datos === null && error === null, error: error !== null && datos === null, claves: datos === null ? null : datos.claves.length, noVienen: noVienen.length }));
  const carga = ultimaGana();

  // Los topes del servidor (429 y 503 de la relectura) se dicen por su código; mientras dura la espera indicada, «Volver a revisar» queda
  // deshabilitado y dice cuánto falta (docs/19 §4 AA, punto 6).
  let errorPropio = $state(false); // el texto ya es el de un tope del servidor: se muestra sin prefijo
  let esperaHasta = $state(0);
  let ahoraMs = $state(Date.now());
  let reloj: ReturnType<typeof setInterval> | undefined;
  const faltaS = $derived(Math.max(0, Math.ceil((esperaHasta - ahoraMs) / 1000)));
  const motivoEspera = $derived(faltaS > 0 ? `podrás volver a revisar en ${faltaS} s` : null);
  function esperar(s: number): void {
    esperaHasta = Date.now() + s * 1000;
    ahoraMs = Date.now();
    clearInterval(reloj);
    reloj = setInterval(() => {
      ahoraMs = Date.now();
      if (ahoraMs >= esperaHasta) clearInterval(reloj);
    }, 1000);
  }
  async function cargar(): Promise<void> {
    pedido = true;
    try {
      const r = await obtener<{ revisadas: number; claves: Clave[]; no_vienen?: NoViene[] }>(`/dispositivos/${encodeURIComponent(dispositivoId)}/sin-guardar`, carga.senal());
      if (!Array.isArray(r?.claves) || typeof r.revisadas !== 'number') throw new Error('respuesta con otra forma');
      datos = { revisadas: r.revisadas, claves: r.claves, no_vienen: Array.isArray(r.no_vienen) ? r.no_vienen : [] }; // un servidor anterior no manda `no_vienen`
      error = null;
    } catch (e) {
      if (esCancelacion(e)) return;
      const tope = errorSinGuardar(e);
      errorPropio = tope !== null;
      error = tope?.texto ?? avisoDeError(e).texto;
      if (tope?.esperaS) esperar(tope.esperaS);
    }
  }
  onMount(() => {
    if (puede && !bajoDemanda) void cargar();
    return () => { carga.cancelar(); clearInterval(reloj); };
  });

  // `hasta` solo en «Seguir rellenando»: el `desde` del relleno anterior. El relleno se pide con la casilla o, al seguir, siempre.
  async function agregar(magnitud: string, rellenar: boolean, hasta: string | null = null): Promise<void> {
    if (agregando !== null) return;
    agregando = magnitud;
    aviso = null;
    try {
      const r = await pedirCanal(dispositivoId, cuerpoCanal(magnitud, rellenar, hasta));
      if (datos !== null) datos = { ...datos, claves: datos.claves.filter((x) => x.magnitud !== magnitud) };
      const nombre = `«${magnitud}»`;
      const reofrecida = r?.reofrecida === true;
      if (r?.relleno) {
        aviso = { tipo: 'exito', texto: textoRelleno(nombre, r.agregada === true, r.relleno, zona, reofrecida) };
        if (hayMas(r.relleno)) {
          const desde = r.relleno.desde;
          aviso.accion = { etiqueta: 'Seguir rellenando', alHacer: () => void agregar(magnitud, true, desde) };
        }
      } else {
        aviso = r?.agregada === false
          ? { tipo: 'info', texto: `${nombre}: el equipo ya la guardaba (se agregó desde otra pantalla).` }
          : { tipo: 'exito', texto: `${nombre}: ${reofrecida ? 'vuelta a ofrecer. Se guarda' : 'se guarda'} desde la próxima trama; lo anterior se puede rellenar desde las tramas retenidas.` };
      }
      alAgregar(magnitud);
    } catch (e) {
      if (esCancelacion(e)) return;
      const reintentable = e instanceof ErrorApi && (e.codigo === 0 || e.codigo === 429 || e.codigo === 503);
      aviso = { ...(e instanceof ErrorApi && e.codigo === 409 ? avisoDeCanal(e) : avisoDeRelleno(e)), ...(reintentable ? { accion: { etiqueta: 'Reintentar', alHacer: () => void agregar(magnitud, rellenar, hasta) } } : {}) };
    } finally {
      agregando = null;
    }
  }
  const valor = (c: Clave): string => (c.valor === null ? 'sin valor numérico' : `${c.valor.toLocaleString('es-CL', { maximumFractionDigits: 3 }).replace('-', '−')}${c.unidad ? ` ${simbolo(c.unidad)}` : ''}`);
</script>

{#snippet cuerpo()}
    {#if aviso !== null}<Aviso tipo={aviso.tipo} texto={aviso.texto} accion={aviso.accion} alCerrar={() => (aviso = null)} />{/if}
    <!-- Un error al volver a revisar (429 por el tope, 503 por el tiempo) se dice sin borrar la lista que ya se ve (docs/19 §4 AA, punto 6). -->
    {#if error !== null && datos !== null}<div data-sin-guardar-error><Aviso tipo="error" texto={errorPropio ? error : `No se pudieron volver a revisar las tramas: ${error}`} alCerrar={() => (error = null)} /></div>{/if}
    {#if !pedido}
      <p class="vivo">Revisa las tramas recientes de este equipo para ver si traen algo que no guarda (otra magnitud, la señal del enlace).
        <Boton etiqueta="Revisar las tramas" onclick={() => void cargar()} data-revisar-tramas /></p>
    {:else if error !== null && datos === null}
      <div data-sin-guardar-error><Aviso tipo="error" texto={errorPropio ? error : `No se pudieron revisar las tramas: ${error}`} /></div>
      <p class="vivo"><Boton etiqueta="Volver a revisar" variante="discreto" motivoDesactivado={motivoEspera} onclick={() => void cargar()} data-revisar-otra-vez /></p>
    {:else if datos === null}
      <p class="vacio" aria-busy="true">Revisando las tramas recientes…</p>
    {:else}
      {#if datos.claves.length === 0}
        <p class="vivo" data-sin-guardar-vacio>{datos.revisadas === 0 ? 'Aún no hay tramas retenidas de este equipo para revisar.' : `Nada que agregar: las ${datos.revisadas} tramas más recientes no traen nada que este equipo no guarde.`}</p>
      {:else}
        <p class="vivo">De las {datos.revisadas} tramas más recientes. Solo se ofrece lo que tiene magnitud en el catálogo.</p>
        <label class="marcar"><input type="checkbox" bind:checked={rellenarTambien} data-rellenar-tambien /> Rellenar también lo que ya llegó</label>
        <ul class="lista-sin-guardar" data-sin-guardar-lista>
          {#each datos.claves as c (c.clave)}
            <li data-sin-guardar-clave={c.clave}>
              <span><code>{c.clave}</code>{c.origen === 'enlace' ? ' (señal del enlace)' : ''}: {valor(c)} · {haceCuanto(c.visto, new Date())}{#if c.retirada === true} · <span data-clave-retirada>retirada; el equipo la sigue enviando</span>{/if}</span>
              {#if c.magnitud !== null}
                <Boton etiqueta={c.retirada === true ? `Volver a ofrecer ${c.magnitud}` : `Agregar ${c.magnitud}`} etiquetaCargando={c.retirada === true ? 'Volviendo a ofrecer…' : 'Agregando…'} cargando={agregando === c.magnitud} motivoDesactivado={agregando !== null && agregando !== c.magnitud ? 'otra en curso' : null}
                  onclick={() => void agregar(c.magnitud!, rellenarTambien)} data-agregar-clave={c.retirada === true ? undefined : c.magnitud} data-reofrecer-clave={c.retirada === true ? c.magnitud : undefined} />
              {:else}
                <span class="vivo" data-sin-magnitud>sin magnitud en el catálogo{#if administraCatalogo}: <a href="#/catalogo?seccion=magnitudes" data-ir-catalogo>créala o dale un alias en el catálogo</a>{:else}: pídelo a quien administra el sistema{/if}</span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if noVienen.length > 0}
        <!-- Lo inverso (docs/19 §4 AB, punto 5c): magnitudes en uso que ninguna de las tramas revisadas trae -->
        <ul class="lista-sin-guardar" data-no-vienen-lista>
          {#each noVienen as n (n.canal_id)}
            <li data-no-viene={n.magnitud}>
              <span>Ninguna de {datos.revisadas === 1 ? 'la única trama revisada trae' : `las ${datos.revisadas} tramas revisadas trae`} «{n.nombre}»: puedes retirarla.</span>
              {#if alRetirar !== undefined}
                <Boton etiqueta="Retirar" aria-label="Retirar {n.nombre}" motivoDesactivado={motivoRetirar} onclick={() => alRetirar(n.canal_id)} data-retirar-no-viene={n.magnitud} />
              {:else}
                <a href="#/dispositivos/{dispositivoId}/configurar" data-ir-retirar={n.magnitud}>Retirarla en Configurar</a>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
    {#if datos !== null}<p class="vivo"><Boton etiqueta="Volver a revisar" variante="discreto" motivoDesactivado={motivoEspera} onclick={() => void cargar()} data-revisar-otra-vez /></p>{/if}
{/snippet}

{#if puede}
  {#if plegable}
    <div data-sin-guardar>
      <Plegable clave="ficha-sin-guardar" titulo="Lo que la trama trae y no se guarda" {resumen} abrir={datos !== null && datos.claves.length > 0}>{@render cuerpo()}</Plegable>
    </div>
  {:else}
    <section class="panel-seccion" aria-labelledby="{uid}-titulo" data-sin-guardar>
      <h3 id="{uid}-titulo">Lo que la trama trae y no se guarda</h3>
      {@render cuerpo()}
    </section>
  {/if}
{/if}
