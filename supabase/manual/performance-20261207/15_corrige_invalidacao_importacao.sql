-- 15_corrige_invalidacao_importacao.sql
--
-- PROBLEMA: invalidar_cache_custos_base_referencial() é uma função de GATILHO
-- (RETURNS trigger). O PostgreSQL não permite chamá-la por PERFORM/SELECT.
-- Como o script 13 a chamava no fim das duas RPCs, a importação podia falhar
-- depois da carga e ser desfeita por rollback.
--
-- CORREÇÃO: função comum (RETURNS void) para limpar o cache, usada pelas RPCs.
-- A função de gatilho continua existindo para os triggers de preços. As RPCs
-- abaixo preservam a lógica da 13, inclusive o upsert sem classe.
--
-- Diagnóstico opcional antes de aplicar (deve falhar em bancos com a função
-- de trigger original):
-- SELECT public.invalidar_cache_custos_base_referencial();

BEGIN;

CREATE OR REPLACE FUNCTION public.limpar_cache_custos_referencial()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- WHERE true também é compatível com ambientes que aplicam pg-safeupdate.
  DELETE FROM public.catalogo_composicoes_custos_cache WHERE true;
END;
$$;

REVOKE ALL ON FUNCTION public.limpar_cache_custos_referencial()
  FROM PUBLIC, anon, authenticated;

-- Mantém a função usada pelos triggers de precos_historicos_* e usa WHERE
-- explícito para evitar rejeição por pg-safeupdate.
CREATE OR REPLACE FUNCTION public.invalidar_cache_custos_base_referencial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.catalogo_composicoes_custos_cache WHERE true;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.invalidar_cache_custos_base_referencial()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.upsert_catalogo_composicoes_lote(payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_import_admin();

  INSERT INTO public.catalogo_composicoes (codigo, fonte, descricao, unidade)
  SELECT btrim(rec->>'codigo'),
         upper(btrim(rec->>'fonte')),
         COALESCE(NULLIF(btrim(rec->>'descricao'), ''), '[Descrição não informada]'),
         NULLIF(btrim(rec->>'unidade'), '')
  FROM jsonb_array_elements(payload) AS rec
  WHERE NULLIF(btrim(rec->>'codigo'), '') IS NOT NULL
  ON CONFLICT (codigo, fonte) DO UPDATE
    SET descricao = EXCLUDED.descricao,
        unidade = EXCLUDED.unidade;

  PERFORM public.limpar_cache_custos_referencial();
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_catalogo_composicao_itens_lote(payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_import_admin();

  IF jsonb_typeof(payload) <> 'array' THEN
    RAISE EXCEPTION 'Payload analítico inválido: esperado um array';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(payload) rec
    WHERE NULLIF(btrim(rec->>'codigo_composicao'), '') IS NOT NULL
      AND NULLIF(btrim(rec->>'codigo_item'), '') IS NOT NULL
      AND upper(NULLIF(btrim(rec->>'tipo_item'), '')) NOT IN ('INSUMO', 'COMPOSICAO')
  ) THEN
    RAISE EXCEPTION 'Payload analítico contém tipo de item inválido';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(payload) rec
    WHERE NULLIF(btrim(rec->>'codigo_composicao'), '') IS NOT NULL
      AND NULLIF(btrim(rec->>'codigo_item'), '') IS NOT NULL
      AND upper(NULLIF(btrim(rec->>'tipo_item'), '')) IN ('INSUMO', 'COMPOSICAO')
  ) THEN
    RAISE EXCEPTION 'Payload analítico não contém itens válidos';
  END IF;

  DELETE FROM public.catalogo_composicao_itens ci
  USING (
    SELECT DISTINCT btrim(rec->>'codigo_composicao') AS codigo_composicao,
           upper(btrim(rec->>'fonte')) AS fonte
    FROM jsonb_array_elements(payload) rec
    WHERE NULLIF(btrim(rec->>'codigo_composicao'), '') IS NOT NULL
      AND NULLIF(btrim(rec->>'codigo_item'), '') IS NOT NULL
      AND upper(NULLIF(btrim(rec->>'tipo_item'), '')) IN ('INSUMO', 'COMPOSICAO')
  ) incoming
  WHERE ci.codigo_composicao = incoming.codigo_composicao
    AND ci.fonte = incoming.fonte;

  INSERT INTO public.catalogo_composicao_itens
    (codigo_composicao, fonte, tipo_item, codigo_item, coeficiente)
  SELECT btrim(rec->>'codigo_composicao'),
         upper(btrim(rec->>'fonte')),
         upper(btrim(rec->>'tipo_item')),
         btrim(rec->>'codigo_item'),
         COALESCE(NULLIF(replace(btrim(rec->>'coeficiente'), ',', '.'), '')::numeric, 0)
  FROM jsonb_array_elements(payload) rec
  WHERE NULLIF(btrim(rec->>'codigo_composicao'), '') IS NOT NULL
    AND NULLIF(btrim(rec->>'codigo_item'), '') IS NOT NULL
    AND upper(NULLIF(btrim(rec->>'tipo_item'), '')) IN ('INSUMO', 'COMPOSICAO');

  PERFORM public.limpar_cache_custos_referencial();
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_catalogo_composicoes_lote(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.upsert_catalogo_composicao_itens_lote(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_catalogo_composicoes_lote(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.upsert_catalogo_composicao_itens_lote(jsonb) TO authenticated, service_role;

COMMIT;

-- TESTE opcional como administrador de importação; tudo é desfeito:
-- BEGIN;
-- SELECT set_config('request.jwt.claims',
--   json_build_object('sub', 'UUID-DE-UM-ADMIN', 'role', 'authenticated')::text, true);
-- SELECT public.upsert_catalogo_composicoes_lote(
--   '[{"codigo":"ZZ-TESTE-IMP","fonte":"ZZTESTE","descricao":"teste","unidade":"UN"}]'::jsonb);
-- SELECT public.upsert_catalogo_composicao_itens_lote(
--   '[{"codigo_composicao":"ZZ-TESTE-IMP","fonte":"ZZTESTE","tipo_item":"INSUMO","codigo_item":"1","coeficiente":"1,5"}]'::jsonb);
-- ROLLBACK;
