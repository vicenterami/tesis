# Arquitectura del sistema (Etapa 2 — Diseño)

> **Sustenta:** OE2 (productos a y b) · criterio «diseña según estándares de calidad» (55 %) de la Etapa 2.
> **Notación:** vista de contenedores del modelo C4 (Brown) para la estructura; diagramas de
> secuencia UML para el comportamiento; vista de despliegue para la infraestructura. Todos son
> Mermaid: se ven en GitHub y `informe-oficial/figuras/generar-figuras.sh` los renderiza a PDF para el informe
> desde esta misma fuente (el modelo de datos se genera desde la base real). Versión: 8 de septiembre de 2026.
> **Depende de:** `docs/06` (pipeline), `docs/07` (stack y patrón B), `docs/08` (modelo de datos).

---

## 1. Vista de contenedores (C4, nivel 2)

Qué piezas ejecutables existen y cómo se hablan. La **frontera** del trabajo es el tópico MQTT: de un
lado, la red de sensores (lado del compañero: nodos, *gateway* y servidor de red LoRaWAN, que en la ruta
B va embebido en la pasarela —la red del campus hoy: UG65, probada en terreno el 20/10—, en la ruta C es un servidor de red externo
(por ejemplo, un ChirpStack institucional, por confirmar con el profesor guía; hasta el 15/10 se creyó que la red del campus era esta ruta), y en la
ruta A, opcional, es un ChirpStack que aunque se aloja en nuestro servidor publica al broker como un productor más; B y C
entran igual, por MQTT/TLS 8883 con credencial propia, y solo cambia el adaptador); del otro, el broker y el backend. **En las figuras,
lo opcional va con borde y flecha punteados** (desde el 07/10/2026). Hasta el 01/11/2026 no se
describía por posición (izquierda/derecha) porque el dibujo lo generaba Mermaid y su distribución cambiaba
al renderizar; el 23/09/2026 la leyenda del informe decía «a la izquierda… a la derecha» y el dibujo
mostraba los sensores arriba. Desde el 01/11/2026 el dibujo es un `.drawio` con posiciones fijas (abajo). Las cajas del backend llevan el número de los filtros de la figura 3.1 que ejecutan (decidido el 01/11/2026, para que las dos
figuras se lean con los mismos números) y corresponden a los módulos que tocan el dato: M1 Recepción, M2 Normalización, M6 Alertas,
M4 Supervisión y M5 Persistencia y consulta; M3 (aprovisionamiento), M7 (seguridad e identidad) y M8 (interfaz) no aparecen como cajas
porque son transversales o viven en el cliente (`docs/02` §3).

**Vista resumida** (26/10/2026, para presentar): el recorrido de una trama en una línea, sin las rutas LoRaWAN por separado. Resume la
vista de contenedores completa (figura 4.1, en draw.io: ver abajo) y no agrega nada que esa vista no diga; si cambia una, cambia la otra.

```mermaid
%%{init: {"themeVariables": {"fontSize": "20px"}, "flowchart": {"nodeSpacing": 22, "rankSpacing": 46, "wrappingWidth": 260, "subGraphTitleMargin": {"top": 6, "bottom": 10}}}}%%
flowchart LR
    subgraph ORIGEN["Dispositivos"]
        D1["Nodo Wi-Fi<br/>o celular"]
        D2["Pasarela<br/>LoRaWAN"]
        D3["Equipo HTTP"]
    end
    P(["Panel<br/>navegador"])
    subgraph SRV["Servidor · contenedores Docker"]
        RP["Proxy TLS<br/>8883 · 443"]
        MQ["Broker<br/>Mosquitto"]
        BE["Backend<br/>6 filtros"]
        DB[("TimescaleDB<br/>mediciones y<br/>cuarentena")]
    end
    D1 -- "MQTT/TLS" --> RP
    D2 -- "MQTT/TLS" --> RP
    D3 -- "HTTPS" --> RP
    P -- "HTTPS · REST y SSE" --> RP
    RP --> MQ -- "sitio/#" --> BE
    RP -- "HTTP" --> BE
    BE --> DB
```

**Vista de contenedores completa (figura 4.1 del informe).** Desde el 01/11/2026 es un dibujo en draw.io, fuente única de
esa figura y de la 2.2 (`informe-oficial/figuras/drawio/figura-4.1.drawio` y `figura-2.2.drawio`, con su PDF exportado sin
metadatos de fecha). Hasta entonces era un bloque Mermaid aquí mismo, generado al compilar; se cambió porque el autor dibuja las
figuras y el generador no respetaba su distribución. El texto de esta sección sigue mandando: el guardián (paso 3d de
`verificar-todo.sh`) exige que el dibujo contenga los puertos (443, 8883, 1883, 3000), las vías 1 a 3, las rutas A, B y C, Basics
Station, los filtros 1 a 6 en las cajas del backend, `POST /recepcion/{id}`, la suscripción `sitio/#` y los nombres de los
contenedores, y que el PDF exportado diga lo mismo que el `.drawio`. La vista resumida de arriba sigue en Mermaid para las láminas.

**Decisiones visibles en el diagrama:**

- **Un solo contenedor expuesto (el proxy) y dos puertos, siempre:** 443 para personas, para los equipos que envían por HTTP
  (`POST /recepcion/{id_fisico}`, punto 52) y, en la ruta A, para la pasarela con *Basics Station* (WebSocket sobre TLS, punto 56); y 8883
  para dispositivos y pasarelas MQTT; ambos cifrados y siempre presentes (el 80, también del proxy, solo redirige a 443 y no recibe
  datos). Los dos los publica el proxy; ningún otro contenedor lleva
  `ports`. En la ruta B (pasarela con servidor de red embebido, §8.4 puntos 2 y 24) y en la ruta C (servidor de red externo, como un
  ChirpStack institucional, por confirmar, §8.4 punto 45) el servidor de red no es nuestro y nada más se abre. En la ruta A (ChirpStack en este
  servidor, opcional y **diseñada, no construida**) la pasarela llega por 443 al puente de pasarelas de ChirpStack; hasta el 01/11/2026
  la ruta A usaba el *Semtech UDP Packet Forwarder* en un tercer puerto, 1700/udp, descartado por no autenticar ni cifrar (punto 56).
  Hoy ChirpStack no está desplegado (§8.3). La base de datos y la interfaz de administración de ChirpStack nunca se exponen; su puente
  de pasarelas, cuando exista, se alcanza solo a través del proxy, porque las pasarelas están en el campo, sin VPN, y deben poder
  llegar (RNF-10 al revés: aquí es el servidor el que necesita un puerto alcanzable, no el dispositivo).

  **Escenarios de entrada contemplados (06/10/2026):**

  | Escenario | Transporte hasta el servidor | Puerto | Pasa por el proxy | Estado |
  |---|---|---|---|---|
  | 1. Nodo Wi-Fi (ESP32 u otro) con cliente MQTT | MQTT sobre TLS | 8883 | Sí | Implementado (en desarrollo, 1883 local sin TLS) |
  | 2. Equipo que solo habla HTTP | HTTPS, `POST` con SenML | 443 | Sí | Implementado el 16/10/2026 (HU-01, §8.4 punto 52); en el banco, directo al backend y una comprobación por el proxy con TLS |
  | 3. Pasarela LoRaWAN con servidor de red embebido (Milesight UG6x) | MQTT sobre TLS; JSON decodificado en la pasarela | 8883 | Sí | Ruta B; el 15/10/2026 la red del campus ofreció reenviar desde el servidor embebido de su UG63 para una prueba; adaptador `milesight` hecho y probado en el banco (§8.4 punto 47, `docs/16 §31`); **probada en terreno el 20/10/2026** con la pasarela UG65 del campus (`docs/16 §45`) |
  | 4. Pasarela LoRaWAN con *Basics Station* y ChirpStack en este servidor | WebSocket sobre TLS (protocolo LNS) → ChirpStack → MQTT interno; la pasarela se autentica con certificado de cliente (TLS mutuo; su CN lleva el identificador de la pasarela) | 443 | Sí | Ruta A, opcional, **diseñada, no construida** (01/11/2026, §8.4 punto 56: reemplaza al reenvío Semtech UDP 1700, que no autentica ni cifra); ChirpStack no desplegado |
  | 5. Servidor de red externo (TTN o un ChirpStack institucional) | Integración MQTT del servidor de red hacia este sistema | 8883 | Sí | **Ruta C, por confirmar con el profesor guía** (§8.4 punto 45; el 13/10/2026 se creyó que era la de la red del campus, con ChirpStack v4 y una UG63, y el 15/10 resultó ser la ruta B: UG65 con servidor de red embebido, punto 47); adaptador `chirpstack` hecho y probado en el banco (§8.4 punto 47, `docs/16 §31`); falta en terreno |
  | 6. Equipo celular (NB-IoT, LTE-M) con cliente MQTT | MQTT sobre TLS; trama JSON o binaria hexadecimal | 8883 | Sí | Candidato (entrevista del 05/10); adaptador binario pendiente |
  | 7. Pasarela con *Basics Station* hacia ChirpStack en este servidor (hoy, la forma del escenario 4) | WebSocket sobre TLS (protocolo LNS) | 443 | Sí | Verificado el 06/10: el *Gateway Bridge* expone un manejador WebSocket para Basics Station y la guía de la UG65 (firmware V2.14, p. 134) lista «Basic station» entre sus reenviadores, sin detallar sus campos; desde el 01/11/2026 es la forma de la ruta A: ver el escenario 4 (§8.4 punto 56) |
  | 8. Pasarela LoRaWAN con servidor de red embebido, por su **reporte HTTP(S)** (segundo destino de la aplicación) | HTTPS, `POST` con el mismo JSON del uplink y cabeceras de autenticación | 443 | Sí | **Prevista** (22/10/2026): en terreno (20/10) la UG65 admitió un solo destino MQTT por aplicación y el segundo solo por HTTP(S); es la forma de convivir con el broker del operador sin tocarlo. Exige verificar la autenticación del reporte (cabeceras nombre/valor según la guía de Milesight) y un servidor con dirección pública. Punteada en las figuras |

  **Vías (22/10/2026; renumeradas por protocolo y relevancia el 01/11/2026, y así las citan la figura, su leyenda, el glosario y
  la presentación):** **vía 1**, MQTT sobre TLS, 8883: dispositivo directo (escenarios 1 y 6), pasarela con servidor de red embebido
  (escenario 3, ruta B) y servidor de red externo (escenario 5, ruta C); **vía 2**, HTTPS, 443: equipo directo (escenario 2) y, **prevista
  y punteada**, el reporte HTTPS de la pasarela (escenario 8); **vía 3**, WebSocket sobre TLS, 443: pasarela con *Basics Station* hacia
  el ChirpStack propio de la ruta A (escenarios 4 y 7), **diseñada, no construida**, punteada. Las rutas dicen dónde corre el servidor de
  red; las vías, por dónde entra la trama (no confundir con la vía declarada en el alta, `dispositivo.via`: mqtt, http o lorawan, que
  dice cómo se autentica el emisor). Las personas entran siempre por 443. Hasta el 01/11/2026 las vías eran cuatro (1 MQTT directo,
  2 HTTP directo, 3 LoRaWAN por pasarela, 4 reporte HTTPS previsto) y la ruta A usaba el reenvío Semtech UDP en 1700/udp «solo en red
  local»: ese protocolo no autentica ni cifra el transporte (la carga LoRaWAN sí va cifrada e íntegra de extremo a extremo) y la
  industria recomienda y ofrece como reemplazo *Basics Station* (punto 56; `docs/11 §1`).

  **¿Y «cualquier dispositivo»?** El sistema no promete entender cualquier aparato; promete dos puertas
  estándar: MQTT 3.1.1 o 5 sobre TLS 1.2 o superior, y HTTP/1.1 sobre TLS. Es lo que implementan los módulos
  IoT corrientes (ESP32, pasarelas LoRaWAN, módems celulares); lo que no lo implementa (un microcontrolador
  sin TLS, un instrumento con salida serie) entra a través de una pasarela que sí lo hace, como ocurre con
  LoRa. Lo que un dispositivo debe cumplir se escribe en una guía de conexión (nombre del servidor, puerto,
  raíz de confianza del certificado, tópico, formato) y **se prueba con la matriz de TT-32**: un emulador con
  TLS (TT-28), una pasarela real y la ruta HTTP. Lo que falle ahí se documenta, no se supone.

  **Por qué la ruta A no usa el reenvío UDP (decidido el 01/11/2026, punto 56).** El protocolo que usaban los *gateways* para
  hablarle a ChirpStack (*Semtech UDP Packet Forwarder*) **no tiene autenticación ni cifrado**: un *gateway* se identifica con su EUI,
  un dato público, y cualquiera puede enviar UDP suplantándolo (Semtech/ChirpStack, documentación del *Gateway Bridge*). La defensa no
  podía ser el protocolo. En vez de rodearlo (contenedor sin privilegios, límite de tasa, no confiar en el EUI), se adopta el reemplazo
  que la industria recomienda: *Basics Station*, WebSocket sobre TLS con autenticación de la pasarela por certificado de cliente (TLS
  mutuo), que el puente de pasarelas de ChirpStack admite (`ca_cert`; el CN del certificado lleva el identificador de la pasarela). La autenticación real de cada nodo sigue ocurriendo más adentro, en el filtro 1 del
  pipeline, contra el registro de dispositivos.
- **El navegador nunca toca el broker** (patrón B, `docs/07`): consume la API del backend, que ya
  filtró y normalizó. Así la trama cruda jamás llega al cliente y las credenciales MQTT no viajan en
  JavaScript.
- **La pasarela (ruta B) o ChirpStack (ruta A, si se activa) es un productor más** hacia el broker: para la
  plataforma, una trama LoRaWAN y una trama Wi-Fi son indistinguibles después del filtro 2 (adaptador). Eso es lo que resuelve la causa
  C2 (hardware atado a la plataforma).

## 2. Topología de red y segmentación

Vista de red de la solución: qué segmentos existen, qué puertos cruzan cada frontera y qué queda
aislado. Sustenta los RNF de seguridad (TLS obligatorio, mínimo privilegio, conexión saliente de los
dispositivos para no requerir NAT — RNF-10).

```mermaid
flowchart TB
    subgraph CAMPO["Segmento de campo (sitio del cliente o red del campus)"]
        S1["Nodos LoRa"] -- radio --> G["Pasarela LoRaWAN"]
        S2["Nodos Wi-Fi"] --> R["Router del sitio\n(NAT, sin puertos abiertos)"]
        S3["Equipo que solo habla HTTP\n(nodo 4G o sistema de terceros)"] -- "HTTPS 443, saliente" --> R
        G -- "ruta B: MQTT/TLS 8883\nruta A: WebSocket/TLS 443" --> R
        G -. "prevista: reporte HTTPS 443\n(segundo destino de la pasarela)" .-> R
        G -- "ruta C: UDP 1700" --> NSE["Servidor de red externo\np. ej. ChirpStack institucional (ruta C)"]
        NSE -- "MQTT/TLS 8883, saliente" --> R
    end

    INET(("Internet\no red del campus"))

    subgraph DMZ["Servidor · red pública (expuesta)"]
        RP["Proxy inverso / TLS\n:443 → panel, API, recepción HTTP\ny WebSocket de pasarelas (ruta A)\n:8883 → broker"]
    end

    subgraph INT["Servidor · red interna Docker (no expuesta)"]
        MQ["Mosquitto :1883"]
        BE["Backend :3000"]
        DB[("TimescaleDB :5432")]
        CS["Puente de pasarelas + ChirpStack\n(solo ruta A, opcional, diseñada)"]
    end

    R -- "salientes únicamente" --> INET
    INET -- "443 · 8883" --> RP
    RP -- "1883" --> MQ
    RP -- "3000" --> BE
    RP -. "WebSocket (ruta A)" .-> CS
    CS -.-> MQ
    MQ --> BE
    BE --> DB

    NAV(["Navegador del usuario"]) -- "HTTPS :443" --> INET
    classDef opcional stroke-dasharray:6 4
    class CS opcional
```

| Frontera | Cruza | No cruza | Por qué |
|---|---|---|---|
| Sitio → Internet | Conexiones **salientes** de nodos y gateway | Nada entrante | Los dispositivos inician la conexión: no hay que abrir puertos en el router del cliente (RNF-10) |
| Internet → servidor | 443 (personas) y 8883 (dispositivos, pasarelas de la ruta B y servidores de red externos de la ruta C), siempre; en la ruta A la pasarela con Basics Station entra también por 443 (WebSocket sobre TLS) | 5432, 1883, 8080, 3000 | Solo se expone lo que necesita hablar con el exterior; todo lo demás vive en la red interna de Docker |
| Red interna | Tráfico entre contenedores por nombre de servicio | Acceso desde fuera | La base de datos no se publica fuera de la red interna; hoy los cuatro servicios comparten una sola red de Compose, así que segmentarla en dos (`borde` y `datos`) queda pendiente para la Etapa 4 |

**Conceptos de la entrada, sin ambigüedad (13/10/2026, a pregunta del estudiante):**

- **Pasarela (*gateway*) LoRaWAN.** Un equipo con radio que escucha a los nodos y reenvía lo que oye por IP (cable, Wi-Fi o
  celular). No tiene las claves de los nodos ni lee el contenido: el cifrado va del nodo al servidor de aplicación (TS001-1.0.4).
  Contempladas: la **Milesight UG63 Mini** de la red del campus (8 canales, AU915 sub-banda 2, según su administrador) y las
  UG65/UG67, evaluadas con su documentación. Sirve para que sensores sin IP, a kilómetros y a batería, lleguen a la red.
- **Servidor de red LoRaWAN.** El programa que recibe lo que reenvían las pasarelas, quita duplicados (varias pasarelas pueden oír
  al mismo nodo), maneja el ingreso de cada nodo a la red y sus claves, descifra y entrega cada lectura decodificada en JSON.
  Siempre existe; lo que cambia es quién lo corre: la propia pasarela (ruta B), la institución (ruta C: el **ChirpStack v4** del
  campus, que administra su encargado y no nosotros; es un servicio aparte con el que solo acordamos a qué broker publica, con qué
  CA y con qué credencial) o nosotros (ruta A, opcional).
- **UDP.** Protocolo de transporte sin conexión: envía y no espera confirmación ni reordena. Es simple y liviano; el *Semtech UDP
  Packet Forwarder* lo usa entre la pasarela y el servidor de red, sin autenticación ni cifrado propios. Por eso la ruta A no lo usa:
  desde el 01/11/2026 la pasarela entra con *Basics Station* por WebSocket sobre TLS (§8.4 punto 56; amenaza A7 en `docs/11 §1`).
- **Proxy inverso.** Recibe conexiones desde fuera y las entrega a un servicio interno. Sabe a dónde mandarlas por su
  configuración: por **puerto** (`plataforma/proxy/nginx.conf`: el 8883 va al broker en su bloque `stream`, que trabaja con TCP y
  termina TLS; el 443 va al backend en su bloque `http`, que entiende HTTP) y, dentro del 443, por **nombre** (solo `PROXY_NOMBRE`;
  otro nombre se rechaza). Existen también el proxy directo (*forward*: lleva a los usuarios de una red hacia Internet, como el
  de una empresa) y el transparente (intercepta sin que el cliente lo sepa); aquí solo hace falta recibir, así que se usa solo el
  inverso, y un único producto (nginx, decisión 10) cubre las dos capas. Pasan por él los dispositivos MQTT, las pasarelas de la
  ruta B, el servidor de red externo de la ruta C y las personas; la pasarela de la ruta C nunca nos habla a nosotros.
- **Toda vía entra con credencial propia y cifrada** (punto 44): `mqtt`, usuario y clave por dispositivo; `http`, un token por
  dispositivo; `lorawan`, el nodo se autentica ante su servidor de red con sus claves LoRaWAN, y el intermediario que nos publica
  (pasarela de la ruta B o servidor de red de la ruta C) entra con su usuario y clave. Registrar cualquiera es lo mismo: el alta
  declara la vía y el formato, y devuelve lo que corresponde. Sumar un medio nuevo es sumar un adaptador, no rehacer el sistema.

**¿Puede una persona entrar directo a la base? (14/10/2026)** Sí, sin abrir ningún puerto. El rol limitado `plataforma_app` es
solo para el backend; quien administra entra como dueño y sin límites. En desarrollo: `bash plataforma/pruebas/pila.sh sql`
(consola dentro del contenedor) o el puerto 5432, publicado solo en `127.0.0.1` del portátil. En el servidor, la base no publica
puertos: se entra por SSH y `docker compose exec`, o con un túnel SSH (`ssh -L 5432:…`) que deja el puerto en la máquina de la
persona y cifrado por SSH. Así se cumplen R1 y R2 del punto 44 sin exponer nada. Para analizar sin riesgo de cambiar datos
(Grafana, un cuaderno) se agregará un rol de solo lectura, pendiente con la auditoría (punto 43, Etapa 4).

**Cómo sabe el proxy a dónde mandar cada cosa, y cómo vuelve la respuesta (14/10/2026; configuración real en
`plataforma/proxy/nginx.conf`):**

1. **Por el puerto en que llega.** nginx escucha en 443, 8883 y 80, y cada puerto tiene su propio bloque de configuración. No
   adivina: lo que entra por el 8883 va siempre al broker y lo que entra por el 443 va siempre al backend.
2. **En el 8883 no lee el contenido.** El bloque `stream` trabaja con TCP: descifra el TLS y copia los bytes tal cual a
   `mosquitto:1883`. No entiende MQTT ni lo necesita; quien autentica y aplica la ACL es el broker.
3. **En el 443 sí lee la petición.** El bloque `http` descifra el TLS y lee la petición HTTP. Solo acepta el nombre del servidor
   (`PROXY_NOMBRE`): con otro nombre rechaza el saludo TLS. Todo lo aceptado va a `backend:3000`, que separa la API, el panel
   (`/panel`) y el canal en vivo (`/eventos`) por la ruta. El 80 solo redirige a HTTPS.
4. **La respuesta vuelve por el mismo camino.** Cada cliente abre una conexión con el proxy, y el proxy abre otra con el servicio
   interno. nginx copia en los dos sentidos mientras ambas viven, así que no hay una «dirección de vuelta» que calcular. Así recibe
   cada usuario su panel, sus datos y su flujo en vivo, y cada dispositivo los acuses de recibo del broker.
5. **Por qué no se satura.** nginx atiende muchas conexiones con pocos procesos, sin un hilo por conexión: un proceso por núcleo
   (`worker_processes auto`), hasta 1024 conexiones cada uno (`worker_connections`). Los plazos son de 5 s para conectar al
   servicio y de 1 h para las conexiones largas (MQTT y SSE), y el contenedor tiene un techo de 100 MB. Medido: 30 MiB en la carga
   combinada de `docs/16 §10`. El límite de tasa por IP lo aplica el proxy desde el 22/10 (`docs/11 §3`).
6. **Navegador y proxy hablan HTTP/2; proxy y backend, HTTP/1.1.** HTTP/2 (`http2 on`) lleva muchas peticiones y flujos por una
   sola conexión del navegador. Hacia el backend va una conexión por petición o por flujo, dentro del mismo servidor.
   **Por qué no HTTP/2 también hacia el backend** (14/10/2026). Lo nuevo no es mejor por ser nuevo: es mejor si resuelve un
   problema que tenemos. nginx podría hacerlo (`proxy_http_version 2`, desde la versión 1.29.4 según su documentación; usamos la
   1.30.7), pero el backend corre sobre Express, que habla HTTP/1.1. Lo que gana HTTP/2 es multiplexar sobre redes con latencia, y
   el tramo proxy→backend no sale del servidor: abrir una conexión ahí es casi gratis (medido: cada flujo SSE abierto cuesta del
   orden de 0,1 a 0,2 MiB, `docs/16 §25`). Cambiarlo exigiría otro servidor HTTP en el backend sin ganancia medible. Se revisa si
   el backend pasa a otra máquina o si los flujos simultáneos llegan a miles.
7. **La ruta A entra por el 443, no por un puerto UDP** (01/11/2026, §8.4 punto 56). El WebSocket de *Basics Station* llega al mismo
   443 y el proxy lo enruta por su ruta (`/router-info` y las rutas de tráfico del protocolo LNS) hacia el puente de pasarelas de ChirpStack; no está configurado hoy
   (ChirpStack no desplegado). Era el bloque 5 de la versión 1 del plan de la Etapa 4; en la versión 2 (08/11/2026) es trabajo futuro con
   este diseño escrito (`docs/04 §8`).

8. **Límite de tasa por dirección en el proxy (22/10/2026; `docs/11 §3`, `docs/16 §47`).** En el 443, `limit_req` de 100 peticiones/s con
   ráfaga 200 para todo el tráfico (el doble de las 50 tramas/s de RNF-01, que una pasarela o un NAT puede enviar por HTTP desde una sola
   dirección) y de 5/s con ráfaga 10 para los métodos que escriben sobre `/dispositivos`, `/pasarelas` y `/canales` (frena también a quien intente
   adivinar la clave de administrador); el exceso recibe 429 y queda en el registro. En el 8883, `limit_conn` de 100 sesiones simultáneas por
   dirección (el doble de los 50 canales del caso de validación); la 101 se corta antes del saludo TLS. En HTTP, además, `limit_conn` de
   100 peticiones en curso por dirección (el límite de tasa cuenta inicios, no duración) y de 20 flujos del canal en vivo `/eventos` por
   dirección (10 pantallas con dos pestañas; el backend admite 50 flujos en total, §5). La zona de administración no distingue mayúsculas,
   como el enrutador de Express (punto 52). El chequeo de salud (127.0.0.1) queda exento. Lo que distingue dispositivos detrás de una misma
   dirección sigue siendo el tope por emisor del backend (punto 53).

**Sobre las alternativas descartadas:** exponer el broker por WebSocket al navegador (patrón A)
habría abierto un puerto más y puesto credenciales en el cliente; una VPN habría exigido
configuración en cada sitio (reintroduce la causa C4, falta de personal técnico).

## 3. Secuencia: aprovisionamiento de un dispositivo (dar de alta)

Cómo un dispositivo pasa de desconocido a reconocido. Es el flujo que ataca directamente la causa
C4: debe poder hacerlo una persona sin perfil técnico, desde el panel.

```mermaid
sequenceDiagram
    actor Admin as Administrador de sitio
    participant FE as Panel web
    participant API as Backend · API
    participant DB as TimescaleDB
    participant MQ as Broker
    participant Dev as Dispositivo

    Admin->>FE: Asistente "nuevo dispositivo"<br/>(vía, formato y, si es LoRaWAN, su pasarela)
    FE->>API: POST /dispositivos (Etapa 3)<br/>{zona, id_fisico, via, formato? (solo directo), pasarela?, canales[]}
    API->>DB: INSERT dispositivo, canal×N
    alt vía mqtt
        API->>API: genera credencial (secreto aleatorio)
        API->>DB: INSERT credencial (solo el hash)
        API->>MQ: Dynamic Security: crea el cliente<br/>con su rol (ACL a su tópico)
    else vía http
        API->>DB: INSERT credencial (hash del token)
    else vía lorawan
        Note over API,MQ: sin credencial propia:<br/>la autentica su pasarela
    end
    API->>DB: INSERT evento «alta» y COMMIT<br/>(todo o nada: si la base no confirma,<br/>deleteClient en el broker)
    API-->>FE: 201 {id, datos de conexión}<br/>— la credencial se muestra UNA vez
    alt equipo con el firmware del proyecto, por USB (docs/19 §4, Z)
        Admin->>FE: «Cargar en el equipo» (red Wi-Fi y servidor)
        FE->>Dev: Web Serial: hola, configurar<br/>(red, servidor, sitio, id, credencial)
        Dev->>Dev: guarda en su memoria no volátil<br/>y se reinicia (otro «arranque»)
        FE->>Dev: hola (arranque distinto) y estado<br/>hasta «el broker la aceptó»
    else equipo de terceros
        FE-->>Admin: Ficha de conexión (clave oculta<br/>hasta «Mostrar», copiar o descargar)
        Admin->>Dev: Carga la credencial con<br/>la herramienta del equipo
    end
    Dev->>MQ: CONNECT (id_fisico, credencial) · TLS
    MQ->>MQ: valida credencial y ACL
    Dev->>MQ: PUBLISH<br/>sitio/…/dispositivo/<id>/<magnitud>
    MQ->>API: entrega la trama (suscriptor)
    API->>DB: estado_dispositivo.visto_por_ultima_vez<br/>(la primera trama crea su fila)
    API-->>FE: SSE «visto» (el panel lo muestra en línea)
    FE-->>Admin: Estado: en línea ✅
```

**Puntos de diseño:**

- La credencial **se muestra una sola vez** y en la base solo queda su **hash** (misma política que
  una contraseña). Si se pierde, se **rota** (nueva fila en `credencial`), no se recupera.
- **Baja y rotación por la misma API** (hechas el 13/10/2026; sin historia de usuario propia: completan HU-11 y RF-45).
  `DELETE /dispositivos/{id}` es una baja lógica: `estado = baja`, credenciales inactivas, condiciones abiertas cerradas (nada
  más iba a cerrarlas: el supervisor solo mira `activo`) y evento `baja`, en una transacción, con el cliente del broker borrado
  dentro de ella; la fila y su historial quedan, y lo que llegue después por otra vía va a cuarentena como `dado_de_baja`.
  `POST /dispositivos/{id}/credencial` rota: nueva fila en `credencial` (la anterior inactiva), evento `rotacion` y
  `setClientPassword` antes de confirmar; si el broker no tenía al cliente, se crea con su rol (rotar es también la
  reparación). Repetir cualquiera de las dos tras un corte deja el mismo estado final: una baja repetida responde 409 y un
  cliente ya borrado cuenta como borrado; una rotación cuya respuesta se perdió se repite (la clave anterior puede haber
  dejado de valer; la nueva nunca se mostró). Las tres rutas comparten la guardia (§8.4 punto 41), el tope de dos operaciones
  a la vez y el bloqueo de la fila (`FOR NO KEY UPDATE`) que ordena dos operaciones sobre el mismo dispositivo sin frenar las
  tramas y eventos que la referencian por clave foránea (con `FOR UPDATE` esperaban hasta 5 s, lo que dura la espera al broker, y
  como la recepción procesa un mensaje a la vez, esperaban las de todos los dispositivos; medido el 15/10/2026, `docs/16 §26`).
- La **ACL del broker** limita a cada dispositivo a publicar solo en su propio tópico: un nodo
  comprometido no puede suplantar a otro. Desde el 12/10/2026 es un rol del plugin Dynamic Security (`dispositivo`: publica solo
  en `sitio/+/dispositivo/%u/+` y tiene denegado todo lo demás, incluida cualquier suscripción) que el backend asigna al crear el
  cliente, en el mismo comando (§8.4 punto 42).
- **La vía se declara en el alta** (§8.4 punto 25): el pipeline usa el formato declarado en vez de adivinarlo, y un
  dispositivo LoRaWAN no tiene credencial propia: lo autentica su pasarela, que solo publica por los dispositivos
  asociados a ella. **La pasarela se registra por API** (`POST /pasarelas`, §8.4 punto 47): misma guardia y mismo todo-o-nada
  que el dispositivo (fila, cliente del broker con rol `pasarela` en una orden, evento, credencial mostrada una sola vez); declara
  el **formato** de lo que publica (`milesight` o `chirpstack`) y sus nodos lo heredan en el alta; rotación y baja con las mismas
  órdenes, y la baja deja a sus nodos sin quien publique por ellos: el broker borra su cliente y corta la sesión abierta (lo comprueba
  `banco.sh lorawan`, `docs/16 §34`), y si algo llegara igual, el filtro 1 lo manda a cuarentena `no_registrado` («pasarela inactiva»). El camino dibujado después del alta es el de la vía `mqtt`; el aviso al panel va por SSE (§8.4
  punto 1).
- El estado "en línea" se deduce del **primer mensaje autenticado**, no de la alta: dar de alta un
  dispositivo que aún no transmite lo deja en "esperando primer contacto".

## 4. Secuencia: recepción de una trama (pipeline de seis filtros)

Comportamiento del núcleo del trabajo. Cada filtro tiene una salida "feliz" (sigue) y una de rechazo
(cuarentena o descarte), y ninguna lectura llega a las series de tiempo sin pasar los cuatro primeros
(el 4 la guarda; el 5 y el 6 abren o cierran condiciones).

```mermaid
sequenceDiagram
    participant MQ as Broker
    participant F1 as 1 Autenticar
    participant F2 as 2 Analizar
    participant F3 as 3 Validar
    participant F4 as 4 Normalizar
    participant F5 as 5 Alertar
    participant F6 as 6 Supervisar
    participant DB as TimescaleDB
    participant Q as Cuarentena

    MQ->>F1: trama cruda<br/>+ tópico + identidad
    alt tópico fuera de los dos patrones<br/>(…/dispositivo/id/magnitud, …/pasarela/id/[device/]deveui/[event/]evento)
        F1->>Q: guarda cruda, motivo "malformada"<br/>(sin identidad: no hay a quién marcar vivo)
    else pasarela no registrada, inactiva o de otro sitio
        F1->>Q: guarda cruda, motivo "no_registrado"
    else evento de pasarela distinto de "up"
        Note right of F1: se anota en el registro<br/>(no es trama: no se escribe)
    else dispositivo no registrado, dado de baja<br/>o nodo ajeno a su pasarela
        F1->>Q: guarda cruda, motivo "no_registrado" o "dado_de_baja"
    else conocido y no dado de baja
        F1->>F2: trama + dispositivo
        F2->>F2: elige el adaptador del<br/>formato declarado (senml, plano,<br/>milesight, chirpstack)
        alt no calza con el formato declarado
            F2->>Q: motivo "malformada"
        else parseada
            F2->>F3: lecturas {canal,<br/>valor, unidad, tiempo}<br/>(+ fCnt si es LoRaWAN)
            F3->>DB: consulta magnitud (unidad canónica, rango)
            alt mismo fCnt que la última trama guardada
                Note right of F3: se descarta y se anota<br/>(no es cuarentena)
            else fuera de rango, unidad incompatible o canal no declarado
                F3->>Q: motivo "inválida"
            else válida
                F3->>F4: lecturas válidas
                F4->>F4: convierte unidad,<br/>ajusta marca de tiempo<br/>(sin reloj → hora de recepción)
                F4->>DB: INSERT medicion (hypertable)
                F4->>F5: cada lectura guardada<br/>+ reglas de umbral<br/>de su canal
                alt cruza umbral (con histéresis)
                    F5->>DB: abre/cierra condicion, INSERT evento
                    Note right of F5: notifica al panel<br/>(tiempo real). El correo<br/>queda previsto (RF-38)
                end
            end
        end
        F1->>F6: trama cerrada: el dispositivo autenticado se comunicó<br/>(aunque sus lecturas hayan ido a cuarentena)
        F6->>DB: estado_dispositivo.visto_por_ultima_vez = now()<br/>· ultimo_fcnt si guardó alguna lectura<br/>· cierra "sin_comunicacion" si estaba abierta
    end
```

**Por qué el orden importa:** autenticar primero evita gastar CPU en tramas de desconocidos
(resistencia a ruido); validar antes de normalizar evita convertir basura. **Una excepción al «fuera de rango → cuarentena» del
filtro 3:** las lecturas de la señal del enlace LoRaWAN (`rssi`, `snr`), que no son del sensor; se omiten sin cuarentena (§4.1 y §8.4 punto 71).

**El contrato nativo es un perfil de SenML (15/11/2026).** El filtro 2 lee SenML (RFC 8428, JSON) con estas reglas, probadas una por una en
la matriz del contrato (`docs/16 §73`, `contrato.spec.ts`). **Se toma:** `v` más `bv` (RFC 8428 §4.5.4, «added together»; el valor base vale hasta que otro
registro trae el suyo); `u` o `bu`; `bt` más `t` (§4.5.3), con el tiempo relativo resuelto en el filtro 4 (`docs/13`, regla 19); `n` como **código
de magnitud del catálogo** (sin `n`, la del tópico). **No identifica `bn`:** la identidad sale del tópico y de la credencial del broker (filtro 1), así que
un `bn` que nombra a otro dispositivo se ignora y la lectura es del dispositivo del tópico; rechazarlo exigiría decidir qué nombra un `bn` (la RFC lo define
como prefijo de nombres, §4.1) y rechazaría packs válidos de la propia RFC. La concatenación `bn` + `n` (§4.1, §4.5.1) **no se implementa**: queda para el
catálogo de alias. **Se rechaza** (cuarentena `malformada`, la trama entera): `bver` mayor que 10 o que no sea un entero positivo (§4.4), o distinto entre registros del mismo
pack (§4.4: «MUST have the same version number»; un registro sin `bver` cuenta como 10 hasta que un `bver` explícito fije la versión), más de un campo de
valor en un registro (`v`, `vs`, `vb`, `vd`; §4.2), un campo desconocido con etiqueta terminada en «_» (§4.4), `bt` o `t` que no son un número finito y `bu`, `n` o `u` que
no son texto (§4.3, Tabla 1: un campo de tipo equivocado no se ignora en silencio), un `bv` que no es un número finito o una suma `bv` + `v` fuera del rango numérico.
**Después de convertir** (filtros 3 y 4): un valor finito que deja de serlo al pasar a la unidad canónica (1e306 bar son 1e309 hPa) va a cuarentena `invalida`,
aunque el canal no tenga rango máximo; y un `-0` (en `v`, en `bv` o tras convertir) se guarda como `0`, porque la RFC no distingue el signo del cero y una
magnitud física no lo tiene. El «ahora» de los tiempos relativos es uno solo por trama: la hora en que entró. **No se guarda:** los valores de texto, booleanos o datos (`vs`, `vb`, `vd`: se omiten, solo hay series numéricas); un registro sin `v`
no genera lectura aunque herede `bv` (la RFC lo leería como `bv` + 0; el perfil exige `v`); `s`, `bs` y `ut` se ignoran, y las demás etiquetas desconocidas
(sin «_») también (§4.4). Las diferencias con la RFC están declaradas en `docs/16 §73`. Estas reglas son del adaptador SenML: el plano, ChirpStack y Milesight
no las aplican.

**Dos granularidades distintas, y por eso «vivo» significa lo que significa.** Los filtros 1 a 4
trabajan sobre la trama y sobre cada lectura que contiene; el de alertas evalúa **cada lectura
guardada**, porque un umbral se cruza por valor, no por trama. El de supervisión, en cambio, se
ejecuta **una sola vez al cerrar la trama**, porque lo que marca no es un dato sino un hecho del
enlace: *este dispositivo se comunicó*. De ahí que `estado_dispositivo.visto_por_ultima_vez` se actualice aunque las
lecturas de esa trama hayan terminado en cuarentena.

La razón es que M4 supervisa la **salud del enlace**, no la calidad del dato. Un nodo que publica
cada cinco minutos una trama malformada está vivo: su radio, su credencial y su conexión funcionan;
lo que falla es su firmware o su configuración. Si lo marcáramos «sin comunicación» estaríamos
levantando una alarma de red por un problema de formato, y el operador buscaría el fallo donde no
está. Los dos problemas se registran por separado: el silencio, como condición `sin_comunicacion`;
el formato inválido, en `cuarentena` con su motivo (ver la propuesta de §8 para convertirlo también
en condición, en lugar de acumular filas).

**Un supervisor aparte, por tiempo:** el filtro 6 solo corre cuando *llega* una trama. Para detectar
el caso contrario —un dispositivo que **dejó de** transmitir— hay una tarea periódica (cada minuto)
que compara `visto_por_ultima_vez` contra `intervalo_esperado_s` (el silencio máximo normal declarado, §8.4 punto 23) y abre la condición
`sin_comunicacion`. Sin ella, un sensor caído sería invisible. Desde el 18/11/2026 (§8.4 punto 68) el silencio se cuenta desde el más
reciente entre la última trama y `dispositivo.en_servicio_desde`, y la misma tarea abre la condición a quien **nunca** envió una trama
cuando vence el plazo de espera de su sitio (`sitio.espera_primera_trama_h`): antes, sin última trama, no había con qué comparar y ese
equipo no alarmaba nunca. Cada apertura y cada cierre del barrido escriben la condición y su evento en **una sola sentencia** (si el
proceso muere a mitad no queda una sin el otro), y un equipo en `mantenimiento` no conserva condiciones abiertas (RF-22; punto 68, 4).

### 4.1 Entrega «al menos una vez», caídas y duplicados (RF-06, RF-10)

**Por qué QoS 1 y no QoS 2.** MQTT ofrece tres niveles: 0 «a lo más una vez» (puede perderse), 1 «al
menos una vez» (llega, pero puede duplicarse) y 2 «exactamente una vez», con un apretón de cuatro
paquetes (PUBLISH, PUBREC, PUBREL, PUBCOMP). La garantía de QoS 2 es **por salto, entre un cliente y el
broker**, no de extremo a extremo: nada en el protocolo sabe si el backend, después de confirmar al
broker, alcanzó a escribir en la base antes de caerse. Por eso el destino tiene que ser idempotente de
todos modos (índice único `canal + instante` y `ON CONFLICT DO NOTHING`), y una vez que lo es, QoS 1 da
el mismo efecto —cada lectura cuenta una sola vez— con la mitad de paquetes por mensaje y sin exigir
QoS 2 a nodos de pocos recursos. «Exactamente una vez» se logra aquí por diseño del receptor, no por el
transporte. Fuente: OASIS, *MQTT Version 5.0*, §4.3 (`mqttoasis` en la bibliografía).

| Situación | Qué pasa | Por qué basta |
|---|---|---|
| El **backend** cae | El broker conserva en cola los mensajes QoS 1 de `sitio/#` (sesión persistente: `clientId` fijo + `clean: false`, `persistence true` en Mosquitto; desde el 25/11/2026 el identificador es el usuario `backend`, y nadie más puede tomar esa sesión: §8.4 punto 70) y los entrega al reconectar | Nada se pierde mientras el broker viva **y la cola no pase de 10 000 mensajes o 20 MB** (`max_queued_messages` y `max_queued_bytes`, fijados el 13/10/2026, §8.4 punto 43; los siguientes se descartan en silencio y lo delata la condición `broker_descarte`). Con el sensor de la demo, cada 5 s, son unas 14 h de backend caído; con 20 sensores cada 60 s, unas 8 h; `restart: unless-stopped` levanta el backend en segundos |
| El **broker** cae | Docker lo reinicia; el backend reintenta cada 2 s. Los nodos Wi-Fi con QoS 1 reintentan la publicación; ChirpStack reintenta según su integración | El broker es la pieza más simple y estable de la pila; su caída es corta |
| La **base** cae | El INSERT falla; el manejador reintenta el mismo mensaje (1, 2, 4 y 8 s) y, si sigue fallando, **no confirma** al broker y reconecta: con sesión persistente el broker lo reenvía al volver y el índice único absorbe la repetición. Mientras tanto, los demás mensajes esperan en la cola del broker (`max_queued_messages`). Nada se pierde en silencio: cada reintento queda en el registro (decisión 4, 07/10/2026) |
| La misma trama llega **dos veces** (reentrega QoS 1 tras reconexión; nodo que reenvía su cola) | El INSERT es idempotente: índice único `(canal_id, tiempo)` + `ON CONFLICT DO NOTHING`; la repetida se ignora y **no** vuelve a evaluar umbrales | «Al menos una vez» + operación idempotente = efecto de exactamente una |

**Probado el 08/10/2026 (`docs/16 §11`, con carga):** backend detenido 20 s y base congelada 15 s, cero lecturas perdidas;
broker reiniciado sin persistencia (banco), 84 perdidas. Falta probar el proxy y el servidor completo; el broker con persistencia se midió el 01/12/2026 con la cola casi vacía (`docs/16 §110`), no con cola acumulada.

**La cola del broker, con números** (verificado el 06/10/2026 en el manual `mosquitto.conf(5)` de la 2.0.22, y de nuevo el 12/10/2026 en el manual vigente de la 2.1 con los mismos valores por defecto, y en
`plataforma/mosquitto/config/mosquitto.conf`). Mientras el backend está caído, Mosquitto guarda **por cliente**
hasta `max_queued_messages` = **10 000** mensajes QoS 1 (más `max_inflight_messages` = 20 en vuelo) o `max_queued_bytes`
= **20 MB**, fijados el 13/10/2026 en `mosquitto.conf` (§8.4 punto 43; Mosquitto trae 1000 y sin tope de bytes). Al superarse el límite, los mensajes nuevos **se descartan sin aviso al emisor** (el manual lo dice
en la entrada de `max_queued_bytes`: «messages will be silently dropped»; la de `max_queued_messages` no describe
el caso) y el único rastro es el contador `$SYS/broker/publish/messages/dropped`. Con una trama cada 5 s por
dispositivo y 50 dispositivos, 10 000 mensajes son **≈ 17 min** de backend caído; con la demo (un dispositivo), ≈ 14 h.
La persistencia a disco (`persistence true`) se escribe al cerrar y cada `autosave_interval` = **300 s** (fijado el 13/10/2026; Mosquitto trae 1800): si el
contenedor del broker muere de golpe, se pierde lo encolado desde el último guardado (medido con la cola casi vacía: `docs/16 §110`; con cola acumulada no se midió). Consecuencias de diseño, **hechas el 13/10/2026** (§8.4 punto 43, migración 13): topes explícitos, una muestra por minuto del
contador `$SYS` en `metrica_broker` y la condición del sistema `broker_descarte`, que se abre al descartar o al llenar el 80 % de
la cola, viaja por el canal en vivo y se cierra sola; el tope de tamaño por mensaje rige desde el 07/10 (`max_packet_size`).
**Medido el 08/10/2026 (`docs/16 §10`):** a 815 tramas/s el broker descartó 10 169 mensajes, y un ataque de solo peticiones
HTTPS a `/salud` hizo descartar unos 2 800 de un tráfico que sin él se guardaba entero. La pérdida silenciosa ya no es teórica.
| La trama **no trae marca de tiempo** y llega dos veces | Se guarda dos veces: sin marca del emisor no hay forma de saber que es la misma lectura. La hora de recepción se toma en la base con `clock_timestamp()` (microsegundos), así una ráfaga de tramas en cola no colisiona entre sí | Deduplicar exige una identidad; la identidad de una lectura es «canal + instante del emisor». Limitación aceptada: los nodos que quieran «exactamente una» deben marcar `t` (SenML). Una trama LoRaWAN tiene además su contador (fila siguiente) |
| Una trama **LoRaWAN** llega otra vez con el **mismo contador de trama** (`fCnt`): una pasarela o un script que republica, una reentrega con otra hora (16/10/2026, §8.4 punto 47) | Filtro 3: si el `fCnt` es igual al de la última trama guardada del nodo (`estado_dispositivo.ultimo_fcnt`, migración 17), la trama se descarta entera: no va a cuarentena, se anota en el registro y el nodo se marca vivo, porque llegó por su pasarela con su DevEUI verificado. Un `fCnt` **menor** se acepta: el contador vuelve a cero cuando el nodo se une otra vez a la red (OTAA). El `fCnt` **0 nunca se compara** (revisión del 17/10/2026): es la primera trama de cada unión, y la sesión anterior pudo terminar también en 0; de él protege el índice único si trae la misma hora. ChirpStack v4 **sí** emite el `fCnt` 0: su `UplinkEvent` se serializa con `pbjson_build` y `.emit_fields()` («Output fields with their default values», `pbjson-build/src/lib.rs`; `api/rust/build.rs`, rama principal consultada el 25/11/2026, commit `53f94c6`: https://github.com/chirpstack/chirpstack/blob/53f94c6ee593dce0340ee98dddfddf14f413d846/api/rust/build.rs); hasta el 25/11/2026 aquí se decía lo contrario. Con el 0 presente, la trama se guarda y el contador pasa a 0, así que la sesión nueva no hereda el de la anterior (prueba en `recepcion.service.spec.ts`). Un `fCnt` **ausente** (un emisor que no lo manda, como el uplink de Milesight con Metadata) no se compara y, si la trama dejó huella, **borra** el contador guardado: la sesión nueva empieza sin contador, en vez de heredar el de la anterior y descartar por error su trama 1. Una trama que repite el contador pero el adaptador no entiende va a cuarentena `malformada`, no se cuenta como repetida. El contador se actualiza en el filtro 6, después de guardar, y solo si la trama dejó huella: al menos una lectura nueva o ya guardada (así una reentrega del broker tras un corte también lo avanza, revisión del 17/10) | Complementa la identidad «canal + instante»: deduplica aunque la copia traiga otra hora, como hacen los servidores de red con el mismo contador. Si el proceso se corta entre guardar y actualizar el contador, la reentrega vuelve a pasar, la absorbe el índice único y esa vez sí avanza el contador: no se pierde nada ni queda atrasado. Compara solo con la última: una repetición no consecutiva (N, N+1, N) pasa, y la absorbe el índice si trae la misma hora. Límite aceptado: una trama repetida que no guardó ninguna lectura vuelve a cuarentena. Leer, comparar y escribir sin bloqueo es correcto porque los mensajes se procesan de a uno (decisión 4); con procesamiento en paralelo haría falta una comparación atómica. Riesgo aceptado: una trama antigua reentregada fuera de orden se acepta (un contador menor parece una re-unión) y deja ese contador como el último; su eventual repetición posterior ya no se descarta por contador, solo por el índice si trae la misma hora |
| Dos gateways LoRaWAN reciben el **mismo uplink** | Rutas A y C: lo deduplica ChirpStack antes de publicar (el evento `up` trae `deduplicationId`: https://www.chirpstack.io/docs/chirpstack/integrations/events.html, consultada el 15/10/2026). Ruta B: cada pasarela es su propio servidor de red; qué ocurre si dos oyen al mismo nodo **está por verificar** en la documentación del fabricante (07/10/2026) | Es responsabilidad del servidor de red, no de la plataforma |
| El **tópico no cumple ninguno de los dos patrones** (`sitio/<sitio>/dispositivo/<id>/<magnitud>`; `sitio/<sitio>/pasarela/<id>/<deveui>/<evento>` desde §8.4 punto 47, o su forma nativa `…/pasarela/<id>/device/<deveui>/event/<evento>` desde el 16/10) | Cuarentena `malformada` con el detalle «tópico fuera del patrón», **antes** del filtro 1; el dispositivo **no** se marca vivo | Sin identidad no hay a quién atribuir la señal de vida; comparte el motivo `malformada` con el filtro 2 y se distingue por el detalle (decisión 23/09: no abrir un cuarto motivo por esto) |
| El tópico trae un **sitio distinto del registrado** para ese dispositivo | Cuarentena `no_registrado` con el detalle «registrado en el sitio X, no en Y»; el dispositivo **no** se marca vivo: no pasó el filtro 1 | La ACL acepta cualquier sitio en ese nivel (`+`): sin esta comparación, un dispositivo podría publicar bajo el sitio de otra sede (punto 24, migración 11) |
| El tópico es de **pasarela** y la pasarela no está registrada, está inactiva o es de otro sitio (§8.4 punto 47) | Cuarentena `no_registrado` con el detalle («pasarela X sin alta», «inactiva», «registrada en el sitio X, no en Y»); nadie se marca vivo | La ACL acota a la pasarela a su propio árbol (`%u`), pero no sabe de altas ni de sitios: eso lo sabe la base (§8.4 puntos 24 y 47) |
| El tópico es de pasarela y el **DevEUI no está asociado a esa pasarela** en el alta, o el nodo está dado de baja | Cuarentena `no_registrado` («DevEUI X no está asociado a la pasarela Y») o `dado_de_baja`; nadie se marca vivo: el nodo no pasó el filtro 1 | Una pasarela comprometida no puede publicar por nodos ajenos (A9 de `docs/11`); un nodo nuevo que aún no se dio de alta queda a la vista en la cuarentena |
| El evento de la pasarela **no es `up`** (`join`, `ack`, `status`, `log`, `location`, o un tipo de dato de Milesight que no es el uplink) | Se anota en el registro de depuración del backend; no es trama, no va a cuarentena y no se escribe en la base (punto 27: la fila de la pasarela la edita una persona) | No es un dato de sensor; llevarlo al historial del dispositivo es de la Etapa 4 (HU-15; §8.4 punto 47) |
| La trama **no calza con el formato declarado** (SenML a un dispositivo `plano`, un `up` sin `object` o un JSON de Milesight sin códec cuando el nodo no tiene perfil de decodificación; una `data` que el perfil no entiende) | Cuarentena `malformada` con el detalle «formato declarado X: …» y, en LoRaWAN, qué activar (decodificador en ChirpStack; códec y Metadata en la pasarela; o un perfil en el alta del nodo, §8.4 punto 47); el dispositivo se marca vivo si su identidad quedó verificada: siempre por su propio tópico, que el broker autenticó, y por el de una pasarela solo si el cuerpo trae el DevEUI del tópico (sí en un `up` sin `object` y en un JSON de Milesight sin códec; lo que no deja verificarlo, en la fila siguiente) | Desde §8.4 punto 47 el filtro 2 no adivina: el formato lo declara el alta del dispositivo o, en la vía `lorawan`, su pasarela |
| Un registro SenML **incumple el perfil**: `bver` mayor que 10, que no es un entero positivo o distinto del de otro registro del pack; `bt` o `t` que no son un número finito, o `bu`, `n` o `u` que no son texto; más de un campo de valor (`v` con `vs`, `vb` o `vd`); un campo desconocido con etiqueta terminada en «_»; un `bv` que no es un número finito o una suma `bv` + `v` que desborda (15/11/2026) | Cuarentena `malformada` con el detalle «formato declarado senml: <motivo>»; la trama entera se rechaza (ninguno de sus registros se guarda), el dispositivo se marca vivo y el mensaje se confirma al broker | RFC 8428 §4.4 («MUST NOT use this object»; «an error MUST be generated») y §4.2 («Exactly one Value field MUST appear»): aceptarlo guardaría un dato que el emisor no quiso decir; el motivo dice qué corregir en el firmware |
| La trama SenML trae un **`bn`** (con el nombre de otro dispositivo o con cualquier prefijo) | Se acepta y se ignora: la lectura es del dispositivo del tópico, y ninguna consulta de identidad ni la medición, el detalle de cuarentena o el registro llevan el `bn`. El **cuerpo crudo** de la trama sí se conserva tal cual, y el `bn` viaja en él: en `trama.payload` si alguna lectura se guardó (`RETENCION_TRAMA_DIAS`) y en `cuarentena.payload_crudo` si se rechazó | La identidad es el tópico y la credencial (filtro 1), no el cuerpo; un `bn` no puede reasignar una lectura |
| Una lectura **desborda al convertirse** a la unidad canónica (un valor finito como 1e306 bar), o trae un **`-0`** | Desborde: cuarentena `invalida` con «no cabe en un número finito al convertirlo a <unidad>», aunque el canal no tenga rango máximo; las demás lecturas de la trama se guardan. `-0`: se guarda `0` (15/11/2026) | Con un canal sin rango máximo, `Infinity` pasaría la comparación del rango y se guardaría; `-0` es un dato distinto de `0` para la base y para quien lo compare, sin ser una diferencia física |
| La trama SenML trae **`bv`** (valor base) | El valor que se guarda es `bv` + `v`; `bv` vale para los registros siguientes hasta el próximo `bv`; un registro con solo `bv` no genera lectura | RFC 8428 §4.5.4; guardar solo `v` entregaba un dato distinto del que dice la RFC, sin aviso |
| La trama SenML trae un **tiempo relativo** (`bt` + `t` menor que 2^28) | Negativo: la hora de recepción menos esos segundos, y de ahí rige la plausibilidad (`docs/13`, regla 19); cero o positivo: hora de recepción. Como la marca depende de cuándo llega la trama, una reentrega no se detecta como duplicado (igual que sin marca: ver la fila «La trama **no trae marca de tiempo**») | RFC 8428 §4.5.3; hasta el 15/11/2026 se perdía el desfase de una serie `t:-5 … t:-1` |
| El adaptador **falla de una forma imprevista** (un error que no es «trama malformada»: un defecto del adaptador ante una trama rara; revisión del 15/11/2026) | Cuarentena `malformada` con el motivo genérico «la trama no se pudo interpretar»; el error va al registro con su clase, sin su texto (puede traer pedazos de la trama). Como cualquier malformada: el dispositivo autenticado por su tópico se marca vivo; por el tópico de una pasarela, no (nada verificó el DevEUI). El mensaje se confirma al broker: un adaptador no toca la base ni el broker, así que su error nunca es de infraestructura y relanzarlo solo hacía que el broker lo reenviara sin fin |
| Por el tópico de una pasarela, el cuerpo **no deja verificar el DevEUI**: no coincide con el del tópico, no lo trae, trae caracteres que no son letras ASCII, dígitos ni guion, no es un objeto JSON o no tiene la forma del formato declarado | Cuarentena `malformada` («DevEUI del cuerpo X ≠ tópico Y», «sin devEUI: activar Metadata…», «JSON inválido», «la trama no tiene esa forma»); el nodo del tópico **no** se marca vivo | La pasarela está autenticada y el nodo no: sin el DevEUI del cuerpo no hay certeza de que la trama sea suya, así que no es señal de vida del nodo (revisiones del 15/10). Es señal de configuración cruzada en el servidor de red; nunca se atribuye un dato a un nodo por el cuerpo solo |
| **Dos lecturas del mismo canal en la misma trama**, sin marca de tiempo | Se guardan ambas, con instantes de recepción distintos (microsegundos) | Sin marca del emisor no hay identidad de lectura (fila anterior); si un nodo repite un canal por error, corregirlo es del firmware, no de la plataforma. Limitación aceptada el 23/09 |
| El broker **reentrega muchas veces** de golpe (reconexión con cola larga) | Desde la decisión 4 los mensajes se procesan **de a uno**, en orden; la cola queda en el broker, no en el backend, y el pool de 5 conexiones no se disputa. El costo es la latencia por mensaje (2–5 ms medidos en el portátil), que acota la tasa máxima a cientos por segundo: por encima de RNF-01 |
| Un emisor publica con **retención** (`retain`) | Llega una vez en vivo y se procesa. El broker además lo guarda y lo reentrega, con la marca de retenido, a cada suscripción nueva: el backend confirma esa copia sin procesarla y lo anota en el registro (§8.4 punto 50) | Procesar la copia guardaba la misma lectura otra vez con otra hora de recepción (medido: 1 lectura → 2). Límite aceptado: lo publicado con retención mientras el backend no tenía sesión en el broker (primer arranque, sesión perdida) se pierde; ningún componente del sistema publica con retención |
| La marca de tiempo de una **pasarela** difiere en más de 10 minutos de la hora de recepción (reloj de la pasarela sin NTP, 20/10/2026) | Se usa la hora de recepción (`origen_tiempo = recepcion`) y se abre la condición `reloj_desviado` del dispositivo, con la pasarela y el desvío en el evento; se cierra sola con la primera trama de ese dispositivo con marca de pasarela plausible (§8.4 punto 54) | La pasarela publica en línea: si su marca se aleja tanto de la llegada, falla su reloj. La marca de un **dispositivo** antigua se sigue respetando (cola sin cobertura, `docs/13` regla 7) |
| Un emisor manda **más lecturas de las que caben** en su presupuesto de la hora (una trama con miles de lecturas, o miles de tramas) | La trama que no cabe se rechaza entera: cuarentena `tope` y condición `tope_superado`; las rechazadas más allá de la cuota de la hora solo se cuentan (§8.4 punto 53, 17/10/2026) | Un sensor no manda miles de lecturas; un error o un atacante sí. El tope es por emisor y por hora, no por trama, porque lo que hay que acotar es la escritura |
| Una trama **LoRaWAN** trae la **señal del enlace** (`rxInfo`: `rssi`, y `snr` o `loRaSNR`) y el nodo declaró el canal `rssi` o `snr` (25/11/2026, §8.4 punto 71) | Se guarda como una lectura más del nodo, del mejor receptor, **después** de las del sensor y solo si la trama dejó al menos una lectura guardada. **Excepción al filtro 3:** un valor del enlace fuera del rango del catálogo **no va a cuarentena**: se omite y se nombra en la línea de registro de la trama. Si el nodo no declaró el canal, el enlace se queda en la trama cruda, como antes, sin cuarentena ni consumo del tope | La señal no es un dato del sensor: rechazar la trama por ella mezclaría un problema de radio con uno de medición, y la trama cruda conserva el valor original. Un nodo sin esos canales recibe exactamente lo de antes |
| Dos **sensores distintos** miden lo mismo cerca | **No es duplicado**: son dos canales, dos series, dos evaluaciones de umbral. Correlacionarlos es una función de análisis futura, no del pipeline | La plataforma registra lo que cada sensor dijo; interpretar es otra capa |

El orden del tiempo no importa para la serie: `medicion` se indexa por `(canal_id, tiempo)`, y una lectura
que llega tarde (nodo sin cobertura que reenvía su cola) se inserta en su instante real (regla 7 de `docs/13`).

**Hallazgo al contenedorizar (23/09/2026): el barrido periódico SÍ podía tumbar el proceso.** El
pipeline normal está protegido (`BrokerService` atrapa el rechazo de cada mensaje), pero el
temporizador del supervisor (M4) no tenía quien atrapara el suyo: una consulta fallida durante el
barrido era un rechazo sin manejar y **terminaba todo el proceso**, no solo ese ciclo. Probado
plantando la caída de la base con la pila en contenedores: sin el arreglo, el backend entraba en un
ciclo de reinicios (`docker inspect` mostraba `restarts` subiendo); con `barridoSeguro()`
(`try/catch` alrededor de `barrer()`, con registro de error) el proceso sigue vivo, `GET /salud`
informa el problema con honestidad (código 500, no oculta nada) y el siguiente barrido, un minuto
después, se ejecuta normal en cuanto la base vuelve. Cero reinicios en la prueba repetida.

**Cuánto tarda en detectar un silencio (27/09/2026, medido en el ensayo de la demostración).** El
barrido abre `sin_comunicacion` cuando el silencio de un dispositivo supera **2 × su intervalo
esperado**, y corre cada `SUPERVISION_INTERVALO_S` segundos (60 por defecto). La detección tarda, por
lo tanto, entre 2 intervalos y 2 intervalos **más un período de barrido**. Con los intervalos reales
del caso (5 a 30 minutos) el exceso es de un minuto, menos de 0,2 intervalos. Con el sensor de la
demostración, que reporta cada 5 s, un barrido de 60 s tardó entre 25 y 68 s (hasta 14 intervalos):
por eso el override de desarrollo fija `SUPERVISION_INTERVALO_S=5`. Desde el 20/11/2026 el compose base la reenvía al backend
como las de retención (sin valor propio: definida en el `.env` llega tal cual; ausente, rige la del código): antes solo la fijaba el
override, y en el servidor regía el valor del código sin que el `.env` pudiera cambiarlo. El backend la valida al arrancar: ausente, 60; presente, un entero de 1 a 3600 segundos; vacía, con decimales,
negativa, cero, mayor que 3600 o con texto, el arranque se detiene con un mensaje que dice qué se espera (antes un vacío daba un
barrido sin pausa y un texto, un temporizador `NaN`). El costo no depende de cuántas
mediciones haya: cada barrido es **una** consulta sobre la tabla `dispositivo` (decenas a miles de
filas), no sobre `medicion`; mil dispositivos son una consulta por período, no mil.
**Decidido el 02/12/2026:** RNF-03 decía «≤ 2 intervalos» sin tolerancia, y en rigor el diseño siempre la
excede por hasta un período de barrido. De las dos salidas (declarar la tolerancia en el requerimiento o
adelantar el umbral en un período) se tomó la primera: RNF-03 dice ahora «≤ 2 intervalos más un período de
barrido del supervisor» (`docs/02`). El código no cambia.

**Límite conocido de `/salud` (mismo hallazgo).** El `estado` del endpoint depende solo de la base (desde el 13/10 la respuesta informa además el broker, sin cambiar `estado`; desde el 20/11/2026 ese detalle solo con la acción `sistema`, §6); con el broker
caído responde `200 ok` igual, porque `BrokerService` reconecta solo y no lo consulta. No es un error:
hoy nada depende de que `/salud` refleje el broker, y `BrokerService` ya registra sus propios avisos
de conexión. Si más adelante el healthcheck del contenedor necesita reflejar también el broker, es un
cambio de diseño (qué significa «sano»), no una corrección: se decide en `docs/10` primero.

### 4.2 Camino de una consulta: de la petición HTTP a la base y de vuelta

El backend habla con **dos lados**, y cada lado usa su propia pieza:

```
cliente ──HTTP──► Express ⊂ NestJS ──► servicio ──► pg ──protocolo PostgreSQL──► TimescaleDB
(navegador, curl)  (API REST)        (consulta.service)  (SQL, puerto 5432)
```

- **Express** es la biblioteca de servidor HTTP más usada de Node.js; NestJS la usa por debajo
  (`@nestjs/platform-express`). El proceso de Node es el servidor; Express recibe cada petición y
  entrega la respuesta. Es **la API**: 60 rutas REST (77 operaciones, la recepción por HTTP, la sesión, los usuarios, el tablero v2, desde el 11/11/2026 la cuenta propia, lo legal, el soporte y la actividad, desde el 15/11/2026 la plantilla del alta por lote y el catálogo de magnitudes, desde el 17/11/2026 la vista pública por enlace y la administración de sus enlaces, con el tope y el k de cada sitio, desde el 18/11/2026 el plazo de la primera trama de cada sitio y desde el 19/11/2026 la exportación por sitio y su estimación, y desde el 23/11/2026 el catálogo editable de magnitudes y de recetas de decodificación, desde el 24/11/2026 crear sitios y zonas (`docs/19 §4` U) desde el 25/11/2026 agregar una magnitud y lo que la trama trae y no se guarda (`docs/19 §4` AA) y desde el 27/11/2026 retirar, volver a ofrecer y borrar un canal (`docs/19 §4` AB), incluidos) y el canal SSE `/eventos` (§5), descritos en el contrato OpenAPI (61 rutas y 78 operaciones contando `/eventos`; el paso 2h2 del guardián compara estas cifras con `openapi.json`). Desde el 08/11/2026, antes de cada ruta corre el guardia central de la sesión (`docs/20 §5`). Express no toca la base.
- **`pg`** (node-postgres) es el conductor de la base: mantiene un *pool* de 5 conexiones
  (`db/db.module.ts`) y envía **SQL directo** con parámetros `$1, $2…`; el valor nunca se pega dentro
  del texto SQL, lo que evita la inyección. Sin ORM, por la razón de `docs/07` (series de tiempo con
  `time_bucket`).
- **El camino de `GET /dispositivos`:** Express recibe la petición → `DispositivosController` (el
  controlador, `consulta/dispositivos.controller.ts`, método `listar()`) la delega; en las rutas con
  parámetros (`/dispositivos/{id}`) antes los valida (`consulta/validacion.ts`) → `ConsultaService.dispositivos()`
  ejecuta el `SELECT` con `pg` → la base responde filas → Nest las convierte a JSON → Express responde.
- **La ficha `GET /dispositivos/{id}`** trae además `intervalo_observado_s` (22/10/2026, `docs/19 §4`, incremento 1): la mediana, en
  segundos enteros, de las diferencias entre los `recibido_en` de las últimas 20 filas de `trama` del dispositivo (por su índice
  `(dispositivo_id, recibido_en DESC)`), calculada por una subconsulta de la misma consulta (sin una ida más a la base); nulo con menos
  de 3 instantes o si no quedan tramas retenidas (`RETENCION_TRAMA_DIAS`, 3 650 días por defecto). Informa; la alarma de silencio usa solo el intervalo esperado (§4.1 y §4.3).
  Por canal trae también `actualizado_en`, con microsegundos, que se devuelve tal cual en **`PATCH /canales/{id}`** (calibración con bloqueo optimista, clave de administrador; §8.4 punto 51).
- **El histórico `GET /canales/{id}/historico` tiene tope de cubos** (22/10/2026, `docs/19 §4`, incremento 2, punto 4): si la ventana
  dividida por el intervalo da más de 5 000 cubos, responde 400 **antes de consultar** (`consulta/validacion.ts`, `exigirTopeCubos`); un año
  cada minuto serían 525 600; y también si abarca más de 366 días, porque el tope de cubos acota la respuesta y no las filas leídas
  (5 000 días a un cubo por día las leerían todas; para más de un año está la exportación). El panel nunca arma una petición así (ofrece hasta 2 500 puntos), pero la API es pública. Toda resolución lee
  las filas crudas del rango; el costo de cada combinación está medido en `docs/16 §52`.
- **CORS no se activa, a propósito.** Es una regla del navegador para páginas de *otro* origen; el panel
  lo servirá el mismo backend (mismo origen, `docs/11 §4`), y sin CORS el navegador bloquea por defecto
  a cualquier otro sitio. Ni los sensores, ni `curl`, ni la base están sujetos a CORS.
- **Demo y producción usan el mismo código y el mismo SQL;** solo cambia a dónde llama `pg` (`DB_HOST`):

| Entorno | Backend | Llega a la base por | Puerto 5432 |
|---|---|---|---|
| Demo (`pila.sh encender`) | contenedor | nombre `timescaledb` en la red interna | solo hacia `127.0.0.1` (override de desarrollo) |
| Desarrollo con recarga (`pnpm start`) | fuera de Docker | `127.0.0.1:5432` | ídem |
| Producción | contenedor | nombre `timescaledb` en la red interna | cerrado: el override no se copia al servidor |


### 4.3 Secuencias en el tiempo: una trama falla, y después qué (15/10/2026)

Las tablas de arriba miran una trama a la vez. Lo que un operador vive son secuencias: una trama mala y después buenas, buenas y
después silencio, silencio y después basura. Esta tabla dice qué hace hoy el sistema en cada una, verificado en el código
(`RecepcionService`, `SupervisionService`, `AlertasService`), y dónde queda un hueco. Dos reglas lo explican casi todo: «vivo» es
salud del enlace, no calidad del dato (§4), y una condición de umbral solo la abre o la cierra una lectura guardada.

| # | Secuencia | Qué hace hoy | Hueco |
|---|---|---|---|
| 1 | Una trama malformada y después tramas buenas (un reinicio del nodo a mitad de envío, un error pasajero del firmware) | La mala va a cuarentena `malformada` con su carga cruda (30 días); el dispositivo queda vivo; las siguientes se guardan; no se abre ninguna condición | Ninguno: se perdió esa lectura y queda la evidencia |
| 2 | Interferencia de radio o de red | En LoRaWAN la integridad se protege en el aire (TS001-1.0.4) y la verifica el servidor de red antes de publicar; en Wi-Fi o celular, TCP y TLS detectan la corrupción y retransmiten. Para este sistema una trama dañada en el camino se ve como una que no llegó (fila 4), no como una malformada | Ninguno propio: si la pérdida es frecuente, la mide el compañero en terreno (pérdida de paquetes) y se ajusta el intervalo esperado |
| 3 | Una racha de tramas malas y después vuelve a estar bien | Cada mala, a cuarentena; vivo todo el tiempo; al volver se guardan; ninguna condición se abrió | El operador no se entera mientras dura, salvo que mire la cuarentena: lo cubre `datos_invalidos` (punto 48) |
| 4 | Funcionaba bien y después silencio total | El barrido periódico (`SUPERVISION_INTERVALO_S`: 60 s; 5 s en la demostración) abre `sin_comunicacion` cuando el silencio supera dos veces `intervalo_esperado_s` (RNF-03); se cierra con la siguiente trama autenticada | Ninguno |
| 5 | Silencio y después vuelve mandando basura | `sin_comunicacion` se cierra, porque el enlace volvió, y no queda ninguna condición sobre los datos: el panel lo muestra «en línea» sin lecturas nuevas | Sí: es el caso más engañoso; lo cubre `datos_invalidos` (punto 48) |
| 6 | Solo basura durante días | Vivo, sin condiciones; la cuarentena acumula una fila por trama y la limpieza programada las borra a los 30 días | Sí; lo cubre `datos_invalidos` (punto 48) |
| 7 | «Casi bien»: una trama con lecturas buenas y malas | Las buenas se guardan; las malas van a una sola fila de cuarentena `invalida` con todos los motivos | Ninguno |
| 8 | Un valor posible pero falso (un 25,3 que llega como 2,53, dentro del rango físico) | Se guarda como real; solo lo detectaría un umbral configurado | Sí: una regla de salto brusco es candidata desde la entrevista del 05/10, sin diseñar |
| 9 | Un umbral abierto y después silencio o basura | La condición de umbral queda abierta con su último valor, porque solo una lectura guardada la reevalúa; si calla, se suma `sin_comunicacion` | Ninguno: es lo correcto, el último dato conocido seguía fuera de rango |
| 10 | Reconexión con reentrega de lo encolado | Lo repetido con la misma marca del emisor cuenta una vez (RF-10, §4.1) | Ninguno |
| 11 | LoRaWAN: un `up` sin objeto decodificado, o sin ninguna clave del mapa | Cuarentena `malformada` con qué activar o qué faltó; el nodo vivo (punto 47) | El de la fila 6, si se repite |

Los huecos de las filas 3, 5 y 6 son el mismo: **un dispositivo que se comunica pero no entrega datos válidos**. La condición que los
cubre, propuesta desde el 23/09 en §8.1, quedó decidida el 15/10/2026 (punto 48): por tiempo, con la misma tolerancia que el silencio.


### 4.4 Ciclo de vida de una alerta de umbral: abrir, avisar, volver a la normalidad (15/10/2026)

**Hoy, verificado en `AlertasService`.** Una alerta de umbral es una **condición** con apertura y cierre, no un mensaje suelto. Se abre con
la primera lectura guardada que cruza el umbral, salvo con el equipo en mantenimiento (RF-22), y deja un evento `condicion_abierta` con el
valor y el umbral más un aviso en vivo al panel. Se cierra **sola** cuando una lectura vuelve más adentro que el umbral menos la
histéresis, y deja `condicion_cerrada` con el valor de vuelta más otro aviso al panel. La histéresis evita el «abre, cierra, abre» de un
valor que oscila en el borde. De cada episodio queda el inicio, el fin y la duración, y las lecturas siguen en la serie. Si el nodo calla o
manda basura, la alerta queda abierta con su último valor (§4.3, fila 9).

**Lo que falta**, y responde a la pregunta del estudiante del 15/10 («¿y si fue un falso positivo, o algo extraordinario, y después todo
vuelve a la normalidad?»):

| Necesidad | Hoy | Decidido el 15/10/2026 (punto 49; se implementa si sobra tiempo antes del 30/10, si no en la Etapa 4) |
|---|---|---|
| Avisar fuera del panel cuando se abre | No hay envío (RF-36 y RF-37, HU-24 y HU-25) | Correo a los destinatarios del sitio, agrupado en una ventana (RF-38) |
| **Avisar que volvió a la normalidad** | Solo el evento y el panel en vivo; ningún requisito lo pide | El cierre también se notifica, con el resumen del episodio: duración, valor extremo y cuántas lecturas fuera, todo derivado de la serie sin guardar nada nuevo (la regla de `docs/08 §6`: el registro manda sobre el contador) |
| Un pico aislado que no es real (ruido, golpe, un error del sensor dentro del rango físico) | Abre con una sola lectura | **Retardo de activación por regla**: abrir solo si el valor sigue fuera durante un tiempo configurable; 0 por defecto, que es el comportamiento de hoy. Es el equivalente en el tiempo de lo que la histéresis hace en el valor |
| Separar un falso positivo de algo extraordinario | No hay forma | **Reconocer** la alerta (RF-39) diciendo quién, cuándo y qué fue: real, falso positivo o mantenimiento no avisado. Queda en el historial; los datos no se borran nunca |
| Un evento extraordinario se pierde entre lecturas normales | La serie lo conserva; nada lo destaca | El resumen del episodio (fila 2) y la vista de condiciones del panel (P4) con su valor extremo |

**Regla para todo parámetro que dependa del usuario** (15/10/2026, a pedido del estudiante): umbral, histéresis, retardo de activación,
intervalo esperado, aviso de cierre y destinatarios viven en la base, en la regla, el dispositivo o el sitio, nunca en el `.env`, para que
el panel los edite sin tocar el servidor (pantalla de configuración, `docs/19`; con bloqueo optimista, punto 28). Lo que queda en el `.env`
es del operador del servidor: el periodo del barrido, los topes de memoria y las claves.

## 5. Secuencia: panel en tiempo real (patrón B)

```mermaid
sequenceDiagram
    actor U as Usuario
    participant FE as Panel (Svelte)
    participant API as Backend
    participant DB as TimescaleDB

    U->>FE: abre la vista de un dispositivo
    FE->>API: GET /canales/{id}/historico?desde=<ISO 8601>&intervalo=15 minutes
    API->>DB: SELECT time_bucket('15 min', tiempo), avg(valor) …
    DB-->>API: 60 a 170 puntos agregados según el rango (hasta 2 500 con una resolución elegida)
    API-->>FE: [[tiempos],[valores]]
    FE->>FE: uPlot dibuja el histórico
    FE->>API: SSE · GET /eventos?dispositivo={id} (EventSource, con la sesión desde M7)
    loop cada lectura nueva, ya guardada
        API-->>FE: event: medicion · data: {dispositivo_id, canal_id, valor, unidad, tiempo}
        FE->>FE: uPlot.setData (la lectura en vivo, en una serie aparte del promedio)
    end
```

El histórico viene **agregado por la base de datos** (`time_bucket`), no crudo: el navegador recibe
cientos de puntos, no millones, sin importar cuánto tiempo lleve el sensor transmitiendo.

**El canal de tiempo real es del backend** (decidido el 23/09/2026; TT-39). **Diseño objetivo, con la sesión
(M7):** corre dentro del mismo 443 detrás del proxy (HTTPS, nunca HTTP), se abre con la misma sesión del panel y
se rechaza antes del primer evento si falta; el backend valida el origen de la petición y limita los flujos por
usuario y su tasa. Son las recomendaciones de OWASP para WebSocket,
que no trae autenticación propia (`docs/11 §4`). Como el canal es casi unidireccional —el servidor
empuja, el navegador solo elige qué canal mira—, la alternativa **SSE** (*Server-Sent Events*: HTTP
unidireccional, reconexión nativa, sin biblioteca extra) es más simple y cabe en el mismo 443.
**Decidido el 06/10/2026: SSE** (§8.4, punto 1); los diagramas lo muestran así desde esa fecha. Lo que OWASP
pide para WebSocket se traslada a SSE en lo que aplica: misma sesión (la cookie viaja sola en `EventSource`),
autorización por canal antes de abrir el flujo y límite de flujos por usuario; ninguna de las dos toca el broker.
**Hasta el 08/11/2026 el canal corrió sin sesión, como la API (desde entonces exige la cookie y filtra por sitio, `docs/20`):** solo en la red local (127.0.0.1); la sesión se le agregó con M7 el 08/11/2026
(HU-18, Etapa 4, desde el corte del 08/10). Ninguno de los dos se publica en Internet antes de eso (`docs/11 §8`).
**Exportación (RF-34, implementada el 12/10/2026; HU-08 adelantada a la Etapa 3):** `GET /dispositivos/{id}/exportar?formato=csv|json
&desde&hasta` escribe las mediciones crudas del dispositivo fila a fila al responder, por tandas de 10 000 con paginación por
clave `(tiempo, canal_id)`; el instante viaja como texto exacto de la base (microsegundos) y es la clave de la tanda siguiente.
CSV estándar (coma, punto decimal, UTF-8, CRLF, cabecera `tiempo_utc,magnitud,valor,unidad,canal_id`; todo texto que, tras cero o más
apóstrofos, empiece con `=`, `+`, `-`, `@`, tabulador, retorno, salto de línea o sus formas de ancho completo lleva un apóstrofo más contra la
inyección de fórmulas, y quitándole uno se recupera el original: desde el 19/11/2026, `docs/19 §4` bloque R punto 2) o JSON como lista.
Descarga con nombre saneado; `Cache-Control: no-store`; rango acotado (desde el año 2000, hasta un día en el futuro); como
mucho dos exportaciones simultáneas por proceso (429; desde el 19/11/2026, un cupo único con la exportación por sitio y su estimación, con `codigo: exportaciones_en_curso`) y 30 s de tope por consulta en una conexión del pool compartido, para no quedarse con
el pool de la recepción; cada escritura espera `drain` (contrapresión); un error a mitad de flujo corta la conexión y queda en
el registro. Pruebas: `docs/16 §19`. **Por sitio (diseñada el 19/11/2026, `docs/19 §4` bloque R; HU-08):** `GET /sitios/{id}/exportar
?formato=csv|xlsx|json&desde&hasta` con la acción `exportar` sobre el sitio (`docs/20 §6`) trae en un solo archivo las mediciones, las
tramas aceptadas con su carga exacta en base64 y su huella SHA-256 (RF-31) y los eventos del ciclo de vida, sin datos de personas; el CSV
va en un zip con `LEEME.txt` y el XLSX es un libro de cuatro hojas, los dos escritos en flujo con código propio sobre `node:zlib`; las
consultas van por canal y por dispositivo para usar los índices existentes; un cupo único de 2 exportaciones o estimaciones por proceso para las dos
rutas de exportar y la estimación; `GET /sitios/{id}/exportar/estimacion` cuenta con tope lo que trae un rango antes de descargarlo. Construida el 19/11/2026 (backend y
proxy; pruebas y mediciones en `docs/16 §89`).

**Implementado el 09/10 (TT-39):** `GET /eventos`, con filtro opcional `?dispositivo=` o `?canal=` (un UUID; otro valor,
400). Emite `medicion`, `visto` y `condicion`, cada uno después de quedar guardado en la base (desde el 13/11/2026, con el `sitio_id` de
su dispositivo: §8.4 punto 65 viii), y un `latido` cada 25 s. Se
rechaza (403) la petición que el navegador marca como de otro sitio: `Sec-Fetch-Site` distinto de `same-origin` o `none`,
o un `Origin` de otro host o puerto. El panel lo sirve el propio backend y, en desarrollo, Vite le reenvía las peticiones,
así que no hace falta una lista de orígenes; el proxy reenvía el `Host` con su puerto. Eso no detiene el *DNS rebinding*,
que para el navegador es el mismo origen: lo detiene la lista de nombres de host en `Host` (§8.4 punto 40, `docs/11 §3`). Con 50 flujos abiertos responde 503; el límite por usuario llega
con la sesión. Pruebas: `docs/16 §14`.

> Fuentes (consultadas el 23/09/2026): OWASP, *WebSocket Security Cheat Sheet*,
> https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html · NestJS, *Gateways*
> (los guards de HTTP aplican igual a los gateways), https://docs.nestjs.com/websockets/gateways · NestJS,
> *Authentication*, https://docs.nestjs.com/security/authentication

## 6. Vista de despliegue (Docker Compose)

```mermaid
%%{init: {"flowchart": {"subGraphTitleMargin": {"top": 0, "bottom": 22}}}}%%
flowchart LR
    subgraph HOST["Servidor · Docker Engine · red interna «plataforma»<br/>contenedores con versión fijada · no-new-privileges · reinicio automático"]
        direction LR
        C5["proxy<br/>nginx · TLS · límite 0,1 GB<br/>publica 443 y 8883 (y 80, solo redirección)"]
        C1["mosquitto<br/>eclipse-mosquitto 2.1.2-alpine<br/>límite 0,25 GB"]
        C4["backend<br/>imagen propia: NestJS + panel en /panel<br/>límite 0,5 GB · sin estado"]
        C3["timescaledb<br/>timescale/timescaledb 2.32.1-pg16-oss<br/>(edición Apache) + parches · límite 0,75 GB"]
        C2["chirpstack + puente de pasarelas + redis<br/>solo ruta A (opcional, diseñada)<br/>límite 0,35 GB (por medir)"]
        V4[("certificados: carpeta del<br/>anfitrión, solo lectura")]
        V2[("vol: datos-mosquitto")]
        V1[("vol: datos-timescale<br/>todo el dato · base «chirpstack»<br/>aparte (ruta A)")]
    end
    C4 ~~~ V4
    C5 --- V4
    C1 --- V2
    C3 --- V1
    C2 -. "base propia en el mismo PostgreSQL" .- V1
    classDef opcional stroke-dasharray:6 4
    class C2 opcional
```

| Servicio | Persistencia | Reinicio | Expuesto |
|---|---|---|---|
| proxy (nginx) | certificados | `unless-stopped` | 443, 8883 (y 80, que solo redirige a 443) |
| mosquitto | cola de la sesión persistente del backend, retenidos y ACL | `unless-stopped` | no (vía proxy) |
| chirpstack (solo ruta A, opcional) | base `chirpstack` en el mismo PostgreSQL (volumen datos-timescale) + redis | `unless-stopped` | no (vía proxy) |
| timescaledb (edición Apache, `-oss`) | **todo el dato** | `unless-stopped` | no |
| backend | ninguna (sin estado) | `unless-stopped` | no (vía proxy) |

**Suma de límites: ~1,6 GB en las rutas B y C (proxy, broker, backend y base) y ~1,95 GB si se activa la ruta A
(más ChirpStack con su Redis)** — ambas coherentes con RNF-17 (consumo ≤ 2 GB de RAM en reposo y bajo carga; los límites son
techos, no consumo). Los límites de recursos cumplen doble función: proteger al servidor y ser el
**entorno de referencia** del banco de pruebas (`docs/09`). **ChirpStack, si se activa, comparte el servidor PostgreSQL** (una base y un rol propios, aislados de la base de la
plataforma) en lugar de traer un segundo PostgreSQL: ahorra ~100 MB de memoria en reposo, un
respaldo cubre todo, y la extensión TimescaleDB no interfiere (ChirpStack solo necesita `pg_trgm` y
`hstore`, presentes en la imagen). Redis sí es propio: ChirpStack lo exige y es pequeño (~10 MB).
El backend **no guarda estado**: se puede
destruir y recrear sin perder nada, lo que simplifica actualizaciones y pruebas.

**Imagen del backend (23/09/2026; base y limpieza actualizadas el 08/10, `docs/16 §12`).** *Multi-stage*: una etapa `build` con Node 22 y las herramientas de desarrollo compila
TypeScript a JavaScript (`pnpm build`); la imagen final parte de la variante *slim* de Node 22, copia
solo `dist/` y las dependencias de producción (`pnpm install --prod --frozen-lockfile`), y no lleva
compilador, `devDependencies` ni el código fuente. Así la imagen que corre es más chica y no puede
usarse para reconstruir nada por dentro. Corre como usuario **sin privilegios** (`USER node`, ya en la
imagen oficial), con `security_opt: no-new-privileges` en el compose. El `HEALTHCHECK` llama a
`GET /salud` (ya implementado, `src/salud`): confirma que el proceso responde y que su conexión a la
base está viva, no solo que el proceso existe. **El panel (`docs/19`) se compila en la misma etapa de
build con Vite y el backend lo sirve como archivos estáticos bajo `/panel`** (desde el 12/10/2026, tramo 2):
mismo origen que la API, sin CORS; a la imagen final viaja solo su resultado (HTML, un paquete con hash y
su CSS), sin la fuente ni sus dependencias (`--filter` en la instalación de producción). En desarrollo, el
servidor de Vite reenvía la API y el canal en vivo al backend conservando el `Host` (`docs/11 §3`).

**Dónde escucha el backend** (decidido el 23/09/2026; el código sigue a este texto). Fuera de Docker,
en desarrollo, escucha solo en `127.0.0.1` (variable `HTTP_INTERFAZ`, valor por defecto). Dentro del
contenedor escucha en todas las interfaces **del contenedor** (`HTTP_INTERFAZ=0.0.0.0`), que es la
única forma de que el proxy lo alcance por la red interna. Eso no lo expone: el servicio no lleva
`ports`, y Docker solo hace alcanzables los puertos de un contenedor desde el anfitrión y desde los
contenedores de su misma red; desde fuera del servidor esa dirección no existe. La conexión a la base
y al broker usa el nombre del servicio (`DB_HOST=timescaledb`, `MQTT_URL=mqtt://mosquitto:1883`,
`.env.example`). **La documentación interactiva `/docs` se sirve solo con `HTTP_DOCS=si`** (en
desarrollo la fija el override de Compose y el `.env`); ausente o vacía, queda apagada: en Internet
enumeraría las rutas y exige scripts en línea que la política de contenido del backend prohíbe. El
contrato que se cita es el `openapi.json` versionado (`docs/11 §3`). **Toda petición debe traer en `Host` un nombre de la
lista permitida** (`localhost`, `127.0.0.1` y los de `HTTP_HOSTS`; §8.4 punto 40): cualquier otro recibe 421 antes de
llegar a una ruta. En contenedor, el compose toma `HTTP_HOSTS` del mismo `PROXY_NOMBRE` que atiende el proxy.

**Chequeos de salud (27/09/2026, se documenta lo que ya existía).** Cada servicio declara cómo se sabe
que está vivo de verdad, no solo que su proceso existe, y Docker lo pregunta periódicamente: así
`docker compose ps` muestra `healthy` y el backend **no arranca hasta que la base y el broker lo estén**
(`depends_on: condition: service_healthy`). La base: `pg_isready` cada 10 s. El broker: el usuario
interno `sonda` se suscribe cada 15 s a `$SYS/#` (las estadísticas del propio broker) y se desconecta;
si el broker no responde en 3 s, cuenta como caído. `sonda` tiene el mínimo privilegio posible: solo
lee `$SYS/#`, no puede publicar ni leer ningún tópico de datos (`acl`, `docs/11 §7`). El backend: su
imagen llama a `GET /salud`, que confirma también la conexión con la base. Esas conexiones de `sonda`
son las que aparecen cada 15 s en el registro del broker; `pila.sh logs` las oculta de la vista.

**Qué responde `GET /salud` según quién pregunta (decidido el 20/11/2026).** La ruta sigue siendo pública y su código HTTP no
cambia (200 con la base conectada; 500 si la consulta a la base falla), porque de ese código dependen el chequeo de la imagen, el del
proxy y el vigilante externo, y ninguno se identifica. Lo que cambia es el cuerpo: **sin credencial, solo `{ "estado": "ok" }`**; el detalle
(`base`, `tablas`, `broker{…}` con la cola, los descartes, los clientes conectados y la condición abierta, y `aprovisionamiento_en_curso`)
solo para quien tiene la acción `sistema` (`docs/20 §6`): la clave de administrador por `X-Clave-Admin` o la sesión de un administrador
del sistema. Una persona con sesión de otro perfil, o con la clave temporal o los términos pendientes, recibe lo mismo que sin sesión.
Una `X-Clave-Admin` equivocada responde 401, como en cualquier otra ruta («si viene, manda ella», `docs/20 §5`): un guion con la clave
mal escrita falla a la vista en vez de leer un cuerpo recortado. **Misma ruta y no una aparte (`/salud/detalle`):** los consumidores
que solo miran el código o `estado` (el chequeo del contenedor y del proxy, el vigilante, las esperas de los guiones) no cambian; los que
leen el detalle (los guiones de prueba y el banco) ya mandan o pasan a mandar la clave; y no se agrega una ruta al contrato para el mismo
dato. Un externo no necesita saber cuántos clientes hay conectados, cuánta cola tiene el broker ni si hay altas en curso: son señales para
elegir el momento de un ataque, no para saber si el servicio responde.

**Vigilante externo (01/11/2026).** Los chequeos de arriba viven dentro del servidor: si el servidor se apaga o pierde la red,
nadie los ve. En el servidor de prueba un temporizador del sistema consulta `GET /salud` cada 5 min y, solo si responde `ok`, envía un
latido a un servicio externo que avisa tras 10 min de silencio (§8.4 punto 55; `docs/14 §7.2`).

**Apagado ordenado (27/09/2026, hallazgo del ensayo).** Al recibir `SIGTERM` (lo que envía `docker compose
stop` o un redespliegue) el backend cierra en orden: detiene el supervisor, se desconecta del broker
—conservando su sesión persistente y su cola— y cierra el pool de la base. Hasta el 27/09 no lo hacía:
Nest no escucha señales salvo que se active (`enableShutdownHooks()` en `main.ts`), el contenedor
ignoraba la señal, Docker esperaba 10 s y lo mataba (código 137), y los cierres de cada módulo nunca
corrían aunque el código los declaraba. Medido: parada en 10,0 s con código 137 antes; en 0,3 s con
código 0 después, y el broker registra la despedida del cliente. **Desde el 09/10 (TT-39)** además corta las
conexiones del canal en vivo: un flujo SSE no termina solo y el cierre esperaba a que el navegador se fuera. Corta
solo esas: una petición normal en curso termina y responde, porque el servidor la espera (`docs/16 §14`).

**Registros (27/09/2026).** El backend escribe **un evento por línea en JSON** cuando corre en
contenedor (`LOG_FORMATO=json`, fijado en el archivo base de Compose): cada línea trae nivel,
contexto (`recepcion`, `broker`, `supervision`…), mensaje e instante, sin códigos de color, de modo
que se filtra con `jq` o `grep` sin adivinar formatos y cualquier recolector futuro la entiende sin
configurarlo. Fuera de Docker, en desarrollo, el valor por defecto es texto con color, legible en la
terminal. Los registros de la pila se guardan con `plataforma/pruebas/pila.sh logs`, que los sigue en
vivo, los muestra en una línea legible y los copia sin tocar a `privado/logs/` (ignorado por git);
`pila.sh buscar` y `pila.sh resumen` los consultan. **Un solo backend a la vez**, y no solo por el
puerto 3000: dos procesos con el mismo usuario del broker se echan mutuamente (lo hace el
propio protocolo con identificadores duplicados), y si comparten la sesión persistente se reparten los
mensajes en cola. Desde el 25/11/2026 el broker usa el usuario como identificador de cliente (§8.4 punto 70): **`MQTT_CLIENT_ID`
queda sin efecto con el broker del servidor** (lo reemplaza por `backend`); sigue rigiendo en brokers sin la opción, como el del
banco de pruebas, donde fija el identificador de la sesión persistente.

**Escalado.** Una sola instancia del backend, a propósito. Con `clientId` fijo y sesión persistente el
broker conserva la cola mientras el backend está caído (§4.1); dos instancias con el mismo
identificador se desconectarían mutuamente, y con identificadores distintos recibirían ambas todas las
tramas. Con el usuario como identificador (§8.4 punto 70), **cada réplica necesitaría su propio usuario del broker** (por ejemplo
`backend-1`, `backend-2`, con el rol `recepcion`, cada uno con su clave en el `.env` de su réplica): cambiar `MQTT_CLIENT_ID` ya no
basta. Dentro del servidor no hace falta más: Node delega la entrada y salida al núcleo del sistema,
que sí es multihilo, y la carga de RNF-01 (50 tramas/s) se midió en el banco de pruebas de `docs/09` (59,7 tramas/s sin pérdida, `docs/16 §3`; hasta 409 tramas/s sin pérdida, `docs/16 §10`)
sobre esta única instancia. Si algún día hiciera falta repartir carga entre varias, el camino
documentado es: suscripciones compartidas de MQTT 5 (`$share/<grupo>/sitio/#`, admitidas por
Mosquitto) para que las instancias se repartan las tramas, y `cluster` o `worker_threads` de Node para
ocupar más núcleos. No está en el alcance de esta etapa: RNF-14 fija un único servidor y RNF-17 acota el consumo a
2 GB de RAM; el camino completo de crecimiento, con su orden y sus criterios, está en §9.

> Fuentes (consultadas el 23/09/2026): Docker, *Networking overview* («ports are not accessible from
> outside the host» sin `--publish`), https://docs.docker.com/engine/network/ · Node.js, *The Node.js
> Event Loop*, https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick · Node.js,
> *Cluster*, https://nodejs.org/api/cluster.html · Eclipse Mosquitto, *mosquitto.conf(5)*
> (`max_queued_messages`, por defecto 1000 por cliente), https://mosquitto.org/man/mosquitto-conf-5.html

## 7. Trazabilidad con los requerimientos

### 7.0 Dónde vive cada módulo del análisis en el código (01/12/2026)

Los ocho módulos del análisis (M1 a M8, `docs/02`) se ubican en las carpetas de `plataforma/backend/src/`. La correspondencia no es de
uno a uno: el análisis agrupa por función y el código separa por responsabilidad.

| Módulo del análisis | Carpetas | Contenido |
|---|---|---|
| M1 Recepción (MQTT, HTTP, adaptadores) | `recepcion/`, `recepcion/http/`, `recepcion/adaptadores/`, `broker/` | Suscripción al broker, entrada por HTTP, un adaptador por formato |
| M2 Normalización (el pipeline) | `recepcion/` (`recepcion.service.ts`, `validar-lectura.ts`, `unidades.ts`, `tiempo.ts`) | Los seis filtros de §4, en orden |
| M3 Registro y aprovisionamiento | `alta/` | Alta, credenciales, canales, calibración |
| M4 Supervisión | `supervision/` | Barrido periódico que abre «sin comunicación» |
| M5 Persistencia y consulta | `db/`, `consulta/`, `retencion/` | Conexión a la base, histórico, exportación, plazos |
| M6 Alertas | `alertas/` | Umbrales con histéresis |
| M7 Seguridad e identidad | `sesion/`, `cuenta/`, `publico/` | Sesión, perfiles y permisos por sitio; vistas con enlace |
| M8 Panel | `panel/` (junto a `src/`) y `tiempo-real/` | La interfaz y el canal que le anuncia lo guardado |
| Apoyo, sin módulo propio en el análisis | `salud/`, `legal/`, `emulador/`, `openapi.ts` | Estado del servicio, textos legales, emulador de pruebas, contrato de la API |

El pipeline no tiene una carpeta por filtro: los seis son pasos de `recepcion/`; el quinto llama a `alertas/` y el sexto a `supervision/`.

| Elemento de diseño | Requerimientos que materializa |
|---|---|
| Un solo contenedor expuesto (proxy): 8883 máquinas, 443 personas y, en la ruta A, pasarelas con Basics Station | RNF-08, RNF-09, RNF-10 |
| Adaptadores por origen (filtro 2) | RF-01, RF-02, RF-04 (recepción multiprotocolo) |
| Cuarentena separada de las series | RF-05, RF-07 |
| Supervisor periódico de `sin_comunicacion` | RF-24, RF-25, RF-26 |
| Credencial de un solo vistazo + ACL por dispositivo | RF-40, RF-41, RF-42 |
| Histórico agregado con `time_bucket` + SSE del backend | RF-33, RNF-04 |
| Límites de recursos por contenedor | RNF-17, protocolo de validación |

> **No se construye (decidido el 02/12/2026):** RF-29 (keep-alive y *Last Will* de MQTT) no está trazado: ni el firmware ni los demás dispositivos declaran
> testamento (`will`) al conectar y el backend no escucha ningún tópico de testamentos. La caída se detecta por silencio (RF-24,
> RNF-03), que vale para todas las vías; el testamento solo puede adelantar el aviso de quien tiene conexión MQTT propia, cuando
> calla más de 1,5 veces su *keep-alive* (MQTT 5.0, apartado *Keep Alive*) o se cae sin `DISCONNECT`, y nunca de un nodo LoRaWAN tras su
> pasarela ni de un equipo HTTP. Corregido el 26/10/2026: antes decía «el backend aún no publica testamento», que es otra cosa (el
> testamento del propio backend). Estaba previsto para la Etapa 4 con la salud de los datos (bloque 3 de la versión 1 del plan; en la versión 2, iteración 2, `docs/04 §8`); el 02/12/2026 RF-29 pasó de *Must* a *Could* en `docs/02` por ese motivo y queda como trabajo futuro.

## 8. Propuestas abiertas y pendientes

### 8.1 Un dispositivo que comunica pero no entrega datos válidos (propuesta, 23/09/2026; la parte 1 se decidió el 15/10/2026 por tiempo, no por conteo: §8.4 punto 48)

**El problema.** Hoy un nodo mal configurado que publica cada cinco minutos una trama inválida queda
«vivo» (correcto: su enlace funciona) pero genera una fila de `cuarentena` cada vez: 288 filas al día,
105 000 al año, con el mismo motivo y la misma carga cruda. Ensucia la tabla, encarece el diagnóstico
y hace que lo importante —*este dispositivo lleva días sin entregar un dato usable*— quede enterrado
entre miles de filas idénticas.

**Por qué no es un estado nuevo del dispositivo.** `dispositivo.estado` (`activo`,
`mantenimiento`, `baja`) describe la **decisión administrativa** sobre el equipo, no lo que está
ocurriendo con él. Lo que ocurre se modela como **condición**, igual que `sin_comunicacion` y
`umbral`: tiene apertura, cierre y duración. Meter «manda basura» dentro de `estado` obligaría a
responder qué pasa cuando además está en mantenimiento, o cuando manda basura *y* se calla: dos
hechos ortogonales en un solo campo. La regla del modelo (una sola casa por hecho) dice que van
separados.

**Propuesta, en tres partes:**

1. **Condición nueva `datos_invalidos`**: se abre cuando un dispositivo acumula *N* tramas
   consecutivas rechazadas (propuesta: 3) sin ninguna aceptada en medio; se cierra con la primera
   lectura válida. *(Superado el 15/10/2026: se decidió por tiempo, no por conteo; ver §8.4 punto 48.)* El panel la muestra junto a las otras condiciones y el operador ve *un* problema,
   no diez mil filas. Es el mismo patrón que ya se usa para el silencio, así que no agrega conceptos.
2. **Cuarentena con muestreo, no con acumulación**: guardar íntegras las primeras *k* tramas
   (propuesta: 5) de cada par (dispositivo, motivo) dentro de una ventana (propuesta: 1 hora) y, a
   partir de ahí, solo incrementar un contador con la primera y última aparición. Se conserva la
   evidencia —que es para lo que existe la cuarentena— sin pagar el volumen. Si la ventana se cierra
   sin tramas nuevas, el ciclo vuelve a empezar.
3. **Retención**: borrado de `cuarentena` a los 30 días con `drop_chunks`, desde la misma tarea programada
   que retiene `trama` y `medicion` (edición Apache: sin políticas automáticas). Una trama basura de hace dos meses no diagnostica nada.

4. **Avisar a quien puede arreglarlo, con lo que necesita para arreglarlo.** Detectar sin notificar
   no sirve: hoy la evidencia queda en una tabla que solo mira quien sabe SQL. La condición
   `datos_invalidos` debe aparecer en el panel como las demás (RF-47, RF-48) y notificar (RF-36,
   RF-37), y el aviso debe ser **accionable**, no un código de error. Tres datos, que la plataforma
   ya tiene:
   - **Qué llegó y qué se esperaba**: el motivo (`malformada`, `invalida`, `no_registrado`, `dado_de_baja`) y su `detalle`, una
     muestra de la trama cruda y la regla que no se cumplió —«se esperaba un número o un pack SenML;
     llegó `{"temp":"alto"}`», «la unidad `furlongs` no es convertible a `Cel`», «el canal
     `presion` no está declarado para este dispositivo»—. Con eso, quien administra el sensor sabe
     qué tocar en su firmware o en su configuración sin pedirle ayuda a nadie.
   - **Cuánto lleva costando**: «este dispositivo lleva 3 días enviando 288 tramas diarias que no se
     guardan». Un contador hace visible un desperdicio que hoy es invisible, y convierte «algún día
     lo reviso» en una tarea con tamaño.
   - **Qué se gana al corregirlo**: la medición vuelve a las series y la condición se cierra sola con
     la primera trama válida.

**Un límite honesto de esta idea.** Recibir y analizar la trama es un costo inevitable: hay que
autenticarla y tratar de interpretarla para saber que es inválida. Lo que la propuesta ahorra es el
**almacenamiento y el ruido** —miles de filas idénticas y un índice que crece— no el cómputo de los
filtros 1 y 2. Si un dispositivo mal configurado llegara a ser un problema de carga y no solo de
ruido, el instrumento correcto es el limitador de tasa por dispositivo ya previsto para la Etapa 3,
y aun así nunca se descarta en silencio: el contador y la condición siguen registrando lo que se
dejó de guardar. Y se asume la posibilidad contraria: que el formato esté bien y el equivocado sea
nuestro adaptador. Por eso la muestra cruda se conserva siempre, aunque el resto se cuente.

**Qué decidir antes de implementar:** los tres números (*N* tramas para abrir, *k* muestras por
ventana, días de retención), el texto exacto del aviso al operador y si notifica por correo o solo
en el panel. Entra en la Etapa 3, después del Dockerfile y del proxy. Al aprobarse: primero este
documento y el diagrama, después el código (regla de concordancia).

### 8.2 Numeración de los filtros 5 y 6 (decidido el 23/09/2026)

Hasta el 23/09 el diagrama numeraba *5 supervisar* y *6 alertar*, pero la ejecución es la inversa: las
alertas se evalúan por cada lectura guardada, dentro del bucle, y la supervisión cierra la trama una
sola vez al final (§4). **Decisión: intercambiar los números —5 alertar, 6 supervisar— para que el
diagrama describa la secuencia real**, manteniendo los seis filtros y los módulos M4 y M6 sin cambio.
Aplicado en este documento y su diagrama, el capítulo de diseño (vía la figura generada), los
comentarios del backend, su README y la evaluación de comunicación (`docs/06`). En la misma revisión se
detectó que el código **no** marcaba vivo al dispositivo cuando la trama caía en cuarentena por formato
(el filtro 2 cortaba el pipeline), en contra de lo que dice §4; se corrigió el código para que siga al
diseño (regla de concordancia): tras autenticar, el filtro 6 corre siempre.

### 8.3 Pendientes

- [ ] Confirmar con el compañero el tópico exacto y la forma de su JSON para escribir el adaptador
      (filtro 2) — ver bitácora de acuerdos.
- [x] Decidir el proxy inverso definitivo: **nginx**, 06/10/2026 (§8.4 punto 10). Candidatos: Caddy, nginx, Traefik, HAProxy y Envoy; se evalúan con
      registro de evidencia (licencia, TLS automático, proxy TCP para 8883 y UDP para 1700, límite de tasa, SSE
      sin búfer, mTLS, memoria, imagen oficial) completado y verificado el 06/10/2026; nada se elige sin ese registro.
      Tres hechos que cambian el planteo anterior: nginx ya trae ACME nativo en su imagen oficial (el argumento «Caddy
      por TLS automático» quedó viejo); Caddy solo hace TCP/UDP con un módulo externo no oficial que exige compilar
      la imagen; HAProxy comunitario no hace proxy UDP (solo su edición de pago). Falta además decidir dónde termina
      TLS para 8883: en el proxy (ve la IP del proxy, sin identidad por certificado) o en Mosquitto (passthrough por
      SNI; hay que copiarle los certificados). La comparación (opciones, criterios, razón) se registra en el anexo de evaluación
      del informe, como las demás decisiones de infraestructura.
- [x] Dockerfile del backend y su servicio en el compose — hecho el 23/09 (§6; `bitacora/2026-09-23-dockerfile-backend.md`).
- [x] Decidir WebSocket o SSE para el canal de tiempo real (§5): **SSE**, decidido el 06/10/2026 (§8.4).
- [ ] Proponer una **unidad de visualización por usuario** (Etapa 3): la base guarda siempre la unidad
      canónica y el panel convierte al mostrar; no está diseñado todavía.
- [x] Fijar `max_queued_messages`, `max_queued_bytes` y `autosave_interval` del broker de forma explícita y
      justificada (hecho el 13/10/2026: 10 000 mensajes, 20 MB, 300 s, con alarma; §8.4 punto 43)
      y alertar cuando la cola se acerque al límite o `$SYS/broker/publish/messages/dropped` deje de ser cero.
- [ ] Emulador (TT-28) con tráfico irregular: periodo propio por dispositivo, variación de latencia, pérdidas, ráfaga
      con marcas antiguas tras una caída y deriva de reloj (§9.6), para probar picos y no promedios.
- [ ] Decidir con el usuario la pérdida aceptable (RPO) y el tiempo de recuperación (RTO) antes de datos reales, y
      montar el respaldo diario con restauración probada (§9.5).

### 8.4 Decisiones de la Etapa 3 (desde el 06/10/2026)

**Decisiones del 06/10/2026** (tras la entrevista y el acceso a la nube de Milesight). Fuentes: `bitacora/2026-10-05-entrevista-academico-geologia.md`; evidencia verificada en la documentación oficial
del fabricante de la pasarela (137 afirmaciones, en un registro del autor que no se incluye en el repositorio). El código sigue a estas decisiones, no al revés.

1. **Canal de tiempo real: SSE (Server-Sent Events), no WebSocket** (rige hasta que se implemente la migración decidida el 14/10/2026,
   punto 46). El flujo es unidireccional (servidor →
   navegador), de pocos datos y poco frecuente (el usuario entrevistado mira los datos «un par de veces por
   semana»). SSE va por HTTP sobre la misma sesión y el mismo proxy que la API, reconecta solo por norma
   («Clients will reconnect if the connection is closed», HTML Living Standard §9.2.3) y en NestJS es una ruta
   con `@Sse()` que devuelve un `Observable`. WebSocket queda reservado para cuando el navegador deba enviar
   órdenes a dispositivos (no está en el catálogo). Límite conocido, precisado el 14/10/2026: sin HTTP/2 el navegador
   abre como mucho **6** conexiones SSE por dominio, sumando todas sus pestañas; con HTTP/2 el número de flujos simultáneos se
   negocia, 100 por defecto (MDN, página `EventSource`, leída el 14/10/2026). Entre el navegador y nuestro proxy va HTTP/2 (`http2 on`
   en `nginx.conf`), así que ese límite no nos afecta. Del proxy al backend va HTTP/1.1, una conexión por flujo dentro del mismo
   servidor, y el backend acota a 50 flujos (`MAX_FLUJOS`). TT-39 se implementa como SSE.
   **WebSocket no queda descartado** (precisión del 14/10/2026). No abre otro puerto: usa el 443 con TLS («port 443 for WebSocket
   connections tunneled over Transport Layer Security», RFC 6455 §1.7), porque su saludo es una petición HTTP de cambio de protocolo
   (*Upgrade*). Tampoco pide claves nuevas: el mismo certificado y la misma cookie de sesión. Para agregarlo hace falta un bloque
   `location` en el proxy que pase las cabeceras `Upgrade` y `Connection`; el actual las quita, porque el SSE no las usa.
   **¿Es SSE más barato que WebSocket?** Por conexión, no de forma inherente: los dos mantienen una conexión TCP abierta. SSE gana en
   simpleza, porque es HTTP normal, reconecta solo y pasa por proxies sin configuración especial; WebSocket gana cuando hay que
   mandar datos del navegador al servidor. El costo del SSE bajo carga se midió el 14/10 (`docs/16 §25`).
2. **Segunda ruta de entrada LoRaWAN: pasarela con servidor de red embebido → MQTT/TLS 8883 → Mosquitto.**
   Las pasarelas Milesight UG6x traen servidor de red LoRaWAN y publican a un broker propio (host, puerto,
   usuario, clave, TLS con CA propia, tópico configurable). ChirpStack deja de ser obligatorio: queda como ruta
   alternativa si la red del campus usa TTN o un servidor de red externo. La pasarela se autentica en el broker
   como un dispositivo más (usuario = su identificador, ACL por patrón; precisado el 08/10 en el punto 24: con credencial propia de pasarela y solo por sus dispositivos asociados). Las figuras de contenedores y despliegue
   se actualizan cuando el profesor guía confirme la ruta real.
   **Precisión del 07/10/2026.** Si la red del campus usa TTN o un servidor de red externo, eso es el escenario 5 de
   §1 y tampoco hay ChirpStack en este servidor; la ruta A solo hace falta si las pasarelas no traen servidor de red
   propio o si se quiere administrar nodos y claves de varias pasarelas desde un solo punto. Desde esa fecha las
   figuras de contenedores, red y despliegue dibujan la ruta B continua y la ruta A y ChirpStack punteados
   (opcionales), y el informe lo dice en el marco teórico, en la arquitectura y en el despliegue; si el profesor guía
   confirma otra ruta, se vuelven a ajustar.
   **Precisión del 13/10/2026:** la red del campus confirmó un servidor de red externo, la ruta C (punto 45); las figuras de
   contenedores y red la dibujan desde ese día, y el 14/10 se reordenaron por vía de entrada.
3. **Adaptador «milesight» sobre JSON decodificado en la pasarela.** La pasarela aplica su «Payload Codec» y
   publica `{"battery":92,"temperature":30.8,"humidity":50.5}` más EUI y nombre si se activa «Metadata». El
   adaptador traduce ese JSON al modelo interno (`temperature`→temperatura/Cel, `humidity`→humedad/%RH,
   `battery`→bateria/%EL). **No se copian los decodificadores oficiales** (`Milesight-IoT/SensorDecoders`,
   GPL-3.0): la decodificación corre en la pasarela. Candidato posterior: adaptador para tramas binarias
   hexadecimales de equipos celulares (UC300, UC50x) que publican MQTT sin pasarela.
4. **Confirmación al broker después de persistir — implementado el 07/10/2026.** Hasta entonces el cliente MQTT
   confirmaba al recibir; si la base caía, el mensaje confirmado se perdía (§4.1). El pipeline corre ahora dentro de
   `handleMessage` de la librería (un mensaje a la vez: la librería no toma el siguiente paquete hasta que se llama su
   callback) y la confirmación (PUBACK) se emite **después de guardar** (cada inserción se confirma por sí sola; la transacción por trama queda pendiente para la Etapa 4: hoy un reintento tras un fallo posterior al guardado cuenta la lectura como duplicada y no evalúa la alerta); si el pipeline falla, se reintenta el mismo
   mensaje (1, 2, 4 y 8 s) y, agotados, no se confirma y se reconecta para que el broker lo reenvíe. Medido en el banco
   (`docs/16 §3–4`): misma tasa (59,7 tramas/s), pico 81, p95 1 ms; la prueba de carrera «una sola trama cruda» pasó. Con QoS 1 y sesión persistente,
   un mensaje no confirmado se reentrega al volver; el índice único `(canal, instante)` evita duplicarlo. Esto
   habilita lotes transaccionales si la carga lo exige (se mide con el emulador, TT-28).
5. **Trama cruda aceptada, con retención propia.** Además de la cuarentena, se guarda la trama original de
   cada mensaje aceptado (tabla `trama`, `docs/08 §8`) con retención configurable (variable de entorno;
   3 650 días por defecto desde el 30/11/2026, 30 hasta entonces: §8.4 punto 73 viii) para auditoría y re-decodificación si un adaptador tuvo un error.
6. **Vista pública de solo lectura por enlace, no un tercer rol.** Lo que pide el entrevistado (dashboard
   simplificado para estudiantes, sin datos crudos) se resuelve con un dashboard publicable: enlace con
   token, solo lectura, con las magnitudes, la ventana y las zonas que elige el administrador; la agregación es solo el promedio. Es el patrón de los referentes
   (citados en `docs/19 §4`, O, punto 12) y evita crear cuentas para cada estudiante. **Diseño del 16/11/2026
   (Etapa 4; fuente única: `docs/19 §4`, O; RF-62, HU-32):** la vista publica solo **promedios** (nunca mínimo, máximo ni
   lecturas) y un valor aportado por menos de k dispositivos sale oculto cada vez que se sirve; todo enlace vence y se
   revoca; el token va en el fragmento de la dirección y en la cabecera `X-Enlace-Publico` de `GET /publico`,
   que es la única ruta que lo lee y queda fuera de la matriz de `docs/20 §6`. ✅ Base, backend y proxy, 17/11/2026 (migración 25; `backend/src/publico/`;
   `docs/16 §79`); ✅ las pantallas del visitante y de publicar, el mismo día (`docs/16 §80`); la medición del punto 13, pendiente.
7. **Unidades propias en el catálogo.** SenML no registra `Bq/m3`; RFC 8428 §4.5.2 deja la interpretación al
   «application context». El catálogo `magnitud` es ese contexto: una fila por magnitud con su unidad canónica,
   aunque no esté en el registro IANA. Nuevas magnitudes del caso de uso: radón (`Bq/m3`), hidrógeno (`ppm`),
   temperatura y humedad del suelo. Agregar una magnitud = una fila + (si hace falta) una conversión en
   `unidades.ts`, documentada en `docs/13`.
8. **Entidad pasarela y ubicación geográfica** en el modelo (`docs/08 §8`): el caso de terreno tiene una
   pasarela por estación y un mapa.
9. **El proxy entra en la vista de contenedores y los puertos quedan fijados: dos siempre (443 y 8883), 1700/udp
   solo en la ruta A.** Hasta hoy el proxy aparecía en las vistas de red y de despliegue, pero el diagrama de
   contenedores mostraba a los dispositivos y al navegador llegando directo al broker y al backend. Los
   escenarios de entrada contemplados y la respuesta a «¿cualquier dispositivo?» están en §1. El proxy se elige
   con registro de evidencia (§8.3); la decisión se escribe aquí y en el anexo de evaluación del informe. Las leyendas del
   informe que aún dicen «WebSocket» o «ChirpStack correrá en el servidor» se corrigen con la próxima entrega. Desde el 01/11/2026
   (punto 56) la ruta A entra por 443 y no hay tercer puerto.

**Más decisiones del 06/10/2026** (tras el registro de proxies, el laboratorio de la edición Apache y la
revisión de las lecciones de método). Fuentes: registros de evidencia del autor, no incluidos en el
repositorio: proxies (111 filas verificadas), laboratorio de TimescaleDB (8 observaciones) y brokers (258 filas).

10. **Proxy inverso: nginx, variante A.** Termina TLS en 443 y 8883 y reenvía al backend por HTTP y al broker por
    TCP en claro (`stream`) dentro de la red interna; `ssl_preread` queda disponible para pasar a la variante B
    (passthrough por SNI y TLS en Mosquitto) si algún día se exige certificado de cliente. Hechos que decidieron:
    la imagen oficial trae `stream`, UDP, ACME nativo y `limit_req` sin compilar nada; licencia BSD-2; Caddy solo
    hace TCP/UDP con un módulo externo no oficial; HAProxy comunitario no hace UDP; Traefik no declara servidor de
    archivos estáticos. Lo que la variante A pierde (el broker ve la IP del proxy, no la del dispositivo; sin
    identidad por certificado) queda documentado. La comparación va al anexo de evaluación del informe.
11. **Base de datos: edición Apache 2.0 de TimescaleDB** (`timescale/timescaledb:2.24.0-pg16-oss`; desde el 08/10/2026, `2.30.2-pg16-oss` con parches de seguridad: `docs/16 §12`; desde el 13/11/2026, sin la copia de PostgreSQL y de Python que arrastraba el paquete de PL/Python —el servidor que corre y sus herramientas son los compilados en `/usr/local`— y sin PL/Python; desde el 20/11/2026, `2.32.1-pg16-oss`, la primera con el servidor PostgreSQL 16.16: cierra el riesgo aceptado transitorio de `docs/11 §4`, `docs/16 §92`). Probado con el
    esquema real: fallan solo la compresión y su política, `add_retention_policy` y los agregados continuos; todo lo
    que el sistema usa (hypertable, `time_bucket` con zona, `drop_chunks`) funciona. Se quitan las líneas de
    compresión del esquema, la retención de `medicion` (2 años; **corregido por el punto 19: no vence por defecto**), `trama` y `cuarentena` (30 días; la de `trama`, 3 650 desde el punto 73 viii) la ejecuta una
    tarea programada del backend con `drop_chunks`, y los agregados se materializan por tarea. En desarrollo se
    recrea el volumen (datos de demo); no hay datos reales que migrar. RNF-15 vuelve a cumplirse literalmente
    (`docs/02`, `docs/14 §2`).
12. **Hora de recepción junto a la de medición:** `medicion.recibido_en` y `medicion.origen_tiempo`
    (`dispositivo` | `pasarela` | `recepcion`), en la migración 08; los adaptadores declaran el origen; la deriva
    por dispositivo se muestra en la vista de salud (`docs/08 §8`).
13. **RNF-17 se mantiene** como requisito; la memoria es criterio ponderado, no veto. Si la evolución exige
    superarlo se renegocia con el profesor guía antes de cambiar OE3 (`docs/02`).
14. **Comparación medida** contra los referentes, con datos propios, porque el informe hoy cita el «≥ 4 GB» de
    terceros: tarea TT-40 en la Etapa 4 (`docs/04`). El método es una máquina virtual idéntica por plataforma, un
    generador de carga neutro con el formato nativo de cada una y, como resultado, «arranca y guarda toda la
    carga» por tamaño de servidor (`docs/23`); la comparación de alerta y exportación se recorta. (Decidido el
    06/10/2026 como despliegue comparativo con el emulador propio y una cata en la Etapa 3; el método cambió el
    25/11/2026 porque ese emulador favorecía a la plataforma propia, `docs/23 §5.1`, y los pilotos de `docs/23 §9`
    reemplazaron la cata.) **Medido el 27/11/2026:** las dos plataformas aprueban en 2 GB y en 4 GB; la memoria no las distingue en
    estas cargas (`docs/23 §7.3`).
15. **Lecciones de método (06/10):** toda migración lleva `SET LOCAL lock_timeout = '5s'`; cada barrido del supervisor
    deja una línea de resumen; las marcas que escribe el sistema sobre `dispositivo` no deben parecer una edición
    humana (decidido el 08/10: tabla `estado_dispositivo`, punto 27); «valor congelado» entra como condición candidata.
16. **Sección §9 (crecimiento, resiliencia y respaldo) aprobada y escrita el 06/10/2026**, con la corrección de
    RNF-17 (es RAM consumida, no disco) propagada a `docs/02`, `docs/07`, `docs/14`, `docs/15` y al informe.

**Decisiones del 07/10/2026** (al implementar los puntos 11 y 12; probadas en una base desechable con la imagen `-oss`).

17. **`cuarentena` es hypertable** por `recibido_en` (fragmentos de 1 día; clave `(id, recibido_en)`), como `trama`:
    las dos vencen a los 30 días con `drop_chunks`, que borra archivos enteros sin filas muertas aunque un nodo
    mal configurado la inunde. Se descartó el `DELETE` por fecha (más simple, pero genera WAL y vacuum) y unificarla
    con `trama` (cambio mayor del modelo; queda como candidato). Además: **una fila por trama** con todos los
    porqués en `detalle` (antes, una por lectura mala y el payload repetido; el porqué solo iba al log, que rota);
    `dispositivo_id` opcional (FK a la clave sustituta, no a la MAC: buscar por dispositivo usa un índice en vez de
    analizar el texto del tópico fila por fila; un dado de baja queda identificado, señal de que su credencial
    sigue viva); `origen` con `CHECK`. Lo que no trae credencial no llega a la cuarentena: lo corta el broker.
18. **TimescaleDB sin trabajos de fondo ni telemetría** (`command` del compose: `max_background_workers=0`,
    `telemetry_level=off`). En la edición Apache el programador solo corre dos jobs internos: la retención de su
    propio historial falla con ERROR de licencia en cada corrida, y la telemetría envía a Timescale un informe
    anónimo de uso. No se pueden apagar uno a uno (`alter_job` y `delete_job` son de la otra licencia). La
    retención del sistema es la tarea del backend (`RetencionService`); `drop_chunks` es una función y no
    necesita el programador.
19. **Limpieza programada** (nombre para el usuario desde el 14/10/2026; en el código y en la base se llama «retención»). Cada 24 h el
    backend borra los fragmentos vencidos: cuarentena a los 30 días, tramas crudas a los 3 650 (diez años; punto 73 viii), métricas del broker a los 90, y las mediciones
    nunca, salvo que se configure (decisión del 07/10, abajo). **Cómo se cambia:** una línea en el `.env`
    (`RETENCION_TRAMA_DIAS`, `RETENCION_CUARENTENA_DIAS`, `RETENCION_METRICA_BROKER_DIAS`, `RETENCION_MEDICION_DIAS`) y reiniciar el
    backend; el compose la pasa sola desde el 14/10. Una pantalla para el administrador queda para la Etapa 4, con la sesión.
    **Quién fija los mínimos y por qué** (precisado el 14/10/2026): 30 días para las mediciones y 7 para lo demás. La barrera que
    el backend no puede saltarse es la función de la base `fn_retencion_drop_chunks` (migración 14), que el rol de la aplicación
    solo puede ejecutar; el mismo mínimo en el código (`PLAZOS` en `retencion.service.ts`) solo atrapa antes un `.env` equivocado.
    Bajarlos exige cambiar la migración y aplicarla con el dueño de la base, lo que deja rastro en el repositorio. El de 30 días
    protege de un error de tipeo («7» por «730») que borraría años de series. El de 7 días impide que un backend comprometido
    borre la última semana de tramas, cuarentena y métricas del broker, que es justo la que serviría para investigarlo.
    **Tres decisiones del estudiante (07/10).** (a) **Las mediciones no vencen por defecto**: diez años ocupan
    ≈ 9,5 GB (`docs/14 §2`, medido el 24/10/2026) y el historial largo es el dato valioso del caso de uso; `RETENCION_MEDICION_DIAS` solo
    las recorta si se define (mínimo 30). Cada corrida de retención deja una fila en `evento` (tipo `retencion`):
    borrar es destructivo y su registro no puede vencer antes que los datos. (b) **Tope de 64 KiB por mensaje en
    el broker** (`max_packet_size`): sin él, Mosquitto 2.0.22 aceptó y entregó 50 MiB (observado); al excederlo
    corta la conexión y registra «oversize packet». (c) **Motivos que se entienden solos**: `desconocido` se leía
    como «motivo desconocido» y se separa en `no_registrado` y `dado_de_baja` (migración 09).
20. **Pruebas iniciales en un banco desechable (07/10/2026; `docs/16`).** Emulador TT-28 con el tráfico de §9.6,
    carga de 120 nodos (59,7 tramas/s sostenidas, cero pérdidas, 174 MiB en total) y dos pruebas de carrera. La
    carrera al abrir condiciones existía: dos lecturas sobre el umbral a la vez hacían que la segunda rompiera con
    23505 y abortara el pipeline a mitad. Se corrige con `ON CONFLICT … DO NOTHING` sobre el índice único parcial
    (alertas y supervisión): la guarda es el índice, no el `SELECT` previo. Lo que la carrera deja a la vista y no
    se arregla aquí: con procesamiento en paralelo, duplicados simultáneos pueden dejar dos tramas crudas; lo
    resuelve el punto 4, que desde hoy tiene prueba de aceptación (`banco.sh carrera`, trama única).
21. **RF-22 implementado (07/10/2026):** un dispositivo en `mantenimiento` sigue entregando lecturas (se guardan y lo
    marcan vivo) pero el filtro 5 **no abre** condiciones de umbral; una ya abierta sí se cierra al volver a rango. El
    silencio ya excluía a los no activos. El registro del período de mantenimiento llega con M3 (cambio de estado por
    API → `evento`). Coherente con §8.1: `estado` es la decisión administrativa; lo que ocurre son condiciones.
22. **Capa del proxy implementada y probada (07/10/2026; `plataforma/proxy/`).** nginx `1.30.5-alpine` (desde el 22/10/2026, `1.30.6-alpine` por el parche de seguridad de nginx, y desde el 18/11/2026, `1.30.7-alpine` por otro; versión fijada; desde el 08/10/2026 con parches de Alpine en `plataforma/proxy/Dockerfile`, `docs/16 §12`),
    variante A: TLS 1.2+ en 443 → backend y en 8883 (`stream`) → broker; HSTS lo pone el proxy; registro JSON por
    petición y por conexión (ahí queda la IP real del dispositivo); resolución del nombre del servicio en cada conexión
    (`resolver 127.0.0.11`), para que recrear un contenedor no deje al proxy apuntando a una IP vieja. Probado de punta a
    punta en el banco (`banco.sh proxy`, `docs/16 §9`). Por defecto escucha solo en 127.0.0.1 y usa una CA de desarrollo
    (`proxy/ca-desarrollo.sh`, fuera del repositorio); exponerlo y el certificado real son decisiones del despliegue
    (por decidir: Let's Encrypt por ACME si hay DNS público y puerto 80, CA propia si el servidor es solo de campus).
    Desde el 12/10/2026 el `nginx.conf` es una plantilla con el nombre público (`PROXY_NOMBRE`) y la interfaz de
    publicación va por tipo de cliente (`PROXY_IP_DISPOSITIVOS`, `PROXY_IP_PERSONAS`): punto 40 y `docs/11 §7`.
23. **`intervalo_esperado_s` es el silencio máximo normal del dispositivo, no su periodo (decisión del estudiante,
    07/10/2026).** Con 1 % de pérdida, declararlo igual al periodo produjo 108 alarmas de silencio falsas en
    90 s; declarado como 2 × periodo, 3 (`docs/16 §3 y §6.1`). **Corregido el 01/12/2026 (`docs/16 §109`):** la cifra de 108 no se
    reproduce (el evaluador sumaba las alarmas abiertas al detenerse el emulador y las correctas de nodos con caída cortada): con
    caídas registradas y diez semillas son 2 con un periodo y 0 con dos; la de 3 no se pudo reproducir. La decisión se mantiene por el
    margen que dejan el jitter, la latencia y las pérdidas en ráfaga de medios reales, no por lo medido en el emulador. RNF-03 y el código no cambian: cambia qué número se pone al
    dar de alta (migración 10 fija la semántica en la base; la ayuda del alta la repetirá). Evolución si algún medio pierde
    más: tolerancia por dispositivo (opción B).

**Decisiones del 08/10/2026** (del estudiante, con evidencia y mediciones: `docs/16 §10–11`, `docs/11 §4`).

24. **LoRaWAN es obligatorio y entra por la ruta B** (desde el 13/10/2026, también por la ruta C: punto 45) (pasarela con servidor de red embebido → MQTT/TLS 8883). La ruta B
    deja de ser «la prevista» y pasa a ser la vía LoRaWAN del sistema: entidad `pasarela` (`docs/08 §8`); la pasarela se
    autentica en el broker con su propia credencial y publica solo bajo su tópico (forma del 08/10, superada al final de este punto), `sitio/<sitio>/pasarela/<id>/<tipo>`
    (el tópico se configura en la pasarela, uno por tipo de dato: guía de usuario del UG65, v2.14, pp. 34-35), y la ACL
    de su rol la limita a él con el patrón de usuario `%u`, que Dynamic Security admite en `publishClientSend`
    (https://mosquitto.org/documentation/dynamic-security/). El DevEUI de cada nodo viaja en el cuerpo (y, desde el punto 47, también en el tópico); el filtro 1 toma
    la pasarela del tópico (no del cuerpo) y solo acepta los nodos asociados a ella en el alta, así que una pasarela
    comprometida no puede publicar como un dispositivo de vía `mqtt`, que tiene su propio tópico. Dos reglas más (08/10):
    la ACL usa `+` en el nivel del sitio, así que el filtro 1 exige que el sitio del tópico sea el registrado
    (implementado para los dispositivos en la migración 11 y para la pasarela el 15/10, punto 47); y el identificador del
    broker es único entre dispositivos y pasarelas y usa la lista blanca `[a-z0-9-]` (`FORMA_ID_FISICO` en `alta.dto.ts`; la misma en `broker-cliente.sh` y en la migración 11), porque se
    sustituye dentro del tópico con `%u` (la base lo exige desde la migración 11; el alta, HU-11, da el mensaje claro desde el 12/10).
    Desde el 15/10 el
    tópico vigente es `sitio/<sitio>/pasarela/<id>/<deveui>/<evento>` (desde el 16/10 también su forma nativa
    `…/device/<deveui>/event/<evento>`) y la implementación, sus pruebas y su banco están en el punto 47; falta la prueba en terreno, apenas haya una
    pasarela que alcance al servidor (red del campus o dirección pública). La ruta A (ChirpStack) sigue opcional;
    investigarla a fondo, con un simulador, sigue siendo prioridad. Las horas de HU-02 se reestiman al planificar esa
    semana.
25. **La vía de envío se declara en el alta.** `dispositivo.via` (`mqtt`, `http`, `lorawan`), `dispositivo.formato` (el
    adaptador: `senml`, `plano`, `milesight`…) y `dispositivo.pasarela_id` (obligatoria si la vía es `lorawan`; la
    identidad del nodo es su DevEUI en `id_fisico`). El pipeline usa el formato declarado en vez de adivinarlo; si la
    trama no calza, va a cuarentena con un motivo que se entiende solo. La credencial depende de la vía: `mqtt`, usuario
    y clave en el broker (punto 26); `http`, un token; `lorawan`, ninguna propia (la autentica su pasarela). El alta y la
    carga masiva ofrecen la vía en palabras simples y entregan los datos de conexión listos para copiar. El modelo
    interno sigue siendo único (`docs/08 §1`): cambia cómo se identifica y autentica un dispositivo, no cómo se guarda
    lo que envía. Modelo en `docs/08 §8`; secuencia en §3. Esquema aplicado en la migración 11 (08/10); desde el 15/10 (punto 47) el filtro 2 usa
    el formato declarado: `senml` o `plano` para un dispositivo directo; en la vía `lorawan`, el de su pasarela, que el nodo hereda
    (migración 15).
26. **Credenciales del broker administradas por el backend con el plugin Dynamic Security de Mosquitto 2.x**,
    condicionado a una prueba en un contenedor desechable (instalación, administrador inicial y ACL por rol). El backend
    crea, deshabilita y borra clientes por `$CONTROL/dynamic-security/v1` sin reiniciar el broker: el alta y la baja
    quedan en un solo flujo y un dispositivo dado de baja pierde su credencial en el acto. Se descartó autenticar
    contra la base con `mosquitto-go-auth` (archivado en 2025). Si la prueba falla, se vuelve a decidir (`docs/11 §7`).
27. **Lo que escribe el sistema se separa de lo que edita una persona: tabla `estado_dispositivo`.** El instante de la
    última trama y lo que anote el supervisor van a una fila por dispositivo, sin disparador de `actualizado_en`;
    `dispositivo` queda con la configuración humana. Así el bloqueo optimista del punto 28 no da «otro usuario lo
    cambió» falsos (cada trama movía `actualizado_en`) y las escrituras de cada trama dejan de caer sobre la fila que
    se edita. Implementado en la migración 11 (08/10): el pipeline escribe ahí y `dispositivo.visto_por_ultima_vez` queda
    DEPRECADA (`docs/08 §8`).
28. **Panel configurable con bloqueo optimista.** Desde el panel se configuran umbrales e histéresis por canal, e
    intervalo esperado, estado y nombre por dispositivo. El formulario guarda el `actualizado_en` que leyó y el cambio
    es `UPDATE … WHERE id = $1 AND actualizado_en = $2`: si otra persona cambió el dato entretanto, responde 409 y el
    panel pide recargar; nunca se retiene una fila mientras alguien piensa. La validación vive en la misma función que
    la vista previa. Cada cambio deja un `evento` con quién, qué, antes y después; el «antes» se lee con
    `SELECT … FOR NO KEY UPDATE` dentro de la misma transacción (sin eso, dos ediciones simultáneas registran el mismo
    «antes»; `NO KEY` porque ninguna edición cambia una clave y así las tramas del dispositivo no esperan: `docs/16 §26`). Una condición abierta se reevalúa con la trama siguiente. Va en la segunda pantalla del panel.
29. **Picos y ataques: nunca una pérdida silenciosa.** Medido (`docs/16 §10`): sin pérdida hasta 409 tramas/s; por
    encima de unas 490/s, o con un aluvión de peticiones a `/salud`, el broker descartaba sin aviso. Se implementan:
    límites por IP en el proxy (`limit_req`, `limit_conn`) y un `/salud` público (hoy consulta la base con un conteo ligero; la variante sin base queda pendiente); topes de cola
    explícitos en el broker y una alarma (evento y correo) cuando descarta; un tope de tramas por minuto por
    dispositivo en el filtro 1, con revocación de su credencial (punto 26; construido el 17/10 como tope por hora y por emisor en los filtros 2–6, sin revocación: punto 53); y, al desplegar, un cortafuegos con solo
    443 y 8883 abiertos y bloqueo automático de IP. Escribir en lote, solo si la medición del punto 31 lo pide. Suman
    robustez si caben: tiempos máximos y un grupo de conexiones propio para la API (la lectura no debe quitarle
    recursos a la recepción), `max_connections` en el broker, guardado a disco del broker más frecuente y vigilancia
    externa de `/salud`. Cada medida se vuelve a medir con `capacidad.sh`.
30. **Observabilidad: toda pérdida hace ruido.** La alarma de descartes del punto 29 (una sola), un resumen de la cola y
    de los descartes en la API (sin abrir una terminal) y un catálogo de errores (código, causa, qué se registra y qué ve
    el usuario). La vista por dispositivo, con su historial de eventos y rechazos, llega con el panel. Prometheus y
    Grafana no entran sin un problema medido que los pida.
31. **Rendimiento: medir antes de optimizar.** `pg_stat_statements` en el banco con el emulador y
    `EXPLAIN (ANALYZE, BUFFERS)` de cada consulta de la API con un año de datos, con una ficha por operación (alcance,
    consultas por petición, volumen, índices, escritura y concurrencia). El resultado va a `docs/16`; si señala dónde se
    pierde el tiempo, se escribe en lote (punto 29).
32. **Respaldos: RPO de 24 horas y RTO de una hora** (§9.5): volcado diario cifrado fuera del servidor y una
    restauración de prueba al mes. Falta confirmar con el Académico/Investigador en Ingeniería Civil Geológica que perder hasta un día de lecturas es aceptable. El
    archivado continuo del WAL o una réplica quedan como evolución.
33. **Licencia del código propio: AGPL-3.0-only.** Quien lo modifique y lo ofrezca por red debe publicar su versión. Las
    dependencias de producción son todas permisivas y el guardián lo vigila (`docs/02`, RNF-15), así que no imponen
    otra. Queda por confirmar con la universidad quién es el titular del código.
34. **Pruebas de caída (TT-30): primera ronda adelantada a la Etapa 3** en `docs/16 §11` (backend y base caídos sin
    pérdida; el broker reiniciado sin persistencia perdió lo encolado). Falta: proxy y servidor completo (el broker con
    persistencia se midió el 01/12/2026 con la cola casi vacía, `docs/16 §110`); TT-30 sigue planificado en la Etapa 4 (`docs/04`) para la ronda completa.
35. **Vulnerabilidades de dependencias e imágenes corregidas y probadas (08/10/2026):** cifras y residuos
    en `docs/16 §12`, controles y la excepción en `docs/11 §4`; licencias vigiladas por el guardián (`docs/02`, RNF-15).
36. **Roles y permisos con un guardia central.** Verificado en el código de ThingsBoard, OpenRemote y Magistrala: la identidad y
    el alcance salen de la sesión, nunca de la petición; el permiso se comprueba en el servidor antes de escribir; y el alcance
    va en el WHERE de cada consulta. Tres ejemplos, con el commit revisado: el guardia central de ThingsBoard
    (https://github.com/thingsboard/thingsboard/blob/0439df09f31b0e8101b9f0a6be556c087d86818d/application/src/main/java/org/thingsboard/server/service/security/permission/DefaultAccessControlService.java#L67),
    el alcance dentro del SQL de OpenRemote
    (https://github.com/openremote/openremote/blob/26b1692c69ea28a7bf3df54badb138c6fe07029e/manager/src/main/java/org/openremote/manager/asset/AssetStorageService.java#L2095)
    y el alcance tomado de la sesión en Magistrala
    (https://github.com/absmach/magistrala/blob/05bc359e5e0c0b1343a963155a87a3d17c641b21/bootstrap/middleware/atom_authorization.go#L28).
    Aquí: roles por sitio (`usuario_sitio`) con una tabla de permisos por acción comprobada en un
    solo guardia del backend; el sitio sale de la sesión y entra al WHERE de cada consulta; las ediciones usan bloqueo optimista
    con 409 (punto 28) y dejan su `evento` con quién. Se prueba con una sesión de cada rol, no solo de administrador. Se
    implementa con la autenticación (M7). **Hecho el 08/11/2026** (`backend/src/sesion/`, migración 22, `docs/20`): un guardia global
    (`sesion/guardia.ts`) deja en la petición el usuario y su mapa sitio → rol; la tabla de permisos por acción y la única función que
    decide (`permitir`) viven en `sesion/permisos.ts`; el sitio de cada recurso lo resuelve el servidor (`sesion/alcance.service.ts`) y
    las listas lo llevan en el `WHERE`. Probado con una sesión por rol y dos sitios (paso 4b del guardián, `docs/16 §58`). Los cambios de
    usuarios dejan su `evento` con quién; el «quién» en los eventos de alta, baja, rotación y calibración llega con la auditoría (punto 43).
37. **Exportación en CSV, XLSX y JSON** (RF-34, HU-08). El Académico/Investigador en Ingeniería Civil Geológica la pidió «crítico y no negociable» en CSV o XLSX para
    trabajar en Python, R, MATLAB o QGIS. JSON sale de la misma consulta. XLSX: con código propio y sin dependencia nueva (decidido el
    19/11/2026, `docs/19 §4` bloque R, con el mismo criterio que el lector del alta masiva del 15/11): un zip en flujo sobre `node:zlib` y
    hojas XML con texto en línea, dentro de los límites oficiales de Excel (filas por hoja y caracteres por celda). Solo datos del sitio de
    quien exporta (RF-41).
38. **Imágenes fijadas por digest y actualizadas con Dependabot.** Cada `FROM`, la imagen de registro del compose y las que
    usan los guiones llevan su etiqueta legible y su `@sha256` (paso 2u del guardián). El digest fija la base; la capa de
    parches (`apk upgrade`) se resuelve al construir, así que se escanea la imagen construida y se despliega esa misma
    (`docs/11 §8`). Dependabot propone por pull request las versiones nuevas de imágenes, de acciones del CI y, desde el
    23/10/2026, de paquetes npm del backend y del panel (un solo workspace; menores y parches agrupados en un PR semanal), con
    7 días de espera desde su publicación; el estudiante revisa y fusiona (`.github/dependabot.yml`, `docs/11 §4`). El CI
    prueba los de acciones y los de npm (corre la verificación completa y `pnpm audit`), pero no los de imágenes, que no
    construye: antes de fusionar uno de imágenes, `escanear-imagenes.sh` y el banco en local.
39. **Mudar un dispositivo de zona o de sitio, con historial de ubicaciones** (decidido el 09/10/2026). Hoy, cambiar
    `dispositivo.zona_id` muda el dispositivo, pero las mediciones no guardan dónde estaba: toda su historia pasaría a
    verla el sitio nuevo, y eso choca con el aislamiento entre sitios (RF-41). Se agrega `ubicacion_dispositivo`
    (`dispositivo_id`, `zona_id`, `desde`, `hasta`), con una sola ubicación vigente por dispositivo: mudar cierra la
    vigente, abre otra y deja un `evento`. Las consultas por sitio filtran la historia por período, así cada sitio ve solo
    lo medido mientras el equipo estuvo con él. Si el equipo cambia de sitio, también cambia su tópico
    (`sitio/<nuevo>/…`, punto 24), y la pantalla de mudanza lo entrega listo para copiar. Esquema en una migración
    posterior, junto con esa pantalla (HU-12, Etapa 4).
40. **Lista de nombres de host permitidos, contra el *DNS rebinding*** (decidido el 09/10/2026, implementado el 12/10).
    El control de origen del canal en vivo (§5) no detiene a una página maliciosa que hace que su propio nombre resuelva a
    127.0.0.1: para el navegador sigue siendo su mismo origen, no manda `Origin` y marca `same-origin`, pero la petición
    llega con SU nombre en `Host`. Dos capas con la misma lista. El backend acepta siempre `localhost` y `127.0.0.1` (solo
    llegan desde el propio equipo o contenedor: el chequeo de salud y el operador; el proxy no, porque reenvía el nombre
    público que mandó el cliente, y por eso ese nombre entra por `HTTP_HOSTS`; una página ajena no puede hacer que el
    navegador los escriba, porque para él «localhost» es el equipo de la víctima) más los
    nombres de `HTTP_HOSTS`, y responde 421 a cualquier otro `Host` antes de llegar a una ruta. El proxy atiende solo el
    nombre público (`PROXY_NOMBRE`, un `server_name` explícito): con otro nombre en el SNI, o por IP sin SNI, rechaza el
    saludo TLS en 443 sin entregar siquiera el certificado; con el SNI propio pero otro `Host`, responde 421 sin llegar
    al backend; en 80 cierra la conexión sin respuesta. Un valor de `PROXY_NOMBRE` sin forma de nombre (`;`, llaves,
    espacios) detiene el arranque del backend, que lo recibe como `HTTP_HOSTS`, y con él el del proxy: se lee en el
    registro en vez de pegarse en la plantilla de nginx. Cada rechazo deja un WARN acotado: uno por motivo y por minuto,
    con cuántos se callaron. Se compara el nombre, no el puerto: el ataque cambia el
    nombre, y el puerto varía por entorno (3000, 5173 tras Vite, 8443 en el banco, 443 en el servidor); exigirlo sería una
    variable más por ambiente, justo lo que se evitó para `Origin`. Una sola variable en el `.env` del servidor
    (`PROXY_NOMBRE`) alimenta las dos capas. Lo que no cubre: un cliente que no es un navegador manda el `Host` que quiera;
    eso lo cubre la sesión (M7, Etapa 4), que también corta el *rebinding* porque la página atacante no tiene la cookie.
    Pruebas: `docs/16 §15`; controles: `docs/11 §3`.
41. **Alta por API en la Etapa 3, antes de la sesión: clave de administrador por cabecera** (decidido el 12/10/2026). HU-11
    (`POST /dispositivos`, §3) es la primera ruta que escribe y crea credenciales del broker, y la sesión (M7) llega en la
    Etapa 4. Hasta entonces, toda ruta que escribe exige la cabecera `X-Clave-Admin` con el valor de `HTTP_CLAVE_ADMIN` del
    `.env` (la escribe la persona; ausente = la cabecera responde 503 «sin administrador configurado» y las personas con sesión no se ven afectadas (desde el 08/11/2026), nunca
    quedan abiertas); sin la cabecera o con otro valor, 401, con un aviso acotado en el registro como los del `Host`. La
    comparación es de tiempo constante. Con M7 la cabecera se reemplaza por la cookie de sesión y el rol de administrador
    del sitio (punto 36); la clave de administrador pasa a crear el primer usuario y se retira. La credencial del dispositivo
    se **muestra una sola vez** en la respuesta del alta y no se vuelve a leer: la base guarda solo su hash (`credencial`) y el
    broker, lo que su plugin necesita; perderla es rotarla (§3). El backend es el administrador del plugin Dynamic Security
    (punto 26) con una identidad propia distinta de la que usa para recibir tramas; qué pasa con los usuarios que hoy viven en
    `password_file` (`backend`, `sonda`, los `dev-*` de desarrollo) lo decidió el laboratorio `pruebas/lab-dynsec.sh`
    (`docs/16 §18`): no conviven, y migraron al plugin en la misma tanda (punto 42). **Implementado el
    12/10:** `POST /dispositivos` (`backend/src/alta/`); guardia `X-Clave-Admin` de tiempo constante sobre hashes (clave
    de 24 caracteres o más: una más corta detiene el arranque; ausente, 503); credencial de 24 bytes aleatorios (base64url)
    mostrada una vez con `Cache-Control: no-store` y guardada en `credencial` solo como resumen (desde el 13/11/2026, SHA-256: `sha256$…`;
    antes, `scrypt` con N = 2¹⁵; `docs/11 §4`); dispositivo,
    canales, hash y evento en una transacción, con el cliente del broker creado dentro de ella (`createClient` con su rol en un
    solo comando: todo o nada; sin respuesta del broker en 5 s, nada queda creado y se ordena borrar el cliente por si llegó a
    crearse; si la base no confirma después, el cliente se borra; como mucho dos altas a la vez, 429 la tercera); identidad administradora `backend-admin` con conexión propia y sesión limpia (`broker/dynsec.service.ts`), distinta
    de `backend`. El laboratorio mostró que los archivos no conviven con el plugin: punto 42. **Desde el 08/11/2026** (M7, `docs/20 §5`):
    toda ruta exige la sesión o esta cabecera; la cabecera pasa por el mismo guardia central como «usuario del sistema», administrador
    en todos los sitios, y crea solo el PRIMER administrador (`POST /usuarios`; con uno activo, 403). Se retira del `.env` del servidor
    una vez creado; en desarrollo la siguen usando el guardián y el banco.
42. **Todos los usuarios del broker viven en el plugin Dynamic Security; `password_file` y `acl_file` se retiran** (decidido y
    hecho el 12/10/2026 con el laboratorio de `docs/16 §18`: con el plugin activo, la ACL de todos la decide el plugin, así que
    no hay convivencia útil con los archivos). El archivo del plugin (`dynamic-security.json`) vive en el volumen de datos del
    broker, con dueño 1883 y modo 600, y va dentro del respaldo (`docs/11 §7`). Lo inicializa una vez
    `pruebas/broker-inicializar.sh` a partir del `.env`: administrador `backend-admin` (clave `MQTT_ADMIN_CLAVE`), roles
    `recepcion` (cliente `backend`: se suscribe y recibe `sitio/#`), `sonda` (chequeo de salud: `$SYS/#`) y `dispositivo`
    (publica solo en `sitio/+/dispositivo/%u/+`), más `pasarela` desde el 15/10 (punto 47); todos llevan negaciones explícitas (publicar en cualquier otro tópico y
    en `$CONTROL`, suscribirse a cualquiera) y el acceso por defecto del plugin se fija en deny, así que ningún rol depende de él,
    y los clientes `backend` y `sonda`, cuya clave verifica comparándola con el resumen del archivo del plugin, sin conectarse
    (desde el 25/11/2026; hasta entonces entraba al broker con ella: punto 70); desde esa fecha crea también `admin-guiones`, el administrador de los guiones (rol
    `admin`, la misma clave; punto 70), y `--roles` aplica solo los roles a un broker que ya corre. Repetirlo con un `.env` cambiado
    rota las claves de `backend` y `sonda`; la del administrador se rota poniendo la vigente en `MQTT_ADMIN_CLAVE_ANTERIOR` y la nueva
    en `MQTT_ADMIN_CLAVE` (cambia `backend-admin` y `admin-guiones` en el mismo bloque y lo da por hecho solo si los dos aceptan la
    nueva y ninguno la anterior). Mosquitto y su plugin: «dual licensed under the Eclipse Public License 2.0 OR the Eclipse Distribution
    License 1.0» (LICENSE.txt del repositorio oficial, leído el 12/10/2026). El backend crea el cliente de cada dispositivo en el alta (punto 41) y lo borrará o rotará con las
    órdenes de `broker/dynsec.ts` (baja y rotación por API, hechas el 13/10/2026: §3); a mano, `pruebas/broker-cliente.sh` (demo y emergencias). Se adopta
    Mosquitto **2.1.2-alpine** fijada por digest (0 vulnerabilidades altas o críticas en el escaneo del 12/10): en 2.0.22 el patrón
    `%u` no sustituía y habría exigido un rol por dispositivo. El banco de pruebas corre el mismo plugin, con los mismos roles y
    el mismo acceso por defecto; los emulados, sin usuario, entran por el grupo anónimo del plugin con un rol `emulado` que solo
    publica bajo `sitio/+/dispositivo/+/+` (un cliente que manda usuario sin clave se rechaza aunque los anónimos estén permitidos:
    `pruebas/lab-dynsec-anonimos.sh`), y prueba el alta de punta a punta (`banco.sh alta`, `docs/16 §20`).
43. **Observabilidad y auditoría de operaciones: tres destinos, una regla** (decidido el 12/10/2026; diseño antes del código).
    La regla, tomada de la práctica profesional: cada dato va a donde está quien lo necesita de vuelta. **(1) Base de datos, lo
    que el administrador recupera:** una hypertable `auditoria` con una fila por petición HTTP (instante, `usuario_id` cuando haya
    sesión, método, ruta normalizada, recurso, código, duración en ms, bytes, `id_peticion`, origen truncado a /24 en IPv4 y /48 en
    IPv6, porque la dirección completa es un dato personal y el bloqueo por IP se lleva en memoria con la exacta); se excluyen
    `/salud` (lo pide el chequeo cada 15 s), `GET /publico`, porque no hay persona a quien atribuir la petición y una pantalla de sala serían 1 440 filas al día (`docs/19 §4`, O, punto 8), y los latidos del canal en vivo (el flujo deja una fila al abrirse y otra al cerrarse,
    con su duración). Con 10 usuarios y 500 peticiones diarias son 5 000 filas por día: trivial. Se suman `acceso` (`docs/20`) y
    `metrica_broker`: una muestra por minuto de los contadores `$SYS` del broker que el manual documenta
    (`publish/messages/dropped`, `store/messages/count`, `store/messages/bytes`, `clients/connected`, `heap/current`), tomada por
    la conexión administradora (su rol ya lee `$SYS/#`). Retención: **90 días** para las tres, con `drop_chunks` como las tramas.
    Lectura: `GET /auditoria` (Etapa 4) solo para el rol administrador y, para analizar fuera, un rol de base de **solo lectura**
    (el mismo pendiente de `docs/11 §4`) al que puede conectarse Grafana (AGPL, sin costo) o un cuaderno; ninguna herramienta
    externa corre en el servidor (RNF-17). **(2) Registros, lo que el operador observa:** siguen siendo un JSON por línea acotado por
    Docker (§6), con `id_peticion` en toda línea que nazca de una petición; el proxy genera ese identificador (`$request_id`) y lo
    reenvía en una cabecera, así una línea del proxy, una del backend y la fila de `auditoria` se cruzan por el mismo valor. Lo que
    escribe (alta, baja, rotación) y todo error dejan una línea con conteos e identificadores, nunca datos de la persona ni
    secretos; las lecturas no se registran (están en la tabla). **(3) Métricas, los números en el tiempo:** sin Prometheus; los
    números viven en `metrica_broker` y en `GET /salud` ampliado, con la acción `sistema` (§6) (cola del broker, descartes, conexiones, altas en
    curso; desde el 20/11/2026, solo con la acción `sistema`: §6). **Qué pasa cuando la base cae:** el middleware nunca bloquea la petición: las filas se acumulan en memoria (cola de
    1 000, vaciada cada 5 s) y, si se llena, se descartan las más viejas **contando** lo descartado en una línea de registro (ruido,
    no silencio); el pipeline de tramas sigue como en §4.1 (sin confirmar al broker, que las guarda). **La cola del broker, con
    topes explícitos y alarma:** `max_queued_messages 10000`, `max_queued_bytes 20971520` (20 MB) y `autosave_interval 300` en
    `mosquitto.conf` (aplicados el 13/10/2026; antes regían 1000, sin tope y 1800 s): con 50 dispositivos cada 5 s son ≈ 17 min de backend caído antes de perder
    algo, bajo el techo de 256 MB del contenedor; cuando `publish/messages/dropped` crece entre dos muestras, o `store/messages/count`
    supera el 80 % del tope (ese contador es el almacén entero del broker, no solo la cola del backend: puede avisar de más, nunca de
    menos; la señal autoritativa de pérdida son los descartes), se abre una condición del sistema (nueva, sin dispositivo) que viaja por el canal en vivo y se cierra
    sola al normalizarse. Orden de implementación: topes y muestreo con alarma en la Etapa 3 (protegen datos: 2 h); `auditoria`,
    middleware e `id_peticion` al abrir la Etapa 4 junto con la sesión (3 h), porque «quién» necesita el usuario; la ruta de lectura (Etapa 4)
    y la pantalla después. Se mide la sobrecarga del middleware en el banco antes de dejarlo (`docs/16`). **El 08/11/2026 llegó `acceso`**
    con la sesión (migración 22: hypertable, 90 días por `RETENCION_ACCESO_DIAS`); `auditoria`, su middleware e `id_peticion` siguen
    pendientes para el bloque siguiente. **Hecho el 13/10/2026 (la parte de la Etapa 3):**
    topes en `mosquitto.conf` y en el banco; migración 13 (`metrica_broker`, hypertable con retención de 90 días, y
    `condicion_sistema`); `broker/metricas.service.ts` muestrea cada `METRICA_BROKER_INTERVALO_S` (60 s) los contadores que recibe
    la conexión administradora, abre `broker_descarte` cuando el contador de descartes crece o la cola llega al 80 % de
    `METRICA_BROKER_COLA_TOPE` (el mismo número que `max_queued_messages`: lo comprueba el guardián 2l), la cierra tras dos
    muestras normales y, al arrancar, compara con la última muestra guardada, así un descarte ocurrido con el backend caído se
    nota al volver; el evento `sistema` viaja por el canal en vivo (solo a los flujos sin filtro) y `GET /salud` muestra, con la acción `sistema` (§6), cola,
    descartes, conexiones, condición abierta y operaciones de aprovisionamiento en curso (a quien tiene la acción `sistema`: §6). Probado plantando la violación en el
    banco (`banco.sh cola`, `docs/16 §22`).

44. **Identidad, cifrado y mínimo privilegio en cada tramo: una regla para todos** (decidido el 13/10/2026, a pregunta del
    estudiante: «si algo usa usuario y cifrado, ¿no deberían todos?»). Tres reglas, con su porqué, y la tabla de cada tramo en
    `docs/11 §9`. **(R1) Identidad propia y mínimo privilegio en todo tramo, interno o externo, sin excepción:** cada componente
    entra con su usuario y solo puede lo que su función exige (dispositivo: publicar en su tópico; recepción: leer `sitio/#`;
    administrador del broker: órdenes al plugin y `$SYS`; sonda: `$SYS`; base: el rol de la aplicación sin permisos de dueño).
    Porqué: si una pieza se compromete, el daño queda acotado a lo que esa identidad podía hacer, y cada acción tiene un
    responsable en los registros. **(R2) Cifrado obligatorio en todo tramo que sale del servidor** (Internet, la red del campus o
    cualquier red física): TLS en 443 y 8883, terminado en el proxy; vale también para lo que venga después (un ChirpStack externo
    que publica, un colector de registros, una herramienta que lea la base). Porqué: fuera del servidor no controlamos quién mira
    el cable. **(R3) Dentro del servidor, entre contenedores de la red interna de Docker, sin cifrado:** ningún puerto interno se
    publica (solo el proxy); ese tráfico no sale de la memoria del sistema operativo, y quien pudiera leerlo ya es administrador
    del servidor y leería también las claves y la base. Cifrarlo exigiría un certificado por servicio y su rotación sin cerrar
    una amenaza real. **Cuándo cambia R3:** el día que un componente se mude a otra máquina, ese tramo pasa a R2 sin discusión.
    Los registros de Mosquitto y de los demás servicios no viajan: quedan en el disco del servidor (§6); si algún día se
    centralizan, ese envío cumple R1 y R2. Hecho el 13/10 en el broker: el rol `admin` del plugin, que de fábrica lee todo,
    quedó acotado a `$CONTROL/dynamic-security/#` y `$SYS/#` (probado en el banco). En la base, hecho el 13/10
    (migración 14): el backend entra como `plataforma_app`, que lee todo, inserta solo en las tablas donde el código inserta (11 hasta la migración 21; desde la 22 también `usuario`, `usuario_sitio`, `sesion` y `acceso`; desde la 23, `regla_umbral`; desde la 24, `preferencia` y `mensaje_soporte`; desde la 25, `enlace_publico` y `enlace_publico_acceso`; de `sitio` actualiza solo tres columnas: `enlaces_publicos_max` y `publico_minimo_dispositivos` (migración 25) y, desde la 26, `espera_primera_trama_h`; desde la 27, `magnitud` por columnas y `magnitud_alias`, y crea recetas y quita alias solo por `fn_crear_receta` y `fn_quitar_alias`) y actualiza solo en
    5 (desde la migración 16 también inserta en `pasarela` y actualiza solo su columna `activo`, para el alta y la baja por API; ni DELETE, ni TRUNCATE, ni DDL; `evento`, `medicion` y `trama` no se pueden reescribir, solo agregar);
    el dueño queda para migraciones y semillas. La retención, que usa `drop_chunks` y este exige ser dueño de la hypertable, pasa
    por una sola función del dueño (`fn_retencion_drop_chunks`, `SECURITY DEFINER`, lista blanca de cinco tablas (`acceso` desde la migración 22), mínimo de días,
    `search_path` fijo) que la aplicación solo puede ejecutar. Se eligió así frente a un proceso aparte con el dueño (un
    contenedor más, RNF-17) porque la única puerta con permiso de dueño queda en diez líneas revisables. Probado en el banco:
    `pruebas/base-rol-app.sh` (lo permitido entra y lo prohibido se rechaza) y la API completa, el alta, el pipeline, la cola y
    la retención con el rol nuevo (`docs/16 §24`). Riesgo que queda: el dueño sigue siendo superusuario (la imagen oficial lo crea
    así); separarlo es de la Etapa 4.

45. **Ruta C: servidor de red externo, la de la red del campus** (decidido el 13/10/2026 con las respuestas del compañero; se
    agrega, no reemplaza). La red LoRaWAN del campus usa una pasarela Milesight UG63 que
    envía por UDP 1700 a un ChirpStack v4 de la institución; ese ChirpStack publica cada lectura decodificada por su integración
    MQTT. La ruta C hace que esa integración publique en nuestro broker por 8883 con TLS (su configuración admite una CA propia:
    `ca_cert` en `[integration.mqtt]`, https://www.chirpstack.io/docs/chirpstack/configuration.html) y con una credencial propia que le da nuestro alta,
    como a cualquier pasarela (rol `pasarela`, entidad `pasarela`), bajo `sitio/<sitio>/pasarela/<id>/…` (plantilla `event_topic`,
    misma documentación). **Las tres rutas quedan contempladas:** A (ChirpStack propio en este servidor, opcional), B (servidor de
    red embebido en la pasarela) y C (servidor de red externo); B y C son las del sistema, entran por el mismo punto y solo cambia
    el adaptador (`milesight` o `chirpstack`, que se declara en el alta). Porqué C y no A para el campus: un nodo LoRaWAN se une a
    un solo servidor de red, y la pasarela del campus ya envía al institucional; un ChirpStack nuestro solo serviría con pasarela y
    nodos propios. La ruta C no abre el 1700/udp en nuestro servidor ni suma contenedores (RNF-17). Lo que no administramos
    (ChirpStack, sus claves de nodos y su decodificador) lo administra la institución; lo nuestro empieza en el broker. Hecho el
    15/10/2026 (punto 47, `docs/16 §31`): adaptador `chirpstack`, migraciones 15 y 16, rol `pasarela` y prueba en el banco; falta la
    prueba real cuando el servidor sea alcanzable desde la red del campus.

46. **El canal en vivo del panel migra de SSE a WebSocket** (decidido el 14/10/2026 por el estudiante; **diseño, aún no
    implementado**: hasta que el código cambie, el canal en servicio es el SSE de `/eventos` y el punto 1 sigue rigiendo).
    Motivo: dejar el canal listo para ida y vuelta (órdenes desde el panel, edición en vivo) con el estándar más usado para tiempo
    real. Lo que NO motiva el cambio: el rendimiento por conexión, que se espera del mismo orden en ambos (no medido: `docs/16 §25`
    midió solo el SSE); por eso se
    medirá WebSocket con la misma prueba y se comparará antes de retirar el SSE. Alcance: solo el canal del panel; MQTT sigue para
    los dispositivos y REST para consultar y escribir. Lo que el diseño debe resolver antes del código, cada cosa con su prueba:
    (a) **mismo puerto y mismo certificado**: 443 con `Upgrade` (RFC 6455 §1.7), en un bloque `location` propio del proxy que pase
    `Upgrade` y `Connection`; (b) **verificación del `Origin` en el saludo**, porque un WebSocket no está protegido por CORS y una
    página ajena podría abrirlo con la cookie de la víctima (lo mismo que hoy hace `/eventos` con el SSE); (c) **sesión**: la misma
    cookie que la API (M7, desde el 08/11/2026; antes, lectura sin sesión); (d) **latido y reconexión**: ping/pong
    periódico y reconexión con espera creciente en el cliente, que el SSE traía por norma y WebSocket no; (e) **contrapresión y
    límites**: tope de conexiones (hoy `MAX_FLUJOS` = 50), tope de mensajes en cola por cliente y cierre del que no lee; (f) **mismo
    bus**: la pasarela WebSocket se cuelga de `EventosService`, sin tocar el pipeline; (g) **mensajes del navegador**: por ahora
    solo suscribirse a un dispositivo o canal; cualquier orden a un dispositivo sigue pasando por la API con su guardia. Pruebas:
    las 22 del canal pasan a WebSocket, el humo y el banco miden lo mismo que `docs/16 §25`, y el panel (P2, P3) cambia de cliente.

47. **Adaptadores LoRaWAN: despacho por el formato declarado, tópico de pasarela y mapa de claves** (decidido el 15/10/2026 con las
    fuentes oficiales de ChirpStack v4 y de la pasarela Milesight UG63, al final del punto; **implementado y probado de punta a punta en
    el banco el 15/10**, `docs/16 §28–§31`; falta la prueba en terreno). Las rutas B y C entran por el mismo tópico,
    `sitio/<sitio>/pasarela/<id_pasarela>/<deveui>/<evento>`: ChirpStack lo produce con su plantilla `event_topic` y la pasarela
    Milesight con el comodín `$deveui` (en minúsculas: en la prueba de campo del 20/10/2026 la UG65 publicó `$devEUI` literal y solo sustituyó `$deveui`; su guía lo escribe así, evidencia B-12). **Orden del filtro 1 para ese tópico:** (i) la pasarela debe estar registrada, activa y en
    el sitio del tópico; si no, cuarentena `no_registrado` con cualquier evento, porque es una credencial publicando donde no le
    corresponde (señal de seguridad, no de datos); (ii) un evento distinto de `up` (`join`, `ack`, `status`…) se anota en el
    registro de depuración y termina ahí, sin escribir en la base: la «última vez vista» de una pasarela se deriva de sus nodos, porque escribirla
    en `pasarela` con cada trama movería el `actualizado_en` de una fila que edita una persona, lo que prohíbe el punto 27 (un estado
    propio, si hace falta, llega con HU-15); (iii) en un `up`, el DevEUI del tópico, en minúsculas como exige `id_fisico`, debe ser
    un nodo asociado a esa pasarela y no dado de baja; si no, cuarentena `no_registrado` o `dado_de_baja`. Recién entonces sigue el
    filtro 2. **El formato lo declara la pasarela** (`pasarela.formato`: `milesight` o `chirpstack`, migración 15) y el nodo lo copia
    al darse de alta: la base garantiza que sean iguales con una clave foránea compuesta `(pasarela_id, formato)` →
    `pasarela (id, formato)` en cascada, y un dispositivo directo (`mqtt`, `http`) solo puede declarar `senml` o `plano`. El filtro 2
    usa el formato declarado para todos los dispositivos (con este punto se termina de aplicar el 25; hecho el 15/10 para los
    dispositivos directos, `docs/16 §27`): una trama que no calza va a cuarentena `malformada` diciendo qué formato se esperaba. El adaptador `chirpstack` lee `deviceInfo.devEui` (en minúsculas; si no
    coincide con el tópico, cuarentena `malformada` y el nodo no se marca vivo; lo mismo si el cuerpo no trae el DevEUI, no es un
    objeto JSON o no tiene la forma del formato, porque sin identidad verificada no hay señal de vida: §4.1), `time` (marca del servidor de red, regla 17 de
    `docs/13`) y las claves de `object`; el `milesight`, el JSON con códec y Metadata (`devEUI` más los valores decodificados; sin códec, cuarentena «activar Payload Codec y Metadata»). **Nota del 15/10/2026:** la pasarela del campus es hoy una UG65 (misma familia que la UG63 documentada) con el servidor embebido y un decodificador cargado; la captura real de su broker (15/10, `mosquitto_sub -v`) muestra el uplink **sin códec** de la guía del fabricante (https://www.milesight.com/docs/en/mini-gateway/application-guide/uplink-data.html): `data` en base64 (una trama propia de 10 bytes: identificador del nodo, secuencia, temperatura ×100, humedad ×100 y tensión de batería), `fCnt`, `rxInfo` con `rssi` y `loRaSNR` reales, y `time` en UTC **con zona** (regla 17 de `docs/13`, corregida ese día), en el tópico nativo `application/<app>/device/<DevEUI>/event/up`. Dos consecuencias de la captura, decididas con el estudiante antes de la prueba en la misma red local del martes 20/10/2026 y descritas en el párrafo siguiente junto con una tercera decisión del 16/10, el contador de trama: el filtro 1 admite también el sufijo nativo `device/<DevEUI>/event/<evento>` bajo el árbol de la pasarela, para que un puente de Mosquitto reenvíe con solo cambiar el prefijo (el puente no reordena tópicos), y la trama binaria se decodifica con un perfil por dispositivo (migración 17), porque la pasarela no aplica su códec a lo que publica y activarlo cambiaría el mensaje que hoy consumen otros sistemas de la red. El envío HTTP desde la pasarela a un servidor propio (la vía `http` del diseño, RF-01) queda como meta para cuando exista un servidor alcanzable: mismo cuerpo JSON, misma decodificación. La ruta HTTP construida el 16/10 (punto 52) recibe de dispositivos; la pasarela necesitará además autenticarse como pasarela por esa vía. Para recibir de su red sin exponer nada a Internet, el camino acordado es ese puente desde su broker hacia el nuestro por 8883 con TLS, autenticado como la pasarela; un broker público de un proveedor, sin autenticación, queda descartado (RF-40, RF-42). Las claves decodificadas se traducen a magnitudes con un **mapa** único,
    en la unidad canónica del catálogo, consumido por un resolvedor que los adaptadores reciben: **hasta el 23/11/2026 el mapa
    vivió en el código** (`mapa-claves.ts`: `temperature` → temperatura, `humidity` → humedad, `battery` → batería, `pressure` →
    presión), porque solo había dos decodificadores que importaran y nadie podía editar el catálogo; **pasó al catálogo**
    con TT-12 (bloque 3), como tabla `magnitud_alias` sembrada desde esa misma lista (no como la columna `magnitud.alias` que se escribió aquí el
    15/10: el porqué y cómo llega a los adaptadores, en el punto 69): es la regla de `docs/08 §4`. Una clave que no está en
    el mapa se ignora y se nombra en la línea de registro de la trama (cuántas y las cinco primeras); un `up` sin ninguna clave del mapa va a cuarentena
    `malformada` («ninguna clave conocida») y el nodo se marca vivo, como con cualquier trama malformada de un dispositivo
    autenticado (§4). En la ruta C, `rssi` y `snr` del `rxInfo` quedan en la trama cruda (solo si la trama dejó alguna lectura) y,
    desde el 25/11/2026, también como lecturas del enlace si el nodo declaró esos canales (punto 71; en la ruta B sin códec, `loRaSNR`); con códec y Metadata, la ruta B no los trae (por verificar con la pasarela real). La pasarela se da de alta, rota y da de baja por API
    (`/pasarelas`), con credencial propia y rol `pasarela`: publica solo bajo su árbol, salvo en su subárbol de comandos (una negación de prioridad
    mayor: no puede mandarse órdenes a sí misma), y se suscribe solo a ese subárbol.
    La credencial de una pasarela vive en la misma tabla que la de un dispositivo, con un titular y solo uno (migración 16), y la
    aplicación gana `INSERT` en `pasarela` y `UPDATE` solo de su columna `activo`, para el alta y la baja; los eventos llevan `dispositivo_id` nulo y la pasarela en el
    detalle (`pasarela_alta`, `pasarela_baja`, `pasarela_rotacion`). La respuesta del alta trae la conexión lista para copiar según el
    formato: para ChirpStack, `event_topic` y `command_topic`; para Milesight, el tópico del uplink con `$deveui`. `GET /pasarelas`
    lista cada una con sus nodos y la última vez vista, derivada de ellos.
    La suscripción se permite porque la configuración oficial de ChirpStack dice del tópico de comandos «This is the topic on which
    the MQTT subscribes for receiving (enqueue) commands» (https://www.chirpstack.io/docs/chirpstack/configuration.html, consultada
    el 15/10/2026); cómo reacciona si se le niega no está documentado y queda por probar. Se prueba con el JSON exacto de ambas fuentes, en el banco (`banco.sh lorawan`) y en terreno apenas una pasarela alcance al servidor (`docs/14`; prueba en la
    misma red local prevista para la semana del 20/10/2026). **La prueba en terreno entra por el 8883 del proxy, con TLS y la CA
    propia** (regla R2 del punto 44), nunca por el 1883: por ahí la credencial de la pasarela viajaría en claro por la red. Para una
    pasarela en la misma red local que se conecta por IP, el certificado de desarrollo admite esa dirección (`CA_IP_EXTRA` en
    `proxy/ca-desarrollo.sh`, validada como IPv4) y el proxy se publica en ella solo para esa orden (`PROXY_IP_DISPOSITIVOS`).
    **Sufijo nativo, decodificación por perfil y contador de trama** (decidido el 16/10/2026 con la captura real de la pasarela del
    campus; migración 17). (i) **Dos formas bajo el árbol de una pasarela:** la propia, `sitio/<sitio>/pasarela/<id>/<deveui>/<evento>`,
    y la nativa de la pasarela Milesight, `sitio/<sitio>/pasarela/<id>/device/<deveui>/event/<evento>`, que es lo que deja un puente de
    Mosquitto al cambiar el prefijo `application/<app>/` por el nuestro (`topic device/+/event/# out 1 application/<app>/ sitio/<sitio>/pasarela/<id>/`:
    solo los eventos; con `device/#` se reenviaría también cualquier otro subárbol, como el de comandos, que aquí sería cuarentena sin valor).
    El filtro 1 sigue el mismo orden con las dos; la ACL del rol `pasarela` ya le permite publicar en ambas (`sitio/+/pasarela/%u/#`), y la respuesta del
    alta de una pasarela `milesight` trae también esa línea del puente (`plantillas.puente_mosquitto`), con `<app>` por completar.
    (ii) **Perfil de decodificación por dispositivo:** `dispositivo.decodificador` (texto, nulo; un `CHECK` contra la lista de perfiles
    que implementa el código y otro que lo admite solo en la vía `lorawan`; el alta lo acepta solo ahí). Cuando el uplink llega sin
    decodificar (en Milesight, `data` en base64 con `fPort` o `rxInfo`; en ChirpStack, sin `object`) y el nodo tiene perfil, el adaptador
    decodifica `data` con él; sin perfil, la trama sigue yendo a cuarentena diciendo qué activar. Primer perfil, `campus-heltec-v3-v1`:
    la trama de 10 bytes de los nodos de la red del campus, escrita desde la descripción de bytes de su operador, sin copiar código
    (byte 0, identificador del nodo; 1 a 4, secuencia, entero sin signo *big-endian*; 5 y 6, temperatura ×100, entero de 16 bits con
    signo; 7 y 8, humedad ×100, sin signo; 9, tensión de batería: V = 2,0 + valor/100), y verificada con los bytes de la captura
    (18,16 °C, 65,52 % y 3,75 V). Una `data` que no es base64 o no mide 10 bytes es `malformada` y el nodo se marca vivo, porque su
    DevEUI ya se verificó (§4.1). El identificador interno y la secuencia no son magnitudes: no se guardan como lecturas y quedan en la
    trama cruda. La tensión es una magnitud nueva, `tension` (V, de 0 a 5): pasarla a porcentaje exigiría una curva de descarga que
    nadie ha declarado, y el porcentaje queda para quien lo reporte (`bateria`). Con TT-12 los perfiles pasan al catálogo editable como
    recetas de decodificación declarativas, sin código del usuario (punto 69). (iii) **Hora:** en la forma sin códec, `time` con zona es la marca del servidor de red
    (regla 17 de `docs/13`, origen `pasarela`); sin zona, rige la hora de recepción. (iv) **Contador de trama:** el `fCnt` del uplink
    (Milesight y ChirpStack) viaja con la trama cuando la trae y el filtro 3 descarta la que repite el de la última guardada del nodo
    (§4.1; el 0 y el ausente no se comparan); el uplink con códec y Metadata de Milesight normalmente no lo trae (Metadata agrega DevEUI, nombre y aplicación), y si lo
    trae, se usa igual y no cuenta como clave desconocida.
    **El puente se ensaya en el banco** (`banco.sh puente`, `docs/16 §37`): un segundo Mosquitto, anónimo como el del operador, con esa
    línea y TLS verificado hacia el 8883 del proxy; la captura publicada en su tópico nativo llega a `medicion`, un comando no cruza y
    la baja de la pasarela corta el puente; por IP (`banco.sh puente ip`), con `CA_IP_EXTRA` y el proxy publicado solo en esa dirección.
    **Fuentes** (consultadas el 15/10/2026): el evento `up` de ChirpStack, su codificación JSON («JSON based on the Protocol Buffers JSON
    mapping») y los campos `deviceInfo.devEui`, `time`, `object` y `rxInfo`, en https://www.chirpstack.io/docs/chirpstack/integrations/events.html; la integración MQTT publica JSON por defecto
    («json=true», https://www.chirpstack.io/docs/chirpstack/configuration.html); el uplink de la pasarela Milesight y el comodín
    `$devEUI` («add the wildcard $devEUI to the MQTT topic»), en https://www.milesight.com/docs/en/mini-gateway/application-guide/uplink-data.html;
    el códec y Metadata («the gateway will add device EUI, device name and application ID to every report»), en
    https://support.milesight-iot.com/support/solutions/articles/73000600064-how-to-use-payload-codec-on-milesight-gateway.

48. **Condición `datos_invalidos` e intervalo esperado de los nodos LoRaWAN** (decidido el 15/10/2026 por el estudiante; **diseño, se
    implementa después del bloque LoRaWAN**). Un dispositivo vivo que no guarda ninguna lectura en dos veces su `intervalo_esperado_s`
    abre `datos_invalidos`, la misma tolerancia que el silencio (RNF-03); se cierra con la primera lectura guardada. Lo hace el mismo
    barrido que `sin_comunicacion`, con la hora de la última lectura guardada en `estado_dispositivo` (lo escribe el sistema, punto 27); el
    `CHECK` de `condicion.tipo` se amplía en su migración. Se eligió el tiempo y no el conteo de tramas rechazadas porque el mismo número
    de tramas son segundos en un nodo Wi-Fi y minutos en uno LoRaWAN. Cubre las filas 3, 5 y 6 de §4.3. **Intervalo esperado de un nodo
    LoRaWAN que reporta cada 60 s: 180 s**, con lo que la alarma de silencio abre a los 6 minutos; con 120 s abriría a los 4 minutos pero
    con unas 0,1 alarmas falsas por nodo y día si la pérdida en terreno llega al 10 %; con 300 s tardaría 10 minutos. La cuenta supone
    pérdidas independientes y se revisa cuando el compañero mida la pérdida real. El intervalo es un dato del dispositivo, editable
    desde el panel (§4.4, regla de parámetros del usuario).

49. **Ciclo de vida de una alerta: aviso de cierre, retardo de activación y reconocimiento** (decidido el 15/10/2026 por el estudiante;
    **diseño, se implementa solo si sobra tiempo antes del 30/10, si no en la Etapa 4**; la tabla de §4.4). (a) El cierre de una condición
    también se notifica, con el resumen del episodio (duración, valor extremo y lecturas fuera), derivado de la serie sin guardar nada
    nuevo (RF-36). (b) Cada regla de umbral tiene un retardo de activación, 0 por defecto, que es el comportamiento de hoy: la condición
    se abre solo si el valor sigue fuera ese tiempo (RF-14). (c) Una alerta se reconoce diciendo quién, cuándo y qué fue: real, falso
    positivo o mantenimiento no avisado; necesita la sesión (M7) para el «quién» y nunca borra datos (RF-39). Los tres parámetros son
    del usuario y se editan desde el panel (regla de §4.4).
50. **Mensajes retenidos: el backend procesa el envío en vivo y descarta la copia guardada** (15/10/2026, tras la revisión de
    seguridad del bloque LoRaWAN; `docs/16 §33–§34`). Un mensaje publicado con `retain` llega al backend una vez en vivo con la
    marca de retenido en cero, porque se suscribe con MQTT 3.1.1 (en MQTT 5 habría que no pedir *Retain As Published*); el broker
    además lo guarda y lo reentrega, con la marca en uno, a cada suscripción nueva, y el backend lo procesaba otra vez al reconectar
    (medido: 1 lectura → 2). Desde el 15/10 esa copia se confirma sin procesar y queda un aviso en el registro. Con la sesión
    persistente, lo publicado mientras el backend está caído llega por la cola con la marca en cero y se procesa una sola vez
    (`banco.sh lorawan`). **Límite aceptado:** lo publicado con retención cuando el backend no tiene sesión (primer arranque,
    sesión perdida) se pierde. Ningún componente del sistema publica con retención: el backend y el emulador no la piden, la
    integración MQTT de ChirpStack v4 tampoco (`self.client.publish(topic, self.qos, false, b)`,
    https://github.com/chirpstack/chirpstack/blob/972bcec436dd/chirpstack/src/integration/mqtt.rs, consultado el 15/10/2026) y en
    la pasarela Milesight es una opción por tópico que se deja apagada («Enable to set the latest message of this topic as retain
    message», https://resource.milesight.com/milesight/iot/document/ug65-user-guide-en.pdf, p. 35). **Alternativa descartada:**
    `retain_available false`, con la que el broker desconecta a quien publique con retención («If a client publishes a message with
    the retain bit set, it will be disconnected if this is set to false»,
    https://github.com/eclipse-mosquitto/mosquitto/blob/v2.1.2/mosquitto.conf). El código de esa versión muestra que la opción también
    quita la retención a los contadores `$SYS` del propio broker (`db__messages_easy_queue`, `src/database.c`), que se publican
    solo cuando cambian (`src/sys_tree.c`): al reconectarse, el backend no recibiría el contador de descartes hasta el próximo
    descarte y la alarma de la cola (punto 43) quedaría sin muestra. Queda abierto el tope: una credencial válida puede dejar
    retenidos en muchos tópicos y el broker los guarda sin límite; entra con el tope por emisor (`docs/11 §4`, fila 8).

51. **Suelo del nodo propio: se guarda la medida cruda y el porcentaje se calcula con una calibración por canal** (decidido el
    16/10/2026 por el estudiante; migración 18; el detalle de la calibración, por criterio técnico). El sensor capacitivo de humedad
    de suelo entrega una tensión, no un porcentaje: **se guarda esa tensión**, y el % se calcula al consultar o al mostrar. Si la
    calibración se corrige, la serie guardada no cambia: el % se recalcula. **La tensión se guarda en V, no en mV:** el catálogo usa
    las unidades de SenML, que desaconseja los prefijos («Use of System of Units (SI) prefixes such as "k" before the unit is not
    recommended», RFC 8428, reglas de unidades, regla 4) y registra «mV» solo como unidad secundaria que SenML 10 no usa directamente
    («SenML version 10 [RFC8428] does not provide for the direct use of these secondary units», RFC 8798 §1; ambos consultados y
    descargados el 16/10/2026). Un emisor que mande `mV` se acepta y se convierte (1/1000, la misma tabla del RFC 8798).
    **Magnitudes nuevas:** `temperatura_suelo` (Cel, de −55 a 125 °C, el rango de medida del DS18B20 según su hoja de datos) y
    `humedad_suelo` (V, de 0 a 3,3: la tensión de salida del sensor, que se alimenta a 3,3 V; el de referencia entrega de 0 a 3,0 V).
    **Calibración genérica por canal:** dos columnas de `canal`, `escala_cero` y `escala_cien`, el valor de la magnitud que corresponde
    al 0 % y al 100 %; las dos o ninguna, finitas y distintas (`NaN` e infinitos se rechazan). Para el suelo: la tensión en agua es el 100 % y la tensión al aire el 0 % (el
    sensor capacitivo baja con el agua: `escala_cien` < `escala_cero` es válido). El porcentaje es `100 × (v − cero) / (cien − cero)`,
    recortado a [0, 100]. Sirve para cualquier sensor que se lleve a porcentaje con una recta, no solo para el suelo. **Dónde se calcula:**
    en la API de consulta, junto al valor crudo, y el panel lo muestra: la ficha (`GET /dispositivos/{id}`) trae por canal
    `escala_cero`, `escala_cien` y, en su última medición, `porcentaje`; el histórico (`GET /canales/{id}/historico`) trae `escala` y
    `porcentajes`, uno por punto, calculado sobre cada promedio (en una recta, el % del promedio es el promedio de los %, salvo donde actúa
    el recorte a [0, 100]). Sin calibración, `porcentaje` y `porcentajes` son `null`. Redondeo a una décima. El evento `medicion` del canal en vivo trae
    también `porcentaje`, así el panel no repite la cuenta. Una sola función calcula el % (`consulta/escala.ts`) y la usan la ficha, el
    histórico y la recepción. **Cada cuánto
    publica el nodo:** 60 s por ahora (decidido; la constante llega con el firmware de la fase 2, `docs/17 §6`) y el intervalo esperado del dispositivo es editable (`§4.4`); cambiarlo en
    remoto, con un comando del broker al nodo, exige que el dispositivo se suscriba a su subárbol de comandos (cambio de la ACL del rol
    `dispositivo`) y se diseña aquí antes de hacerlo. **Calibración por API (decidido el 22/10/2026; hasta hoy solo por SQL, `docs/16 §43`):**
    (i) en el alta, `canales[]` admite `escala_cero` y `escala_cien` con la misma regla de la migración 18 (las dos o ninguna, finitas,
    distintas; con una sola o iguales, 400 con el motivo, antes de tocar la base); (ii) **`PATCH /canales/{id}`**, con la clave de
    administrador como toda ruta que escribe (punto 41), cuerpo `{escala_cero, escala_cien, actualizado_en}`: las dos con valor para
    calibrar, las dos `null` para quitar la calibración; `actualizado_en` es el que entregó la ficha (**bloqueo optimista**: el `UPDATE`
    exige `actualizado_en = $enviado` y, si no afecta filas pero el canal existe, 409 «alguien lo cambió a las HH:MM; recarga», como el punto 28 para el
    panel); respuesta 200 con el canal y su `actualizado_en` nuevo; 404 si el canal no existe; si las escalas enviadas son las vigentes, 200 sin escribir
    ni evento, con el `actualizado_en` intacto (un reintento idéntico no mueve la marca). (iii) **`canal.actualizado_en`** (`timestamptz NOT NULL DEFAULT now()` y un disparador `BEFORE UPDATE` que lo pone en `now()`, para que
    también la vía por SQL y cualquier escritor futuro lo mantengan; al implementarlo se vio que la columna y el disparador ya existían desde la
    migración 05, que los puso en toda tabla mutable: la migración 21 los asegura con la misma forma, los documenta como marca del bloqueo y da a
    `plataforma_app`, que no podía actualizar `canal`, `UPDATE` solo en `escala_cero` y `escala_cien`); la ficha lo entrega por canal como texto
    ISO 8601 UTC **con microsegundos**, que el cliente devuelve tal cual (un `Date` de JavaScript los perdería y el bloqueo daría 409 siempre). (iv) **Rastro:** evento `canal_calibrado` del dispositivo con
    `{canal_id, magnitud, antes: {cero, cien}, despues: {cero, cien}, origen: 'api'}`. (v) **Efecto:** nada guardado se reescribe; el %
    de la ficha, del histórico y del canal en vivo sale con la escala vigente en la siguiente consulta o lectura (una sola función, `consulta/escala.ts`).
    (vi) **Prueba:** unitarias del DTO y del 409 con dobles; en el banco (`banco.sh nodo`), calibrar por API el canal de suelo del contrato del
    nodo y ver el % en la ficha, el histórico y el evento en vivo; `docs/16 §51`. (vii) **Lo que no restringe:** se admite calibrar un canal de un
    dispositivo dado de baja (sus datos siguen siendo consultables y la escala solo afecta a la consulta) y el `PATCH` no entra en el cupo de dos
    operaciones de aprovisionamiento (punto 42), porque no espera al broker; sí entra en la zona de tasa de administración del proxy (§2 punto 8).

52. **Recepción por HTTP (RF-01, HU-01): decidido el 16/10/2026.** El alta de un dispositivo
    de vía `http` entrega un token y la base guarda solo su huella (`credencial`, §8.4 punto 25; `sha256$…` desde el 13/11/2026, antes `scrypt`). (i) **`POST /recepcion/{id_fisico}`**,
    aparte de las rutas de administración y consulta, con el token en **`Authorization: Bearer <token>`** (RFC 6750) y el cuerpo en
    SenML JSON o, si el formato declarado es `plano`, un número con la magnitud en `?magnitud=`. (ii) **La misma tubería:** el filtro 1
    busca el dispositivo con su credencial activa y compara la huella en tiempo constante (si el dispositivo no existe se hace igual el
    mismo trabajo contra una huella de relleno, para que el tiempo de respuesta no revele cuáles existen; los dos caminos desde el 13/11/2026,
    al final de (iv)); después corren los mismos filtros 2 a 6
    que en MQTT. La recepción por MQTT no cambia. (iii) **Respuestas** (RF-06): **202** con el resumen (lecturas guardadas, repetidas y
    rechazadas con su porqué) si hubo al menos una lectura válida o repetida; **422** si la trama no se entiende o ninguna lectura es
    válida, y va a cuarentena con `origen = http` (RF-07); **401** igual para un dispositivo desconocido, de otra vía, dado de baja o con
    el token equivocado; **413** sobre 64 KiB, el tope del broker (`max_packet_size`); **415** si no es JSON ni texto; **400** si el lector no puede leer el cuerpo (por ejemplo, una codificación declarada que no es la suya). La ruta no distingue mayúsculas, como el enrutador de Express, y el lector del cuerpo crudo tampoco. (iv) **Topes**, con
    el costo medido el 16/10/2026 en el portátil, sin límite de CPU: una verificación de `scrypt` (N = 2¹⁵, r = 8) tarda **65 ms** y el
    *pool* de 4 hilos de Node llega a **57 por segundo** (medido a mano, sin guion en el repositorio); en el banco, con el backend limitado
    a 0,5 CPU como en el compose, una verificación tarda ≈ 110 ms (`docs/16 §65`). Hasta el 13/11/2026 ese costo se tuvo por deliberado
    (una huella lenta protegería los tokens si alguien llegara a leer la base; lo que cambió, al final de este punto), pero no debe pagarse en cada trama ni dejar que un desconocido lo gaste por los demás. Por eso,
    desde el 17/10/2026 (lo que la revisión del 16/10 encontró, decidido ese día): **(a) caché de verificaciones:** tras una verificación
    correcta, el backend guarda en memoria, por dispositivo, la huella contra la que verificó y el resumen SHA-256 del token; en la trama
    siguiente, si la huella activa en la base es la misma y el resumen coincide (comparación en tiempo constante), el token se da por
    verificado sin `scrypt`. Una rotación cambia la huella y deja esa entrada sin efecto sola; una baja se ve antes (la base se consulta en
    cada trama); un token equivocado nunca entra a la caché y cuesta `scrypt` igual que antes, así que el tiempo de un fallo no cambia y,
    hasta el 13/11/2026, seguía sin revelar qué identificadores existen (desde entonces, uno contra una credencial anterior sí lo revela:
    riesgo aceptado, al final de este punto). A lo más una entrada por dispositivo de vía `http` que haya autenticado (tope de
    10 000; se sueltan las más antiguas). **(b) Bloqueo por par dirección + dispositivo:** 5 fallos de autenticación en 60 s desde una
    misma dirección para un mismo identificador bloquean ese par 60 s (429 con `Retry-After`); un vecino detrás de la misma dirección
    pública (un NAT) con su token bueno sigue entrando. **(c) Tope grueso por dirección:** 50 fallos en 60 s desde una dirección, con
    cualquier identificador, bloquean 60 s las verificaciones con `scrypt` desde esa dirección (429); las tramas con el token en caché no
    lo sufren, porque no cuestan nada. Un fallo cuenta para (b) y (c) solo si llegó a comprobarse: lo que ya está bloqueado se rechaza
    antes y no suma; así, quien usa una dirección gasta a lo más 50 × 65 ms ≈ 3,3 s de CPU por minuto (con la cifra del portátil). **(d) Cupo:** como mucho
    2 verificaciones con `scrypt` a la vez (503 con `Retry-After` si llega una tercera; la consulta de la credencial corre fuera del cupo y con un tiempo
    máximo de 5 s, para que una base colgada no deje peticiones colgadas): nunca se ocupa más de la mitad del *pool*, y solo lo necesitan la
    primera trama de cada dispositivo tras arrancar o rotar y los tokens equivocados. **(e) Ritmo:** cada dispositivo, como mucho una
    trama aceptada por segundo (429); el presupuesto por hora lo pone el tope por emisor (punto 53), común a todas las vías. Una IPv6 se
    cuenta por su prefijo /64 (lo que recibe un solo equipo) y, con más de 10 000 claves vivas, se sueltan las cuentas más antiguas, nunca
    un bloqueo vigente. Los contadores de (b) a (e) y la caché viven en la memoria del proceso: se reinician con él (aceptado: el proceso
    es uno, decisión 4). **Desde el 13/11/2026 la credencial se guarda con SHA-256** (decisión y porqué en `docs/11 §4`: con 192 bits de
    entropía, el costo de scrypt no protegía nada) y el filtro 1 tiene dos caminos. **Camino rápido** (huella `sha256$…`): sin cupo y sin
    esperar al *pool* de hilos, un resumen SHA-256 del token y una comparación en tiempo constante. Un dispositivo inexistente, sin credencial,
    de otra vía o dado de baja hace **el mismo trabajo** contra una huella de relleno que nadie conoce (se genera al arrancar) y recibe el
    mismo 401: «no existe» y «existe con huella nueva y token equivocado» cuestan lo mismo, una consulta, un resumen y una comparación. Un
    acierto actualiza la pista del identificador, así una dirección bloqueada por los fallos de un vecino (c) no deja fuera a ese dispositivo.
    **Camino anterior** (huella `scrypt$…`, credenciales creadas antes del 13/11/2026): (a) a (d) como antes —caché, dirección bloqueada,
    cupo y scrypt— y, al **primer acierto**, la fila se convierte: `UPDATE credencial SET hash = <resumen SHA-256 del token> WHERE id = <la
    fila> AND activa AND hash = <la huella scrypt verificada>` (si entretanto se rotó, la fila quedó inactiva y no toca nada; dos tramas
    simultáneas escriben el mismo valor). Si
    ese `UPDATE` falla, se anota en el registro sin token ni huella y la trama sigue: la entrada de la caché vale como antes y la conversión
    se reintenta en la próxima verificación con scrypt. **Qué queda y qué dejó de hacer falta:** la caché (a), el cupo (d) y el costo que
    acota (c) existen ya solo para las credenciales anteriores, y dejan de usarse cuando la última se convierta o se rote (cuántas quedan:
    `docs/14 §7.5`). Para las nuevas, verificar cuesta lo que una consulta y el 503 de (d) no puede darse; siguen (b), (c) y (e), que frenan
    un barrido de tokens aunque ya no gaste CPU. Mientras queden anteriores, un fallo contra una de ellas tarda lo que scrypt y revela que
    ese identificador existe y es antiguo (riesgo aceptado, `docs/11 §4`). El 503 de (d) revela lo mismo sin medir tiempos: solo las
    huellas anteriores pasan por el cupo, así que bastan tres peticiones simultáneas con tokens equivocados para distinguir un
    identificador antiguo de uno inexistente, y un 503 no cuenta como fallo para (b) ni para (c). Las credenciales nuevas de la vía MQTT y de las pasarelas se
    guardan igual; las que ya existían no se pueden recalcular sin el secreto y no hay migración de datos. Orden de las comprobaciones desde
    el 13/11/2026: par bloqueado → tipo de contenido → forma del token y del identificador → dirección bloqueada (salvo la pista) → credencial
    y caché → huella nueva: resumen y comparación; huella anterior: dirección bloqueada → cupo → `scrypt` → conversión → ritmo → filtros 2 a 6. **La dirección del cliente** la da el proxy en
    `X-Forwarded-For` (la reemplaza, no la agrega: `proxy/nginx.conf`) junto con la cabecera `X-Proxy-Secreto`, un secreto compartido
    (`PROXY_SECRETO` en el `.env`: 24 caracteres o más, el mismo para el proxy y el backend; lo escribe la persona, como las demás claves).
    Con la capa del proxy es **obligatorio**: sin él, el proxy no arranca (revisión del 17/10: sin secreto, todas las peticiones
    compartirían la dirección del proxy y un externo podría bloquear a cualquier dispositivo con cinco tokens falsos). El backend cree en
    `X-Forwarded-For` solo si ese secreto coincide (comparación en tiempo constante); si no coincide, cuenta la dirección del *socket* y lo
    anota en el registro (acotado): así se nota una rotación a medias; sin secreto configurado, lo dice al arrancar. Así, otro contenedor de la red interna que llegara al backend sin
    pasar por el proxy no puede suplantar una dirección; y como suplantar en la red de Docker exige la capacidad `NET_RAW`, los cuatro
    contenedores la sueltan (`cap_drop`, `docs/11 §3`; el guardián 2m2 lo comprueba en el compose y el banco en los contenedores). Antes (16/10) se confiaba en toda dirección de *loopback* o de red privada: era más
    amplio de lo necesario. (v) **Metadatos del transporte** (RF-09): la trama cruda guarda la ruta (`/recepcion/<id>` en su columna
    `topico`; ningún tópico que acepta el filtro 1 de MQTT empieza con `/`: todos empiezan con `sitio/`) y la cuarentena, además, el
    origen `http`. (vi) **Prueba:** unitarias de la ruta, de la caché, de los topes y de cada respuesta, y `banco.sh http` de punta a
    punta, con `lorawan`, `puente` y `alta` en verde (la prueba en la red del campus es por MQTT). (vii) **Lo que la revisión del 16/10
    encontró y cómo quedó el 17/10:** el bloqueo por dirección castigaba a los vecinos de un NAT → (b) y (c); la cuarentena no tenía cuota
    por dispositivo → punto 53; la confianza en toda red privada → el secreto compartido y `cap_drop`.

53. **Tope por emisor, para todas las vías (decidido el 17/10/2026; cierra lo pendiente de §4.1 y de `docs/11 §4`, fila 8).** Regla:
    **toda vía de entrada tiene tope, y superarlo se avisa con su motivo.** Un emisor autenticado (un dispositivo por MQTT o HTTP, una
    pasarela por sus nodos) no puede, ni por error ni por mala intención, llenar la base ni la cuarentena. (i) **Dónde vive:** en
    `filtros2a6`, el tramo del pipeline por el que pasan las tres entradas (MQTT directo, MQTT por pasarela y HTTP) después del filtro 1: una
    vía nueva que no entre por ahí no tendría tope, así que el guardián (paso 2z2) comprueba que las vías que lista `docs/11 §3` sean
    exactamente las que llaman a `filtros2a6`, y hay una prueba unitaria por vía. (ii) **Presupuesto de lecturas por hora**, por
    dispositivo: `max(TOPE_LECTURAS_MINIMO, TOPE_LECTURAS_FACTOR × canales × ⌈3600 / intervalo_esperado_s⌉)`, con 600 y 10 por defecto
    (variables de entorno validadas al arrancar, como las de retención). Para un nodo con 3 canales cada 60 s son 1800 lecturas por hora,
    diez veces lo normal: cubre un reenvío de cola tras una caída sin dejar pasar un chorro. La ventana es la hora del reloj, en UTC (de 10:00 a
    10:59): simple de razonar, y lo peor que admite son dos presupuestos seguidos en el cambio de hora. Una trama cuyas lecturas no caben
    en lo que queda del presupuesto **se rechaza entera** (no se guardan lecturas parciales: una serie a medias confunde más que un hueco),
    va a cuarentena con el motivo nuevo `tope` y el detalle (tope, lecturas ya aceptadas en la hora, lecturas de la trama) y abre la
    condición **`tope_superado`** del dispositivo (una sola mientras dure; evento `condicion_abierta` y aviso al panel, como las demás).
    El dispositivo sigue marcándose vivo: el tope habla de volumen, no de salud del enlace. La condición se cierra sola con la primera
    trama que entra dentro del presupuesto en una hora posterior. (iii) **Cuota de cuarentena**, por dispositivo y hora: las primeras
    `TOPE_CUARENTENA_HORA` tramas rechazadas (60 por defecto) se guardan completas, como evidencia; las siguientes solo se cuentan, y el
    registro lo dice una vez por hora. Con tramas de 64 KiB, lo peor son ≈ 3,9 MB (3,75 MiB) por dispositivo y hora. Lo que el filtro 1 rechaza no
    tiene fila de estado (nadie lo dio de alta), y lo que por el tópico de una pasarela no deja verificar el DevEUI no marca vivo al nodo
    ni escribe la suya: su cuota vive en memoria, por emisor autenticado (la pasarela, o el identificador del tópico directo), con el
    mismo número; un tópico fuera de los dos patrones, sin identidad que usar, cae en una cuota compartida. (iv) **Contadores persistentes:** en `estado_dispositivo`
    (migración 19): `ventana_inicio`, `ventana_lecturas`, `ventana_cuarentena`, `ventana_sobre_tope` y `ventana_omitidas`; los lee la
    misma consulta del filtro 1 y los escribe el mismo `INSERT … ON CONFLICT` del filtro 6 (se suman si la ventana es la misma, se
    reemplazan si cambió): ninguna consulta más por trama, sobreviven a un reinicio y los incrementos son atómicos aunque algún día haya más de un
    proceso. La decisión (¿cabe?) se toma sobre la foto que trae la fila: por MQTT las tramas van de a una (decisión 4) y por HTTP las de
    un mismo identificador se encolan en memoria y entran de a una, leyendo la fila recién cuando les toca. (v) **Lo que no cubre:** un emisor que manda 64 KiB de basura por trama gasta CPU del adaptador antes de contarse (acotado
    por el tamaño y, en HTTP, por el ritmo); el broker sigue sin tope de mensajes retenidos (`docs/11 §4`, fila 8). (vi) **Prueba:**
    unitarias del presupuesto, de la cuota, del cierre y de las tres entradas; `banco.sh tope` de punta a punta (HTTP para el presupuesto,
    MQTT para la cuota, y el cierre adelantando la ventana en la base); `docs/16 §42`. (vii) **Lecturas del enlace** (desde el 25/11/2026,
    punto 71): las de un nodo LoRaWAN que declaró `rssi` o `snr` se suman a las de la trama **antes** de decidir si cabe (una trama con 3
    lecturas del sensor y 2 del enlace trae 5) y cuentan en `ventana_lecturas` como cualquier lectura examinada, pero solo si se intentaron
    (con al menos una del sensor guardada; corrección del 25/11/2026); el motivo de un rechazo por el tope cuenta las del sensor y nombra
    aparte las de la señal; un nodo sin esos canales consume exactamente lo de antes, con el mismo motivo. Pero la señal nunca hace rechazar una trama que sin ella cabía (corrección del 25/11/2026): si las del
    sensor caben y con las del enlace no, se guardan las del sensor y la señal se omite, sin cuarentena, nombrada en la línea de registro
    («señal omitida por el tope»); si las del sensor no caben, la trama se rechaza entera como antes.
54. **Tolerancia de desvío de la marca de pasarela y condición `reloj_desviado` (decidido el 21/10/2026).** Origen: en la prueba de
    campo del 20/10 (`docs/16 §45`) la pasarela UG65 no tenía NTP y su reloj iba 4 días atrasado; las reglas 7 y 17 de `docs/13` respetaron su marca y 555 de las 813 mediciones quedaron fechadas 4 días antes: el panel decía «última trama: ahora» y «medición hace 4 d», y el histórico
    de la última hora salió vacío. (i) **Regla:** solo para marcas con `origen_tiempo = pasarela` (adaptadores `milesight` y
    `chirpstack`), si la marca está más de **10 minutos atrasada** o más de **2 minutos adelantada** respecto de la hora de recepción (hacia el
    futuro, el mismo tope de la regla 7: toda marca de pasarela que se reemplaza avisa; revisión del 22/10), la marca se descarta: `tiempo` lo pone la base y la fila queda con
    `origen_tiempo = recepcion`. La pasarela publica en línea, no acumula: si su marca se aleja tanto de la llegada, lo que falla es su
    reloj, no una lectura antigua. Para `origen_tiempo = dispositivo` nada cambia (una marca antigua se respeta: cola sin cobertura), y la
    tolerancia de 2 minutos hacia el futuro sigue igual para todos (`docs/13` reglas 7 y 18). (ii) **Qué se guarda:** la condición
    **`reloj_desviado`** del **dispositivo** cuya trama llegó con la marca desviada (no hay estado propio de pasarela en el modelo y
    `condicion` es por dispositivo, como `sin_comunicacion` y `tope_superado`); una sola abierta a la vez (índice único parcial
    `condicion_abierta_unica`); el evento `condicion_abierta` lleva en `detalle` la pasarela (`id_fisico`), `desvio_s` (entero con signo:
    negativo = atrasada) y `marca_pasarela` (ISO 8601); aviso al panel, que la muestra como **Alerta** (`docs/19`): los datos siguen
    entrando, pero fechados por la recepción. Migración 20 (`condicion.tipo` admite `reloj_desviado`). (iii) **Cierre:** sola, con la
    primera trama de ese mismo dispositivo cuya marca de pasarela es plausible (evento `condicion_cerrada`). (iv) **Costo:** ninguna
    consulta más por trama en régimen: la consulta del filtro 1 trae si el dispositivo tiene `reloj_desviado` abierta, así que se escribe
    solo en la transición (abrir cuando no estaba abierta; cerrar cuando lo estaba). (v) **Lo que no cubre:** una marca de pasarela atrasada menos de 10 minutos se respeta tal cual (adelantada más de 2 min, la
    reemplaza la regla 7 y también abre la condición: revisión del 22/10); la condición se abre por nodo, no por pasarela (el modelo no
    tiene estado propio de pasarela): una pasarela desviada con N nodos abre N condiciones, y se cierran una a una; si la pasarela deja de
    incluir marca (o la manda sin zona), no abre ni cierra nada y una condición abierta queda así hasta la siguiente marca plausible; las
    tramas descartadas antes del filtro 4 (contador repetido, tope) no cuentan; hoy la marca se evalúa antes de validar las lecturas, así que una trama con todas sus lecturas inválidas también abre la condición (decidir en la Etapa 4 si debe esperar al filtro 3). La lectura de «abierta» en el filtro 1 no se cruza con
    otra trama del mismo nodo porque se procesan de a una (MQTT en serie, decisión 4; HTTP de a una por identificador, punto 52). (vi) **Prueba:** unitarias en `tiempo.spec.ts`, `recepcion.service.spec.ts`, `supervision.service.spec.ts` y
    `estado-visual.test.ts`; `banco.sh lorawan` de punta a punta; `docs/16 §46`.

55. **Servidor de prueba en la red de una institución: acceso por red privada, CA propia del servidor y vigilante externo (decidido el
    01/11/2026; procedimiento en `docs/14 §7`).** (i) **Acceso:** la administración (SSH) y los puertos de personas (443 y 80) se publican
    **solo en la dirección de una red privada cifrada** (WireGuard) entre los equipos del operador y el servidor, de salida, sin puertos de
    entrada en la red institucional; mientras la institución no reenvíe un puerto UDP, la coordinación la hace un servicio de terceros
    (reparte llaves y atraviesa el NAT; el tráfico no pasa por él); cuando lo reenvíe, WireGuard propio, preparado desde el inicio (conviven).
    Cumple `docs/11 §8` («la API no se publica en 443 antes de M7»): el panel no está en Internet, está en la red privada. El 8883 se publica
    en todas las interfaces (es el único puerto que §2 expone). **La interfaz de publicación es el control:** el cortafuegos del anfitrión
    (`INPUT`) no filtra lo que Docker publica (`FORWARD`); el segundo control es la cadena `DOCKER-USER`. (ii) **Certificado (punto 22, para
    la prueba):** CA propia **del servidor**, distinta de la de desarrollo (una CA por entorno: comprometer o retirar una no toca la otra),
    creada fuera del servidor; un solo certificado con SAN para `proxy` (el nodo verifica ese nombre), la dirección local (la pasarela
    verifica la dirección) y la dirección y el nombre de la red privada (navegadores). Let's Encrypt sigue siendo la meta con nombre
    público: la imagen del proxy ya trae el módulo ACME nativo de nginx (`ngx_http_acme_module`, verificado el 01/11/2026). (iii) **Caídas:**
    un vigilante externo por latido («hombre muerto»): cada 5 min, si `GET /salud` responde `ok`, el servidor envía un latido a un servicio
    externo; 10 min sin latido → aviso por correo y mensajería. Complementa los chequeos de salud de §6, que no pueden avisar cuando el
    servidor se apaga. (iv) **Arranque:** corrección candidata del hallazgo del 28/10/2026 (proxy «Up» sin red cuando su dirección aún no
    existía): el demonio de Docker espera a la red privada y `net.ipv4.ip_nonlocal_bind=1`; se verifica reiniciando dos veces. (v) **Lo que
    no decide:** nombre público, acceso de terceros al panel (M7), un nodo fuera de la red institucional publicando al servidor.

56. **La ruta A deja el reenvío Semtech UDP (1700) y adopta LoRa Basics Station; las vías se numeran por protocolo (decididas el
    01/11/2026).** (i) **Por qué:** el protocolo UDP de los *packet forwarders* no autentica ni cifra (documentación del
    *Gateway Bridge* de ChirpStack; el fabricante de la pasarela del campus lo dice igual en su artículo sobre reenviadores); la
    industria recomienda y ofrece como reemplazo *Basics
    Station*, WebSocket sobre TLS con autenticación de la pasarela por certificado de cliente (TLS mutuo), que el puente de pasarelas
    de ChirpStack admite (`tls_cert`, `tls_key` para el servidor; `ca_cert` para los certificados de cliente, cuyo CN lleva el
    identificador de la pasarela; documentación oficial de configuración de pasarelas de ChirpStack, leída el 01/11/2026). (ii) **Qué cambia:** el proxy publica **dos puertos, siempre** (443 y 8883); la
    ruta A entra por 443 y el proxy enruta el WebSocket al puente de pasarelas; desaparecen el tercer puerto, su límite de tasa pendiente
    y la condición «solo en red local». Sigue opcional y **diseñada, no construida** (punteada). (iii) **Vías:** por dónde entra la
    trama, en orden de relevancia (primero lo implementado y más usado): vía 1 MQTT sobre TLS 8883 (nodo directo, rutas B y C), vía 2 HTTPS 443 (equipo directo; el reporte
    de la pasarela como variante prevista), vía 3 WebSocket sobre TLS 443 (Basics Station, ruta A). Hasta hoy eran cuatro (la 3 era
    «LoRaWAN por pasarela» y la 4 el reporte HTTPS); las bitácoras anteriores conservan esa numeración. (iv) **Sin cambio de código:**
    el proxy nunca tuvo el listener UDP; cambian `docs/10`, `docs/11`, `docs/04 §8`, el informe y la figura 4.1. (v) **Lo que falta
    para construirla:** ChirpStack y su puente en el compose (opcionales), la ruta del WebSocket en `nginx.conf`, la CA de pasarelas
    para certificados de cliente, decidir si el proxy termina el TLS del WebSocket y verifica el certificado de la pasarela o pasa el TCP
    por SNI al puente (como la variante B del punto 10), y una prueba en el banco con una Basics Station emulada; bloque 5 de la versión 1
    del plan de la Etapa 4, trabajo futuro con este diseño en la versión 2 (`docs/04 §8`, 08/11/2026).

57. **Identidad por dispositivo con certificado de cliente (TLS mutuo) y tope de conexiones del broker (decididos el 01/11/2026).**
    (i) **Qué cambia y por qué:** hoy cada dispositivo se autentica con usuario y clave aleatoria (hash PBKDF2-SHA512 en el plugin del broker y su
    resumen en la base: `scrypt` hasta el 13/11/2026, SHA-256 desde entonces) sobre TLS que solo autentica al servidor, y por HTTP con un token: lo que el capítulo 5 (seguridad) de OASIS MQTT 5.0
    llama perfil de transporte seguro. El máximo de la industria es un
    certificado X.509 por dispositivo que el servidor verifica en el saludo TLS (AWS IoT Core; Azure IoT Hub lo admite): quien no tiene
    certificado ni siquiera llega al broker, y la identidad deja de ser una clave copiable. Se adopta como meta de la Etapa 4 (bloque 1 de la versión 1
    del plan; iteración 2 en la versión 2 del 08/11/2026, trabajo futuro si no alcanza: `docs/04 §8`), con diseño antes de código. (ii) **Emisión:** en el alta (`POST /dispositivos`, `POST /pasarelas`) la plataforma firma
    un certificado por dispositivo con una CA propia de dispositivos, distinta de la del servidor, y devuelve certificado y llave una sola
    vez, como hoy la credencial; rotar = reemitir; dar de baja = revocar (vigencia corta o lista de revocación). (iii) **Verificación en el
    borde:** el `stream` de nginx no puede pasar al broker la identidad del certificado (la 1.30 de la pila envía PROXY protocol v1; las
    versiones recientes, v2, pero sin los datos TLS), aunque sí puede exigirlo (`ssl_verify_client` en `stream`) y rechazar en el borde a
    quien no traiga uno firmado por la CA de dispositivos. Tres caminos, a decidir midiendo: el borde que solo exige certificado y el broker
    que sigue autenticando por usuario y clave (dos factores, el más barato); la variante B del punto 10 (`ssl_preread` y TLS terminado en Mosquitto con `require_certificate true` y
    `use_identity_as_username true`), o HAProxy en el 8883 con `send-proxy-v2-ssl-cn` y Mosquitto 2.1 con `enable_proxy_protocol 2`, que
    lee el resultado del certificado del encabezado PROXY (con `proxy_protocol_v2_require_tls true` y ese listener alcanzable solo desde el
    proxy, nunca publicado, ni en el override de desarrollo: un cliente directo podría forjar el encabezado). El tope de conexiones es por
    listener: cada listener nuevo lleva su `max_connections` (guardián 2l). En 443, `ssl_verify_client optional`, obligatorio solo en
    `/recepcion` (los navegadores no llevan certificado), con `$ssl_client_verify` y el CN (`$ssl_client_s_dn`) pasados al backend en
    cabeceras que el proxy siempre sobrescribe, y el filtro 1 compara ese CN con el `{id_fisico}` de la ruta: un certificado válido de
    otro dispositivo no entra. (iv) **Clientes:** el nodo ESP32 carga certificado y llave (mbedTLS lo admite); que no revise las fechas del certificado del servidor
    (`docs/11 §4`) es un punto aparte, que sigue; la pasarela Milesight UG65 admite certificado de cliente en su cliente MQTT: su guía oficial
    (firmware V2.14, p. 34) dice «Self signed certificates: upload the custom CA certificates…, client Certificates… and secret key»;
    no declara la versión de TLS (verificado el 01/11/2026). (v) **Prueba:** en el banco, un
    certificado de otro dispositivo, uno vencido y uno ausente no entran; el legítimo publica. (vi) **Tope de conexiones, ya aplicado:**
    `max_connections 1200` por listener en el broker de la pila y del banco (1 000 nodos de `docs/14 §2.1` más pasarelas, backend, sonda
    y 20 % de holgura), con `ulimits nofile 4096` en el compose: el contenedor traía 1 024 descriptores y el tope no se habría alcanzado
    (lo encontró la revisión del 01/11); acota descriptores y memoria del contenedor; plantado en un broker desechable con `max_connections 3`: el cuarto y el quinto cliente
    fueron rechazados (`docs/16 §57`); guardián paso 2l. Por sí solo no frena a muchas direcciones distintas: eso lo acota el proxy (100
    conexiones por dirección) y lo cierra el certificado de cliente de (iii).

**Decisiones del 08/11/2026** (plan de la Etapa 4, versión 2, `docs/04 §8`). Diseño antes del código; cada punto dice en qué iteración
entra. Lo que aquí se marca «a fijar al implementar» es un detalle que el diseño propone y la prueba confirma.

58. **Paginación: keyset en las listas que crecen con el tiempo, desplazamiento con total en las chicas (RF-57, TT-42; iteración 1).**
    (i) **Por qué:** hoy las listas (`GET /condiciones`, `GET /cuarentena`) devuelven las últimas `limite` filas y no hay página siguiente.
    Paginar con `OFFSET n` obliga a la base a leer y descartar n filas (cada página cuesta más que la anterior) y, si entra una fila nueva
    entre dos páginas, la siguiente repite o salta una. (ii) **Keyset:** orden fijo `(tiempo, id)` descendente y la página siguiente con
    `WHERE (tiempo, id) < ($1, $2)`, comparación de filas que usa un índice con esas dos columnas (cada lista con el suyo, comprobado con
    `EXPLAIN` antes de dejarla). El cliente recibe un **cursor opaco** (las dos claves codificadas) y lo devuelve tal cual; el alcance por
    sitio sigue en el `WHERE` (punto 36), así que un cursor manipulado solo puede pedir otra posición de lo que la persona ya puede ver.
    Listas: cuarentena, condiciones, accesos, auditoría y eventos de un dispositivo (al 11/11/2026, hechas cuarentena, condiciones y
    eventos; accesos y auditoría, pendientes: sus rutas aún no existen). (iii) **Desplazamiento con total** (`LIMIT`, `OFFSET`
    y `count(*)`) en usuarios e inventario: crecen poco, se ordenan por nombre y quien mira quiere saber cuántos hay. El tope de `limite`
    de hoy se mantiene (al 11/11/2026, hecho en el inventario; usuarios, pendiente). (iv) **Prueba:** una fila insertada entre dos páginas
    no se repite ni se pierde (plantado con `OFFSET`: se repite); un cursor de otro sitio no trae nada (las dos, en `sesion-smoke.sh` desde
    el 11/11/2026, `docs/16 §61`).
59. **Consultas por petición acotadas y barrido de supervisión sin N+1 (B3; iteración 2).** (i) **El barrido** (`supervision.service.ts`)
    hace hoy una consulta para hallar los dispositivos caídos y, **por cada uno**, dos más (abrir la condición y escribir el evento): con
    una caída de red que silencia 1 000 equipos son 2 001 consultas en un barrido. Pasa a dos sentencias fijas: un `INSERT … SELECT … ON
    CONFLICT DO NOTHING RETURNING` que abre todas las condiciones de una vez (la misma guarda del índice único parcial que hoy) y un
    `INSERT` de los eventos desde `UNNEST` de lo que devolvió. (ii) **Guardia de «consultas por petición»:** un contador por petición
    (el `id_peticion` del punto 43, que se llevaría en `AsyncLocalStorage`) que en las pruebas falla si una ruta supera su
    presupuesto escrito (p. ej. la ficha, un número fijo que no crece con los canales); en producción solo se registra. (iii)
    **Asincronía medida:** `Promise.all` donde dos lecturas no dependen una de otra (la ficha pide dispositivo, condiciones y cuarentena) y
    cancelación con `AbortController` cuando el cliente se va; se mide el antes y el después en `docs/16`. (iv) **Prueba:** el barrido con
    1 000 caídos sembrados hace dos consultas, no 2 001 (plantado con el código de hoy).
60. **Errores del sistema y del navegador, en la base y sin datos personales (RNF-19, TT-45; iteración 1).** (i) **Backend:** un filtro
    global de excepciones de NestJS guarda en `error_sistema` cada error inesperado (las respuestas 5xx y las excepciones fuera de una
    petición): instante, origen, código, mensaje acotado, ruta normalizada sin parámetros de consulta, identificador de petición, versión y
    una **huella** (tipo, mensaje sin números ni identificadores y primer marco de la pila) para agruparlos. Los 4xx no son errores del
    sistema: no se guardan aquí. (ii) **Navegador:** el panel envía sus errores no atrapados (`error` y `unhandledrejection`) a
    `POST /errores-panel` (ruta prevista) con el mismo esquema; la ruta no exige sesión (un error de la pantalla de entrada también cuenta),
    acepta como mucho 4 KiB, exige el `Origin` del propio panel y tiene **límite de tasa** en el proxy y en el backend; no guarda la
    dirección IP ni el usuario. (iii) **Sin datos personales:** antes de guardar, el mensaje y la pila pasan por una sola función que
    reemplaza correos, direcciones IP y valores largos de aspecto aleatorio por marcadores (a fijar al implementar: la lista de patrones,
    con prueba por cada uno). (iv) **Condición `error_repetido`:** una misma huella que se repite sobre un umbral en una ventana corta abre
    una condición del sistema (como `broker_descarte`, punto 43) que se cierra sola al calmarse. Retención como la de `metrica_broker`. (v)
    **Prueba:** un error plantado cuyo mensaje lleva un correo queda guardado sin el correo; 1 000 envíos seguidos a la ruta del navegador
    dejan como mucho lo que permite el límite.
61. **Colector de recursos por cgroups, nunca con `docker.sock` (TT-45, HU-30; iteración 1).** (i) **Qué:** cada minuto, por servicio,
    memoria actual y techo, uso de CPU y E/S, leídos de los archivos de cgroups v2 (`memory.current`, `memory.max`, `cpu.stat`, `io.stat`),
    a una hypertable `metrica_recurso` con la retención de `metrica_broker`. Con ella, la pantalla «Estado del sistema» (P12, `docs/19 §4`)
    y la medición de RNF-17 salen de la base, no de un `docker stats` a mano. (ii) **Cómo:** el colector monta `/sys/fs/cgroup` **de solo
    lectura**. No monta el socket de Docker: quien habla con él puede lanzar un contenedor con el disco del anfitrión montado, lo que
    equivale a ser root en el anfitrión; un colector de métricas no necesita ese poder. Sin el socket, el servicio de cada cgroup se
    reconoce por su ruta: a fijar al implementar (candidato: un `cgroup_parent` propio por servicio en el compose), verificado en el
    servidor de prueba, que es donde importa la versión de cgroups. (iii) **Condiciones:** `memoria_alta` (el uso supera una fracción del
    techo durante varias muestras seguidas) y `respaldo_atrasado` (el último respaldo terminado tiene más de 26 h: el diario más un
    margen), con el mismo ciclo de las condiciones del sistema. La comprobación de `respaldo_atrasado` ya existe como guion
    (`plataforma/pruebas/guardia-respaldo.sh`, 17/11/2026; §9.5): el colector la corre y traduce su código de salida en abrir o cerrar la
    condición. (iv) **Prueba:** un servicio que reserva memoria hasta cerca de su techo abre `memoria_alta`; un respaldo detenido abre
    `respaldo_atrasado`.
62. **Baja de la cuenta por anonimización, no por borrado (RF-55, HU-28; iteración 0).** Borrar la fila de `usuario` rompería `evento`,
    `acceso` y la auditoría, que la referencian, y desactivarla sin más conservaría datos personales sin un fin. Se reemplazan nombre y
    correo por marcadores derivados del id, se invalida el hash, se revocan las sesiones y se marca `anonimizado_en`; la fila queda para que
    lo enlazado siga cuadrando sin datos de nadie. Detalle, reglas (el último administrador del sistema no puede darse de baja) y prueba:
    `docs/20 §11`; qué queda en `acceso` y en los respaldos, y por cuánto tiempo: `docs/21 §2`.
63. **Backend en ES modules: hecho el 11/11/2026 (TT-47), adelantado de la iteración 2.** Hasta entonces el backend compilaba a CommonJS
    (`module` `node16` sin `"type": "module"`). Motivo del adelanto: `@nestjs/config` 12 se publica solo como ES module y su actualización
    (PR #15 de Dependabot) no compilaba (TS1479: un archivo CommonJS no puede importar un ES module); es también la puerta a NestJS 12.
    Qué cambió: `"type": "module"` en `package.json`; `module` y `moduleResolution` en `nodenext`; las 360 importaciones relativas con su
    extensión `.js`; `__dirname` → `import.meta.dirname`; la zona UTC en un módulo propio (`zona-utc.ts`), importado primero, porque en
    ES modules las importaciones se evalúan antes que el cuerpo del archivo; las pruebas unitarias de Jest a vitest (la versión del panel)
    y el emulador de ts-node a tsx. Los decoradores y su metadata siguen igual (`nest build` compila con tsc). Fue un bloque solo, sin
    funcionalidad mezclada; verificación y cifras antes y después en `docs/16 §60`.
64. **Perfiles con roles fijos y la matriz en el código (HU-26; iteración 0).** Cinco perfiles —administrador del sistema, administrador
    de sitio, investigador, operador técnico y consulta— y el invitado como vista pública por enlace (punto 6). Roles fijos, no editables:
    un editor de permisos sería otra interfaz que diseñar y probar sin un caso que lo pida, y la matriz fija se prueba entera (cada celda,
    un caso del paso 4b). La tabla vive en `permitir()` (punto 36, `docs/20 §5`) y el panel la recibe, no la copia: el frontend oculta, el
    backend decide. Cambia una decisión anterior: **exportar** deja de ser solo del administrador y pasa a administrador de sitio e
    investigador (los datos crudos siguen sin ser públicos, punto 6). Matriz completa: `docs/20 §6`.
65. **Tablero v2: contrato de la API y estado visual en el servidor (diseñado el 11/11/2026; iteración 1).** Las rutas nuevas
    (`GET /sitios` (Etapa 4), `/sitios/{id}/resumen`, `/sitios/{id}/ahora`, `/sitios/{id}/historico`, `/sitios/{id}/actividad`, `/dispositivos/{id}/historico`,
    `/dispositivos/{id}/eventos`, `/cuarentena/detectados`, `PATCH /dispositivos/{id}`, `PUT /canales/{id}/reglas` (Etapa 4),
    `POST /dispositivos/lote` (Etapa 4), `/preferencias`, `/sesiones`) y los cambios compatibles (mínimo y máximo por cubo; filtros, paginación,
    `estado_visual` y `entrega` en el inventario) están en `docs/19 §4` (tablero v2, I) con el perfil que usa cada una (`docs/20 §6`).
    Decisiones: (i) **ninguna respuesta cambia de forma:** los totales (`X-Total`) y los cursores (`X-Siguiente`) van en cabeceras y los
    campos nuevos se suman; así los humos y el panel anterior siguen valiendo mientras se construye. (ii) **El estado visual de cinco
    valores (cuatro cuando se diseñó, el 11/11/2026; el quinto, `esperando`, desde el 18/11/2026: punto 68) se calcula también en SQL** (la regla de `docs/19 §2`) para filtrar y paginar en el servidor; el panel conserva su función
    para recalcular en vivo, y una prueba comprueba que coinciden: dos implementaciones de una sola regla escrita, probadas entre sí.
    (iii) **El resumen del sitio es una consulta por petición**, no una tabla materializada: con decenas de dispositivos y los cubos de la
    resolución del rango cuesta milisegundos (se mide como `docs/16 §52`); un agregado por tarea queda para cuando la medición lo pida.
    (iv) **El lote de alta es una sola transacción:** validación completa en memoria con las mismas funciones del alta de a uno, una inserción
    con `UNNEST` en una transacción, credenciales generadas y devueltas una sola vez, tope de 500 filas y límite de tasa (`docs/11 §4`);
    hasta el 15/11/2026 las filas rechazadas no bloqueaban a las válidas; desde entonces las que no entran no se envían y, si al confirmar
    el plan cambió, 409 y nada se crea (punto 67); desde el 13/11/2026 cada credencial se resume con SHA-256
    (`docs/11 §4`) y crear 500 tarda ≈ 0,1 s por la vía http y ≈ 0,4 s por la mqtt, no ≈ 70 s (`docs/16 §61` y §65). (v) `evento.usuario_id` (nulo = el sistema) es la
    fuente de «quién lo hizo» (HU-11); la retención de `evento` no cambia. (vi) **Retardo de activación** (RF-14): el filtro alertar abre
    la condición de umbral solo cuando la medición lleva al menos `retardo_s` fuera de la banda (0 = como hoy); desde cuándo está fuera
    se guarda por canal en la base, no en memoria, para que sobreviva a un reinicio. (vii) **Entrega** (HU-15) = tramas recibidas en la
    ventana ÷ esperadas (ventana ÷ intervalo esperado), acotada a 100 %; nula si el dispositivo no está activo, si espera su primera trama (punto 68) o si en la ventana no cabe una trama esperada completa (así, sin tramas retenidas no se inventa); 0 % si esperaba y no llegó nada.
    (viii) **«Ahora» (`GET /sitios/{id}/ahora`, tablero v3, `docs/19 §4` L3 y L6; 13/11/2026):** lo que mide cada dispositivo que reporta
    (estado visual normal o alerta, la regla de (ii)) con como mucho tres consultas por petición, ninguna por fila: una para los
    dispositivos, los conteos, la página ordenada (alerta primero, después zona y nombre; `limite` de 1 a 60) y el resumen por magnitud,
    calculado en la base sobre la última lectura de cada canal de los que reportan (solo lecturas con menos de dos intervalos esperados del
    dispositivo: una vieja no entra a un promedio de «ahora»; una fila por magnitud, corrección del 13/11/2026: antes viajaban al proceso
    los canales de todo el sitio aunque se pidiera una tarjeta); otra, solo si la página trae dispositivos, para los canales **de la
    página** con su última lectura (la misma subconsulta que la ficha), de donde salen los tres de cada tarjeta (lo medido primero, la
    salud del equipo —`bateria`, `tension`, `rssi`— al final); y, solo con `tendencia=si` y algún canal mostrado, una tercera con
    `canal_id = ANY($1)` y cota de 24 h para los promedios por hora. **La tendencia tiene topes** (13/11/2026, `docs/11 §4`): una conexión
    propia con `SET statement_timeout` de 2 s (`RESET` al soltarla, como la exportación) y como mucho dos cálculos a la vez en el proceso;
    si vence el tiempo o no hay cupo, la ruta responde igual, sin tendencia. La respuesta dice siempre `tendencia: true|false` (false si no
    se pidió o si se omitió) y `chispa` solo va con `true`. Las pruebas unitarias cuentan las consultas con 1, 60 y 2 000 dispositivos,
    con cero canales y con la tendencia omitida. Los avisos `medicion`, `visto` y `condicion` del canal en vivo suman `sitio_id`, del
    mismo mapa en memoria que filtra el canal por sitio (`docs/20 §3`), que se pone al día al abrir un flujo, con un dispositivo
    desconocido y, desde el 13/11/2026, en cada latido (como mucho una recarga cada 5 s); quién recibe qué no cambia. Medido con 120 y
    con 2 000 fuentes en `docs/16 §66`.
66. **El promedio del sitio es el de sus dispositivos (`docs/19 §4`, M; 14/11/2026).** `GET /sitios/{id}/historico` (Etapa 4) ya no
    promedia todas las lecturas de cada tramo: cada dispositivo aporta un valor, el promedio de sus lecturas del tramo o, si no reportó
    en él, su última lectura mientras siga vigente al empezar el tramo; la banda es entre dispositivos y `n`, cuántos aportan. La regla
    de vigencia (menos de dos intervalos esperados del dispositivo, estricta) tiene una sola casa, `sqlLecturaVigente` de
    `consulta/tablero.ts`, que usan «Ahora» (con el reloj de la base) y esta consulta (`SQL_HISTORICO_SITIO`, en el mismo archivo). Una
    consulta en la base, en una conexión propia con 5 s de tiempo máximo (503 si lo excede; la conexión vuelve sin el tope o se destruye) y
    como mucho dos a la vez en el proceso (las demás esperan en fila, hasta doce; llena, 503), para no dejar sin conexiones a la recepción.
    Medido antes y después con 120 y 2 000 dispositivos en `docs/16 §68`: el umbral relativo de 1,5 veces que traía `docs/19` M6 se cumplía en 4 de 8
    mediciones y se reemplazó por uno absoluto (ninguna petición sobre 3 s; el refresco en vivo de la pestaña, bajo la décima parte de su
    período), que las ocho cumplen; la más lenta, 1 088 ms.
67. **Alta masiva: plan por fila, todo o nada y reintento (`docs/19 §4`, N; 15/11/2026).** `POST /dispositivos/lote?modo=validar|crear`
    (Etapa 4) responde `{leidas, validas, existentes, rechazadas, con_aviso, huella, filas}` (validas + existentes + rechazadas = leidas;
    `con_aviso` cuenta las filas con avisos, que desde el 19/11/2026 son solo las que entran: punto viii) y cada fila suma, a lo que ya traía (`n, id_fisico, resultado, motivo, id, credencial, topico`: ninguna
    respuesta cambia de forma, punto 65 i), `interpretada` (lo que se creará: identificador normalizado, nombre, sitio, zona y su id, vía,
    formato resuelto, intervalo, canales con nombre y unidad, pasarela y su id, decodificador y tópico; `null` si no entra o ya existe),
    `por_defecto`, `avisos` y `motivos` (listas de `{campo, texto}`; `motivo` es la unión de `motivos`). Decisiones: (i) **`n` lo manda el
    cliente** (la fila del origen) y el servidor exige un entero positivo, único y creciente, y lo devuelve tal cual. (ii) **Una sola
    función decide, dos veces:** `validarLote` (que usa `validarAlta`, la del alta de a uno) calcula la vista previa y vuelve a calcular en
    la creación, con los catálogos leídos una vez (cinco consultas, ninguna por fila). (iii) **La huella** es el SHA-256 de la forma
    canónica (JSON con las claves ordenadas) de `[n, interpretada]` de las filas que entran, en orden: la creación, que recibe solo las
    confirmadas, da la misma si nada cambió, y otra si una fila dejó de entrar, empezó a entrar o crearía otra cosa. (iv) **Todo o nada:**
    `modo=crear` exige la `huella` y la cabecera `Idempotency-Key` (de 16 a 128 caracteres, la genera el cliente); recalcula dentro del
    candado de «una creación a la vez» y, si la huella difiere **o alguna fila no entra o ya existe** (todo o nada al pie de la letra;
    revisión del 15/11/2026), 409 `codigo: plan_cambio` con el plan nuevo en `plan` y nada creado; otra creación en curso es 409
    `codigo: lote_en_curso`; el choque que solo ve la base (23505, el formato de la pasarela que cambió: `fk_dispositivo_pasarela_formato`,
    o una pasarela que ya no está activa: se bloquean `FOR SHARE` dentro de la transacción) deshace la transacción, recalcula y responde
    también `plan_cambio`. Un COMMIT que responde con error **destruye su conexión** (no vuelve al grupo con una transacción quizá abierta),
    pide a la base terminar el proceso que la llevaba y espera a que termine (así un COMMIT en vuelo ya se aplicó o ya no puede
    aplicarse), y recién entonces busca por otra conexión los `id` que devolvió el INSERT de este lote: si están todos, el lote está
    creado; si no está ninguno, se borra del broker lo que se alcanzó a crear y responde con `codigo: nada_creado`; si están algunos, el
    proceso no terminó a tiempo o la consulta falla, 503 `codigo: lote_incierto` con el remedio y sin tocar el broker: si el lote no quedó,
    sus usuarios del broker quedan sin dispositivo y el registro del backend los lista para borrarlos con `pruebas/broker-cliente.sh
    --borrar` (repetir la creación no los limpia de inmediato; según el código de `crearLote`, el broker rechaza un usuario que ya existe, se borra esa tanda y la creación falla con
    409; la siguiente ya entra). Códigos nuevos de esta ruta, aditivos: `cuerpo_invalido` (400, con `message` como lista de motivos),
    `demasiadas_filas` (413), `demasiadas_peticiones` con `reintentar_en_s` (429), `nada_creado` (500, 502 o 503 definitivos) y
    `lote_incierto` (503); y `texto_libre` en cada columna de la plantilla.
    (v) **Reintento:** la respuesta de una creación que creó algo se guarda por persona y llave durante 2 minutos en la memoria del proceso,
    con los sitios de lo creado (topes: 200 entradas, 3 por persona y 16 MiB de JSON en bytes UTF-8; en memoria ocupa ≈ 2 veces su JSON, medido, así que el almacén lleno ronda
    32 MiB, ≈ 6 % de los 512 MiB del backend; llena, primero las vencidas, después las de esa persona y después las más antiguas); la misma llave con el mismo cuerpo
    devuelve esa respuesta sin crear nada, con un cupo propio de 10 por minuto y solo si la persona conserva «escribir» en esos sitios; con
    otro cuerpo, 422 `codigo: llave_reutilizada`. La tasa de los lotes va antes de firmar el cuerpo. Vale con una instancia, como el candado
    (`docs/11 §4`). (vi) **Topes:** cada columna tiene el suyo (el de `validarAlta` donde existe y 80 donde no; dentro de `canales`, 16 para
    la unidad); solo columnas de la plantilla; una celda que pasa su tope, que no es texto ni número, que trae un carácter de control o un
    sustituto suelto, o que fuera de `nombre` y `zona` no es ASCII imprimible (sin `"` ni `\`), es 400 con su fila. El tope del cuerpo es el
    peor caso **medido** de lo que se acepta con 500 filas llenas, en el JSON tal como lo escribe `JSON.stringify` (el del panel; un cuerpo con sangría, números con relleno o escapes innecesarios pesa más y recibe 413 del lector) (`MAX_BYTES_LOTE`, 1 147 904 bytes), el mismo en el lector de JSON, en la
    plantilla y en el `location` del lote del proxy; ese tope es solo de `POST` a esa ruta (las demás, 100 KiB; en el proxy, 128 KiB), y en
    esa ruta una petición sin la cookie de sesión ni `X-Clave-Admin` es 401 antes de leer el cuerpo. Los 413 del proxy salen en JSON. (vii) `GET /dispositivos/lote/plantilla`
    publica columnas, topes, `max_filas`, `max_bytes` y separadores (la acción «escribir»); `GET /magnitudes`, el catálogo, a cualquier
    sesión (`docs/20 §6`). Probado con la falla plantada y medido en `docs/16 §71`. (viii) **Sin fricción (`docs/19 §4`, S; 19/11/2026),
    todo aditivo:** la respuesta suma `zonas_por_nombre` (las zonas escritas por su nombre en las filas que entran, con el sitio por su
    nombre y cuántas filas; ya no es un aviso por fila) y cada fila que entra, `legible` (dónde, el resumen y cada campo como se leen, fuera de
    la huella); solo las filas que entran traen avisos. El `texto` de avisos y motivos va en palabras para personas (`campo` sigue nombrando
    la columna); `validarAlta` conserva los textos de la API del alta de a uno, y el lote los traduce. En `canales`, la unidad se acepta como
    la del catálogo o con una escritura común de la misma (`alta/unidades.ts`, la única tabla: «°C», «ºC», «C» o «degC» por `Cel`; «%» por
    la unidad porcentual de la magnitud), que se guarda como la del catálogo, con aviso; otra unidad no entra ni se convierte. Por eso `canales`
    admite también «°» y «º», y en las columnas de códigos el tope se cuenta en bytes UTF-8: el peor caso y `MAX_BYTES_LOTE` no cambian. La
    plantilla suma `rotulo` y `simbolos` en cada columna, y los 400 de una celda dicen «fila N, Rótulo: …» con las palabras del panel. En
    `modo=crear`, cada fila creada trae `destino`, a dónde envía según su vía (el tópico MQTT, `POST /recepcion/{id_fisico}` o «por su
    pasarela <id_fisico>»), que es la cuarta columna del archivo de credenciales del panel.
68. **Esperando primera trama y «en servicio desde» (`docs/19 §2` y §4, P; 18/11/2026; migración 26).** Un equipo dado de alta que nunca
    envió una trama se mostraba «Normal» y el supervisor no lo veía: la consulta de caídos exige `visto_por_ultima_vez`. Decidido: (i)
    `dispositivo.en_servicio_desde`, el instante desde el cual se espera que reporte: nace con el alta (`DEFAULT now()`, también en el alta
    masiva) y `PATCH /dispositivos/{id}` lo pone en `now()` cuando el estado pasa de `mantenimiento` a `activo`, en la misma transacción y
    bajo el mismo bloqueo de fila; (ii) `sitio.espera_primera_trama_h`, el plazo de la primera trama (1 a 2 160 horas, 168 por omisión: un
    alta masiva suele ir días antes de instalar). El **barrido** (§4) hace, en este orden: (1) **caídos**: activos con fila en
    `estado_dispositivo` cuyo `greatest(visto_por_ultima_vez, en_servicio_desde)` es anterior a 2 × intervalo esperado (volver de
    mantenimiento con la última trama vieja ya no abre una alarma en el primer barrido); (2) **nunca reportaron**: activos sin fila en
    `estado_dispositivo` cuyo `en_servicio_desde` + plazo del sitio ya pasó; abre `sin_comunicacion` con el evento
    `{tipo, nunca_reporto: true, en_servicio_desde, espera_primera_trama_h}`; el `INSERT` vuelve a mirar, en la misma sentencia, que siga
    activo, sin fila de estado y vencido, y toma el plazo y la fecha del evento de lo que ve en ese momento, no de la búsqueda; con las instantáneas de
    lectura confirmada, una primera trama confirmada justo entre la búsqueda y la apertura puede no verse todavía y la condición se abre igual:
    la cierra el paso (3) en el barrido siguiente, o `marcarVivo` si la trama llega después. La condición y su evento son **una sola
    sentencia** (CTE: si el proceso muere a mitad no queda una sin el otro; también en el paso (1), en `abrirTope` y en `abrirRelojDesviado`); (3) **red de seguridad**: cierra la
    `sin_comunicacion` abierta de quien ya no está callado por la misma regla (ya envió y está dentro de su intervalo contado desde
    `en_servicio_desde`, o nunca envió y su plazo aún no vence: volvió de mantenimiento o se alargó el plazo), ahora **con su evento**
    `condicion_cerrada` `{tipo, por: 'barrido', motivo}` (el motivo dice por qué cerró: comunicación restablecida, de vuelta en servicio o de
    vuelta dentro del plazo de la primera trama), que antes no dejaba; (4) **mantenimiento** (RF-22): **un equipo en mantenimiento no abre ninguna condición**
    (aunque siga entregando tramas) **ni conserva las que tenía**. Las aperturas del supervisor (los pasos (1) y (2), `abrirTope` y
    `abrirRelojDesviado`) son una sentencia con su evento que solo abre a un equipo `activo`, sin evento ni aviso si no abrió, y el filtro
    de alertas no abre umbrales (`alertas.service.ts`: `enMantenimiento`, que sale del estado leído al empezar la trama). `PATCH
    /dispositivos/{id}` que pasa un equipo a `mantenimiento` cierra, en la misma transacción que el cambio, **todas** sus condiciones
    abiertas, como la baja, con un evento `condicion_cerrada` por cada una (`{tipo, condicion_id, por: 'mantenimiento'}`, con la persona), y
    avisa al canal en vivo de cada cierre **después del COMMIT** (la baja también). El bloqueo de fila de `dispositivo` serializa el PATCH
    contra otros PATCH, no contra quien abre condiciones: la única que puede quedar abierta en mantenimiento es la de una trama en vuelo que
    leyó `activo` antes del cambio, y el barrido (este paso (4)) cierra, con su evento, toda condición abierta de un equipo en mantenimiento,
    que ya la tuviera por datos anteriores, por un cambio hecho sin la API o por esa trama. El paso (3) cierra solo a los equipos `activo`. Una abierta a la vez por dispositivo: el índice único parcial de
    siempre (`condicion_abierta_unica`), así que dos barridos a la vez no la abren dos veces. La primera trama la cierra por el camino de
    siempre: el filtro 6 crea la fila de `estado_dispositivo` y en seguida `marcarVivo` cierra la abierta (probado contra una base real).
    (iii) **La regla del estado visual** suma «Esperando primera trama» (`esperando`) y tiene tres implementaciones (SQL, TypeScript del
    servidor y del panel) probadas con una sola tabla de casos. (iv) **Entrega:** las tramas esperadas se cuentan desde
    `en_servicio_desde` (antes, `creado_en`); para quien espera, nula. (v) **Salud del sitio:** quien espera no es supervisado todavía
    (no entra en el denominador). (vi) **El plazo** se lee y se fija en `GET`/`PUT /sitios/{id}/espera-primera-trama` con la acción nueva
    `ajustes` (administrador de sitio y del sistema, `docs/20 §6`), bloqueo optimista por valor (`anterior`; 409 `codigo: espera_cambio`) y
    el evento `espera_primera_trama` con quién lo fijó. Con `GET …?propuesto=<h>` (mismos permisos y aislamiento; entero de 1 a 2 160 o 400) la respuesta suma `afectados`: cuántos equipos activos del sitio que nunca enviaron una trama, sin una condición de falta de comunicación abierta, están hoy dentro de su plazo y con el propuesto quedarían vencidos (un aviso para quien acorta el plazo, no una garantía: el conteo puede cambiar antes de guardar). (`docs/16 §86`). (vii) **Cambio del contrato de la API:** el estado visual `esperando`, la `entrega`
    nula de quien espera y los campos `en_servicio_desde` y `espera_hasta` del inventario y de la ficha son un cambio del contrato de
    `GET /dispositivos` y `GET /dispositivos/{id}` (campos y un valor nuevos; `openapi.json`), no una vista nueva. Probado con la falla plantada en `docs/16 §85`.
69. **Catálogo editable: magnitudes, umbral sugerido, alias y recetas de decodificación (TT-12; diseñado el 20/11/2026, antes del código;
    migración 27, aplicada el 23/11/2026, `docs/08 §8`; pantalla «Catálogo», `docs/19 §4`, T; el código, por bloques).** Hasta aquí el catálogo `magnitud` solo se leía
    (`GET /magnitudes`) y se cambiaba por migración, y el mapa de claves y el perfil de decodificación vivían en el código (punto 47).
    TT-12 pide un catálogo con la unidad canónica, el rango válido y la condición de disparo de cada magnitud (`docs/04`, sus criterios).
    Decisiones:
    (i) **Quién edita.** Leer el catálogo: cualquier sesión (el alta de a uno y por lote lo necesitan). Escribirlo: la acción `sistema`,
    solo el administrador del sistema (`permitirGlobal`, `sesion/permisos.ts`), porque el catálogo no es de ningún sitio y un cambio rige
    para todos. La matriz, en `docs/20 §6`.
    (ii) **Qué es inmutable.** El código de una magnitud: lo citan canales, reglas, enlaces públicos y la exportación. La unidad canónica
    se elige al crear la magnitud, de una lista cerrada (`docs/08 §8`), y después no cambia: la medición guarda su unidad como foto
    (`docs/08 §7`), pero una misma serie quedaría con valores en dos unidades, y los umbrales y calibraciones de sus canales dejarían de
    significar lo que se escribió. **En este corte no se borra ninguna magnitud:** las 10 tienen canales; las sembradas volverían a
    aparecer al reaplicar sus migraciones (`ON CONFLICT DO NOTHING`); y un enlace público podría quedar apuntando a una que no existe.
    Crear magnitudes, sí, siempre con los dos extremos del rango: la migración 27 exige que no sean nulos (las 10 sembradas
    los traen), y así el `CHECK` de los sugeridos compara siempre contra un rango cierto (`docs/08 §8`).
    (iii) **El rango, su bloqueo y su aviso.** Cambiar el rango cambia qué acepta el filtro 3 desde ese momento; lo guardado no se toca.
    La recepción lee la unidad y el rango de la base con cada lectura (`buscarCanal`, `recepcion/recepcion.service.ts`): el rango nuevo
    rige al instante en todas las instancias, sin caché. Achicarlo se **bloquea** (409 con la lista) si deja fuera una regla o una calibración
    existentes (los sugeridos son de la misma magnitud que se edita: uno que quede fuera del rango final es 400 en su campo; la calibración se
    revisa solo al achicar, no al guardarla; corregido tras la revisión del 23/11/2026), y antes de guardar se **avisa**: una consulta de impacto, que no guarda nada, dice cuántas mediciones de
    los últimos 7 días y de cuántos canales habrían quedado fuera, como el aviso de a cuántos equipos afecta acortar el plazo de la primera
    trama (punto 68 vi). El cambio lleva bloqueo optimista por `actualizado_en` (como la calibración, migración 21) y toma `FOR UPDATE`
    de la magnitud; guardar las reglas de un canal toma `FOR SHARE` de la suya, para que una regla nueva y un rango más chico no se crucen.
    (iv) **El umbral sugerido rellena el editor; no crea reglas en el alta.** Cada magnitud puede guardar un umbral alto, uno bajo y una
    histéresis sugeridos (nulos hasta que se fijen). En el editor de reglas del canal (P6), «Usar el sugerido» copia esos valores al
    formulario y la regla se guarda como cualquier otra, con su evento y la persona que la guardó. Se descartó crear la regla en el alta:
    abriría alarmas con la primera trama sin que nadie las pidiera, obligaría a tocar la transacción del alta masiva y su vista previa
    (punto 67), y un sugerido válido para la base podría ser una regla que `erroresDeRegla` rechaza. Por eso el sugerido se valida al
    guardarlo con esa misma función (`alta/configuracion.dto.ts`) y el rango de la magnitud. Las reglas existentes no cambian nunca por un
    sugerido. Así cada magnitud declara su condición de disparo (criterio de TT-12) y RF-14 sigue igual: la que rige es la del canal, con
    su histéresis como condición de restauración.
    (v) **Los alias se leen con cada trama, sin memoria.** Llegan en la misma consulta que ya busca el dispositivo en cada trama
    (`buscarDispositivo`, `recepcion/recepcion.service.ts`), solo cuando su formato es `milesight` o `chirpstack`, y el adaptador recibe
    el resolvedor en el contexto de la trama, no inyectado al arrancar (el `RESOLVER_CLAVE` de antes; hecho el 23/11/2026, `docs/16 §97`). Un alias nuevo vale desde la trama siguiente
    en todas las instancias y el backend sigue sin estado (§9.2). Se descartó un mapa en memoria recargado con `LISTEN/NOTIFY` y cada
    60 s: pedía una conexión dedicada por instancia (el grupo de la aplicación tiene 5), su reconexión y una ventana en la que dos
    instancias resolverían distinto. Reglas: una clave apunta a una sola magnitud en todo el catálogo, en minúsculas, con la forma y sin
    las claves reservadas de `docs/08 §8`; el valor se espera en la unidad canónica, como hoy. Quitar un alias lo hace una función acotada
    del dueño (punto ix), y vale desde la trama siguiente: las tramas que traen esa clave dejan de reconocerla (con todos quitados, «ninguna
    clave conocida»). La API no lo impide; la pantalla del bloque 6 lo advierte antes de guardar. Los alias son de los formatos de pasarela: SenML no los usa.
    (vi) **Recetas de decodificación declarativas.** Es lo que el punto 47 (ii) llamaba «perfil de decodificación»; cambia de nombre
    porque «perfil» ya nombra los roles de las personas (punto 64). Una receta escrita como código (un guion que el servidor ejecutara)
    sería una puerta de ejecución remota en manos de quien edita el catálogo. Por eso la receta es **solo dato**: el largo exacto de la
    trama y hasta 32 campos, cada uno con su magnitud, su desplazamiento, su tipo (entero de 8, 16 o 32 bits, con o sin signo; los de 16
    y 32, en orden *big-endian* o *little-endian*) y tres enteros: **valor = (crudo + sumar_antes) × multiplicar_por ÷ dividir_por**,
    en ese orden (el esquema, en `docs/08 §8`). Sin expresiones, bucles ni condiciones. El intérprete comprueba los límites antes de cada
    lectura, exige que cada factor sea un número finito, trata una receta sin campos como trama malformada y convierte cualquier error
    interno en `TramaMalformada`: un error imprevisto por el tópico de una pasarela deja al nodo sin marcar vivo (`sinIdentidad`, en
    `recepcion/recepcion.service.ts`), y una receta mal escrita no debe poder causar eso. La receta viaja en la misma consulta del nodo
    (un `LEFT JOIN LATERAL` solo si el nodo tiene receta, con sus columnas al final), sin caché: un cambio rige al instante en todas las
    instancias. Antes de retirar la función actual (`recepcion/adaptadores/perfiles.ts`), una prueba la congela y compara: la misma salida
    para la captura real (02 00 00 00 8f 07 18 19 98 af → 18,16 °C; 65,52 %; 3,75 V) y para todos los valores de 8 y 16 bits, con
    igualdad estricta; los textos de error que hoy prueba C-89 (`docs/16`) se conservan.
    (vii) **Escritura única y «reemplazar por».** Una receta no se edita ni se borra. Corregirla es crear otra (`…-v2`) y usar
    «reemplazar por», que mueve todos los dispositivos de una a la otra en una sola transacción, con su evento (los dados de baja no se mueven;
    si la nueva tiene otro largo o lee magnitudes que la anterior no leía, la respuesta lo avisa y no lo impide: el firmware y la receta pueden
    cambiar juntos; revisión del 23/11/2026). **La receta y sus campos
    se crean juntos, una sola vez,** por `fn_crear_receta`, una función del dueño (una transacción; exige al menos un campo y rechaza un
    código que ya existe): la aplicación no tiene `INSERT` directo en `receta_decodificacion` ni en `receta_campo`, así que una receta en
    uso no puede ganar campos después. «Reemplazar por» no necesita función: cambia `dispositivo.decodificador`, que la aplicación ya
    actualiza, y escribe su `evento`. Así una trama guardada
    nunca cambia de significado (`docs/08 §7`, foto por valor), y la trama cruda sigue disponible para re-decodificar con la receta nueva.
    Además, `decodificador` entra a `PATCH /dispositivos/{id}` (hoy no lo admite: `alta/configuracion.dto.ts`), para reasignar un
    equipo solo. La lista de recetas del alta de a uno, del lote y de la ayuda de la plantilla sale de la base, no de una lista del código
    ni de un `enum` del OpenAPI; la violación de la clave foránea nueva (23503) se traduce a 400 en el alta; el lote valida contra las recetas que leyó en su catálogo, y como
    una receta no se borra, una que pasó la validación no puede faltar al crear (no hace falta `plan_cambio` para eso; hecho el 23/11/2026,
    `docs/16 §99`).
    (viii) **Probar sin guardar.** Una ruta recibe la definición de una receta y unos bytes, en hexadecimal o en base64, y devuelve las
    lecturas o el motivo por el que no se entienden, sin tocar la base; el panel la usa mientras se escribe la receta. Valida la receta
    con **el mismo validador que crearla** (forma del código, largo de 1 a 255, de 1 a 32 campos, cada uno dentro del largo, factores y
    `sumar_antes` en sus cotas), y los bytes deben medir exactamente `largo_bytes` (como mucho 255); lleva tope de cuerpo y la acción
    `sistema`. Así lo que se prueba es lo que se podría guardar, y la ruta no sirve para mandarle al intérprete algo más grande.
    (ix) **Permisos: la aplicación sigue sin `DELETE`.** Ninguna tabla le da `DELETE` (migración 14; lo vigila el guardián). Lo que
    haya que borrar, y la receta con sus campos (vii), pasa por funciones del dueño, `SECURITY DEFINER` y acotadas, como
    `fn_quitar_reglas` (migración 23): con `SET search_path = public, pg_temp`, `REVOKE EXECUTE … FROM PUBLIC` y `GRANT EXECUTE` solo a
    `plataforma_app`. El `UPDATE` de `magnitud`, solo por columnas: nunca `codigo` ni `unidad_canonica` (`docs/08 §8`). Tres guardianes
    cambiaron con la migración 27: el chequeo 14 de `verificar-todo.sh` (antes exigía que la aplicación no insertara en `magnitud`;
    ahora, que no cambie su código ni su unidad canónica), el chequeo 17 (acepta el `CHECK` o la clave foránea que lo reemplaza) y
    `pruebas/base-rol-app.sh` (planta cambiar la unidad canónica, insertar una receta sin su función y borrar un alias); el chequeo 27 y
    `db/pruebas/catalogo-editable.sql` (`docs/16 §95`) son nuevos.
    (x) **El registro del autor.** La actividad de P14 es por sitio y el catálogo no es de ningún sitio: cada cambio deja, en la misma
    transacción, un `evento` `catalogo_cambio` con `dispositivo_id` nulo, la persona en `usuario_id` y `{objeto, codigo, antes, despues}`.
    (xi) **Fuera de este corte, declarado:** borrar magnitudes y recetas; recargar alias con `LISTEN/NOTIFY`; crear reglas en el alta;
    aceptar al recibir una unidad distinta de la canónica (°F para temperatura) y unidades de visualización por magnitud (la preferencia
    de cada persona, °C o °F, ya existe: `docs/19 §4`, H); alias para SenML; campos de bits, largo variable, recetas por puerto (`fPort`)
    y fórmulas no lineales. Quedan como trabajo futuro.
    (xii) **Rutas** (`docs/20 §6`): el catálogo suma a cada magnitud el rango, los sugeridos y los alias (`GET /magnitudes`, aditivo);
    **los conteos de uso** (en cuántos canales se usa cada magnitud y en cuántos equipos cada receta) se calculan sobre todos los sitios,
    así que solo los recibe quien tiene la acción `sistema`, por la misma razón que el impacto de un rango; las demás sesiones reciben el
    catálogo y las recetas sin conteos. Se agregan crear y cambiar una magnitud, el impacto de un rango propuesto, listar y crear recetas,
    probar una receta y reemplazar una por otra. **Lo que decide si está bien:** la equivalencia de (vi); el banco LoRaWAN y el puente sin
    cambios; el p95 de la recepción no empeora con la consulta ampliada (medido); y las fallas plantadas: un campo que no cabe en el
    largo, un alias repetido, un rango que deja fuera un umbral, un operador técnico que escribe el catálogo (403) y, con dos instancias,
    un alias creado en una que vale en la otra desde la trama siguiente.
70. **El identificador de cliente del broker es el usuario (`use_username_as_clientid`)** (decidido y hecho el 25/11/2026; se
    detectó al revisar el diseño; `docs/11 §7`, amenaza A10; `docs/16 §102`). **Problema:** MQTT asocia la sesión al identificador de
    cliente que elige quien se conecta, y el backend recibe con una sesión persistente de identificador conocido (`backend`, §4.1).
    Con la credencial de un solo equipo, cualquiera podía conectarse con ese identificador: heredaba la suscripción a `sitio/#` y la
    cola (leía la telemetría de todos los sitios), expulsaba al backend y, con sesión limpia, le borraba la cola; peleando por el
    identificador se perdía cerca de la mitad de los mensajes (medido en un broker desechable con la configuración del proyecto).
    **Opciones medidas:** (a) `use_username_as_clientid true` en el listener: el broker reemplaza el identificador por el usuario
    («it is possible to prevent one client disconnecting another by using the same clientid», `mosquitto.conf(5)`,
    https://mosquitto.org/man/mosquitto-conf-5.html, consultado el 25/11/2026: vale por listener, «not reloaded on reload signal»); cierra los tres ataques.
    (b) `publishClientReceive '#' deny` en el rol del dispositivo: sola, cambia la fuga por pérdida (el atacante no recibe,
    pero la cola igual se entrega a su conexión y se descarta). (c) Atar el identificador del cliente `backend` en el plugin: no
    reserva el identificador frente a otros usuarios. **Decisión:** (a) como control y (b), también en el rol `pasarela`, como
    defensa en profundidad. **Consecuencias:** el broker rechaza a quien conecta sin usuario (ya lo hacía `allow_anonymous false`);
    `MQTT_CLIENT_ID` queda sin efecto con el broker del servidor (§6); dos conexiones con el mismo usuario se expulsan entre sí, así que una réplica del backend
    necesita su propio usuario (§6, «Escalado»), y si una pasarela o un puente abrieran más de una conexión con la misma credencial,
    se expulsarían entre sí; ningún guion se conecta con la credencial de otro para probarla (`pruebas/publicar.sh` sí publica como el equipo que se
    le indica, a propósito, y advierte que lo expulsa si está conectado): `verificar_clave` (`pruebas/lib-dynsec.sh`) la compara con el resumen del
    archivo del plugin, y los guiones administran como `admin-guiones` (rol `admin`, la misma clave del administrador, creado por
    `broker-inicializar.sh`), no con la conexión de administración del backend. El firmware y la sonda ya usaban identificador = usuario.
    El banco de pruebas **no** lleva la opción, declarado en su archivo: rechazaría a los emulados anónimos; la configuración del
    servidor la prueba `pruebas/broker-sesion.sh` en un broker desechable (paso 2i2 del guardián). Un broker ya inicializado recibe
    los roles nuevos con `broker-inicializar.sh --roles` (idempotente, no toca ninguna clave) y la opción reiniciando solo el broker;
    si el broker que corre no cargó `mosquitto.conf` (comparación por fecha y, en el inicializador, el registro en vivo), `--roles`
    avisa y sale con 2, y la inicialización completa y el guardián (paso 2i) fallan.
71. **La calidad del enlace LoRaWAN como magnitud que se elige por equipo (HU-15, RF-27, RF-09; diseñado y refutado el 25/11/2026,
    construido el mismo día; `docs/19 §4` AA).** **Problema:** cada `up` LoRaWAN trae la intensidad de la señal y la relación señal/ruido
    con que la pasarela lo oyó (`rxInfo`), y se perdía: solo quedaba en la trama cruda, 30 días, sin gráfica. **Decisión:** (i) **Canal
    declarado, no automático.** La señal se guarda solo en los nodos que declaran el canal `rssi` o `snr` (en el alta, donde el asistente
    los propone marcados para la vía LoRaWAN, o después con «Agregar una magnitud», `POST /dispositivos/{id}/canales`). Crear los canales
    solos al primer dato cambiaba los conteos de todas las tramas con `rxInfo` y la invariante de las vías (`pruebas/banco/vias.sh`: las
    cinco entradas dejan las mismas lecturas); con el canal declarado, un nodo sin él recibe exactamente lo de antes. (ii) **Salida lateral
    del adaptador.** `enlaceDe(rxInfo)` (`adaptadores/lorawan.ts`), usado por `chirpstack` (`up` con o sin `object`) y por `milesight` sin
    códec, deja `{rssi, snr}` en el contexto de la trama (`ctx.enlace`), como ya hace con el `fCnt`: las lecturas del adaptador no
    cambian. **Mejor receptor:** el de mayor SNR y, en empate, el de mayor RSSI (el SNR satura con señal fuerte); un `rxInfo` vacío o
    ausente, o un elemento sin números, no deja nada; el SNR se lee de `snr` (ChirpStack v4) o `loRaSNR` (la pasarela del campus); un valor
    que no es un número finito se omite. **El SNR de 0 dB en ChirpStack v4:** el elemento de `rxInfo` es un `gw.UplinkRxInfo` (`float snr
    = 7`, `api/proto/gw/gw.proto`) que se serializa con `pbjson_build` **sin** `emit_fields()` («Output fields with their default values»,
    `pbjson-build/src/lib.rs`), a diferencia del propio `UplinkEvent`, que sí lo lleva (`api/rust/build.rs`, rama principal consultada el
    25/11/2026: https://github.com/chirpstack/chirpstack/blob/master/api/rust/build.rs); por eso un SNR de 0 dB llega **ausente**. Regla
    (decidida el 25/11/2026): en el formato `chirpstack`, un elemento con `rssi` numérico **dentro de −150 a 0 dBm** y sin `snr` vale SNR 0
    **solo si la trama declara modulación LoRa** (`txInfo.modulation.lora`, `gw.UplinkTxInfo` y `gw.Modulation` en
    https://github.com/chirpstack/chirpstack/blob/53f94c6ee593dce0340ee98dddfddf14f413d846/api/proto/gw/gw.proto, consultado el 25/11/2026:
    con FSK o LR-FHSS no hay SNR que omitir). **Con esas dos condiciones, ese 0 compite como cualquier SNR medido**: no es una suposición,
    es la forma en que ChirpStack escribe un 0 dB medido, así que un receptor a 0 dB le gana a uno a −5 dB (y pierde con uno a +3 dB); entre
    receptores con el mismo SNR decide el RSSI. Sin modulación LoRa declarada, o con el RSSI fuera de −150 a 0 dBm, no se infiere nada.
    Además, un RSSI fuera de ese rango no cuenta para elegir el receptor (no es una medición posible); el pipeline lo omite igual por el
    rango del catálogo. En el de la pasarela Milesight, ausente es ausente.
    (iii) **En el pipeline** (`recepcion.service.ts`): la consulta del filtro 1 trae las magnitudes declaradas del nodo; se suman las del
    enlace que el nodo declaró y que el sensor no envió en su carga (si el sensor manda su propio `rssi`, el derivado no se agrega: no se
    mezclan dos orígenes); cuentan en el tope **antes** de decidir si la trama cabe, pero si las del sensor caben y con ellas no, se omiten y la trama entra (punto 53 vii; corrección del 25/11/2026); se procesan **al final**, después de
    las del sensor, y solo si la trama dejó al menos una lectura guardada (una reentrega o un fCnt repetido no las agregan); fuera del
    rango del catálogo se **omiten sin cuarentena** y se nombran en la línea de registro de la trama (§4.1); guardadas, publican su
    evento en vivo y evalúan umbrales como cualquier lectura. **Límite aceptado:** con el sensor roto (ninguna lectura válida) y la radio
    sana, la señal tampoco se guarda; queda en la cuarentena de la trama. (iv) **Catálogo:** migración 29, `snr` «Relación señal/ruido», `dB`,
    de −32 a 32 (contiene lo medido en el servidor el 24/11/2026, de −18,5 a 14,5 dB); sin umbral sugerido (no se clasifica la señal sin
    fuente). (v) **Orden de la salud:** `MAGNITUDES_SALUD = ['bateria', 'tension', 'rssi', 'snr']` (`consulta/tablero.ts`) ordena por
    posición dentro de la salud (antes, por código: un nodo con temperatura, humedad, tensión, rssi y snr perdía la tensión de su
    tarjeta); en «Tendencias», la salud va al final antes del corte de seis gráficas. (vi) **«Agregar una magnitud»:** `POST
    /dispositivos/{id}/canales` (acción `escribir`; 404 si el equipo no existe o es de otro sitio; 400 si la magnitud no está en el
    catálogo; 409 si está dado de baja o ya tiene 20 canales; idempotente: si ya la tenía responde 200 con `agregada: false`; evento
    `canal_alta` con quién, `{canal_id, magnitud, origen: 'api'}`; los canales existentes no se tocan). (vii) **«Red → Calidad del
    enlace»:** la última señal por equipo y hace cuánto en `GET /sitios/{id}/resumen` (`enlace[]`, sin ruta nueva) y dos gráficas del
    sitio con `GET /sitios/{id}/historico?magnitud=rssi|snr`. **Se aplaza:** «elegir qué ver» por persona (no lo pide ningún
    requisito), promedio y mínimo por equipo en el rango, el detalle por pasarela y la rama con códec de Milesight (sin captura real).
    **Ampliación del mismo día:** «elegir qué ver» sí se construye, rediseñado (punto 72 ii) y con RF-56 y HU-29 puestos al día antes.
72. **Lo que la trama trae y no se guarda, y «elegir qué ver» (RF-56, HU-29, HU-15; 25/11/2026; `docs/19 §4` AA, puntos 6 y 7).**
    (i) **`GET /dispositivos/{id}/sin-guardar`** (acción `escribir`: lee cargas crudas, que no son públicas, punto 6; 404 si es de otro
    sitio). **Decisión: no se guarda nada nuevo.** Las claves que el pipeline ignora hoy solo se cuentan en la línea de registro (punto 47),
    y guardarlas exigía una tabla por equipo, su retención y sus permisos. En su lugar, en cada petición se releen las **20 tramas más
    recientes** del equipo entre `trama` (las aceptadas, mientras dure su retención) y `cuarentena` (las rechazadas, con su cuota por hora), con el adaptador de
    su formato declarado y la receta y los alias vigentes, igual que en la recepción pero sin escribir nada: lo que lee el adaptador y el
    equipo no tiene como canal (una magnitud del catálogo sin canal, con su valor), las claves fuera del mapa (sin magnitud en el catálogo) y,
    en LoRaWAN, la señal del enlace (`rssi`, `snr`) si el equipo no la guarda. Por clave: la más reciente, con su último valor **numérico**
    (un texto no se muestra: puede ser cualquier cosa) y su instante; a lo más 50 claves y cada una recortada a 32 caracteres sin caracteres
    invisibles (como en el registro), con el valor buscado por la clave tal como llegó (la recortada es solo para mostrar). **Orden:**
    primero la señal del enlace y las claves con magnitud en el catálogo (las que se pueden agregar), después las que no la tienen; una
    carga con miles de claves desconocidas no deja fuera la señal. Una trama que el adaptador ya no entiende se salta. Cada carga se
    interpreta una sola vez. **Topes** (corrección del 25/11/2026: el costo por petición estaba acotado, pero no el de varias a la vez):
    20 cargas de a lo más 64 KiB por petición, sobre el índice (dispositivo, recibido_en) de cada tabla; **una relectura a la vez por
    proceso** (otra simultánea responde **429** `codigo: sin_guardar_ocupado`, con `reintentar_en_s: 5`); **una cada 10 s por persona y
    equipo, por proceso**, contada desde la última relectura que terminó bien (un 404, 503 o 500 no la consumen; antes, **429**
    `codigo: sin_guardar_espera`, con los segundos que faltan en `reintentar_en_s`); y un **plazo total de 5 s** para el trabajo en la
    base, obtener la conexión incluido: si el grupo no la entrega a tiempo, 503 (la que llegue después vuelve al grupo); con ella, todas las
    consultas en **una sola conexión**, en una transacción de solo lectura, con `statement_timeout` igual a lo que queda del plazo antes
    de cada sentencia (la base la cancela en el servidor) y sin lanzar la siguiente si ya no queda (**503** `codigo: sin_guardar_tiempo`,
    «la relectura tardó demasiado: inténtalo de nuevo»). La relectura de las cargas en el proceso se suma al plazo (de 70 a 85 ms medidos
    con 20 cargas de 64 KiB). El cupo se libera en todos los caminos (bien, error, plazo vencido). Lo que se ve vence con la
    retención de las tramas.
    (ii) **«Elegir qué ver».** `preferencia.magnitudes_ocultas text[] NOT NULL DEFAULT '{}'` (migración 30; a lo más 50, códigos con la forma
    del catálogo; `UPDATE` por columna para `plataforma_app`, repetido en la 14). `PUT /preferencias` sigue reemplazando todo y exige la lista
    exacta de campos, salvo el nuevo: ausente, se conserva la lista guardada (corrección del 25/11/2026: obligatorio, una pestaña abierta con
    el panel anterior al despliegue recibía 400 en cada «Guardar» hasta recargar; el panel nuevo siempre lo manda). `GET /sitios/{id}/ahora` lee la lista de la persona en la primera consulta (una subconsulta sobre `preferencia`, sin
    una consulta más) y la aplica al agregado por magnitud y, en el proceso, a los canales de cada equipo antes de elegir los tres; responde
    `ocultas` (los códigos que aplicó) y, en cada tarjeta, `canales_ocultos` (cuántos de sus canales deja fuera), para que el panel lo diga:
    una tarjeta con todo oculto no queda muda y su estado «Alerta» se ve igual (corrección del 25/11/2026). Sin persona (la clave de administrador), nada se oculta. Una magnitud que ya no existe en la lista
    no hace daño: no coincide con ningún canal.
73. **Retirar, volver a ofrecer y borrar un canal, y rellenar una magnitud desde las tramas retenidas (RF-09, RF-27; diseñado el
    27/11/2026; construido en la base y el servidor el mismo día, y en el panel el mismo día; `docs/19 §4` AB).** **Problema:** el canal solo se podía crear; un error de quien configura no tenía
    vuelta, y una magnitud declarada tarde perdía lo que las tramas ya traían. **Decisión:** (i) **Retirar es una fecha en el canal,
    no un borrado.** Una columna que admite nulo (`canal.retirado_en`, migración 31, aditiva): nula = en uso. La unicidad de dispositivo y magnitud se
    conserva, así que volver a ofrecer reactiva la misma fila con su historia y nunca crea un segundo canal de la misma magnitud.
    (ii) **Un solo criterio, en cada consulta.** El canal retirado queda fuera de la recepción (la búsqueda del canal de una lectura y la
    lista de magnitudes declaradas; el presupuesto por hora sí lo sigue contando, porque la lectura que el equipo aún envía se examina y
    lo consume: retirar no achica el tope, corregido el 29/11/2026), del inventario, la ficha, el tablero, la vista
    pública, la comparación y la exportación por omisión; sigue dentro de lo que es historia o permiso: el sitio de un canal, la magnitud
    de una condición ya abierta o cerrada y, al cambiar un rango en el catálogo, la cuenta de sus mediciones guardadas (sus reglas y su
    calibración no: un canal retirado no impide achicar un rango). La ficha lo entrega en una lista aparte, que es de donde se
    vuelve a ofrecer. (iii) **La lectura de un canal retirado no es una trama inválida.** Se omite con su motivo propio y no va a las
    rechazadas: el equipo no se equivocó, alguien decidió no guardarla. (iv) **Al retirar se cierran las condiciones de umbral abiertas
    de ese canal**, porque ya no llegará la lectura que las cerraría; las reglas se conservan sin efecto y vuelven a regir al ofrecerlo
    otra vez. (v) **Borrar exige un canal sin lecturas**, y la base lo garantiza dos veces: una función propia que solo borra si no hay
    ninguna, y la clave foránea de las mediciones, que no tiene borrado en cascada. El rol de la aplicación sigue sin `DELETE` sobre la
    tabla: recibe la ejecución de esa función (`fn_borrar_canal_vacio`, que toma la fila del canal con `FOR UPDATE` para esperar a una lectura que
    se está guardando y contarla) y la actualización de esa sola columna (permisos mínimos, `docs/11`). **Construido en la base y el
    servidor el 27/11/2026** (migración 31; `PATCH /canales/{id}` con `retirado`, `DELETE /canales/{id}`, `canales_retirados` en la ficha,
    `retirados=si` en las tres exportaciones; eventos `canal_retirado`, `canal_reofrecido` y `canal_borrado`; `docs/16 §108`), con cuatro
    decisiones que este diseño no fijaba: una trama cuyas únicas lecturas son de canales retirados no es inválida (se conserva la trama
    cruda, se actualiza «visto por última vez» y, por HTTP, responde 202 con las magnitudes omitidas); abrir una condición comprueba, con
    bloqueo, que el canal siga en uso, porque una lectura en camino podía abrirla después del retiro; `retirado` viaja solo en el `PATCH`,
    sin escalas de calibración en el mismo cuerpo; y el catálogo cuenta solo los canales en uso, de modo que un canal retirado no bloquea
    achicar el rango de una magnitud. (vi) **Rellenar no
    reinterpreta la trama: la vuelve a leer.** Con los mismos adaptadores de la recepción y la misma validación (unidad, rango de la
    magnitud, hora plausible), sobre las tramas y las rechazadas retenidas del equipo, y solo para la magnitud pedida. Cada lectura
    rellenada lleva la hora de recepción de su trama (se conserva «toda medición tiene su trama») y, como hora del dato, la del emisor si
    la trama la trae o esa misma si no: una hora estable, que con la unicidad de canal y hora hace el relleno repetible sin duplicar.
    Hay un caso que la unicidad sola no cubre: la lectura que ya se guardó en vivo sin hora del emisor lleva como hora del dato el
    instante en que se escribió, unos microsegundos después de la recepción de su trama, no esa recepción; por eso el relleno
    tampoco inserta si el canal ya tiene una lectura de esa misma trama (la misma hora de recepción). Y una trama con una magnitud
    declarada y otra no queda a la vez entre las aceptadas y las rechazadas: el relleno la revisa una sola vez. Construido en el
    servidor el 27/11/2026 (`rellenar` y `rellenar_hasta` en `POST /dispositivos/{id}/canales`; `docs/16 §107`) y en el panel el mismo día.
    No publica al canal en vivo, no evalúa umbrales y no consume el presupuesto por hora: son datos del pasado, no actividad del
    equipo. Va por tandas, con tope de tiempo y de filas, y responde cuántas revisó y cuántas rellenó. El corte entre tandas (y el de
    `rellenar_hasta`) es inclusivo y lo ya revisado en esa hora se descarta, porque varias tramas pueden compartir el milisegundo de
    recepción; y cada tanda comprueba, con un bloqueo compartido, que el canal siga en uso: si lo retiran o lo borran a mitad, el relleno
    se detiene con 409 (corregido el 29/11/2026). (vii) **Límite declarado:** solo
    alcanza lo que la retención de tramas conserva (y un equipo con más tramas en un mismo milisegundo que el tope de una petición no
    avanzaría al continuar: el relleno lo declara incompleto); por eso la ficha y el tablero avisan antes lo que un equipo trae y no guarda.
    (viii) **La trama cruda de un equipo registrado se conserva diez años por omisión** (decidido el 27/11/2026 y precisado el
    30/11/2026; construido ese día): `RETENCION_TRAMA_DIAS` pasa de 30 a 3 650 días por omisión (mínimo 7, punto 11). El principio es que
    nada de lo que llega de un equipo registrado se pierde porque alguien no lo declaró a tiempo; acortar el plazo es una decisión que
    toma quien instala con poco disco, no un valor que se hereda sin saberlo. Sigue siendo un número de días y no un valor «sin
    límite»: el tablero y la exportación del sitio calculan con él y lo dicen en sus textos. Las rechazadas conservan sus 30 días y su
    cuota, porque ahí cae también lo que envía quien no está registrado. Con dos nodos que envían cada 18 s son unas 9 600 tramas diarias,
    unos 6 MB al día con los ≈ 610 B por trama medidos con sus índices (`docs/14 §2.1`). Límite declarado: en una instalación que ya corría con
    el plazo anterior, lo que ya venció no vuelve; el plazo nuevo rige para lo que todavía está guardado. **Lo que cuesta y lo que no
    cubre:** (a) disco: la trama cruda deja de ser un monto fijo y crece cada año (100 nodos cada 5 min, ≈ 6,4 GB al año sobre los ≈ 11
    de mediciones; `docs/14 §2.1`); (b) el peor caso es un equipo registrado y comprometido que envía tramas grandes dentro de su
    presupuesto de lecturas por hora: ese presupuesto cuenta lecturas, no bytes, y con el plazo largo lo que deja no vence pronto; hoy no
    hay alerta de disco en el sistema: es un riesgo declarado, no cubierto; (c) una reentrega del broker
    tras un corte entre guardar la trama y anotar el estado del equipo deja dos filas de la misma trama cuando ninguna de sus lecturas
    se guardó (con lecturas guardadas, la unicidad de la medición lo impide); (d) la trama que está en las dos tablas cuenta como
    recibida y también como rechazada en el tablero, y sale en la exportación entre las tramas guardadas; «lo que la trama trae y no
    se guarda» la cuenta una sola vez. **La trama que el equipo
    envió bien y nadie declaró también se guarda cruda** (decidido el 27/11/2026, construido el 30/11/2026): si el adaptador la entendió,
    cabe en el presupuesto de la hora y su único reparo es que alguna magnitud no tiene canal declarado, queda en la tabla de tramas además
    de su fila entre las rechazadas, que es donde se lee el porqué. Antes iba solo a las rechazadas, que tienen cuota por hora: un equipo sin
    canales la agotaba y lo que seguía enviando se perdía. Ahora declarar la magnitud más tarde y rellenar recupera todo lo enviado
    (el relleno lee las dos tablas y revisa cada trama una sola vez), y esa trama avanza el contador de trama del nodo como cualquier
    otra guardada. Lo que no entra a la tabla de tramas sigue igual: la trama repetida se descarta; la que trae una lectura rechazada
    por otra causa (unidad, rango, hora) va solo a las rechazadas, con su plazo y su cuota propios; y la que supera el presupuesto de
    lecturas de la hora se rechaza entera: ese exceso es el único límite declarado para un equipo registrado que envía bien.


## 9. Crecimiento, resiliencia y respaldo (aprobado el 06/10/2026)

Esta sección responde a tres preguntas del estudiante: qué pasa si hay que guardar más, cómo y en qué orden
crece el sistema, y qué guardas evitan perder datos. Está dimensionada para el alcance del trabajo (un sitio,
decenas de dispositivos, un servidor de 4 GB) y dice qué se haría después, con el criterio para decidirlo, sin
construirlo por anticipado. Cada afirmación sobre una herramienta tiene su fuente al final.

### 9.1 Qué puede crecer y qué se hace

| Recurso | Señal de que falta | Primero: vertical (misma máquina) | Después: horizontal (más piezas) | Hoy |
|---|---|---|---|---|
| **Disco** | El volumen `datos-timescale` se acerca al tope | Disco o partición más grande, sin cambiar nada del sistema; un segundo disco como *tablespace* de PostgreSQL (la función de TimescaleDB que dirige los fragmentos nuevos a otro disco no pasa por el módulo de licencia; la que mueve fragmentos viejos sí es Timescale License y no se usa) | No aplica mientras haya un solo primario; antes se exporta y se borra lo antiguo (`docs/14 §2`) | ≈ 0,46 GB por año en el escenario de 50 canales cada 5 min |
| **RAM** | `docker stats` cerca de los techos; PostgreSQL con poca caché | Más RAM a la máquina; subir los techos del `compose` y `shared_buffers` | Una réplica de lectura saca del primario las consultas del panel y las exportaciones | ≈ 120 MB en reposo; techo 1,95 GB; límite RNF-17: 2 GB |
| **CPU del backend** | Latencia de la API sube; la cola del broker crece aunque la base responda | `cluster` o `worker_threads` de Node para usar más núcleos (un proceso de Node ejecuta JavaScript en un solo hilo) | Varias instancias con suscripciones compartidas de MQTT 5 (`$share/<grupo>/sitio/#`) y el barrido del supervisor en una sola (cerrojo en la base) | Una instancia, a propósito (§6) |
| **Broker** | Conexiones o mensajes por segundo | Más recursos al contenedor | Un broker por sitio enlazados con puentes; la edición abierta de Mosquitto no declara clúster | Un broker, techo 0,25 GB |
| **Consultas** (panel, vista pública, exportación) | Historial de 30 días tarda más de 3 s (RNF-04) | Índices, agregados materializados por tarea | Réplicas de lectura con la replicación en flujo de PostgreSQL | Sin réplica; agregados pendientes |
| **Escrituras** | Tramas por segundo sobre RNF-01 (50/s) | Lotes transaccionales (decisión 4), más CPU | No hay particionado entre servidores en TimescaleDB (el modo multinodo se eliminó en la 2.14); el camino sería una base por sitio decidida por la aplicación, o Citus | El caso real (5 a 10 sensores cada minutos) está dos órdenes de magnitud por debajo |

### 9.2 Por qué escala así

1. **El backend no guarda estado**: todo vive en la base. Copiar instancias es trivial. Lo único «con dueño» es
   la suscripción MQTT (una sesión persistente por `clientId`, que desde el 25/11/2026 es el usuario: una réplica, un usuario del
   broker, §8.4 punto 70), el barrido del supervisor y, desde el 09/10, el bus
   del canal en vivo (§5), que vive en la memoria del proceso: el broker reparte con `$share`, el barrido corre en
   una sola instancia mediante un cerrojo (`pg_advisory_lock`) y el bus pasaría a `LISTEN/NOTIFY` de PostgreSQL,
   porque con varias instancias cada una solo avisaría a los navegadores conectados a ella. El orden entre
   tramas del mismo dispositivo deja de estar garantizado entre instancias; la clave única `(canal, tiempo)` sigue
   evitando duplicados, y la hora de la medición viene en la trama, no del orden de llegada. El catálogo editable (§8.4 punto 69,
   20/11/2026) no cambia esto: rango, alias y recetas de decodificación se leen de la base con cada trama, sin caché que invalidar.
2. **El broker es un punto único por decisión**: RNF-14 pide un servidor y RNF-15 excluye los brokers con clúster
   (de pago o BSL). Su capacidad sobra para el caso; la cifra de Mosquitto no está declarada por el fabricante y se
   mide en TT-29.
3. **La base tiene un solo escritor**: la atomicidad y la clave única dependen de un primario; las lecturas sí se
   reparten. Es igual en todas las bases SQL evaluadas; las que reparten escrituras entre nodos (ClickHouse,
   VictoriaMetrics en clúster) piden 8 GB y abandonan SQL o el protocolo de PostgreSQL.

### 9.3 Vertical y horizontal se combinan, en este orden

- **Primero vertical**: no cambia código ni operación; se agota en el tope del servidor o del presupuesto.
- «Varias réplicas de Docker en la misma máquina» **no es vertical**: es horizontal dentro de la caja. Sirve para que
  Node use más núcleos y para desplegar sin corte; no da más RAM ni más disco.
- **Criterio**: cada paso horizontal agrega una pieza que puede fallar (reparto, cerrojo, réplica, conmutación). Se
  da solo cuando una medición lo pide (RNF-01, RNF-04, RNF-18), nunca por anticipado.
- **Orden si llegara**: (1) más RAM y CPU; (2) instancias del backend con `$share`; (3) réplica de lectura de
  PostgreSQL para consultas y exportaciones; (4) un broker por sitio con puentes; (5) una base por sitio.

### 9.4 CAP aplicado: coherente, disponible, tolerante a particiones

- Un solo servidor **no tiene particiones de red internas**: es coherente y está disponible mientras el servidor
  viva. Su disponibilidad la dan el reinicio automático (RNF-18: 99 % en 72 h) y la cola del broker, que cubre la
  caída del backend (§4.1).
- En cuanto hay una réplica aparece la elección. **Síncrona**: la escritura espera a la réplica; coherencia total,
  pero si la réplica cae, las escrituras se frenan. **Asíncrona**: siempre disponible, pero al fallar el primario se
  pierden las últimas transacciones no replicadas. **Decisión del estudiante (06/10/2026): asíncrona**, si algún día
  se agrega una réplica: con la confirmación al broker después del COMMIT (decisión 4), lo no confirmado sigue en la
  cola del broker y se reentrega, así que la ventana perdida en una conmutación se recupera desde el broker.
- **RAID** es redundancia de discos del mismo servidor: capa del proveedor del VPS o del hardware propio
  (alternativa C de `docs/14`). Protege de un disco roto; no de borrar una tabla, de un error del programa ni de un
  incendio. No reemplaza al respaldo.

### 9.5 Respaldos: qué pérdida se acepta y qué se protege

- **Qué garantiza cada cosa.** RNF-05 («ningún evento aceptado y confirmado se pierde ante un reinicio») lo cumplen la
  inserción idempotente, la confirmación al broker tras guardar y la cola del broker: cubre caídas del backend, de la base
  o del servidor **mientras el disco sobreviva**. El respaldo cubre lo otro: el disco que muere, el proveedor que
  pierde la máquina, un borrado por error. Ahí lo único que existe es la copia más reciente, y lo que haya entrado
  después de ella se pierde. Ese tramo es el **RPO** (cuánto dato se acepta perder); el **RTO** es cuánto tiempo sin
  servicio. «No perder nada» ante la pérdida del disco exige copiar cada escritura a otro lugar en el momento, y
  eso tiene costo: por eso el número lo decide el usuario antes de recibir datos reales. Las mediciones no se
  regeneran, así que aquí el RPO importa más que el RTO; atenúa el daño que algunos sensores guardan historial y lo
  reenvían (los Milesight EM300 traen un arreglo `history` con marcas de tiempo; cómo se solicita, por verificar).
- PostgreSQL documenta tres métodos: volcado SQL (`pg_dump`), copia a nivel de archivos y archivado continuo del
  WAL con recuperación a un punto en el tiempo.
- **Plan**: en la Etapa 3, `pg_dump` diario comprimido desde un contenedor de tareas, retención de 30 días y una
  **restauración probada** cada mes con guardia (restaurar en un contenedor desechable y contar filas). RPO = 24 h.
  **Decidido el 08/10/2026: RPO de 24 h y RTO de una hora** (§8.4 punto 32); falta confirmar con el Académico/Investigador en Ingeniería Civil Geológica que
  perder hasta un día de lecturas es aceptable.
  Si el usuario no acepta perder un día de mediciones: archivado del WAL con pgBackRest o Barman (código abierto;
  verificar licencia y RAM antes), RPO de minutos; o una réplica asíncrona en otra máquina, que acorta el RTO pero
  no protege de errores lógicos.
- **Seguridad del respaldo**: contiene lo mismo que la base: hashes de contraseñas y de credenciales de
  dispositivos, correos de usuarios y las mediciones crudas que el entrevistado pidió no publicar antes de su
  publicación científica. Por eso: cifrado en reposo (`age` o `gpg`, con la clave fuera del servidor), copia fuera
  del servidor, permisos 600 y acceso restringido. Depende del dato solo en lo legal: con datos personales rige la
  ley chilena de protección de datos (citar el texto vigente antes de escribirlo en el informe); el cifrado es
  barato siempre.
- Un respaldo que no se restauró no es respaldo (`docs/11`, lista de despliegue).
- **Etapa 4 (decidido el 08/11/2026; TT-46, iteración 1 del plan, `docs/04 §8`):** cifrado en reposo con la clave fuera del servidor;
  el guion de respaldo y restauración, versionado; un **simulacro mensual de borrado accidental** (se borra en una copia, se restaura y se
  cuentan filas); la guardia «último respaldo de menos de 26 h», que abre `respaldo_atrasado` (§8.4 punto 61); y una **papelera de
  dispositivos**: la baja de un dispositivo se puede deshacer durante 30 días sin tocar un respaldo (su pantalla, primero en `docs/19`).
- **Hecho el 16/11/2026 (primera parte de TT-46; `docs/16 §77`):** el guion de respaldo está versionado (`plataforma/pruebas/respaldar.sh`)
  y deja, junto al volcado, su **huella**: filas y suma de comprobación de cada tabla, hipertablas, objetos y permisos, tomadas en la
  misma instantánea que el volcado (`db/pruebas/huella-respaldo.sql`). El simulacro (`plataforma/pruebas/simulacro-restauracion.sh`)
  restaura un volcado en una base desechable, sin red y con los datos en memoria, y exige que la huella de lo restaurado sea idéntica
  a la del respaldo; el verificador lo corre en cada pasada (paso 4e). El volcado de una base no trae los **roles** (son del servidor
  entero): en una recuperación real, tras restaurar se aplica `db/init/14-rol-aplicacion.sql`, que crea el rol de la aplicación con su
  clave. El cifrado en reposo y la guardia de 26 h se hicieron el 17/11/2026 (punto siguiente).
- **Hecho el 17/11/2026 (segunda parte de TT-46; `docs/16 §78`): cifrado en reposo y guardia de 26 h.**
  - **Cifrado con `age`, asimétrico.** El servidor guarda solo la clave **pública** (el «destinatario», `age1…`) en un archivo que nombra
    `RESPALDO_DESTINATARIOS`; la clave privada se genera y vive **fuera del servidor** (el equipo del operador y una copia guardada aparte).
    Quien entre al servidor puede cifrar respaldos nuevos, pero no leer los existentes. Se aceptan solo destinatarios nativos `age1…`:
    `age` admite también claves SSH, pero el guion rechaza cualquier otra línea para que haya una sola forma de clave que custodiar. Se
    elige `age` y no `gpg` porque cifra a un destinatario de una línea, sin anillo de claves que administrar: «small explicit keys, post-quantum support,
    no config options» (https://github.com/FiloSottile/age, consultado el 17/11/2026); sale con 0 solo si procesó la entrada entera: «`age`
    will exit 0 if and only if encryption or decryption are successful for the full length of the input»; y si descifrar falla a la mitad
    puede haber entregado ya trozos, pero solo autenticados: «partial output might still be generated, but only if it was possible to
    securely authenticate it» (las dos, https://github.com/FiloSottile/age/blob/main/doc/age.1.ronn, consultado el 17/11/2026). Licencia
    «BSD-3-Clause» y paquete de Debian 12 y Ubuntu 22.04 en adelante («apt install age»; https://github.com/FiloSottile/age, consultado el
    17/11/2026). Admite varios destinatarios, uno por línea: «Every recipient will be able to decrypt the file»
    (README de https://github.com/FiloSottile/age, consultado el 17/11/2026). **Decidido el
    17/11/2026: dos destinatarios**, la clave del operador y una **clave de emergencia** cuya parte privada se guarda sin conexión y nunca
    en el servidor: perder una no pierde los respaldos. Las dos privadas se generan fuera del servidor; al servidor llegan solo las dos
    públicas, en el mismo archivo.
  - **En flujo y cerrado ante la falla.** `pg_dump` escribe por la salida de la misma sesión que fija la instantánea, y el flujo pasa por
    `age` antes de tocar un disco: el volcado en claro no se escribe ni en el servidor ni dentro del contenedor. Se cifran el volcado
    (`.dump.age`) y el archivo de credenciales del broker (`.json.age`, trae los resúmenes de sus claves). Si se pidió cifrar (la variable
    definida, aunque vacía, o `RESPALDO_EXIGIR_CIFRADO=1`) y falta `age`, el archivo o una clave pública válida, **no se escribe nada**: un
    respaldo en claro de reemplazo sería peor que ninguno, porque nadie lo notaría. Un archivo de destinatarios con una clave privada se
    rechaza. Sin la variable, el guion respalda en claro como antes y lo dice en su línea de salida. El servicio del respaldo y el de la
    guardia llevan los dos `RESPALDO_EXIGIR_CIFRADO=1` (`docs/14 §7`): si la variable de los destinatarios se pierde, el respaldo falla
    en vez de escribir en claro.
  - **La huella y las sumas quedan en claro.** La huella son conteos, sumas de comprobación de 64 bits, nombres de tablas y de roles y
    versiones: ninguna fila. En claro permite comprobar un respaldo sin la clave. **Decidido el 17/11/2026:** la guardia exige este
    archivo de sumas (un respaldo sin él no es «OK»). Un archivo nuevo, `plataforma-<marca>.sha256`, guarda la
    suma SHA-256 del volcado, la huella y el archivo del broker tal como quedaron escritos: detecta sin descifrar la **corrupción
    accidental** (un archivo truncado en la copia, un disco que falla). No detecta una alteración deliberada: las sumas no van firmadas, y
    quien puede escribir en el servidor puede regenerarlas; tampoco el cifrado lo impide, porque con la clave pública cualquiera cifra, y
    descifrar no prueba quién cifró. Contra eso protege la copia fuera del servidor, no las sumas.
  - **El simulacro restaura un respaldo cifrado** donde está la clave privada (`RESPALDO_IDENTIDAD`): descifra en flujo hacia un disco en
    memoria del contenedor desechable; sin la clave, o con otra, se niega con un mensaje. Una clave privada protegida con frase de paso
    hace que `age` la pida por la terminal: el simulacro lo detecta y, sin terminal, sale con un mensaje en vez de quedarse esperando.
  - **La guardia** (`plataforma/pruebas/guardia-respaldo.sh`) mira el respaldo más reciente y responde `OK` (sale con 0) o `ATRASADO`
    con el motivo (sale con 1): ninguno, más de 26 h, vacío o por debajo del tamaño mínimo, sin huella o sin sumas, una suma que no
    coincide, fechado en el futuro, o en claro cuando se exige cifrado o cuando en la carpeta ya hay respaldos cifrados (una vuelta al
    claro sin aviso). La antigüedad es la mayor entre la marca del nombre y la hora del archivo: ni un `touch` ni un archivo viejo
    renombrado la engañan. `OK` dice que el respaldo existe, está entero y es reciente, no que restaura: eso lo prueba el simulacro. Mientras
    no exista la monitorización propia (TT-45), la corre un temporizador del sistema una hora después del respaldo diario (activado en el
    servidor de prueba el 17/11/2026), y su código de salida es la señal; cuando exista, el colector la corre y abre o cierra `respaldo_atrasado`
    (§8.4 punto 61). Cómo se activa en un servidor: `docs/14 §7`.
  - **Falta de TT-46:** la papelera de dispositivos.

### 9.6 Tramas irregulares: periodos distintos, latencia, ráfagas

- La realidad del campo: cada dispositivo tiene su periodo; las tramas llegan con latencia variable; se pierden; un
  nodo sin cobertura envía su cola con marcas antiguas; los relojes derivan.
- Lo que el diseño ya contempla: silencio con tolerancia por dispositivo (RF-24; hoy el factor 2 es fijo, pendiente
  de ser configurable), marca del emisor si es plausible (`docs/13`, regla 7), idempotencia por `(canal, tiempo)`,
  y la cola del broker como amortiguador de ráfagas (§4.1).
- Lo que falta: el emulador (TT-28) con parámetros por dispositivo: periodo, variación de latencia, probabilidad de
  pérdida, ráfaga tras caída con marcas pasadas, deriva de reloj y dispositivos no sincronizados. Con eso se prueban
  RNF-01 en picos y no en promedios, los falsos positivos de silencio (RF-24) y el llenado de la cola.
- Para dimensionar: los promedios de `docs/14` sirven para el disco; los picos, para la cola y la CPU. El pico es la
  suma de dispositivos cuyos periodos coinciden en el mismo segundo: con periodos distintos la coincidencia es
  ocasional, pero existe.
- **Medido el 07/10/2026 (`docs/16`):** con 120 nodos de periodos 1–3 s, jitter ± 0,3 s y 1 % de pérdida, el pico fue
  74 tramas/s sobre una media de 59,7, la cola del broker no pasó de 52 mensajes y no hubo pérdidas. El factor fijo
  2 de RF-24 produjo **126 alarmas de silencio falsas en 90 s** (cifra que no se reproduce: el evaluador de entonces contaba también las abiertas al detenerse el emulador; con caídas registradas son 2 en diez corridas, `docs/16 §109`) frente a 4 caídas reales detectadas. Decisión pendiente con el
  profesor guía porque toca RNF-03: factor 3, tolerancia por dispositivo o alarma solo si persiste un barrido.
- **Medido después, mismo tráfico, con `intervalo_esperado_s = 2 × periodo` (`docs/16 §3`, corrida 4): 5 caídas detectadas y
  3 alarmas falsas** (antes 108; el 01/12/2026, con caídas registradas y diez semillas, son 0 con dos periodos y 2 con uno, y ninguna de las dos cifras originales se reproduce: `docs/16 §109`). Sin tocar el código ni RNF-03: el intervalo esperado es el **silencio normal** del
  dispositivo (periodo más las pérdidas que admite el medio), no su periodo. **Decidido el 07/10/2026** (punto 23 de §8.4;
  migración 10; `docs/08 §5`).

### 9.7 Compresión con licencia abierta: registrado, no crítico

Se evalúa en la Etapa 4 con datos del emulador, solo si el disco medido lo exige (umbral propuesto: más de 50 GB
por año). Candidatos: compresión del sistema de archivos bajo el volumen (btrfs o ZFS con zstd, transparente para
PostgreSQL; QuestDB documenta ZFS como su vía), tipos más angostos (`real` de 4 bytes si la precisión del sensor lo
permite), agregados materializados con retención corta del crudo (ya planificado) y extensiones columnares con
licencia OSI (verificar licencia y memoria).

> Fuentes (consultadas el 06/10/2026): Eclipse Mosquitto, *mosquitto(8)*, suscripciones compartidas («only one
> client out of the group will receive each message»), https://mosquitto.org/man/mosquitto-8.html · Eclipse
> Mosquitto, *mosquitto.conf(5)*, puentes («Multiple bridges (connections to other brokers) can be configured») ·
> PostgreSQL 16, *High Availability, Load Balancing, and Replication* («Streaming replication allows a standby
> server to stay more up-to-date than is possible with file-based log shipping»),
> https://www.postgresql.org/docs/16/high-availability.html · PostgreSQL 16, *Backup and Restore* («three
> fundamentally different approaches… SQL dump, File system level backup, Continuous archiving»),
> https://www.postgresql.org/docs/16/backup.html · PostgreSQL 16, *Continuous Archiving and Point-in-Time Recovery*,
> https://www.postgresql.org/docs/16/continuous-archiving.html · TimescaleDB, `CHANGELOG.md` («Multi-node is no
> longer supported starting with TimescaleDB 2.14») y `src/cross_module_fn.c` (`move_chunk` y las políticas pasan
> por el módulo con licencia; `attach_tablespace` no), https://github.com/timescale/timescaledb · `docs/14 §2`
> para los volúmenes; registro de evidencia del autor, no incluido en el repositorio (bases de series de tiempo: QuestDB y ZFS).

