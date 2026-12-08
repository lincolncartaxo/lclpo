-- Correção da auditoria: isolamento do cache por organização.
-- Aplicar depois de 02_calculo_autorizado.sql ou 11_correcao_auditoria_autorizacao_cache.sql.

BEGIN;

-- Edições normais não devem limpar o cache de todas as empresas.
DROP TRIGGER IF EXISTS invalidar_cache_custos_base_referencial_composicoes
  ON public.catalogo_composicoes;
DROP TRIGGER IF EXISTS invalidar_cache_custos_base_referencial_insumos
  ON public.catalogo_insumos;

-- A invalidação por organização precisa funcionar para admin e edições
-- compartilhadas, não apenas para o membro que executa a operação.
ALTER FUNCTION public.invalidar_cache_custos_composicoes() SECURITY DEFINER;

-- Importações oficiais podem alterar dependências globais. A limpeza global
-- é feita uma vez por RPC, depois da carga, e não por trigger em cada linha.
CREATE OR REPLACE FUNCTION public.upsert_catalogo_composicoes_lote(payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_import_admin();
  INSERT INTO public.catalogo_composicoes (codigo, fonte, descricao, unidade, classe)
  SELECT btrim(rec->>'codigo'), upper(btrim(rec->>'fonte')),
         COALESCE(NULLIF(btrim(rec->>'descricao'), ''), '[Descrição não informada]'),
         NULLIF(btrim(rec->>'unidade'), ''), NULLIF(btrim(rec->>'classe'), '')
  FROM jsonb_array_elements(payload) rec
  WHERE NULLIF(btrim(rec->>'codigo'), '') IS NOT NULL
  ON CONFLICT (codigo, fonte) DO UPDATE
    SET descricao = EXCLUDED.descricao,
        unidade = EXCLUDED.unidade,
        classe = EXCLUDED.classe;

  PERFORM public.invalidar_cache_custos_base_referencial();
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_catalogo_composicao_itens_lote(payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_import_admin();
  INSERT INTO public.catalogo_composicao_itens
    (codigo_composicao, fonte, tipo_item, codigo_item, coeficiente)
  SELECT btrim(rec->>'codigo_composicao'), upper(btrim(rec->>'fonte')),
         upper(btrim(rec->>'tipo_item')), btrim(rec->>'codigo_item'),
         COALESCE(NULLIF(rec->>'coeficiente', '')::numeric, 0)
  FROM jsonb_array_elements(payload) rec
  ON CONFLICT (codigo_composicao, fonte, tipo_item, codigo_item)
  DO UPDATE SET coeficiente = EXCLUDED.coeficiente;

  PERFORM public.invalidar_cache_custos_base_referencial();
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
