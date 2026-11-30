<script lang="ts">
  // La credencial mostrada UNA vez (docs/19 §4, Z, punto 6; AB, punto 7): la usan el paso 4 del alta y «Rotar la credencial» de P6. Dibuja la
  // ficha de conexión campo por campo (clave oculta hasta pedirla), «Copiar», «Descargar la ficha (texto)» y «Cargar en el equipo» para MQTT, o el
  // token con «Copiar» para HTTP. No guarda nada: la credencial llega por `conexion` y vive en la memoria de quien la muestra; quien la
  // muestra decide cuándo se olvida (al desmontar este componente, también lo hace su estado).
  import type { Snippet } from 'svelte';
  import Boton from './Boton.svelte';
  import CargarEnEquipo from './CargarEnEquipo.svelte';
  import { descargarTexto } from './lib/api';
  import { camposDeFicha, textoDeFicha } from './lib/ficha-conexion';
  import { sitioDeTopico } from './lib/serie';

  let { id, idFisico, conexion, formato, sitio, intro }: {
    id: string;
    idFisico: string;
    conexion: Record<string, unknown>;
    formato: string;
    sitio: string; // el del equipo, para «Cargar en el equipo» si el tópico no lo trae
    intro: Snippet; // el párrafo que dice de qué credencial se trata (cada pantalla lo dice a su manera)
  } = $props();

  let copiado = $state<string | null>(null);
  // La clave no se dibuja hasta que la persona lo pide: para cargarla por USB o copiarla no hace falta verla (docs/19 §4, Z).
  let verClave = $state(false);
  const OCULTA = '••••••••••••';

  async function copiar(valor: string, que: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(valor);
      copiado = que;
    } catch {
      copiado = 'manual';
    }
  }

  // Vía MQTT: la ficha de conexión campo por campo (para equipos de terceros). El servidor que se propone es la dirección de este panel: el mismo
  // proxy recibe a los equipos en el 8883 (se corrige si el equipo lo alcanza por otra).
  const fichaMqtt = $derived(conexion.via !== 'mqtt' ? null
    : camposDeFicha({ servidor: window.location.hostname, usuario: String(conexion.usuario), credencial: String(conexion.credencial), topico: String(conexion.topico), formato }));
  const equipoUsb = $derived(conexion.via !== 'mqtt' ? null : { id, id_fisico: idFisico, sitio: sitioDeTopico(String(conexion.topico)) ?? sitio, clave: String(conexion.credencial) });
</script>

<div class="clave-una-vez" data-credencial-una-vez>
  {@render intro()}
  {#if conexion.via === 'mqtt' && fichaMqtt !== null}
    {#if equipoUsb !== null}<CargarEnEquipo equipos={[equipoUsb]} />{/if}
    <!-- La ficha de conexión (docs/19 §4, Z, punto 6): cada campo con su «Copiar», para equipos de terceros o para cargarlo a mano. -->
    <dl class="ficha-conexion" aria-label="Ficha de conexión" data-ficha-conexion>
      {#each fichaMqtt as c (c.clave)}
        <dt>{c.rotulo}</dt>
        <dd>
          <code data-usuario-mqtt={c.clave === 'usuario' ? '' : undefined} data-topico={c.clave === 'topico' ? '' : undefined}
            data-credencial={c.clave === 'credencial' ? '' : undefined} data-ficha={c.clave}>{c.clave === 'credencial' && !verClave ? OCULTA : c.valor}</code>
          <Boton etiqueta={copiado === c.clave ? c.copiado : c.copiar} variante="discreto" onclick={() => void copiar(c.valor, c.clave)} data-copiar={c.clave} />
          {#if c.clave === 'credencial'}<Boton etiqueta={verClave ? 'Ocultar la clave' : 'Mostrar la clave'} variante="discreto" presionado={verClave}
            onclick={() => (verClave = !verClave)} data-ver-credencial />{/if}
        </dd>
      {/each}
    </dl>
    <span class="acciones">
      <Boton etiqueta="Descargar la ficha (texto)" onclick={() => descargarTexto(textoDeFicha(fichaMqtt), `conexion-${idFisico}.txt`, 'text/plain;charset=utf-8')} data-descargar-ficha />
    </span>
    <p class="ayuda-campo">El archivo trae la clave: guárdalo en un lugar seguro. El certificado de la autoridad (CA) de esta instalación se pide al administrador.</p>
  {:else if conexion.via === 'http'}
    <code data-credencial>{String(conexion.token)}</code>
    <p class="vivo">{String(conexion.nota ?? '')}</p>
    <Boton etiqueta={copiado === 'credencial' ? 'Copiado' : 'Copiar el token'} onclick={() => void copiar(String(conexion.token), 'credencial')} />
  {:else}
    <p class="vivo" data-sin-credencial>{String(conexion.nota ?? 'Un nodo LoRaWAN no tiene credencial propia: la autentica su pasarela.')}</p>
  {/if}
  {#if copiado === 'manual'}<p class="vivo" data-copiar-manual>El navegador no deja copiar desde esta dirección: selecciónala y cópiala con Ctrl+C{#if conexion.via === 'mqtt' && !verClave}
    (la clave, después de «Mostrar la clave»){/if}.</p>{/if}
</div>
