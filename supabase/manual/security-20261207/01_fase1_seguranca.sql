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

-- 3) Cálculo de composição própria: SECURITY DEFINER não pode aceitar código
-- próprio de outra empresa. A checagem é feita em toda chamada, inclusive nas
-- chamadas recursivas de composições próprias filhas.
CREATE OR REPLACE FUNCTION public.calcular_custo_composicao(
  p_fonte text,
  p_codigo text,
  p_uf text,
  p_mes_ref text DEFAULT '',
  p_regime text DEFAULT 'nao_desonerado'
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_custo numeric := 0;
  v_item record;
  v_preco_item numeric;
  v_child numeric;
  v_direct numeric;
  v_col_preco text;
  v_item_fonte text;
  v_uf_search text := upper(NULLIF(btrim(p_uf), ''));
  v_mes_search text := NULLIF(btrim(p_mes_ref), '');
  v_codigo text := btrim(p_codigo);
  v_codigo_item text;
  v_org uuid;
BEGIN
  -- A autorização precisa ocorrer antes de qualquer leitura de itens ou preços.
  IF translate(upper(COALESCE(p_fonte, '')), 'Ó', 'O') = 'PROPRIA' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Sessão inválida' USING ERRCODE = '42501';
    END IF;

    SELECT c.organization_id
      INTO v_org
    FROM public.catalogo_composicoes c
    WHERE c.fonte IN ('PRÓPRIA', 'PROPRIA')
      AND c.codigo = v_codigo
    LIMIT 1;

    IF v_org IS NULL OR NOT public.is_organization_member(v_org) THEN
      RAISE EXCEPTION 'Composição própria não encontrada ou sem permissão'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  v_uf_search := COALESCE(v_uf_search, 'PB');
  IF v_mes_search ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    v_mes_search := left(v_mes_search, 7);
  END IF;
  v_col_preco := CASE
    WHEN p_regime = 'desonerado' THEN 'preco_desonerado'
    ELSE 'preco_nao_desonerado'
  END;

  FOR v_item IN
    SELECT tipo_item, codigo_item, cotacao_id, coeficiente, fonte_item
    FROM public.catalogo_composicao_itens
    WHERE fonte = p_fonte
      AND (codigo_composicao = v_codigo
           OR ltrim(codigo_composicao, '0') = ltrim(v_codigo, '0'))
  LOOP
    v_codigo_item := btrim(v_item.codigo_item);
    v_item_fonte := NULLIF(btrim(v_item.fonte_item), '');

    IF v_item.cotacao_id IS NOT NULL
       OR upper(v_item.tipo_item) = 'COTACAO'
       OR upper(v_item_fonte) = 'COTAÇÃO' THEN
      v_preco_item := public.calcular_cotacao(v_item.cotacao_id);
      v_custo := v_custo + COALESCE(v_preco_item, 0)
        * COALESCE(v_item.coeficiente, 0);
    ELSE
      IF v_item_fonte IS NULL
         AND translate(upper(p_fonte), 'Ó', 'O') = 'PROPRIA' THEN
        IF upper(v_item.tipo_item) = 'INSUMO' THEN
          SELECT p.fonte INTO v_item_fonte
          FROM public.precos_historicos_insumos p
          WHERE (p.codigo_insumo = v_codigo_item
                 OR ltrim(p.codigo_insumo, '0') = ltrim(v_codigo_item, '0'))
            AND (p.uf = v_uf_search OR p.uf = 'BR')
            AND (v_mes_search IS NULL OR p.mes_ref = v_mes_search)
          ORDER BY (p.uf = v_uf_search) DESC, p.mes_ref DESC
          LIMIT 1;
        ELSE
          SELECT c.fonte INTO v_item_fonte
          FROM public.catalogo_composicoes c
          WHERE (c.codigo = v_codigo_item
                 OR ltrim(c.codigo, '0') = ltrim(v_codigo_item, '0'))
            AND translate(upper(c.fonte), 'Ó', 'O') <> 'PROPRIA'
          ORDER BY c.fonte
          LIMIT 1;
        END IF;
      END IF;
      v_item_fonte := COALESCE(v_item_fonte, p_fonte);

      IF upper(v_item.tipo_item) = 'INSUMO' THEN
        IF v_mes_search IS NULL THEN
          EXECUTE format(
            'SELECT %I FROM public.precos_historicos_insumos
             WHERE (codigo_insumo = $1 OR ltrim(codigo_insumo, ''0'') = ltrim($1, ''0''))
               AND fonte = $2 AND (uf = $3 OR uf = ''BR'')
             ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco)
          INTO v_preco_item
          USING v_codigo_item, v_item_fonte, v_uf_search;
        ELSE
          EXECUTE format(
            'SELECT %I FROM public.precos_historicos_insumos
             WHERE (codigo_insumo = $1 OR ltrim(codigo_insumo, ''0'') = ltrim($1, ''0''))
               AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4
             ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco)
          INTO v_preco_item
          USING v_codigo_item, v_item_fonte, v_uf_search, v_mes_search;
        END IF;
        v_custo := v_custo + COALESCE(v_preco_item, 0)
          * COALESCE(v_item.coeficiente, 0);
      ELSE
        v_child := public.calcular_custo_composicao(
          v_item_fonte, v_codigo_item, v_uf_search,
          COALESCE(v_mes_search, ''), p_regime
        );
        v_custo := v_custo + COALESCE(v_child, 0)
          * COALESCE(v_item.coeficiente, 0);
      END IF;
    END IF;
  END LOOP;

  v_col_preco := CASE
    WHEN p_regime = 'desonerado' THEN 'custo_desonerado'
    ELSE 'custo_nao_desonerado'
  END;
  IF v_mes_search IS NULL THEN
    EXECUTE format(
      'SELECT %I FROM public.precos_historicos_composicoes
       WHERE (codigo_composicao = $1 OR ltrim(codigo_composicao, ''0'') = ltrim($1, ''0''))
         AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND %I > 0
       ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco, v_col_preco)
    INTO v_direct USING v_codigo, p_fonte, v_uf_search;
  ELSE
    EXECUTE format(
      'SELECT %I FROM public.precos_historicos_composicoes
       WHERE (codigo_composicao = $1 OR ltrim(codigo_composicao, ''0'') = ltrim($1, ''0''))
         AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4
         AND %I > 0
       ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco, v_col_preco)
    INTO v_direct USING v_codigo, p_fonte, v_uf_search, v_mes_search;
  END IF;

  IF v_direct IS NOT NULL
     AND translate(upper(COALESCE(p_fonte, '')), 'Ó', 'O') <> 'PROPRIA' THEN
    RETURN v_direct;
  END IF;
  IF v_custo > 0 THEN
    RETURN round(v_custo, 2);
  END IF;
  RETURN COALESCE(v_direct, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_custo_composicao(text, text, text, text, text)
  TO authenticated, service_role;

COMMIT;

-- TESTES MANUAIS OBRIGATÓRIOS:
-- 1) Usuário A cria link para orçamento próprio: deve funcionar.
-- 2) Usuário A tenta criar link para UUID de orçamento da empresa B: deve falhar.
-- 3) Usuário A tenta chamar calcular_custo_composicao com composição da empresa B: deve falhar.
-- 4) Usuário A calcula composição própria da própria empresa: deve funcionar.
-- 5) Acesso público repetido ao mesmo token não deve incrementar access_count
--    mais de uma vez em uma janela de cinco minutos.
-- 6) Testar token expirado, revogado e token inválido.
