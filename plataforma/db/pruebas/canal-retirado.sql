-- Canal retirado y borrado de un canal vacío (migración 31; docs/10 §8.4 punto 73 (i) y (v), docs/19 §4 AB), plantado: cada caso intenta lo
-- prohibido y espera el rechazo de la base; al final, lo legítimo pasa como plataforma_app. Todo ocurre dentro de una transacción que
-- termina en ROLLBACK: no queda nada en la base. NO toca la pila en marcha más que para leer y deshacer: corre contra la base que esté arriba,
-- como reglas-identidad.sql; la prueba de «reaplicar la migración dos veces» y la del bloqueo entre sesiones no caben en una sola
-- transacción y las hace plataforma/pruebas/canal-retirado-integracion.sh en una base desechable. Salida: una línea OK o FALLA por regla.
--   docker compose exec -T timescaledb psql -X -U plataforma -d plataforma -v ON_ERROR_STOP=1 -tA < db/pruebas/canal-retirado.sql
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
CREATE TEMP TABLE resultado (orden int, linea text) ON COMMIT DROP;
DO $$
DECLARE
  s uuid; z uuid; d uuid; vacio uuid; lleno uuid; filas int; borro boolean; hay boolean;
BEGIN
  SELECT id INTO s FROM sitio ORDER BY id LIMIT 1;
  SELECT id INTO z FROM zona WHERE sitio_id = s ORDER BY id LIMIT 1;
  IF s IS NULL OR z IS NULL THEN
    INSERT INTO resultado VALUES (0, 'FALLA no hay un sitio con zona donde plantar los casos (¿falta la semilla?)');
    RETURN;
  END IF;
  INSERT INTO dispositivo (zona_id, id_fisico, nombre) VALUES (z, 'prueba-retirado-d', 'prueba') RETURNING id INTO d;
  INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES (d, 'temperatura') RETURNING id INTO lleno;
  INSERT INTO canal (dispositivo_id, magnitud_codigo) VALUES (d, 'humedad') RETURNING id INTO vacio;
  INSERT INTO medicion (canal_id, tiempo, valor, unidad, recibido_en, origen_tiempo) VALUES (lleno, now(), 20, 'Cel', now(), 'recepcion');
  INSERT INTO regla_umbral (canal_id, umbral_alto, histeresis) VALUES (vacio, 80, 1);

  -- 1) La columna existe, admite nulo y los canales existentes quedan en uso.
  SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'canal' AND column_name = 'retirado_en'
                   AND data_type = 'timestamp with time zone' AND is_nullable = 'YES') INTO hay;
  INSERT INTO resultado VALUES (1, CASE WHEN hay AND (SELECT retirado_en IS NULL FROM canal WHERE id = lleno)
    THEN 'OK    canal.retirado_en existe (timestamptz, admite nulo) y un canal nuevo nace en uso'
    ELSE 'FALLA falta canal.retirado_en, o no es timestamptz nullable, o un canal nuevo nace retirado' END);

  -- 2) La aplicación puede actualizar retirado_en (y el disparador mueve actualizado_en) pero no el resto de la fila.
  BEGIN
    SET LOCAL ROLE plataforma_app;
    UPDATE canal SET retirado_en = now() WHERE id = lleno;
    GET DIAGNOSTICS filas = ROW_COUNT;
    RESET ROLE;
    INSERT INTO resultado VALUES (2, CASE WHEN filas = 1 AND (SELECT retirado_en IS NOT NULL FROM canal WHERE id = lleno)
      THEN 'OK    plataforma_app puede actualizar canal.retirado_en'
      ELSE 'FALLA el UPDATE de retirado_en como plataforma_app no cambió la fila' END);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (2, 'FALLA plataforma_app no pudo actualizar retirado_en: ' || SQLERRM);
  END;
  BEGIN
    SET LOCAL ROLE plataforma_app;
    UPDATE canal SET magnitud_codigo = magnitud_codigo WHERE id = lleno;
    RESET ROLE;
    INSERT INTO resultado VALUES (3, 'FALLA plataforma_app pudo actualizar otra columna de canal (magnitud_codigo)');
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (3, 'OK    plataforma_app no puede actualizar otras columnas de canal (magnitud_codigo)');
  WHEN OTHERS THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (3, 'FALLA error inesperado al probar otra columna: ' || SQLERRM);
  END;

  -- 4) La aplicación no puede borrar en canal, ni de un canal vacío: solo por la función.
  BEGIN
    SET LOCAL ROLE plataforma_app;
    DELETE FROM canal WHERE id = vacio;
    RESET ROLE;
    INSERT INTO resultado VALUES (4, 'FALLA plataforma_app pudo hacer DELETE FROM canal');
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (4, 'OK    plataforma_app no puede hacer DELETE FROM canal');
  WHEN OTHERS THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (4, 'FALLA error inesperado al probar DELETE: ' || SQLERRM);
  END;

  -- 5) La función se niega con un canal con mediciones (devuelve false y el canal sigue); también el dueño, por la clave foránea, si lo intentara.
  BEGIN
    SET LOCAL ROLE plataforma_app;
    borro := fn_borrar_canal_vacio(lleno);
    RESET ROLE;
    INSERT INTO resultado VALUES (5, CASE WHEN borro = false AND EXISTS (SELECT 1 FROM canal WHERE id = lleno)
      THEN 'OK    fn_borrar_canal_vacio se niega con un canal con mediciones (devuelve false, el canal sigue)'
      ELSE 'FALLA fn_borrar_canal_vacio borró o dijo haber borrado un canal con mediciones' END);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (5, 'FALLA fn_borrar_canal_vacio con mediciones: error inesperado: ' || SQLERRM);
  END;
  BEGIN
    DELETE FROM canal WHERE id = lleno;
    INSERT INTO resultado VALUES (6, 'FALLA el dueño pudo borrar un canal con mediciones: falta la clave foránea de medicion');
  EXCEPTION WHEN foreign_key_violation THEN
    INSERT INTO resultado VALUES (6, 'OK    la clave foránea de medicion impide borrar un canal con mediciones (segunda guarda)');
  WHEN OTHERS THEN
    INSERT INTO resultado VALUES (6, 'FALLA error inesperado al borrar con mediciones: ' || SQLERRM);
  END;

  -- 7) La función borra un canal vacío, con su regla (ON DELETE CASCADE); dos veces: la segunda dice false (ya no existe).
  BEGIN
    SET LOCAL ROLE plataforma_app;
    borro := fn_borrar_canal_vacio(vacio);
    RESET ROLE;
    INSERT INTO resultado VALUES (7, CASE WHEN borro = true AND NOT EXISTS (SELECT 1 FROM canal WHERE id = vacio)
                                           AND NOT EXISTS (SELECT 1 FROM regla_umbral WHERE canal_id = vacio)
      THEN 'OK    fn_borrar_canal_vacio borra un canal sin mediciones y la regla cae con él'
      ELSE 'FALLA fn_borrar_canal_vacio no borró el canal vacío o dejó su regla' END);
    SET LOCAL ROLE plataforma_app;
    borro := fn_borrar_canal_vacio(vacio);
    RESET ROLE;
    INSERT INTO resultado VALUES (8, CASE WHEN borro = false THEN 'OK    repetir el borrado (el canal ya no existe) devuelve false, sin error'
      ELSE 'FALLA repetir el borrado devolvió true' END);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    INSERT INTO resultado VALUES (7, 'FALLA fn_borrar_canal_vacio con un canal vacío: error inesperado: ' || SQLERRM);
  END;

  -- 9) Es SECURITY DEFINER con search_path fijo, y no la ejecuta cualquiera (PUBLIC sin permiso; solo plataforma_app).
  INSERT INTO resultado VALUES (9, CASE WHEN (SELECT p.prosecdef AND p.proconfig::text LIKE '%search_path=public, pg_temp%' FROM pg_proc p WHERE p.proname = 'fn_borrar_canal_vacio')
    THEN 'OK    fn_borrar_canal_vacio es SECURITY DEFINER con search_path fijo (public, pg_temp)'
    ELSE 'FALLA fn_borrar_canal_vacio no es SECURITY DEFINER o no fija su search_path' END);
  INSERT INTO resultado VALUES (10, CASE WHEN has_function_privilege('plataforma_app', 'fn_borrar_canal_vacio(uuid)', 'EXECUTE')
                                           AND NOT has_function_privilege('public', 'fn_borrar_canal_vacio(uuid)', 'EXECUTE')
    THEN 'OK    solo plataforma_app ejecuta fn_borrar_canal_vacio (PUBLIC no)'
    ELSE 'FALLA los permisos de ejecución de fn_borrar_canal_vacio no son «solo plataforma_app»' END);
END $$;
SELECT linea FROM resultado ORDER BY orden;
ROLLBACK;
SELECT CASE WHEN (SELECT count(*) FROM dispositivo WHERE id_fisico = 'prueba-retirado-d') = 0
            THEN 'OK    no quedó nada de la prueba del canal retirado en la base'
            ELSE 'FALLA quedaron filas de la prueba del canal retirado (¿COMMIT en vez de ROLLBACK?)' END;
