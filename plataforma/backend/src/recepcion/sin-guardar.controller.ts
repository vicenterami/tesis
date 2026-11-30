import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiServiceUnavailableResponse, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { uuid } from '../consulta/validacion.js';
import { AlcanceService } from '../sesion/alcance.service.js';
import { Usuario } from '../sesion/guardia.js';
import { exigirEnAlguno } from '../sesion/permisos.js';
import type { UsuarioSesion } from '../sesion/permisos.js';
import { RecepcionService } from './recepcion.service.js';
import { ESPERA_SIN_GUARDAR_MS, MAX_CLAVES_SIN_GUARDAR, MAX_SIN_GUARDAR_EN_CURSO, MAX_TRAMAS_SIN_GUARDAR, TOPE_SIN_GUARDAR_MS } from './sin-guardar.js';

// «Lo que la trama trae y no se guarda» (docs/19 §4 AA, punto 6; docs/10 §8.4 punto 72 i). Vive con la recepción porque relee las tramas
// con sus adaptadores. Lee cargas crudas, que no son públicas (docs/10 §8.4 punto 6): exige `escribir`, quien puede agregar el canal.
@ApiTags('dispositivos')
@ApiCookieAuth('sesion')
@Controller('dispositivos')
export class SinGuardarController {
  constructor(private readonly recepcion: RecepcionService, private readonly alcance: AlcanceService) {}

  @Get(':id/sin-guardar')
  @ApiOperation({
    summary: 'Lo que las tramas del equipo traen y no se guarda (Etapa 4)',
    description:
      `Relee las ${MAX_TRAMAS_SIN_GUARDAR} tramas más recientes del equipo (aceptadas y en cuarentena, dentro de su retención) con el adaptador de su formato, sin ` +
      'escribir nada, y responde `revisadas` y `claves[{clave, magnitud, valor, unidad, visto, origen}]`: lo que traen y el equipo no tiene como canal. ' +
      '`magnitud`: la del catálogo que la recibiría (se agrega con POST /dispositivos/{id}/canales), o null si no hay magnitud ni alias para esa clave; ' +
      '`valor`: el último valor numérico visto (un texto no se muestra); `origen`: `carga` o `enlace` (la señal de una trama LoRaWAN). ' +
      '**Canales retirados** (docs/10 §8.4 punto 73; docs/19 §4 AB, punto 5d): una clave de una magnitud que el equipo tiene RETIRADA lleva `retirada: true` y `canal_id` (el que se vuelve a ofrecer); ' +
      'sin esos campos, la magnitud no está en el equipo y se agrega. **Lo que no viene** (punto 5c): `no_vienen[{canal_id, magnitud, nombre}]` son los canales en uso que NINGUNA de las tramas ' +
      'revisadas trae (con una trama LoRaWAN, `rssi` y `snr` cuentan como «vienen» si trae `rxInfo`); vacía si ninguna trama revisada se entendió. ' +
      `Hasta ${MAX_CLAVES_SIN_GUARDAR} claves: primero la señal y las claves con magnitud en el catálogo, después las demás; dentro de cada grupo, la más reciente primero; cada una recortada a 32 caracteres. Lee cargas crudas: exige la acción \`escribir\` (docs/20 §6). ` +
      `Topes, por proceso: una relectura a la vez; una cada ${ESPERA_SIN_GUARDAR_MS / 1000} s por persona y equipo, contada desde la última que terminó bien; y ${TOPE_SIN_GUARDAR_MS / 1000} s en total para el trabajo en la base, obtener la conexión incluido (docs/10 §8.4 punto 72 i).`,
  })
  @ApiHeader({ name: 'X-Clave-Admin', required: false, description: 'Sin sesión: la clave de administrador (HTTP_CLAVE_ADMIN), como usuario del sistema (docs/20 §5)' })
  @ApiParam({ name: 'id', description: 'UUID del dispositivo' })
  @ApiOkResponse({ description: '`{revisadas, claves[{clave, magnitud, valor, unidad, visto, origen, retirada?, canal_id?}], no_vienen[{canal_id, magnitud, nombre}]}`' })
  @ApiBadRequestResponse({ description: 'UUID inválido' })
  @ApiUnauthorizedResponse({ description: 'Sin sesión ni X-Clave-Admin' })
  @ApiForbiddenResponse({ description: 'Un perfil sin la acción escribir en ese sitio (docs/20 §6)' })
  @ApiTooManyRequestsResponse({ description: `\`codigo: sin_guardar_ocupado\` (ya hay ${MAX_SIN_GUARDAR_EN_CURSO} relectura en curso en este proceso) o \`sin_guardar_espera\` (la misma persona revisó bien este equipo hace menos de ${ESPERA_SIN_GUARDAR_MS / 1000} s); \`reintentar_en_s\` dice cuánto esperar` })
  @ApiServiceUnavailableResponse({ description: `\`codigo: sin_guardar_tiempo\`: la relectura pasó de ${TOPE_SIN_GUARDAR_MS / 1000} s en total (la conexión no llegó a tiempo, o la base canceló la sentencia)` })
  @ApiNotFoundResponse({ description: 'No existe, o es de otro sitio' })
  async sinGuardar(@Usuario() u: UsuarioSesion, @Param('id') id: string) {
    exigirEnAlguno(u, 'escribir');
    const dispositivoId = uuid(id, 'dispositivo');
    await this.alcance.exigirDispositivo(u, 'escribir', dispositivoId);
    const r = await this.recepcion.sinGuardar(dispositivoId, u.id ?? 'sistema');
    if (r === undefined) throw new NotFoundException('dispositivo no encontrado');
    return r;
  }
}
