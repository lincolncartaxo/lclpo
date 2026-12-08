-- LclPlan — Fase 1 de segurança
-- Aplicação MANUAL no SQL Editor do Supabase.
-- Não executar automaticamente pelo frontend.
-- Pré-requisito: migrations de links públicos e composição própria já aplicadas.

BEGIN;

-- 1) Links públicos: impedir INSERT/UPDATE/DELETE direto por authenticated.
-- O frontend usa exclusivamente as RPCs criar/listar/revogar.
REVOKE ALL ON TABLE public.orcamento_public_links FROM authenticated, anon;

-- Defesa adicional: manter a policy restritiva para qualquer papel que receba
-- acesso de tabela no futuro. O WITH CHECK também valida o orçamento.
DROP POLICY IF EXISTS "links públicos do próprio orçamento"
  ON public.orcamento_public_links;
CREATE POLICY "links públicos do próprio orçamento"
  ON public.orcamento_public_links
  FOR ALL TO authenticated
  USING (
    created_by = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.orcamentos o
      WHERE o.id = orcamento_id
        AND (
          (o.organization_id IS NOT NULL
           AND public.is_organization_member(o.organization_id))
          OR (o.organization_id IS NULL AND o.user_id = auth.uid())
        )
    )
  )
  WITH CHECK (
    created_by = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.orcamentos o
      WHERE o.id = orcamento_id
        AND (
          (o.organization_id IS NOT NULL
           AND public.is_organization_member(o.organization_id))
          OR (o.organization_id IS NULL AND o.user_id = auth.uid())
        )
    )
  );

-- 2) Link público: reduzir escrita em acessos repetidos.
-- O pacote continua público somente pelo token; não altera a leitura.
CREATE OR REPLACE FUNCTION public.obter_orcamento_publico(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_link public.orcamento_public_links%ROWTYPE;
  v_orc jsonb;
  v_items jsonb;
  v_bdis jsonb;
  v_cronograma jsonb;
BEGIN
  SELECT * INTO v_link
  FROM public.orcamento_public_links
  WHERE token_hash = encode(digest(COALESCE(p_token, ''), 'sha256'), 'hex')
    AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Link inválido, revogado ou expirado';
  END IF;

  SELECT to_jsonb(x) - 'id' - 'user_id' - 'organization_id' INTO v_orc
  FROM (
    SELECT o.nome, o.objeto, o.contrato, o.orgao, o.municipio, o.uf,
           o.engenheiro, o.crea, o.ref_precos, o.encargos_pct,
           o.encargos_modalidade, o.encargos_sociais, o.bdi_pct,
           o.contrapartida_pct, o.cronograma_meses, o.status
    FROM public.orcamentos o
    WHERE o.id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.ordem), '[]'::jsonb) INTO v_items
  FROM (
    SELECT i.ordem, i.etapa, i.item, i.fonte, i.codigo, i.descricao,
           i.unidade, i.quantidade, i.preco_unitario, i.memoria, i.bdi_id,
           i.desconto_licitacao
    FROM public.orcamento_itens i
    WHERE i.orcamento_id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at), '[]'::jsonb) INTO v_bdis
  FROM (
    SELECT b.id, b.nome, b.bdi_pct, b.created_at
    FROM public.orcamento_bdis b
    WHERE b.orcamento_id = v_link.orcamento_id
  ) x;

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.etapa, x.mes), '[]'::jsonb) INTO v_cronograma
  FROM (
    SELECT c.etapa, c.mes, c.percentual
    FROM public.orcamento_cronograma c
    WHERE c.orcamento_id = v_link.orcamento_id
  ) x;

  -- Não grava em cada visita: no máximo uma escrita a cada cinco minutos.
  UPDATE public.orcamento_public_links
  SET last_accessed_at = now(),
      access_count = access_count + 1
  WHERE id = v_link.id
    AND (
      last_accessed_at IS NULL
      OR last_accessed_at < now() - interval '5 minutes'
    );

  RETURN jsonb_build_object(
    'orcamento', v_orc,
    'itens', v_items,
    'bdis', v_bdis,
    'cronograma', v_cronograma
  );
END;
$$;

REVOKE ALL ON FUNCTION public.obter_orcamento_publico(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obter_orcamento_publico(text) TO anon, authenticated;

COMMIT;

-- TESTES MANUAIS:
-- 1) Usuário A cria link para orçamento próprio: deve funcionar.
-- 2) Usuário A tenta criar link para UUID de orçamento da empresa B: deve falhar.
-- 3) Acesso público repetido ao mesmo token não incrementa access_count mais de 1x em 5 min.
-- 4) Token expirado, revogado e inválido: devem falhar.
