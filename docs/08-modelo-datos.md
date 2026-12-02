# Modelo de datos (Etapa 2 — Diseño)

> **Sustenta:** OE2 (producto b) · criterio «diseña según estándares de calidad» (55 %) de la Etapa 2.
> **Notación:** entidad-relación (Chen/crow's foot). El diagrama se renderiza con Mermaid.
> Versión: borrador 1 — 8 de septiembre de 2026.

---

## 1. Qué modela y qué no

El modelo cubre el **estado de la plataforma**: sitios, dispositivos, sus mediciones, su estado de
salud y quién puede verlos. No modela el firmware del nodo ni la red de radio (lado del compañero),
que quedan del otro lado de la frontera (el tópico MQTT).

Principio rector: **el modelo interno es único**. No importa por qué vía ni en qué formato llegó una
trama; una vez pasado el pipeline de normalización, todo se guarda con la misma forma. Esa
uniformidad es la que resuelve la causa C1 (formatos dispares).

## 2. Entidades

| # | Entidad | Qué representa | Notas |
|---|---|---|---|
| 1 | **sitio** | Organización o instalación que agrupa dispositivos | Declara su **zona horaria** (IANA) y su **código**, el segmento del tópico (`sitio/<codigo>/…`, migración 11); el caso de validación es el Campus Dr. Luis Rivas del Canto (código `uct`). Desde la migración 26 (18/11/2026), `espera_primera_trama_h`: cuántas horas espera el sitio la primera trama de un equipo desde que entró en servicio antes de darlo por «Sin señal» (1 a 2 160, 168 por omisión; `docs/19 §2`) |
| 2 | **zona** | Subdivisión lógica de un sitio (edificio, sector, sala) | Un sitio tiene muchas zonas; su nombre no se repite en el sitio sin distinguir mayúsculas ni espacios de más, y una zona no se borra: se retira (`activo`, migración 28, `docs/19 §4` U) |
| 3 | **magnitud** | Catálogo de lo que se puede medir (temperatura, humedad, nivel…) | Define la unidad canónica (fija desde que se crea) y el rango válido (obligatorio, finito y con mínimo < máximo); desde la migración 27, el umbral alto, el bajo y la histéresis **sugeridos** (nulos hasta que se fijen; no crean reglas, rellenan el editor de reglas del canal). La aplicación crea magnitudes y cambia nombre, rango y sugeridos; ninguna se borra |
| 4 | **dispositivo** | Un nodo físico que reporta (ESP32, sensor LoRa…) | Pertenece a una zona; se identifica por un id físico (MAC/DevEUI, lista blanca `[a-z0-9-]`); declara su **vía** (mqtt, http, lorawan), su **formato** (`senml` o `plano` si llega directo; en la vía lorawan, el de su pasarela: `milesight` o `chirpstack`) y, si llega por LoRaWAN, su **pasarela** (migraciones 11 y 15) y, si su pasarela entrega la trama sin decodificar, su **perfil de decodificación** (`decodificador`, migración 17). Desde la migración 26, `en_servicio_desde`: desde cuándo se espera que reporte (el alta, y cada vuelta a `activo` desde `mantenimiento`; las filas anteriores, su `creado_en`), de donde se cuentan el plazo de la primera trama, el silencio que vigila el supervisor y las tramas esperadas de la entrega (`docs/10 §8.4` punto 68) |
| 5 | **canal** | Una magnitud concreta que un dispositivo reporta | Un dispositivo puede tener varios canales (temp + humedad). `retirado_en` (migración 31, 27/11/2026; nulo = en uso) lo retira sin borrarlo: no recibe lecturas ni se muestra y conserva su historia |
| 6 | **credencial** | Secreto de autenticación de un dispositivo o de una pasarela (exactamente uno de los dos es su titular, migración 16) | Permite rotación sin borrar al titular. `hash` guarda solo el resumen, nunca el secreto: `sha256$<base64>` desde el 13/11/2026; las anteriores, `scrypt$…`, siguen valiendo y la vía HTTP las convierte en su primera trama válida (`docs/11 §4`) |
| 7 | **medicion** | Una lectura: valor + unidad + tiempo | **Hypertable** de TimescaleDB (serie de tiempo) |
| 8 | **regla_umbral** | Límite que, al cruzarse, abre una condición | Con histéresis (umbral de disparo y de restauración) y, desde la migración 23 (11/11/2026), retardo de activación `retardo_s` (RF-14: abre solo si la medición lleva ese tiempo fuera de la banda) y `fuera_de_banda_desde` (desde cuándo, en la base para que un reinicio no reinicie la cuenta) |
| 9 | **condicion** | Un estado anómalo abierto de un dispositivo | Se abre y se cierra; guarda inicio, fin y duración |
| 10 | **evento** | Registro histórico de algo que pasó | Alta, baja, mantenimiento, apertura/cierre de condición, calibración de un canal (`canal_calibrado`); canal retirado, vuelto a ofrecer, borrado o rellenado (`canal_retirado`, `canal_reofrecido`, `canal_borrado`, `canal_rellenado`, migración 31); alta y cambios de usuarios (`usuario_alta`, `usuario_cambio`) y cambio de clave (`usuario_clave`), desde el 08/11/2026; configuración desde el panel (`dispositivo_configurado`, `reglas_cambiadas`), desde el 11/11/2026, con `usuario_id` = quién lo hizo (nulo = el sistema; migración 23, HU-11) |
| 11 | **cuarentena** | Trama rechazada por los filtros 1 a 3 (desconocida, malformada o inválida) o por el tope por emisor (`tope`: no cabía en el presupuesto de lecturas de la hora, migración 19) | Cruda, con motivo y detalle, una fila por trama; no contamina las series. **Hypertable** desde la migración 09 (retención 30 días). Por dispositivo y hora se guardan completas las primeras `TOPE_CUARENTENA_HORA` (60); las demás solo se cuentan (`docs/10 §8.4` punto 53). Lo que no tiene credencial no llega: lo corta el broker |
| 12 | **usuario** | Persona que accede a la plataforma | Con hash de contraseña (`scrypt`, N = 2¹⁷), nunca en claro; el email, en minúsculas, es su nombre de inicio de sesión; baja lógica (`activo`) y, desde la migración 22, `clave_temporal` con su vencimiento (`CLAVE_TEMPORAL_HORAS`: 2 h por defecto, 1–72; la asigna un administrador; debe cambiarla al entrar, `docs/20 §4`). Desde la migración 24 (11/11/2026): `administrador_sistema` (el perfil global, `docs/20 §2`), la baja con motivo (`desactivado_en`, `desactivado_por`, `motivo_baja`, con un `CHECK` de coherencia: activa ⇔ sin fecha ni motivo), `anonimizado_en` (baja por anonimización, `docs/20 §11`, solo por `fn_anonimizar_usuario`) y los términos aceptados (`terminos_version_aceptada`, `terminos_aceptados_en`, `docs/20 §12`) |
| 13 | **usuario_sitio** | Qué usuario puede ver qué sitio y con qué rol | Multi-tenencia: aísla los datos entre sitios. `rol` es `administrador`, `investigador`, `operador` o `consulta` (RF-44; los cuatro perfiles de sitio de `docs/20 §2`, migración 24; el quinto, administrador del sistema, es `usuario.administrador_sistema`); desde la migración 22, `activo`: quitarle un sitio a una persona es una baja lógica |
| 14 | **trama** | Trama cruda de un mensaje aceptado (al menos una lectura guardada, o entendido y solo con magnitudes sin canal declarado o de canales retirados) | **Hypertable**, solo inserción, retención 3 650 días por omisión (`docs/10 §8.4` punto 73 viii): auditoría y re-decodificación si un adaptador tuvo un error (migración 09) |
| 15 | **pasarela** | Quien publica en nombre de los nodos LoRaWAN: una pasarela con servidor de red embebido (ruta B) o un servidor de red externo (ruta C, `docs/10 §8.4` punto 45) | Una sirve a muchos nodos; su id físico es su usuario del broker, único también frente a los dispositivos (migración 11); **declara el formato** de lo que publica (`milesight` o `chirpstack`, migración 15) y sus nodos lo heredan: lo garantiza la base con una clave foránea compuesta `(pasarela_id, formato)` en cascada (`docs/10 §8.4` punto 47) |
| 16 | **estado_dispositivo** | Lo que el sistema escribe sobre cada dispositivo: la última trama aceptada | Una fila por dispositivo y sin `actualizado_en`: la fila de `dispositivo` queda para lo que edita una persona (migración 11). Se borra en cascada con su dispositivo: es un derivado, sin historia propia. Desde la migración 17 guarda también el contador de la última trama LoRaWAN guardada (`ultimo_fcnt`), con el que el filtro 3 descarta la repetida (`docs/10 §4.1`); desde la 19, los contadores de la hora en curso del tope por emisor (`ventana_inicio`, `ventana_lecturas`, `ventana_cuarentena`, `ventana_sobre_tope`, `ventana_omitidas`), que el filtro 6 escribe en el mismo `INSERT … ON CONFLICT` (`docs/10 §8.4` punto 53) |
| 17 | **metrica_broker** | Una muestra por minuto de los contadores `$SYS` del broker: descartes acumulados, mensajes y bytes en cola, clientes conectados, memoria | **Hypertable**, retención 90 días; la toma la conexión administradora del backend (migración 13, `docs/10 §8.4` punto 43) |
| 18 | **condicion_sistema** | Un estado anómalo de la plataforma, sin dispositivo (`broker_descarte`: el broker descarta o la cola pasa el 80 % del tope) | Misma forma que `condicion` (abierta/cerrada, una abierta por tipo); se abre y se cierra sola desde el muestreo del broker (migración 13) |
| 19 | **sesion** | Una sesión abierta de una persona en el panel (M7, `docs/20 §3`) | Su `id` es el hash SHA-256 del identificador que viaja en la cookie: la base nunca guarda lo que autentica. Vence a los 30 min sin actividad o a las 8 h de creada; cerrar la revoca (`revocada_en`). La limpia una función del dueño (`fn_limpiar_sesiones`) con el plazo de `acceso` (migración 22) |
| 20 | **acceso** | Un intento de inicio de sesión o un cierre (RF-46): instante, usuario si existe, email intentado, IP, resultado (`ok`, `clave_incorrecta`, `bloqueado`, `inactivo`, `cierre`) y sesión | **Hypertable**, solo inserción, retención 90 días (`RETENCION_ACCESO_DIAS`, migración 22); desde la 24, `id` (desempate del cursor de la actividad del sitio) |
| 21 | **preferencia** | Cómo quiere ver los datos una persona (HU-29, RF-56; `docs/19 §4`, H): unidades de temperatura y longitud, zona horaria («sitio» o una IANA), tema, tipos de condición con notificación, vistas guardadas y sitio por defecto | Una fila por persona (la clave es `usuario_id`), con `actualizado_en` y su disparador (bloqueo optimista de `PUT /preferencias`). La base sigue guardando la unidad estándar: solo cambia la visualización. Se borra con la baja (migración 24) |
| 22 | **mensaje_soporte** | Un mensaje del formulario de soporte (RF-61, HU-31): texto de 1 a 2 000 caracteres, quién y cuándo; `leido_en` | Lo lee el administrador del sistema (`GET /soporte`, por cursor); se borra con la baja de la cuenta (migración 24) |
| 23 | **enlace_publico** | Una vista publicada por enlace (RF-62, HU-32; `docs/19 §4`, O): sitio, magnitudes, ventana máxima, zonas publicadas con su nombre de entonces, título y descripción públicos, quién lo creó y cuándo, cuándo vence, la última renovación y la revocación | La base guarda el **SHA-256 del token** (`token_hash`, índice único), nunca el token; todo enlace vence (`expira_en` obligatorio, como mucho 180 días desde la creación o la renovación, por CHECK); la aplicación solo cambia el vencimiento, la renovación y la revocación, y un disparador no deja deshacer una revocación ni fechar en el futuro; pasados `retencion_dias` (31 a 365, 90 por omisión) desde que dejó de valer, su título, descripción y nombres de zona se anonimizan (`fn_anonimizar_enlaces_publicos`) y la fila queda. El tope de enlaces vivos de cada sitio, en `sitio.enlaces_publicos_max`, y el mínimo de dispositivos k de su vista pública, en `sitio.publico_minimo_dispositivos` (1 a 20; nulo = el del despliegue; la migración lo deja nulo en todos): k es del sitio, no de cada enlace (`enlace_publico.minimo_dispositivos` queda en desuso, con el valor que tenían los enlaces de antes; migración 25) |
| 24 | **enlace_publico_acceso** | Cuántas veces se cargó la pantalla de un enlace, por día en la zona horaria del sitio | Sin direcciones ni nada de quien visita; el backend cuenta en memoria y suma una vez por minuto; las filas de más de 90 días las borra `fn_limpiar_accesos_publicos` (migración 25) |
| 25 | **dispositivo_zona** | En qué zona estuvo cada dispositivo y desde cuándo (`desde`, `hasta`; `hasta` nulo = la zona actual) | La llena un disparador al crear el dispositivo y al cambiarle la zona (cierra la estadía abierta y abre otra, a la hora del reloj); la aplicación solo la lee. Las estadías de un equipo no se solapan (`EXCLUDE` con `btree_gist`) y no se borran en cascada (`ON DELETE RESTRICT` hacia `dispositivo` y `zona`). La vista pública atribuye cada lectura a la zona donde estaba el equipo cuando se tomó: mover un equipo no cambia el pasado de ninguna zona (`docs/19 §4`, O, punto 2). Al migrar, cada dispositivo entra con su zona actual desde `-infinity` (un cambio de zona anterior no quedó guardado; migración 25) |
| 26 | **magnitud_alias** | Una clave del JSON decodificado por la pasarela (formatos `milesight` y `chirpstack`) y la magnitud a la que corresponde | La clave es la clave primaria: una clave apunta a una sola magnitud en todo el catálogo; en minúsculas, con forma acotada y sin las claves que esos formatos usan para otra cosa. Sembrada con las 8 que antes vivían en el código. La aplicación inserta; quitar uno, solo por `fn_quitar_alias` (migración 27) |
| 27 | **receta_decodificacion** | Cómo leer la `data` en base64 de un nodo LoRaWAN cuando su pasarela la entrega sin decodificar: código, nombre y largo exacto de la trama | Solo dato, sin expresiones; **escritura única**: no se edita ni se borra (corregir es crear la `-v2` y «reemplazar por»). La crea, junto con sus campos, `fn_crear_receta`; `dispositivo.decodificador` es clave foránea hacia ella (migración 27) |
| 28 | **receta_campo** | Un campo de una receta: magnitud, desplazamiento, tipo de entero (8, 16 o 32 bits, con o sin signo, *big* o *little-endian*) y valor = (crudo + `sumar_antes`) × `multiplicar_por` ÷ `dividir_por` | Copia `largo_bytes` de su receta por clave foránea compuesta, y un `CHECK` asegura que cabe en la trama; de 1 a 32 por receta, cada magnitud a lo más una vez; enteros `int4` (migración 27) |

28 entidades (OE2, producto b, pide ≥ 8). Cinco son hypertables, particionadas por tiempo: `medicion` (la serie de tiempo),
desde la migración 09 `trama` y `cuarentena`, desde la 13 `metrica_broker` y desde la 22 `acceso` (para borrar lo vencido por
fragmentos enteros con `drop_chunks`). El resto son tablas relacionales normales de PostgreSQL.

### Dominios del modelo

Las 28 entidades se agrupan en cinco dominios, y **cada tabla pertenece a uno solo**. Esta tabla es la **única fuente** de ese
reparto: `informe-oficial/figuras/generar-figuras.sh` la lee para dibujar el diagrama por dominios del cuerpo del informe y, en su
anexo, un diagrama con columnas por cada dominio, y `generar-figuras.sh --verificar` falla si una tabla de la base no figura aquí,
figura dos veces o se nombra una que no existe. Una tabla nueva se agrega aquí, en su dominio, en la misma migración que la crea.
El orden de las filas es el de arriba abajo en el diagrama del cuerpo. Los grupos de tablas separados por «;» son las partes en que el anexo dibuja un dominio con muchas columnas, que no cabe legible en una sola figura; el cuerpo lo dibuja entero.

| Dominio | Tablas | De qué se ocupa |
|---|---|---|
| **Cuentas y sesión** | `usuario`, `usuario_sitio`, `mensaje_soporte`; `sesion`, `acceso`, `preferencia` | Las personas: quién entra a qué sitio y con qué rol, sus sesiones e intentos de acceso, sus preferencias y sus mensajes de soporte |
| **Sitios y dispositivos** | `sitio`, `zona`, `pasarela`; `dispositivo`, `dispositivo_zona`, `estado_dispositivo`; `credencial`, `canal`; `magnitud`, `magnitud_alias`, `receta_decodificacion`, `receta_campo` | El inventario: dónde está cada equipo, quién lo identifica ante el broker, qué magnitudes reporta y cuál es su estado actual; y el catálogo con que se lee lo que envía (magnitudes, alias y recetas de decodificación) |
| **Recepción y mediciones** | `trama`, `cuarentena`, `medicion`, `metrica_broker` | Lo que entra: la trama cruda aceptada o rechazada, la serie de tiempo normalizada y las muestras del propio broker |
| **Alertas y actividad** | `regla_umbral`, `condicion`, `condicion_sistema`, `evento` | Lo que el sistema vigila y lo que pasó: umbrales, estados anómalos abiertos y el registro histórico |
| **Vista pública** | `enlace_publico`, `enlace_publico_acceso` | Los enlaces que publican una vista de un sitio sin iniciar sesión, y su contador de visitas |

**Cómo leer el diagrama por dominios del informe.** Cada recuadro es un dominio. Dentro de un recuadro, una flecha por cada par de tablas
relacionadas por clave foránea, de la tabla referida (el «uno») a la que la contiene (los «muchos»). Entre recuadros, **una sola flecha por
par de dominios**, del dominio de la tabla referida al de la que la contiene, rotulada con las tablas referidas (por ejemplo, «sitio»:
tablas de ese dominio apuntan a `sitio`); el detalle, tabla por tabla, está en las figuras con columnas del anexo «Modelo de datos por
dominio». Dos limitaciones del ER de la base, que el diagrama hereda: dos claves foráneas entre el mismo par de tablas se dibujan como una
(hoy, `dispositivo` → `pasarela`, que tiene dos, y `enlace_publico` → `usuario`, por `creado_por` y `revocado_por`), y la cardinalidad
se dibuja siempre «uno a muchos» aunque la relación sea uno a uno (`estado_dispositivo` → `dispositivo`, `preferencia` → `usuario`) o la
clave sea opcional (verificado en la base el 18/11/2026). La flecha resumen sale de la base: si una clave foránea cruza dos dominios y no
figura en el rótulo, `generar-figuras.sh --verificar` falla.

## 3. Diagrama entidad-relación

> Diagrama **generado desde la base de datos real** por `informe-oficial/figuras/generar-figuras.sh` (`db/pruebas/er-mermaid.sql`). No editar a mano: si el esquema cambia, se regenera.

```mermaid
erDiagram
    usuario ||--o{ acceso : acceso
    dispositivo ||--o{ canal : canal
    magnitud ||--o{ canal : canal
    dispositivo ||--o{ condicion : condicion
    regla_umbral ||--o{ condicion : condicion
    dispositivo ||--o{ credencial : credencial
    pasarela ||--o{ credencial : credencial
    dispositivo ||--o{ cuarentena : cuarentena
    pasarela ||--o{ dispositivo : dispositivo
    receta_decodificacion ||--o{ dispositivo : dispositivo
    zona ||--o{ dispositivo : dispositivo
    dispositivo ||--o{ dispositivo_zona : dispositivo_zona
    zona ||--o{ dispositivo_zona : dispositivo_zona
    sitio ||--o{ enlace_publico : enlace_publico
    usuario ||--o{ enlace_publico : enlace_publico
    enlace_publico ||--o{ enlace_publico_acceso : enlace_publico_acceso
    dispositivo ||--o{ estado_dispositivo : estado_dispositivo
    dispositivo ||--o{ evento : evento
    usuario ||--o{ evento : evento
    magnitud ||--o{ magnitud_alias : magnitud_alias
    canal ||--o{ medicion : medicion
    usuario ||--o{ mensaje_soporte : mensaje_soporte
    sitio ||--o{ pasarela : pasarela
    sitio ||--o{ preferencia : preferencia
    usuario ||--o{ preferencia : preferencia
    magnitud ||--o{ receta_campo : receta_campo
    receta_decodificacion ||--o{ receta_campo : receta_campo
    canal ||--o{ regla_umbral : regla_umbral
    usuario ||--o{ sesion : sesion
    dispositivo ||--o{ trama : trama
    usuario ||--o{ usuario : usuario
    sitio ||--o{ usuario_sitio : usuario_sitio
    usuario ||--o{ usuario_sitio : usuario_sitio
    sitio ||--o{ zona : zona
    acceso {
        timestamptz instante
        uuid usuario_id FK
        text email_intentado
        inet ip
        text resultado
        text sesion_id
        uuid id
    }
    canal {
        uuid id PK
        uuid dispositivo_id FK
        text magnitud_codigo FK
        text etiqueta
        timestamptz actualizado_en
        float escala_cero
        float escala_cien
        timestamptz retirado_en
    }
    condicion {
        uuid id PK
        uuid dispositivo_id FK
        uuid regla_id FK
        text tipo
        timestamptz abierta_en
        timestamptz cerrada_en
    }
    condicion_sistema {
        uuid id PK
        text tipo
        jsonb detalle
        timestamptz abierta_en
        timestamptz cerrada_en
    }
    credencial {
        uuid id PK
        uuid dispositivo_id FK
        text hash
        bool activa
        timestamptz creada_en
        timestamptz actualizado_en
        uuid pasarela_id FK
    }
    cuarentena {
        uuid id PK
        text origen
        text topico
        text motivo
        bytea payload_crudo
        timestamptz recibido_en PK
        text detalle
        uuid dispositivo_id FK
    }
    dispositivo {
        uuid id PK
        uuid zona_id FK
        text id_fisico
        text nombre
        text estado
        int intervalo_esperado_s
        timestamptz visto_por_ultima_vez "deprecada"
        timestamptz creado_en
        timestamptz actualizado_en
        text via
        text formato FK
        uuid pasarela_id FK
        text decodificador FK
        timestamptz en_servicio_desde
    }
    dispositivo_zona {
        uuid dispositivo_id PK,FK
        uuid zona_id FK
        timestamptz desde PK
        timestamptz hasta
    }
    enlace_publico {
        uuid id PK
        uuid sitio_id FK
        text token_hash
        ARRAY magnitudes
        text ventana_maxima
        jsonb zonas
        smallint minimo_dispositivos "deprecada"
        text titulo
        text descripcion
        uuid creado_por FK
        timestamptz creado_en
        timestamptz expira_en
        timestamptz renovado_en
        timestamptz revocado_en
        uuid revocado_por FK
        smallint retencion_dias
        timestamptz anonimizado_en
    }
    enlace_publico_acceso {
        uuid enlace_id PK,FK
        date dia PK
        int cuenta
    }
    estado_dispositivo {
        uuid dispositivo_id PK,FK
        timestamptz visto_por_ultima_vez
        bigint ultimo_fcnt
        timestamptz ventana_inicio
        int ventana_lecturas
        int ventana_cuarentena
        int ventana_sobre_tope
        int ventana_omitidas
    }
    evento {
        uuid id PK
        uuid dispositivo_id FK
        text tipo
        jsonb detalle
        timestamptz ocurrido_en
        uuid usuario_id FK
    }
    magnitud {
        text codigo PK
        text nombre
        text unidad_canonica
        float rango_min
        float rango_max
        timestamptz actualizado_en
        float umbral_alto_sugerido
        float umbral_bajo_sugerido
        float histeresis_sugerida
    }
    magnitud_alias {
        text clave PK
        text magnitud_codigo FK
        timestamptz creado_en
    }
    medicion {
        uuid canal_id FK
        timestamptz tiempo
        float valor
        text unidad
        timestamptz recibido_en
        text origen_tiempo
    }
    mensaje_soporte {
        uuid id PK
        uuid usuario_id FK
        text texto
        timestamptz creado_en
        timestamptz leido_en
    }
    metrica_broker {
        timestamptz tiempo PK
        bigint mensajes_descartados
        int mensajes_en_cola
        bigint bytes_en_cola
        int clientes_conectados
        bigint memoria_bytes
    }
    pasarela {
        uuid id PK
        uuid sitio_id FK
        text id_fisico
        text nombre
        bool activo
        timestamptz visto_por_ultima_vez
        timestamptz creado_en
        timestamptz actualizado_en
        text formato
    }
    preferencia {
        uuid usuario_id PK,FK
        text unidad_temperatura
        text unidad_longitud
        text zona_horaria
        text tema
        ARRAY notificar
        jsonb vistas
        uuid sitio_predeterminado FK
        timestamptz creado_en
        timestamptz actualizado_en
        ARRAY magnitudes_ocultas
    }
    receta_campo {
        text receta_codigo PK,FK
        int largo_bytes FK
        int orden PK
        text magnitud_codigo FK
        int desplazamiento
        text tipo
        int sumar_antes
        int multiplicar_por
        int dividir_por
    }
    receta_decodificacion {
        text codigo PK
        text nombre
        int largo_bytes
        timestamptz creado_en
    }
    regla_umbral {
        uuid id PK
        uuid canal_id FK
        float umbral_alto
        float umbral_bajo
        float histeresis
        timestamptz actualizado_en
        int retardo_s
        timestamptz fuera_de_banda_desde
    }
    sesion {
        text id PK
        uuid usuario_id FK
        timestamptz creada_en
        timestamptz ultima_actividad
        timestamptz expira_en
        timestamptz revocada_en
        inet ip
        text agente
    }
    sitio {
        uuid id PK
        text nombre
        text descripcion
        timestamptz creado_en
        text zona_horaria
        timestamptz actualizado_en
        bool activo
        text codigo
        smallint enlaces_publicos_max
        smallint publico_minimo_dispositivos
        int espera_primera_trama_h
    }
    trama {
        uuid id PK
        uuid dispositivo_id FK
        timestamptz recibido_en PK
        text topico
        bytea payload
        text adaptador
    }
    usuario {
        uuid id PK
        text nombre
        text email
        text hash_password
        timestamptz creado_en
        timestamptz actualizado_en
        bool activo
        bool clave_temporal
        timestamptz clave_temporal_vence_en
        bool administrador_sistema
        timestamptz desactivado_en
        uuid desactivado_por FK
        text motivo_baja
        timestamptz anonimizado_en
        int terminos_version_aceptada
        timestamptz terminos_aceptados_en
    }
    usuario_sitio {
        uuid usuario_id PK,FK
        uuid sitio_id PK,FK
        text rol
        timestamptz actualizado_en
        bool activo
    }
    zona {
        uuid id PK
        uuid sitio_id FK
        text nombre
        timestamptz actualizado_en
        bool activo
    }
```

## 4. Decisiones de diseño (y su porqué)

| Decisión | Razón |
|---|---|
| **`medicion` referencia a `canal`, no a `dispositivo`** | Un dispositivo mide varias magnitudes; el canal es la unidad real de una serie de tiempo (dispositivo 007 + temperatura) |
| **`magnitud` es un catálogo con unidad canónica y rango** | Permite validar en el pipeline (filtro 3): un valor fuera del rango o con unidad que no calza va a cuarentena |
| **`credencial` es una entidad aparte, no un campo del dispositivo** | Permite **rotar** la credencial sin borrar ni recrear el dispositivo, y llevar histórico |
| **`condicion` tiene `abierta_en` y `cerrada_en`** | Modela un estado con duración (sensor caído desde las 14:00, restaurado a las 16:30), no un evento puntual |
| **`cuarentena` está separada de `medicion`, atribuida al dispositivo cuando se sabe cuál es** | Lo rechazado nunca entra a las series; se conserva crudo, con motivo y detalle, para diagnóstico (resuelve la pregunta de defensa «¿y si mandan cualquier cosa?») |
| **`usuario_sitio` como tabla intermedia con rol** | Multi-tenencia: un usuario ve solo sus sitios; el aislamiento se aplica en la capa de datos (RNF-08/RF-41) |
| **`sitio.zona_horaria` con nombre IANA** | Los filtros por día se resuelven en la zona del sitio dentro de la base; un desfase fijo fallaría con el horario de verano (`docs/13`) |
| **Identificadores `uuid`** | Evitan colisiones al fusionar datos de varios sitios y no revelan volumen (a diferencia de un id secuencial) |
| **`medicion` como hypertable de TimescaleDB** | Particionado por tiempo + `time_bucket` para agregación rápida (ver `docs/07`) |

## 5. Cómo se conecta con el resto del diseño

- El **pipeline de recepción** (`docs/06`) escribe en `medicion` (si la trama es válida) o en
  `cuarentena` (si no), y actualiza `estado_dispositivo.visto_por_ultima_vez` y las `condicion`.
- La **API REST** (patrón B) lee de estas tablas para el dashboard: histórico desde `medicion` con
  `time_bucket`, estado desde `dispositivo`, `estado_dispositivo` y `condicion`.
- La **supervisión de salud** compara `estado_dispositivo.visto_por_ultima_vez` contra `intervalo_esperado_s` —el **silencio máximo normal** del dispositivo, no su periodo: periodo más las pérdidas que admite el medio, regla práctica 2 × periodo (decisión del 07/10/2026, `docs/10 §8.4` punto 23, migración 10)— para abrir
  condiciones de tipo `sin_comunicacion`. Desde la migración 26 el silencio se cuenta desde el más reciente entre esa última trama y
  `dispositivo.en_servicio_desde`, y a quien nunca envió una trama se le abre la misma condición cuando `en_servicio_desde` +
  `sitio.espera_primera_trama_h` ya pasó (`docs/10 §8.4` punto 68).

## 6. Convenciones del esquema (aplicadas en la migración 05)

Reglas que rigen toda tabla nueva o modificada. Provienen de práctica de la industria sobre esquemas
PostgreSQL en producción y se verificaron contra la base real (`plataforma/pruebas/verificar-todo.sh`).

| Convención | Regla | Por qué | Estado |
|---|---|---|---|
| Nombres | Español, `snake_case`, singular; PK `id` (uuid) salvo catálogos con código natural (`magnitud.codigo`) | Consistencia con el dominio del informe | ✅ |
| Restricciones con nombre | Toda restricción se nombra con prefijo: `pk_`, `fk_<tabla>_<destino>`, `uq_`, `ck_`, `idx_`, `trg_`, `fn_` | Un nombre autogenerado (`canal_dispositivo_id_fkey`) no dice qué protege ni se puede citar en un informe o en un error | ✅ restricciones; 🟡 índices, disparadores y funciones: 5 objetos anteriores a la convención o que se le escaparon, listados como excepción en el paso 1b del guardián, se renombran en la próxima migración de esquema (los índices que crea TimescaleDB llevan el nombre que él les pone) |
| Índice por cada FK | Cada clave foránea lleva su índice | Postgres no lo crea solo; sin él cada `JOIN` y cada `ON DELETE` recorre la tabla | ✅ paso 1b del guardián |
| Tipos | `text` (nunca `varchar(n)`), `timestamptz` (nunca `timestamp`), `uuid`, `boolean`. `double precision` **solo** para mediciones físicas, que tienen incertidumbre propia; `numeric(p,s)` para dinero o cantidades exactas (no hay hoy) | Un límite arbitrario obliga a migrar; un `timestamp` sin zona es ambiguo; el flotante binario no sirve para dinero | ✅ paso 1b del guardián |
| Auditoría | `creado_en` y `actualizado_en` con disparador `trg_<tabla>_actualizado_en` en toda tabla mutable (salvo `estado_dispositivo`, a propósito: la escribe el sistema en cada trama, `docs/10 §8.4` punto 27; y `sesion`, por lo mismo: la renueva el guardia en cada petición, y `ultima_actividad` y `revocada_en` dicen cuándo cambió, migración 22); las de solo inserción (`medicion`, `evento`, `cuarentena`, `trama`, `acceso`) llevan solo su instante | Saber cuándo cambió algo sin depender de la aplicación. `creado_por`/`actualizado_por` llegarán con M7 (usuarios) | ✅ paso 1b del guardián |
| Baja lógica | `dispositivo.estado = 'baja'`, `sitio.activo`, `usuario.activo`, `usuario_sitio.activo` (migración 22), `credencial.activa`; nunca `DELETE` sobre entidades con historia (la aplicación no tiene `DELETE` en ninguna tabla; las sesiones vencidas las borra `fn_limpiar_sesiones` y las reglas de umbral que se quitan de un canal, `fn_quitar_reglas` (migración 23), funciones del dueño acotadas, como `fn_retencion_drop_chunks`) | Conserva la historia y no rompe las filas que referencian el registro | ✅ |
| Dominios cerrados | Si el **código** interpreta los valores (`estado`, `condicion.tipo`, `rol`, `cuarentena.motivo` desde la migración 07) → `CHECK`. Si el **usuario** los administra (magnitudes) → tabla catálogo con código estable y nombre visible | Un `CHECK` exige `ALTER` para crecer y no guarda etiqueta ni orden; un catálogo para valores que solo entiende el código sería una indirección vacía | ✅ |
| Foto por valor | Lo que un registro **posee** se copia (`medicion.unidad`, `evento.detalle` con el umbral vigente); lo que **referencia** se lee por FK (`condicion.regla_id` como procedencia) | Cambiar el catálogo o una regla no debe reinterpretar el pasado | ✅ |
| JSON solo para fotos | `jsonb` únicamente para capturar un contenido tal como fue (`evento.detalle`); nunca para datos de dominio consultables | Lo consultable va en columnas con tipo y FK | ✅ |
| Ledger sobre contador | Las series (`medicion`) y los hechos (`evento`, `condicion`) son registros que se acumulan; `visto_por_ultima_vez` es un derivado recalculable, no la fuente | Un contador se corrompe en silencio; un registro se audita y se recalcula | ✅ |
| Comentarios en el modelo | `COMMENT ON` en toda columna cuya razón de ser no es obvia (qué es, quién la escribe, qué no hacer con ella) | El comentario viaja con la base y lo ve quien lea el esquema sin abrir el informe | ✅ cada migración comenta sus columnas (el conteo lo da la base: `pg_description`; el «10» escrito a mano el 23/09 llevaba semanas desactualizado) |
| Migraciones idempotentes | Cada `NN-*.sql` puede reejecutarse sin duplicar ni pisar nada (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, `CREATE OR REPLACE`). La 14 (permisos del rol de la aplicación) es la única que se **edita y reaplica** cuando una migración posterior agrega tablas o columnas que la aplicación escribe (hoy repite los permisos de la 16, 21, 22, 23, 24, 25, 26, 27 y 28). Una regla que redefinen varias migraciones: la última la reemplaza y las anteriores solo la crean si no existe (los motivos de cuarentena: 07, 09 y 12; el decodificador del dispositivo: la 17 crea su `CHECK` solo si no existe la clave foránea de la 27) | Permite aplicar el mismo archivo en cualquier ambiente sin miedo | ✅ desde el 16/10, de la 02 a la última en cada `banco.sh encender`: se reaplican y el esquema (con permisos y comentarios) y el catálogo deben quedar idénticos (`banco.sh migraciones`, `docs/16 §37`); antes, 02–06 y 07, 09, 11 y 12 a mano en bases desechables (`docs/16 §13`). La 01 es el esquema base y no se repite |
| Tercera forma normal | Cada hecho vive en una sola tabla; las relaciones muchos a muchos se resuelven con entidades de asociación con identidad propia (`canal` = dispositivo × magnitud, `usuario_sitio` = usuario × sitio); ningún atributo depende de otro que no sea la clave | Sin redundancia no hay anomalías de actualización: cambiar el nombre de un dispositivo se hace en una fila. **¿Por qué no más allá?** Más formas normales no es mejor por sí solo: cada una elimina un tipo específico de anomalía. La 4FN y la 5FN resuelven dependencias multivaluadas o de reunión, que en este modelo no existen; no aportarían nada y cada tabla extra agregaría un JOIN a cada consulta. No es una ley universal: es que aquí no están las anomalías que esas formas resuelven | ✅ |
| Redundancia solo como foto | Las únicas copias son las «fotos por valor» (fila anterior): están **desnormalizadas a propósito** porque el pasado no debe reinterpretarse | Una desnormalización se documenta con su razón; si no tiene razón, es un error | ✅ |
| Clave natural única | Además del `id`, cada tabla declara qué la hace única en el dominio: `medicion (canal_id, tiempo)`, `canal (dispositivo_id, magnitud_codigo)`, `dispositivo.id_fisico`, `usuario.email`, `usuario_sitio (usuario_id, sitio_id)` | El `id` evita duplicar filas por accidente solo si existe la clave natural; en `medicion` sostiene la idempotencia ante reentregas QoS 1 (migración 06) | ✅ |
| Cambio sobre datos reales | Todo script que modifique una base con datos: `BEGIN` → `SELECT` de preflight (cuántas filas, qué valores) → cambio → **el mismo** `SELECT` → `COMMIT` o `ROLLBACK`; `SET lock_timeout` antes de un `ALTER`; si un disparador depende de la columna, se suelta y recrea **en la misma transacción** | Ver el antes y el después en la misma sesión es la única prueba de que el cambio hizo lo que se creía | regla (aplica desde el primer despliegue) |
| Parámetros con tipo | Todo `$N` que no se compare directo con una columna lleva cast (`$1::int`, `$2::timestamptz`, `ANY($3::uuid[])`): en `INSERT … SELECT` y en expresiones Postgres asume `text` y TypeScript no lo atrapa | El error aparece en producción con un dato que en desarrollo no existía | regla |
| Deprecación | Una columna en uso no se borra: se comenta como DEPRECADA con fecha y reemplazo, y se elimina en una migración posterior | El código que la lee puede estar desplegado | regla |
| Qué NO va en la base | Validaciones de negocio, transiciones de estado, permisos y cálculos con reglas cambiantes viven en el backend (el pipeline). En la base quedan integridad referencial, unicidad, rangos fijos, `actualizado_en`. Hay **diez disparadores** y ninguno tiene lógica de negocio: los nueve `trg_*_actualizado_en` y `sitio_zona_horaria_valida` (rechaza una zona que no sea IANA, `docs/13`). La compresión de TimescaleDB **no** es un disparador: es un trabajo del planificador de la extensión, que corre cada 12 h (`timescaledb_information.jobs`) | Las reglas cambian con el negocio; la integridad no | ✅ |

## 7. Estado derivado, estado persistido y foto

Tres tipos de dato que se confunden y que aquí tienen destino distinto:

| Tipo | Ejemplo | Dónde vive | Cuándo se calcula |
|---|---|---|---|
| **Derivado al leer** | `en_linea` (¿la más reciente entre la última trama y `en_servicio_desde`, hace menos de 2 × intervalo?; nulo sin tramas) y `espera_hasta` (`en_servicio_desde` + la espera del sitio, mientras no haya enviado ninguna) | se calcula en la consulta, no se guarda | cada lectura de la API; nunca escribe |
| **Persistido por proceso** | `condicion` tipo `sin_comunicacion` | fila en `condicion`, la abre el barrido periódico (M4) | cada 60 s, una sola vez por transición |
| **Persistido por trama** | `condicion` tipo `tope_superado` y los contadores `ventana_*` de `estado_dispositivo` | los escribe el pipeline (filtros 3 y 6) al rechazar una trama que no cabe en el presupuesto de la hora y al cerrar la hora dentro del presupuesto (`docs/10 §8.4` punto 53) | en cada trama; la condición, una sola vez por transición |
| **Persistido por trama** | `condicion` tipo `reloj_desviado` | la abre el pipeline (filtro 4) cuando la marca de una pasarela difiere más de 10 min de la llegada y la cierra con la primera marca de pasarela plausible del mismo dispositivo (`docs/10 §8.4` punto 54, migración 20) | en cada trama; la condición, una sola vez por transición |
| **Persistido por proceso** | `condicion_sistema` tipo `broker_descarte` y las muestras de `metrica_broker` | las escribe el muestreo de la cola del broker (`docs/10 §8.4` punto 43) | cada 60 s; abre al descartar o al 80 % de la cola, cierra tras dos muestras normales |
| **Exigido en la transición** | «un dispositivo dado de baja no acepta tramas» | el pipeline lo evalúa contra el dato del momento | en cada trama |
| **Foto** | `evento.detalle` (valor y umbral al dispararse), `medicion.unidad` | columna copiada | una vez, al ocurrir |

Regla operativa: **una lectura nunca escribe** (un `GET` que hace `UPDATE` no se puede cachear y toma
bloqueos en tablas que todos leen); lo que deba persistirse lo hace un proceso programado; lo que deba
cumplirse se exige en la transición. El panel muestra el derivado al instante y la base queda
consistente para reportes.

## 8. Pendiente

- [x] Retención con `drop_chunks` desde una tarea programada (`RetencionService`, 07/10/2026: `trama` y `cuarentena` 30 días;
      `medicion` sin límite salvo que se defina `RETENCION_MEDICION_DIAS`; cada corrida queda en `evento`; los agregados como vistas materializadas siguen pendientes) y agregados como vistas materializadas (edición Apache
      de TimescaleDB, decisión del 06/10/2026: `docs/14 §2`, `docs/10 §8.4` punto 11).
- [ ] Validar el modelo contra el catálogo de magnitudes real, cuando se acuerden los sensores con el
      compañero.
- [x] **Canal retirado** (migración 31, 27/11/2026; `docs/10 §8.4` punto 73, `docs/19 §4` AB; `docs/16 §108`): `canal.retirado_en timestamptz`,
      que admite nulo (nula = en uso); el canal retirado no recibe ni se muestra y conserva sus mediciones y sus reglas; se vuelve a ofrecer
      sobre la misma fila (la unicidad de dispositivo y magnitud se conserva). Borrar exige cero mediciones: `fn_borrar_canal_vacio(uuid)`
      (`SECURITY DEFINER`, con la fila del canal tomada `FOR UPDATE`), y la clave foránea de `medicion`, sin cascada, es la segunda guarda;
      `plataforma_app` recibe `UPDATE` solo de `retirado_en` y la ejecución de la función, y sigue sin `DELETE` sobre `canal` (repetido en la 14).
      Eventos del dispositivo, con quién (§7: foto por valor): `canal_retirado` y `canal_reofrecido` (`{canal_id, magnitud, origen}`; el primero,
      además, `lecturas` y `condiciones_cerradas`), `canal_borrado` y `canal_rellenado`. En el panel desde el mismo día (`docs/19 §4` AB).
- [x] Llevar el diagrama al informe (generado desde la base real por `generar-figuras.sh`).
- [x] **Entidad `pasarela`** (migración 11, 08/10/2026; gateway LoRaWAN; decisión del 06/10, `docs/10 §8.4`; desde el 08/10 es la vía LoRaWAN del sistema, punto 24): `id`, `sitio_id`, identificador
      físico (EUI o número de serie), nombre, `visto_por_ultima_vez`; `dispositivo.pasarela_id` opcional (un
      dispositivo puede llegar por celular sin pasarela). Es una entidad, no un atributo del dispositivo, porque
      una pasarela sirve a muchos dispositivos y tiene estado propio. Se autentica en el broker con su propia
      credencial y publica solo bajo su tópico, con el DevEUI de cada nodo en el tópico y en el cuerpo (`docs/10 §8.4` puntos 24 y 47).
- [x] **Declarar vía, formato y pasarela en el alta (HU-11, hecho el 12/10) y que el filtro 2 use el formato declarado** (15/10,
      `docs/10 §8.4` punto 47, `docs/16 §27`): un dispositivo directo declara `senml` o `plano`; uno lorawan no lo envía y copia el de su
      pasarela. La demostración pasó a publicar solo SenML, que es lo que declara `dev-0001` (`docs/15` §3 y §4).
- [x] **Alias de claves en el catálogo: tabla `magnitud_alias`, migración 27 (23/11/2026)** (TT-12; decidido el 15/10/2026 como
      columna y cambiado a tabla el 20/11/2026; `docs/10 §8.4` puntos 47 y 69). Hasta el 23/11/2026 el mapa «clave del JSON decodificado →
      magnitud» vivía en el código (`mapa-claves.ts`: 8 claves hacia 4 magnitudes), porque nadie podía editar el catálogo; desde el
      bloque 3 de TT-12 la recepción lo lee de esta tabla. Lo escrito el 15/10 era una columna `magnitud.alias text[]`; **se cambia por
      una tabla** `magnitud_alias` (`clave text` como clave primaria, en minúsculas y con la forma `^[a-z0-9_.-]{1,64}$` por `CHECK`;
      `magnitud_codigo`, clave foránea a `magnitud` en cascada), sembrada con las 8 claves del código. **Porqué:** la regla «una clave
      apunta a una sola magnitud en todo el catálogo» la garantiza la clave primaria; con un arreglo por magnitud haría falta un
      disparador que revisara las demás filas. No se admiten como alias las claves que los formatos de pasarela usan para otra cosa
      (`deveui`, `devicename`, `applicationid`, `applicationname`, `fcnt`, `fport`, `data`, `time`, `rxinfo`, `txinfo`, `deviceinfo`,
      `object`). Es la regla de §4: lo que administra el usuario vive en un catálogo. La tabla ya está en §2, en el diagrama de §3 y en el
      conteo de entidades; desde el bloque 3 de TT-12 (23/11/2026) la recepción lee los alias de la base con cada trama (`docs/16 §97`).
- [x] **Catálogo editable: el esquema de la migración 27** (TT-12, diseñado el 20/11/2026 y aplicado el 23/11/2026; el código que lo usa llega por bloques, `docs/10 §8.4` punto 69; las reglas y su porqué, en `docs/10 §8.4` punto 69;
      la pantalla, en `docs/19 §4`, T). Aditiva, como todas:
      (a) **`magnitud`** gana `umbral_alto_sugerido` y `umbral_bajo_sugerido` (nulos) e `histeresis_sugerida` (≥ 0, 0 por omisión), con
      `CHECK` de que los sugeridos caen dentro del rango y bajo < alto; nacen nulos, así que nada cambia hasta que el administrador del
      sistema los fije. Suma también el `CHECK` de que `rango_min` y `rango_max` **no son nulos**, son finitos y `rango_min < rango_max`
      (hoy un `NaN` pasaría y el filtro 3 aceptaría cualquier valor; las 10 magnitudes sembradas en las migraciones 01, 05, 17 y 18 traen
      los dos extremos, así que el `CHECK` entra sin `NOT VALID`). Con el rango siempre presente, el `CHECK` de los sugeridos compara contra
      valores ciertos: un sugerido nulo no se compara (no hay umbral de ese lado) y uno presente debe caer en `[rango_min, rango_max]`. Y, para las magnitudes nuevas, la forma del código `^[a-z][a-z0-9_]{0,39}$` (las
      10 sembradas ya la cumplen). La unidad canónica sale de una lista cerrada que vive en un solo archivo del backend (el registro de
      unidades de RFC 8428 §12.1 más las que ya usa el catálogo).
      (b) **Recetas de decodificación**, dos tablas. Hasta aquí el concepto se llamaba «perfil de decodificación» (migración 17, entrada
      siguiente); desde el 20/11/2026 se llama **receta de decodificación**, porque «perfil» ya nombra los roles de las personas
      (`docs/20 §2`); donde un documento cite «perfil» junto a la migración 17, es esta misma receta. `receta_decodificacion`: `codigo` (clave primaria, `^[a-z0-9][a-z0-9-]{2,62}$`), `nombre`, `largo_bytes` (1 a 255:
      la trama debe medir exactamente eso) y `creado_en` (sin `actualizado_en` ni su disparador: una receta no se edita). `receta_campo`: `receta_codigo`, `orden` (1 a 32; la clave primaria es
      `(receta_codigo, orden)`), `magnitud_codigo` (clave foránea; cada magnitud a lo más una vez por receta, `UNIQUE`), `desplazamiento`
      (≥ 0), `tipo` (`u8`, `i8`, `u16be`, `u16le`, `i16be`, `i16le`, `u32be`, `u32le`, `i32be` o `i32le`), `sumar_antes` (entero
      de −10⁶ a 10⁶), `multiplicar_por` y `dividir_por` (enteros de 1 a 10⁶), los tres acotados por `CHECK`. **valor = (crudo + sumar_antes) × multiplicar_por ÷ dividir_por**, de
      izquierda a derecha: así se reproduce `(200 + b) / 100` sin error de coma flotante, que `× 0,01` sí tendría. Los tres son `int4`,
      nunca `numeric` ni `bigint`: el controlador de PostgreSQL de Node entrega esos dos como texto, y `143 + '200'` concatena en vez de
      sumar. `receta_campo` copia `largo_bytes` con una clave foránea compuesta hacia la receta (el mismo recurso de la migración 15 para
      el formato de la pasarela), y así un `CHECK (desplazamiento + ancho del tipo <= largo_bytes)` asegura que cada campo cabe en la
      trama. **Una receta y sus campos se crean juntos y una sola vez** por `fn_crear_receta`, una función del dueño (ver (d)): en una
      transacción inserta la receta y sus campos, exige al menos uno y rechaza un código que ya existe; así una receta en uso no puede
      ganar campos después. Sembrada: `campus-heltec-v3-v1` (10 bytes:
      temperatura `i16be` en el byte 5, ÷ 100; humedad `u16be` en el 7, ÷ 100; tensión `u8` en el 9, + 200, ÷ 100), la misma
      decodificación que hacía el código (`perfiles.ts`, retirada de la recepción en el bloque 3; `docs/16 §96` y §97).
      (c) **`dispositivo.decodificador`**: el `CHECK` contra la lista del código pasa a ser una **clave foránea** a
      `receta_decodificacion (codigo)` con `ON DELETE RESTRICT`; el `CHECK` que lo admite solo en la vía `lorawan` se conserva. La
      migración 27 siembra la receta **antes** de cambiar el `CHECK` por la clave foránea, y el bloque de la migración 17 que redefine el
      `CHECK` pasa a ejecutarse solo si la clave foránea no existe (si no, reaplicar la 17 la desharía).
      (d) **Permisos de `plataforma_app`**, en un bloque de la 27 que se repite dentro de la 14 (su `REVOKE ALL` borraría lo demás al
      reaplicarse): `INSERT` en `magnitud` y `magnitud_alias`; `UPDATE` de `magnitud` solo por columnas (`nombre`, el rango y los
      sugeridos; nunca `codigo` ni `unidad_canonica`); **ningún `INSERT` directo en `receta_decodificacion` ni en `receta_campo`** y
      **ningún `DELETE`** (§6, migración 14). Lo que la aplicación no puede escribir directo pasa por dos funciones del dueño,
      `SECURITY DEFINER` y acotadas, como `fn_quitar_reglas` (migración 23): `fn_crear_receta` (la receta con sus campos, ver (b)) y la
      que quita un alias. Las dos con `SET search_path = public, pg_temp`, `REVOKE EXECUTE … FROM PUBLIC` y `GRANT EXECUTE` solo a
      `plataforma_app`. «Reemplazar por» no necesita función: cambia `dispositivo.decodificador`, que la aplicación ya actualiza, y
      escribe su `evento`. Las recetas no se editan ni se borran (`docs/10 §8.4` punto 69).
      (e) **Guardianes que cambiaron con la migración 27:** el chequeo 14 de `verificar-todo.sh` (antes exigía que la aplicación no
      insertara en `magnitud`; ahora, que no cambie su `codigo` ni su `unidad_canonica`), el 17 (acepta el `CHECK` de la 17 o la clave
      foránea de la 27), uno nuevo, el 27, y `pruebas/base-rol-app.sh` (planta cambiar la unidad canónica, insertar una receta sin su
      función y borrar un alias). Las reglas de la 27, plantadas una por una, en `db/pruebas/catalogo-editable.sql` (paso 1c, `docs/16 §95`).
      (f) **Quién cambió el catálogo:** cada cambio deja, en la misma transacción, una fila de `evento` con `dispositivo_id` nulo (como los
      de la pasarela), `tipo = catalogo_cambio`, `usuario_id` de la persona y `detalle {objeto, codigo, antes, despues}` (§7: foto por valor).
- [x] **Vía, formato y pasarela: el esquema** (decidido el 08/10/2026, `docs/10 §8.4` punto 25; migración 11):
      `dispositivo.via` (`CHECK`: `mqtt`, `http`, `lorawan`), `dispositivo.formato` (`CHECK`: el código de un
      adaptador: `senml`, `plano`, `milesight` y, desde la migración 15, `chirpstack`; lo interpreta el código, §6) y `dispositivo.pasarela_id` (FK opcional,
      con un `CHECK` que la exige si la vía es `lorawan`). La credencial depende de la vía (`docs/11 §7`). El modelo
      interno sigue siendo único (§1): cambia cómo se identifica y autentica un dispositivo, no cómo se guarda.
- [ ] **Ubicación geográfica**: `dispositivo.latitud` y `dispositivo.longitud` (`double precision`, opcionales,
      `CHECK` de rango). Sin PostGIS: no hay consultas espaciales, solo un mapa; se agrega si algún día las hay.
- [x] **Tabla `trama`** (implementada en la migración 09, 07/10/2026; trama cruda aceptada; `docs/10 §8.4`): `dispositivo_id`, `recibido_en`, `topico`,
      `payload bytea`, `adaptador text`. Solo inserción, sin `actualizado_en`; hypertable por `recibido_en` con
      retención configurable (3 650 días por omisión desde el 30/11/2026; antes, 30). La trama es «foto por valor» (§7): nunca se modifica. Sí se vuelve a leer: para ver qué trae y no
      se guarda y, desde el 27/11/2026 (`docs/19 §4` AB; `docs/16 §107`), para rellenar una magnitud declarada después.
- [x] **Perfil de decodificación y contador de trama** (migración 17, 16/10/2026; `docs/10 §8.4` punto 47 y §4.1): `dispositivo.decodificador`
      (texto, nulo; `CHECK` contra la lista de perfiles del código, `campus-heltec-v3-v1`, y otro que lo admite solo en la vía `lorawan`),
      `estado_dispositivo.ultimo_fcnt` (`bigint`, nulo, de 0 a 2³²−1: el contador de 32 bits del servidor de red) y la magnitud
      `tension` (`V`, de 0 a 5), la tensión de batería que reportan los nodos de la red del campus. Los perfiles pasan al catálogo
      editable como recetas de decodificación declarativas, con su propia tabla, en la migración 27 (entrada «Catálogo editable» de
      arriba).
- [x] **Suelo del nodo propio** (migración 18, 16/10/2026; `docs/10 §8.4` punto 51): `temperatura_suelo` (`Cel`, −55 a 125) y
      `humedad_suelo` (`V`, 0 a 3,3: la tensión cruda del sensor capacitivo; el % se calcula), y la calibración por canal
      `canal.escala_cero` y `canal.escala_cien` (las dos o ninguna, distintas).
- [x] **Calibración por API con bloqueo optimista** (migración 21, 22/10/2026; `docs/10 §8.4` punto 51 (ii) a (iv); `docs/16 §51`):
      `canal.actualizado_en` (`timestamptz NOT NULL DEFAULT now()`, con el disparador `trg_canal_actualizado_en` que lo pone en `now()` en
      cada `UPDATE`; ambos existían desde la migración 05, que la 21 asegura y documenta) es la marca que exige `PATCH /canales/{id}`, y
      `plataforma_app` recibe `UPDATE` solo en `escala_cero` y `escala_cien`. Cada cambio deja un `evento` de tipo **`canal_calibrado`** del
      dispositivo, con la foto `{canal_id, magnitud, antes: {cero, cien}, despues: {cero, cien}, origen: 'api'}` (§7: foto por valor).
- [x] **Relación señal/ruido del enlace** (migración 29, 25/11/2026; `docs/10 §8.4` punto 71; HU-15, RF-27): la magnitud `snr`
      («Relación señal/ruido», `dB`, de −32 a 32), junto a `rssi` («Intensidad de señal», `dBm`, −150 a 0, desde la migración 01). Un nodo
      LoRaWAN guarda la señal de cada trama solo si declara esos canales; nada nuevo en el esquema: un canal más en `canal` (único por
      dispositivo y magnitud, migración 01) y sus filas en `medicion`. Agregar un canal a un equipo ya creado (`POST /dispositivos/{id}/canales`)
      deja un `evento` **`canal_alta`** del dispositivo con `{canal_id, magnitud, origen: 'api'}` y quién (§7: foto por valor). Sin permisos
      nuevos: `plataforma_app` ya inserta en `canal` (migración 14).
- [x] **Qué magnitudes no ver, por persona** (migración 30, 25/11/2026; `docs/10 §8.4` punto 72 ii; RF-56, HU-29):
      `preferencia.magnitudes_ocultas text[] NOT NULL DEFAULT '{}'`, con `CHECK` de a lo más 50 elementos; nada oculto por omisión. `plataforma_app`
      recibe `UPDATE` de esa columna (repetido en la 14). «Lo que la trama trae y no se guarda» no agrega nada al esquema: se relee de `trama` y
      `cuarentena` (punto 72 i).
- [ ] **Magnitudes nuevas** del caso de uso (entrevista del 05/10): `radon` (`Bq/m3`, unidad propia: el catálogo
      es el «application context» de RFC 8428 §4.5.2) e `hidrogeno` (`ppm`). Cada una con su rango físico. Con el catálogo editable
      (migración 27) las crea el administrador del sistema desde el panel, si su unidad está en la lista cerrada de unidades.
- [ ] **Tercera forma normal, revisada con cada cambio**: al agregar `pasarela` y `trama`, comprobar que ningún
      atributo dependa de otro que no sea la clave y que no aparezcan dependencias multivaluadas (lo que
      justificaría 4FN). Si aparecieran, se documenta aquí y se normaliza; mientras no, 3FN basta (§6).
- [x] **Hora de medición frente a hora de recepción (decidido el 06/10/2026; `docs/10 §8.4` punto 12; migración 08).** `medicion.tiempo` guarda el
      instante de la medición según la regla 7 de `docs/13` (marca del emisor si es plausible; si no, la de
      recepción), pero la fila **no registra cuál de las dos se usó ni cuánto difieren**. El broker no marca la
      hora (MQTT no la añade); la hora de llegada al backend hoy solo queda en `cuarentena.recibido_en` y quedará en
      `trama.recibido_en` (mientras dure la retención de la trama). Decisión: `medicion.recibido_en timestamptz` (8 bytes
      por fila) y `medicion.origen_tiempo` (`dispositivo` | `pasarela` | `recepcion`), con la deriva
      `recibido_en − tiempo` por dispositivo en la vista de salud (RF-47). Para LoRaWAN, la hora de la pasarela
      (`time` del mensaje Milesight; `rxInfo` de ChirpStack) es más confiable que la del nodo: el adaptador la
      declara como `pasarela`. La hora de guardado es la del COMMIT y, con la confirmación tras persistir
      (`docs/10 §8.4` punto 4), queda a milisegundos de `recibido_en`: no hace falta una cuarta columna. **Implementado** en `db/init/08-hora-recepcion.sql`
      (CHECK `ck_medicion_recepcion`, `NOT VALID`: rige para toda fila nueva; las anteriores quedan NULL).
- [x] **Permisos por rol** (decidido el 08/10/2026, `docs/10 §8.4` punto 36; hecho el 08/11/2026 con la sesión, M7): la tabla de permisos
      por acción para los roles de `usuario_sitio` vive en el backend (`sesion/permisos.ts`, la matriz de `docs/20 §6`) y la consulta un
      solo guardia; el esquema suma `sesion`, `acceso` (hypertable), la clave temporal de `usuario` y `usuario_sitio.activo` (migración 22).
- [x] **Código del sitio e identificador del broker** (migración 11, 08/10/2026; `docs/10 §8.4` punto 24): `sitio.codigo` es el
      segmento del tópico y el filtro 1 lo compara con el sitio registrado; `id_fisico` lleva la lista blanca `[a-z0-9-]` y es
      único entre dispositivos y pasarelas (disparador con un bloqueo por identificador; las reglas las comprueba el guardián, paso 1c, y la carrera de dos altas
      simultáneas se probó a mano, `docs/16 §13`).
- [ ] **Historial de ubicaciones** (decidido el 09/10/2026, `docs/10 §8.4` punto 39): tabla `ubicacion_dispositivo`
      (`dispositivo_id`, `zona_id`, `desde`, `hasta`), con una sola ubicación vigente por dispositivo; las consultas por sitio
      filtran la historia por período. Se implementa con la pantalla de mudanza (HU-12, Etapa 4).
- [ ] **Alertas (decidido el 15/10/2026, `docs/10 §8.4` punto 49; si sobra tiempo, si no Etapa 4):** `regla_umbral.retardo_s` (entero ≥ 0,
      0 por defecto) y una tabla de reconocimientos (condición, usuario, instante, clasificación con `CHECK`: `real`, `falso_positivo`,
      `mantenimiento_no_avisado`). El resumen del episodio no se guarda: se deriva de `medicion` entre `abierta_en` y `cerrada_en`.
- [ ] **Estado de la pasarela**: `pasarela.visto_por_ultima_vez` vive en una tabla editable con disparador. Por eso la recepción
      LoRaWAN (HU-02, `docs/10 §8.4` punto 47) no la escribe: la «última vez vista» de una pasarela se deriva de sus nodos. Cuando se
      supervise la pasarela por sí misma (HU-15), pasa a una tabla de estado, como la del dispositivo (punto 27).
- [ ] **Motivo de cuarentena propio para el sitio ajeno** (`sitio_ajeno`; hoy cae en `no_registrado` con el detalle) y
      **nombres reservados del broker** (los de `RESERVADOS` en `alta/alta.dto.ts`: `backend`, `backend-admin`, `admin-guiones`, `sonda`, `admin`) fuera de `id_fisico` (revisión del 09/10): en la
      próxima migración de esquema.
- [ ] **Eliminar `dispositivo.visto_por_ultima_vez`** (DEPRECADA desde la migración 11) en una migración posterior, cuando
      ningún backend desplegado la lea (convención de deprecación, §6).
- [x] **Marcas del sistema frente a edición humana** (decidido el 08/10/2026, `docs/10 §8.4` punto 27; implementado en la
      migración 11): el sistema escribía `visto_por_ultima_vez` sobre `dispositivo` y el disparador movía `actualizado_en`
      en cada trama; con bloqueo optimista en el panel, cada barrido habría dado «otro usuario lo modificó» falsos. Se
      eligió una tabla propia, `estado_dispositivo` (una fila por dispositivo, sin disparador de `actualizado_en`);
      `dispositivo` queda con lo que edita una persona. `dispositivo.visto_por_ultima_vez` quedó DEPRECADA y se elimina en
      una migración posterior.
