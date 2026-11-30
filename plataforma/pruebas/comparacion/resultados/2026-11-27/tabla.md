# Comparación medida

Generada por `tabla.py` desde los `resultado.json` de cada corrida. Varios valores en una celda: uno por repetición, en orden.
MiB = MemTotal − MemAvailable de la máquina, mediana y máximo muestreado cada 1 s (el máximo es una cota inferior). Descriptivo.

| Plataforma | Fila | RAM | Aprueba | Lista (s) | S1 puntos | S2 puntos | S1 MiB mediana / máx. | S2 MiB mediana / máx. |
|---|---|---|---|---|---|---|---|---|
| propia | A | 2 GB | 3 de 3 | 23.1 · 23.1 · 23.2 | 400/400 · 400/400 · 400/400 | 90000/90000 · 90000/90000 · 90000/90000 | 475 / 492 · 472 / 490 · 471 / 494 | 510 / 542 · 505 / 534 · 505 / 538 |
| propia | A | 4 GB | 1 de 1 | 23.2 | 400/400 | 90000/90000 | 564 / 585 | 599 / 638 |
| tb43 | A | 2 GB | 3 de 3 | 25.4 · 27.8 · 26.3 | 400/400 · 400/400 · 400/400 | 90000/90000 · 90000/90000 · 90000/90000 | 1313 / 1333 · 1270 / 1300 · 1313 / 1332 | 1332 / 1355 · 1294 / 1316 · 1338 / 1359 |
| tb43 | A | 4 GB | 1 de 1 | 24.5 | 400/400 | 90000/90000 | 1404 / 1426 | 1433 / 1447 |
| tb43 | B | 4 GB | 1 de 1 | 29.2 | 400/400 | 90000/90000 | 3120 / 3139 | 3152 / 3167 |
