-- 31 · Canal retirado y borrado de un canal vacío (diseñado el 27/11/2026: docs/10 §8.4 punto 73 (i) y (v), docs/19 §4 AB puntos 1 a 3, docs/08).
--   · canal.retirado_en (timestamptz, nulo = en uso): retirar un canal es una fecha, no un borrado. La unicidad (dispositivo_id, magnitud_codigo)
--     de la tabla se conserva, así que volver a ofrecer reactiva la MISMA fila con su historia y nunca crea un segundo canal de la misma
--     magnitud. Sin índice nuevo, a propósito: los filtros son `dispositivo_id = X AND retirado_en IS NULL` y el UNIQUE ya entrega las
--     filas de un dispositivo (a lo más MAX_CANALES = 20); el resto lo filtra el montón sobre esas pocas filas. Un índice parcial solo
--     ahorraría leer ≤ 20 tuplas ya cargadas y costaría una escritura más en cada retiro. Los agregados por sitio recorren los canales de
--     los dispositivos del sitio por su UNIQUE; tampoco los ayuda un índice sobre `retirado_en`.
--   · Permisos de plataforma_app (mínimo privilegio, migración 14): UPDATE de esa sola columna y la ejecución de fn_borrar_canal_vacio. La
--     aplicación sigue sin DELETE sobre `canal`: la única puerta de borrado es la función, acotada, que SECURITY DEFINER ejecuta con permisos del
--     dueño y con search_path fijo (como fn_quitar_reglas, migración 23).
--   · fn_borrar_canal_vacio(uuid): borra UN canal solo si no tiene ninguna fila en `medicion`; devuelve si borró. EL BLOQUEO: lo primero que hace
--     es tomar la fila del canal con FOR UPDATE. Una lectura que se guarda ahora mismo inserta en `medicion`, y esa inserción toma sobre la
--     fila del canal (por la clave foránea) un FOR KEY SHARE, que choca con FOR UPDATE (no con FOR NO KEY UPDATE, el de calibrar o poner
--     reglas). Así, si hay una inserción en vuelo, la función ESPERA a que termine y recién entonces cuenta, viéndola, y responde «no» con
--     limpieza (false); y una inserción posterior espera a que la función confirme y, con el canal ya borrado, la clave foránea de `medicion`
--     (sin ON DELETE CASCADE) la rechaza. Sin ese primer bloqueo, la cuenta no vería la inserción sin confirmar, el DELETE esperaría igual (borrar
--     también choca con KEY SHARE) y, al confirmarse la lectura, fallaría con una violación de la clave foránea: la base no quedaría
--     inconsistente, pero la respuesta sería un error y no un «no». La clave foránea es la segunda guarda: aunque la función tuviera un defecto,
--     la base no deja borrar un canal con mediciones (la prueba de integración planta ese defecto y comprueba que se ve).
--   · Lo demás que cuelga de `canal`: regla_umbral.canal_id es ON DELETE CASCADE (las reglas de un canal borrado caen con él; sus
--     condiciones quedan con regla_id nulo, ON DELETE SET NULL, migración 01); medicion.canal_id, sin cascada (por eso solo se borra vacío).
--     Ninguna otra tabla referencia `canal`.
-- Aditiva e idempotente, en una transacción. Convenciones de docs/08 §6: fn_, COMMENT ON. Base existente (un contenedor nuevo la aplica
-- solo, desde db/init):
--   docker compose exec -T timescaledb psql -X -U plataforma -d plataforma -v ON_ERROR_STOP=1 < db/init/31-canal-retirado.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE canal ADD COLUMN IF NOT EXISTS retirado_en timestamptz;
COMMENT ON COLUMN canal.retirado_en IS
  'Cuándo se retiró el canal; nulo = en uso. Un canal retirado no recibe lecturas ni se muestra (ficha, inventario, tablero, vista pública, exportación por omisión), conserva sus mediciones y sus reglas y se vuelve a ofrecer sobre la misma fila (migración 31, docs/10 §8.4 punto 73).';

CREATE OR REPLACE FUNCTION fn_borrar_canal_vacio(p_canal uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_canal IS NULL THEN RAISE EXCEPTION 'fn_borrar_canal_vacio: falta el canal'; END IF;
  -- FOR UPDATE y no FOR NO KEY UPDATE: es el único que espera a una inserción en curso en `medicion` (que toma FOR KEY SHARE sobre esta fila).
  PERFORM 1 FROM canal c WHERE c.id = p_canal FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM medicion m WHERE m.canal_id = p_canal) THEN RETURN false; END IF;
  DELETE FROM canal c WHERE c.id = p_canal;
  RETURN true;
END $$;
COMMENT ON FUNCTION fn_borrar_canal_vacio(uuid) IS
  'Única puerta de borrado de canales para la aplicación: borra UN canal solo si no tiene ninguna medición (con la fila bloqueada FOR UPDATE, para que espere a una lectura que se está guardando y la cuente) y dice si borró (DELETE /canales/{id}; migración 31, docs/10 §8.4 punto 73 v).';
REVOKE ALL ON FUNCTION fn_borrar_canal_vacio(uuid) FROM PUBLIC;

-- ── Permisos de la aplicación (repetidos en la migración 14, cuyo REVOKE ALL los borraría al reejecutarla) ───────────────────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plataforma_app') THEN
    GRANT UPDATE (retirado_en) ON canal TO plataforma_app;
    GRANT EXECUTE ON FUNCTION fn_borrar_canal_vacio(uuid) TO plataforma_app;
  END IF;
END $$;
COMMIT;
