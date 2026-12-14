-- Correção da auditoria: isolamento do cache por organização.
--
-- IMPORTANTE:
-- 1. Aplicar depois de 10_fase3_protecao_recursao_organizacao_ltrim.sql
--    e 11_correcao_auditoria_autorizacao_cache.sql (ou security/02).
-- 2. Esta versão preserva a lógica de produção das RPCs de importação.
--    Não substituir essas RPCs pela versão simplificada de 20261018.
-- 3. As importações analíticas ignoram marcadores, removem itens obsoletos,
--    aceitam vírgula decimal e validam tipo_item antes de gravar.

BEGIN;

-- Edições normais não devem limpar o cache de todas as empresas.
DROP TRIGGER IF EXISTS invalidar_cache_custos_base_referencial_composicoes
  ON public.catalogo_composicoes;
DROP TRIGGER IF EXISTS invalidar_cache_custos_base_referencial_insumos
  ON public.catalogo_insumos;

-- A invalidação por organização precisa funcionar para admin e edições
-- compartilhadas, não apenas para o membro que executa a operação.
ALTER FUNCTION public.invalidar_cache_custos_composicoes() SECURITY DEFINER;

-- invalidar_cache_custos_base_referencial() é uma função de trigger e não
-- pode ser chamada por PERFORM fora de um trigger. As RPCs usam esta função
-- comum; os triggers continuam usando a função RETURNS trigger original.
CREATE OR REPLACE FUNCTION public.limpar_cache_custos_referencial()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.catalogo_composicoes_custos_cache WHERE true;
END;
$$;

REVOKE ALL ON FUNCTION public.limpar_cache_custos_referencial()
  FROM PUBLIC, anon, authenticated;

-- Definição atual da RPC de composições. A coluna classe existe quando
-- suportada pelo schema, mas não faz parte do upsert: o importador atual não
-- envia esse campo e uma reimportação sem classe não pode apagar um valor
-- previamente armazenado. A limpeza global ocorre somente depois da carga.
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

-- Definição de produção da importação analítica, preservando todas as regras
-- de 20261101_import_analiticas_ignorar_marcadores.sql. A limpeza global
-- ocorre somente depois da carga.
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

  -- Cada carga analítica substitui a estrutura recebida para cada composição;
  -- isso remove itens obsoletos e evita custo inflado após reimportações.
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

-- Verificação:
-- SELECT p.oid::regprocedure, p.prosecdef
-- FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('invalidar_cache_custos_composicoes',
--                     'upsert_catalogo_composicoes_lote',
--                     'upsert_catalogo_composicao_itens_lote');
