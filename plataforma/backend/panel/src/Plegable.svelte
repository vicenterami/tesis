<script lang="ts">
  // Bloque plegable de la ficha (docs/19 §4 AE, puntos 2 y 4): un `<details>` con su `<summary>` (teclado y lector de pantalla sin código
  // propio, el foco visible de siempre) que dice su título y un resumen de UNA línea, de modo que lo esencial se lee sin abrirlo. Plegar
  // no quita nada del documento: el contenido sigue en el DOM y la búsqueda del navegador lo encuentra.
  // Lo que la persona abrió o cerró se recuerda en ese navegador, por bloque (`clave`, lib/plegado.ts) y manda sobre el valor por omisión;
  // `abrir` lo abre solo (una condición abierta, algo que agregar) sin guardarlo como decisión de la persona.
  import { untrack, type Snippet } from 'svelte';
  import { guardarPlegado, leerPlegado } from './lib/plegado';

  let { clave, titulo, resumen, abiertoPorOmision = false, abrir = false, children }: {
    clave: string;
    titulo: string;
    resumen: string;
    abiertoPorOmision?: boolean;
    abrir?: boolean;
    children: Snippet;
  } = $props();

  let abierto = $state(untrack(() => leerPlegado(clave) ?? abiertoPorOmision));
  $effect(() => {
    if (abrir) abierto = true;
  });
  // `toggle` llega también tras abrirlo el código (y al pintar un `<details open>`): solo lo que cambia lo que el estado ya decía es una
  // decisión de la persona y se recuerda.
  function alAlternar(e: Event & { currentTarget: HTMLDetailsElement }): void {
    const ahora = e.currentTarget.open;
    if (ahora === abierto) return;
    abierto = ahora;
    guardarPlegado(clave, ahora);
  }
</script>

<details class="plegable" open={abierto} ontoggle={alAlternar} data-plegable={clave}>
  <summary><span class="plegable-titulo">{titulo}</span><span class="plegable-resumen" data-plegable-resumen>{resumen}</span></summary>
  <div class="plegable-cuerpo">{@render children()}</div>
</details>
