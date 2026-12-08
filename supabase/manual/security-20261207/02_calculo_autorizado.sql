-- LclPlan — Fase 1 de segurança (PARTE B): cálculo autorizado.
-- Aplicação MANUAL no SQL Editor do Supabase.
-- Pré-requisito: 10_fase3_protecao_recursao_organizacao_ltrim.sql aplicado.
-- Esta versão substitui o antigo bloco 3 de 01_fase1_seguranca.sql.
-- Não aplicar o antigo 01 inteiro.

-- Fase 3 — correções da auditoria
-- Aplicar depois de 10_fase3_protecao_recursao_organizacao_ltrim.sql.
-- Corrige a autorização do SECURITY DEFINER e invalida cache após reimportações.

BEGIN;

-- Espelha a policy efetiva de catalogo_composicoes para a composição raiz.
-- A recursão interna não repete esta consulta por nível.
CREATE OR REPLACE FUNCTION public.pode_acessar_composicao_propria(
  p_fonte text,
  p_codigo text
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE
    WHEN public.normalizar_fonte_composicao(p_fonte) <> 'PRÓPRIA' THEN true
    WHEN auth.uid() IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.catalogo_composicoes c
      WHERE public.normalizar_fonte_composicao(c.fonte) = 'PRÓPRIA'
        AND ltrim(btrim(c.codigo), '0') = ltrim(btrim(p_codigo), '0')
        AND (
          lower(COALESCE(c.access_mode, 'private')) = 'public'
          OR c.created_by = auth.uid()
          OR public.has_role(auth.uid(), 'admin'::public.app_role)
          OR (c.organization_id IS NOT NULL
              AND public.is_organization_member(c.organization_id))
          OR EXISTS (
            SELECT 1
            FROM public.composicao_shares s
            WHERE s.fonte = c.fonte
              AND s.codigo_composicao = c.codigo
              AND public.is_organization_member(s.organization_id)
          )
        )
    )
  END
$$;

REVOKE ALL ON FUNCTION public.pode_acessar_composicao_propria(text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pode_acessar_composicao_propria(text, text)
  TO authenticated, service_role;

-- Substitui o wrapper SQL anterior. O helper recursivo continua privado e
-- mantém a guarda de ciclo/profundidade já instalada na Fase 3.
CREATE OR REPLACE FUNCTION public.calcular_custo_composicao(
  p_fonte text,
  p_codigo text,
  p_uf text,
  p_mes_ref text DEFAULT '',
  p_regime text DEFAULT 'nao_desonerado'
)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.pode_acessar_composicao_propria(p_fonte, p_codigo) THEN
    RAISE EXCEPTION 'Composição própria não encontrada ou sem permissão'
      USING ERRCODE = '42501';
  END IF;
  RETURN public.calcular_custo_composicao_recursivo(
    p_fonte, p_codigo, p_uf, p_mes_ref, p_regime, ARRAY[]::text[], 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.calcular_custo_composicao(text,text,text,text,text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_custo_composicao(text,text,text,text,text)
  TO authenticated, service_role;

-- Bases referenciais são globais: qualquer reimportação pode alterar o custo
-- de qualquer organização. Statement-level evita DELETE por linha em cargas.
CREATE OR REPLACE FUNCTION public.invalidar_cache_custos_base_referencial()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  DELETE FROM public.catalogo_composicoes_custos_cache;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.invalidar_cache_custos_base_referencial()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS invalidar_cache_custos_base_referencial_insumos
  ON public.catalogo_insumos;
CREATE TRIGGER invalidar_cache_custos_base_referencial_insumos
  AFTER INSERT OR UPDATE OR DELETE ON public.catalogo_insumos
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.invalidar_cache_custos_base_referencial();

-- A invalidação global ocorre explicitamente nas RPCs de importação oficiais;
-- edições normais usam invalidar_cache_custos_composicoes por organização.

ANALYZE public.catalogo_composicao_itens;
ANALYZE public.catalogo_composicoes;
ANALYZE public.catalogo_insumos;
ANALYZE public.precos_historicos_insumos;
ANALYZE public.precos_historicos_composicoes;

COMMIT;

-- Diagnóstico prévio recomendado:
-- SELECT fonte, count(*) FROM public.catalogo_composicoes
-- WHERE translate(upper(fonte), 'Ó', 'O') = 'PROPRIA' GROUP BY fonte;
