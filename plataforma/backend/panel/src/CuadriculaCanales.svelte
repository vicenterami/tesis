<script lang="ts">
  // Una gráfica pequeña por canal, a primera vista (docs/19 §4 AE, punto 1): dos columnas en pantalla ancha, una bajo 700 px; todas con el
  // rango, la resolución y el eje de tiempo elegidos arriba (`ventana`: los mismos límites aunque un canal no tenga datos en parte del
  // rango) y con el cursor sincronizado. Los datos son UN pedido para todos los canales del equipo (lo hace la ficha); aquí solo se dibuja.
  // Cada una: el nombre de la magnitud y su unidad escritos (el color nunca es la única señal), el último valor del canal (el que la ficha
  // mantiene al día con el canal en vivo; la línea pequeña no se redibuja con cada lectura) y la línea del PROMEDIO en el color de su
  // magnitud (AC). Sin datos en el rango: el mismo recuadro con su texto, no un hueco. Se dibujan seis (lo que se mide antes que la salud
  // del equipo) y «Ver las N restantes» dibuja el resto: un lienzo de uPlot por gráfica, creado una vez y destruido al salir.
  // Tocar una la abre «en grande» (`alElegir`): el encabezado es el control (un botón con nombre «Ver Temperatura en grande»); tocar el
  // lienzo hace lo mismo con el ratón o el dedo.
  import Grafico from './Grafico.svelte';
  import Boton from './Boton.svelte';
  import { formatearValor } from './lib/grafico';
  import type { CanalFicha, HistoricoDispositivo } from './lib/modelo';
  import { claseDeMagnitud, colorDeMagnitud } from './lib/color-magnitud';
  import { MAX_GRAFICAS_A_LA_VISTA, ordenarParaCuadricula } from './lib/ficha';
  import { temaVivo } from './lib/tema';
  import { conversion, convertirSerie, type PreferenciaUnidades } from './lib/unidades';

  let { canales, historico, error = null, ventana = null, unidades, zona, sincronizar, alElegir, alReintentar }: {
    canales: CanalFicha[];
    historico: HistoricoDispositivo | null;
    error?: string | null;
    ventana?: { desde: number; hasta: number } | null;
    unidades: PreferenciaUnidades;
    zona: string;
    sincronizar: string;
    alElegir: (canalId: string) => void;
    alReintentar: () => void;
  } = $props();
  const uid = $props.id();

  let todas = $state(false);
  const ordenados = $derived(ordenarParaCuadricula(canales));
  const visibles = $derived(todas ? ordenados : ordenados.slice(0, MAX_GRAFICAS_A_LA_VISTA));
  const restantes = $derived(ordenados.length - visibles.length);
  const datosDe = (id: string) => historico?.canales.find((k) => k.id === id) ?? null;
  // El clic en el lienzo abre el canal; lo que ya es un control (el encabezado, «Ver los datos») sigue siendo suyo.
  function alTocar(e: MouseEvent, id: string): void {
    if (e.target instanceof Element && e.target.closest('button, summary, details, a') !== null) return;
    alElegir(id);
  }
</script>

<section class="cuadricula" aria-label="Una gráfica por canal" data-cuadricula>
  {#if error !== null}
    <p class="error" role="alert" data-error-cuadricula>{error} <Boton etiqueta="Reintentar" onclick={alReintentar} data-reintentar-cuadricula /></p>
  {/if}
  <ul class="cuadricula-canales">
    {#each visibles as c (c.id)}
      {@const k = datosDe(c.id)}
      {@const conv = conversion(c.unidad, unidades, c.magnitud)}
      {@const nombre = `${c.magnitud_nombre}${c.etiqueta === null ? '' : ` · ${c.etiqueta}`}`}
      {@const sinDatos = historico !== null && (k === null || k.valores.every((v) => v === null))}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <li class="grafica-canal {claseDeMagnitud(c.magnitud)}" data-grafica-canal={c.id} onclick={(e) => alTocar(e, c.id)}>
        <button type="button" class="grafica-canal-abrir" aria-label={`Ver ${nombre} en grande`} aria-describedby="{uid}-{c.id}" onclick={() => alElegir(c.id)} data-abrir-grande={c.id}>
          <span class="grafica-canal-nombre"><strong>{nombre}</strong> <span class="vivo">({conv.simbolo})</span></span>
          <span class="grafica-canal-ultimo" id="{uid}-{c.id}" data-grafica-ultimo>{formatearValor(c.ultima_medicion === null ? null : conv.desdeBase(c.ultima_medicion.valor), conv.simbolo, 3)}</span>
        </button>
        {#if k !== null && !sinDatos && historico !== null}
          <Grafico series={[historico.tiempos, convertirSerie(k.valores, conv)]} unidad={conv.simbolo} {zona} titulo={`${c.magnitud_nombre} (${conv.simbolo})`}
            lineas={[{ label: 'promedio', stroke: colorDeMagnitud(c.magnitud, $temaVivo), width: 2 }]} {ventana} {sincronizar} alto={160} />
        {:else if historico === null}
          <p class="vacio" data-grafica-cargando>{error !== null ? 'No se pudo cargar esta gráfica' : 'Cargando…'}</p>
        {:else}
          <p class="vacio" data-grafica-sin-datos>Sin datos de {nombre} en este rango</p>
        {/if}
      </li>
    {/each}
  </ul>
  {#if restantes > 0}
    <p><Boton etiqueta={restantes === 1 ? 'Ver la restante' : `Ver las ${restantes} restantes`} ayuda="Dibuja también las gráficas de los demás canales" onclick={() => (todas = true)} data-ver-restantes /></p>
  {/if}
</section>
