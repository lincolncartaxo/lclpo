-- Índices para as buscas ILIKE '%texto%'.
-- Execute somente depois de revisar o diagnóstico 00.
-- Esta versão detecta automaticamente o schema de pg_trgm.

DO $$
DECLARE
  v_schema text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
      CREATE SCHEMA extensions;
    END IF;
    CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
  END IF;

  SELECT n.nspname
    INTO v_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'Não foi possível localizar o schema da extensão pg_trgm';
  END IF;

  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS catalogo_composicoes_descricao_trgm_idx ON public.catalogo_composicoes USING gin (descricao %I.gin_trgm_ops)',
    v_schema
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS catalogo_composicoes_codigo_trgm_idx ON public.catalogo_composicoes USING gin (codigo %I.gin_trgm_ops)',
    v_schema
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS catalogo_insumos_descricao_trgm_idx ON public.catalogo_insumos USING gin (descricao %I.gin_trgm_ops)',
    v_schema
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS catalogo_insumos_codigo_trgm_idx ON public.catalogo_insumos USING gin (codigo %I.gin_trgm_ops)',
    v_schema
  );
END $$;

ANALYZE public.catalogo_composicoes;
ANALYZE public.catalogo_insumos;

-- Reversão:
-- DROP INDEX IF EXISTS public.catalogo_composicoes_descricao_trgm_idx;
-- DROP INDEX IF EXISTS public.catalogo_composicoes_codigo_trgm_idx;
-- DROP INDEX IF EXISTS public.catalogo_insumos_descricao_trgm_idx;
-- DROP INDEX IF EXISTS public.catalogo_insumos_codigo_trgm_idx;
