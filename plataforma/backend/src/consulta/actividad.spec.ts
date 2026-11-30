import { describe, expect, it } from 'vitest';
import { textoActividad, tipoValido } from './actividad.js';

// Actividad del sitio (P14; docs/19 §4, G): texto para personas por tipo; el correo va solo dentro de `usuario{}` y el texto nunca lleva correos ni direcciones.
describe('textoActividad', () => {
  it('eventos con persona: verbo y dispositivo entre comillas', () => {
    expect(textoActividad('evento', 'reglas_cambiadas', 'Nodo invernadero')).toBe('cambió los umbrales de «Nodo invernadero»');
    expect(textoActividad('evento', 'alta', 'Nodo 1')).toBe('dio de alta «Nodo 1»');
    expect(textoActividad('evento', 'baja', null)).toBe('dio de baja un dispositivo');
    expect(textoActividad('evento', 'reglas_cambiadas', 'N', { magnitud: 'Humedad' })).toBe('cambió los umbrales de «N» (Humedad)');
    expect(textoActividad('evento', 'canal_alta', 'Nodo 2', { canal_id: 'k', magnitud: 'snr', origen: 'api' })).toBe('agregó una magnitud a «Nodo 2» (snr)');
    // Retirar, volver a ofrecer y borrar (docs/10 §8.4 punto 73; docs/19 §4 AB, punto 6): la magnitud sale del detalle.
    expect(textoActividad('evento', 'canal_retirado', 'Nodo 2', { canal_id: 'k', magnitud: 'humedad', lecturas: 3, condiciones_cerradas: 0, origen: 'api' })).toBe('retiró una magnitud de «Nodo 2» (humedad)');
    expect(textoActividad('evento', 'canal_reofrecido', 'Nodo 2', { canal_id: 'k', magnitud: 'humedad', origen: 'api' })).toBe('volvió a ofrecer una magnitud de «Nodo 2» (humedad)');
    expect(textoActividad('evento', 'canal_borrado', 'Nodo 2', { canal_id: 'k', magnitud: 'humedad', origen: 'api' })).toBe('borró una magnitud sin lecturas de «Nodo 2» (humedad)');
    expect(textoActividad('evento', 'canal_borrado', 'Nodo 2', {})).toBe('borró una magnitud sin lecturas de «Nodo 2»');
  });
  it('relleno de una magnitud: cuántas lecturas salen del detalle, solo si es un entero; sin él, el texto genérico', () => {
    expect(textoActividad('evento', 'canal_rellenado', 'Nodo 2', { magnitud: 'rssi', rellenadas: 40 })).toBe('rellenó una magnitud de «Nodo 2» con 40 lecturas de las tramas retenidas (rssi)');
    expect(textoActividad('evento', 'canal_rellenado', 'Nodo 2', { magnitud: 'rssi', rellenadas: 1 })).toBe('rellenó una magnitud de «Nodo 2» con 1 lectura de las tramas retenidas (rssi)');
    expect(textoActividad('evento', 'canal_rellenado', 'Nodo 2', { rellenadas: '40' })).toBe('rellenó una magnitud de «Nodo 2» con lecturas de las tramas retenidas');
  });
  it('accesos: entró, salió, bloqueos; un tipo nuevo sin texto cae en el genérico (nunca vacío)', () => {
    expect(textoActividad('acceso', 'ok', null)).toBe('entró al sistema');
    expect(textoActividad('acceso', 'cierre', null)).toBe('cerró su sesión');
    expect(textoActividad('acceso', 'bloqueado', null)).toBe('quedó bloqueada por intentos fallidos');
    expect(textoActividad('evento', 'tipo_futuro', 'X')).toBe('tipo futuro en «X»');
    expect(textoActividad('acceso', 'otro', null)).toBe('acceso: otro');
  });
  it('eventos sin dispositivo (corrección del 11/11/2026): pasarelas, cuentas y términos, con el nombre de la pasarela o de la persona', () => {
    expect(textoActividad('evento', 'pasarela_alta', null, {}, 'Pasarela norte')).toBe('dio de alta la pasarela «Pasarela norte»');
    expect(textoActividad('evento', 'pasarela_baja', null)).toBe('dio de baja una pasarela');
    expect(textoActividad('evento', 'usuario_alta', null, {}, 'Ana')).toBe('dio de alta la cuenta de «Ana»');
    expect(textoActividad('evento', 'usuario_cambio', null, { motivo: 'texto libre' }, 'Ana')).toBe('cambió la cuenta de «Ana»'); // el motivo no sale
    expect(textoActividad('evento', 'usuario_baja', null, {}, 'Cuenta dada de baja · 3f2a')).toBe('se dio de baja (cuenta anonimizada)');
    expect(textoActividad('evento', 'terminos_aceptados', null)).toBe('aceptó los términos de uso');
    expect(textoActividad('evento', 'alta', 'Nodo 1', {}, 'ignorado')).toBe('dio de alta «Nodo 1»'); // con dispositivo, lo de siempre
  });
  it('enlaces públicos (17/11/2026; docs/19 §4, O, punto 4): publicó, renovó y revocó, con el título del enlace', () => {
    expect(textoActividad('evento', 'enlace_creado', null, { sitio_id: 'x' }, 'Aula de física')).toBe('publicó el enlace público «Aula de física»');
    expect(textoActividad('evento', 'enlace_renovado', null, {}, 'Aula de física')).toBe('renovó el enlace público «Aula de física»');
    expect(textoActividad('evento', 'enlace_revocado', null)).toBe('revocó un enlace público');
    expect(textoActividad('evento', 'enlace_tope', null, { sitio_id: 'x', max_enlaces: 20 })).toBe('fijó en 20 el tope de enlaces públicos del sitio');
    expect(textoActividad('evento', 'enlace_tope', null, { max_enlaces: '20; texto' })).toBe('cambió el tope de enlaces públicos del sitio');
    expect(textoActividad('evento', 'enlace_minimo', null, { sitio_id: 'x', minimo_dispositivos: 4, anterior: 3 })).toBe('fijó en 4 el mínimo de dispositivos de la vista pública del sitio');
    expect(textoActividad('evento', 'enlace_minimo', null, { minimo_dispositivos: '4<b>' })).toBe('cambió el mínimo de dispositivos de la vista pública del sitio');
  });
  describe('la estructura del sitio (24/11/2026; docs/19 §4 U, punto 4): una frase por caso, con el nombre del detalle', () => {
    it('sitio_alta', () => expect(textoActividad('evento', 'sitio_alta', null, { sitio_id: 'x', codigo: 'sede-norte', nombre: 'Sede Norte' }, 'Sede Norte')).toBe('creó el sitio «Sede Norte»'));
    it('sitio_cambio con otro nombre', () => expect(textoActividad('evento', 'sitio_cambio', null, { nombre: 'Sede Sur', nombre_anterior: 'Sede Norte', descripcion_cambiada: false }, 'Sede Sur')).toBe('cambió el nombre del sitio «Sede Norte» a «Sede Sur»'));
    it('sitio_cambio solo de la descripción', () => expect(textoActividad('evento', 'sitio_cambio', null, { nombre: 'Sede Sur', nombre_anterior: 'Sede Sur', descripcion_cambiada: true }, 'Sede Sur')).toBe('cambió la descripción del sitio «Sede Sur»'));
    it('zona_alta', () => expect(textoActividad('evento', 'zona_alta', null, { nombre: 'Norte' }, 'Norte')).toBe('creó la zona «Norte»'));
    it('zona_alta desde el lote', () => expect(textoActividad('evento', 'zona_alta', null, { nombre: 'Norte', origen: 'lote' }, 'Norte')).toBe('creó la zona «Norte» al dar de alta por lote'));
    it('zona_cambio con otro nombre', () => expect(textoActividad('evento', 'zona_cambio', null, { nombre: 'Sur', nombre_anterior: 'Norte', activo: true, activo_anterior: true }, 'Sur')).toBe('cambió el nombre de la zona «Norte» a «Sur»'));
    it('zona_cambio: retirada', () => expect(textoActividad('evento', 'zona_cambio', null, { nombre: 'Sur', nombre_anterior: 'Sur', activo: false, activo_anterior: true }, 'Sur')).toBe('retiró la zona «Sur»'));
    it('zona_cambio: vuelta a ofrecer', () => expect(textoActividad('evento', 'zona_cambio', null, { nombre: 'Sur', nombre_anterior: 'Sur', activo: true, activo_anterior: false }, 'Sur')).toBe('volvió a ofrecer la zona «Sur»'));
    it('zona_cambio: nombre y retiro a la vez; nombre y vuelta a la vez', () => {
      expect(textoActividad('evento', 'zona_cambio', null, { nombre: 'Sur', nombre_anterior: 'Norte', activo: false, activo_anterior: true }, 'Sur')).toBe('cambió el nombre de la zona «Norte» a «Sur» y la retiró');
      expect(textoActividad('evento', 'zona_cambio', null, { nombre: 'Sur', nombre_anterior: 'Norte', activo: true, activo_anterior: false }, 'Sur')).toBe('cambió el nombre de la zona «Norte» a «Sur» y la volvió a ofrecer');
    });
  });
  it('el filtro tipo: minúsculas y guion bajo, hasta 40', () => {
    expect(tipoValido('reglas_cambiadas')).toBe(true);
    expect(tipoValido("x' OR 1=1")).toBe(false);
    expect(tipoValido('a'.repeat(41))).toBe(false);
  });
});
