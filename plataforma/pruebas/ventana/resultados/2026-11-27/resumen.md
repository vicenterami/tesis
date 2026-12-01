# Ventana de 72 horas en el servidor de prueba: resumen (27 al 30/11/2026)

Salida de `resumen.sh` (docs/16 §104), revisada antes de versionarla: la fila del disco conserva solo el crecimiento del uso y no el
espacio libre del servidor. Los CSV de la sonda y del emisor no se versionan (`LEEME.md`).

**Ventana pedida:** 2026-11-27 21:01Z a 2026-11-30 21:01Z (4320 minutos); la sonda escribió 4320 líneas en ella.

**LA SONDA REGISTRÓ 71 MINUTO(S) SEGUIDOS ANTES DEL INICIO PEDIDO** (1.2 h, sin cortes de más de 2 minutos; **0 no disponibles**, contando los que no tienen línea): se juzga también la peor ventana de 72 h sobre todo lo registrado (4 minutos no disponibles, desde 2026-11-27 19:50Z) y el veredicto usa la peor.

La sonda escribió 62 minuto(s) después del fin: no cuentan (no sirven para elegir horas).

| Medida | Valor |
|---|---|
| **Disponibilidad** (regla completa: sonda con /salud 200, mosquitto y timescaledb sanos y el dato al día; emisor con todos sus equipos conectados y la confirmación de cada uno en el minuto) | 4316 de 4320 (**99.90 %**) |
| **Veredicto RNF-18 (≥ 99 %)** | **APRUEBA**: 4 minutos no disponibles; el 99 % admite 43 de 4320; no falta ningún confirmado en la base |
| Solo el emisor (minutos con su línea, todos los equipos conectados, a lo más 1 en vuelo y la marca confirmada de cada equipo) | 4318 de 4320 (99.95 %); 0 minutos sin línea del emisor |
| Solo /salud (200 por el proxy en todas las líneas del minuto) | 4318 de 4320 (99.95 %) |
| Minutos no disponibles | 4 (de ellos, 0 sin línea de la sonda) en 2 incidente(s) |
| Tiempo de respuesta de /salud | p95 6 ms (rango más cercano); mediana 6 ms (4318 respuestas 200) |
| Frescura del último dato (vista pública) | mediana 122 s; máxima 301 s; 0 línea(s) sobre 480 s; 2 sin dato |
| Memoria de timescaledb | mediana 53.8 MiB; máxima 73.2 MiB; reinicios automáticos 0; arranques vistos 0 |
| Memoria de mosquitto | mediana 3.1 MiB; máxima 10.8 MiB; reinicios automáticos 0; arranques vistos 1 |
| Memoria de backend | mediana 79.4 MiB; máxima 88.9 MiB; reinicios automáticos 0; arranques vistos 1 |
| Memoria de proxy | mediana 12.6 MiB; máxima 19.7 MiB; reinicios automáticos 0; arranques vistos 0 |
| Memoria de emisor | mediana 38.6 MiB; máxima 47.1 MiB; reinicios automáticos 0; arranques vistos 0 |
| Memoria total de la plataforma (timescaledb, mosquitto, backend, proxy) | mediana 149.0 MiB; máxima **173.9 MiB** (RNF-17: ≤ 2048 MiB) |
| Disco | crecimiento del uso en la ventana: 438 MiB; 0 línea(s) bajo 1024 MiB libres |
| Emisor: enviados / confirmados en el minuto (PUBACK) | 43199 / 43200; reconexiones: 10; 10 equipos cada 60 s (una marca por equipo y minuto) |
| Confirmados con marca de tiempo en la ventana (confirmados.csv) | 43200 de 43200 esperados (10 equipos × 4320 minutos; cada marca que falta vuelve no disponible su minuto); emisor.csv suma 43200 |
| Guardados con marca de tiempo en la ventana (consulta de solo lectura, sitio prueba-72h, 10 equipos, 86400 lecturas, 0 en cuarentena) | 43200 mensajes distintos; **no falta ningún confirmado** |

| # | Desde (UTC) | Hasta (UTC) | Minutos | Causa vista en las líneas | Nota |
|---|---|---|---|---|---|
| 1 | 2026-11-27 22:09Z | 2026-11-27 22:11Z | 2 | salud 502; servicios no sanos: backend, proxy; 2 min con el dato atrasado o sin frescura | caída provocada 1 de 2 (2026-11-27 22:08Z); detectada a los 27 s |
| 2 | 2026-11-27 23:15Z | 2026-11-27 23:17Z | 2 | servicios no sanos: mosquitto; 2 min con el emisor sin línea, con equipos desconectados o sin la confirmación de algún equipo | caída provocada 2 de 2 (2026-11-27 23:15Z); detectada a los 1 s |
