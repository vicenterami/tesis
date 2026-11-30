// Qué bloques plegables dejó abiertos o cerrados la persona (docs/19 §4 AE, punto 2): se recuerda en ESE navegador, por bloque y no por
// equipo, con `localStorage` envuelto en try/catch: en una ventana privada, con los datos del sitio bloqueados o en las pruebas, el
// acceso puede lanzar y entonces el bloque simplemente nace como su valor por omisión. Solo guarda un 1 o un 0 por bloque: ningún dato.
const PREFIJO = 'panel.plegado.';

// true = lo dejó abierto, false = lo dejó cerrado, null = nunca lo tocó (o no hay dónde guardarlo).
export function leerPlegado(clave: string): boolean | null {
  try {
    const v = localStorage.getItem(PREFIJO + clave);
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

export function guardarPlegado(clave: string, abierto: boolean): void {
  try {
    localStorage.setItem(PREFIJO + clave, abierto ? '1' : '0');
  } catch {
    /* sin almacenamiento: el bloque funciona igual, solo que no se acuerda */
  }
}
