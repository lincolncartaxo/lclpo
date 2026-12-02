-- Permite que composições próprias utilizem cotações corporativas como componentes.
-- A cotação mantém o vínculo por cotacao_id e o valor é sempre recalculado
-- pela função corporativa, respeitando a empresa e o método escolhido.

ALTER TABLE public.catalogo_composicao_itens
  ADD COLUMN IF NOT EXISTS cotacao_id uuid NULL
    REFERENCES public.cotacoes_empresa(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS catalogo_composicao_itens_cotacao_idx
  ON public.catalogo_composicao_itens(cotacao_id)
  WHERE cotacao_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.salvar_composicao_propria(payload jsonb, itens jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_codigo text := NULLIF(btrim(payload->>'codigo'), '');
  v_descricao text := NULLIF(btrim(payload->>'descricao'), '');
  v_unidade text := NULLIF(btrim(payload->>'unidade'), '');
  v_existing record;
  v_invalid integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sessão inválida';
  END IF;
  IF v_codigo IS NULL OR v_descricao IS NULL THEN
    RAISE EXCEPTION 'Código e descrição são obrigatórios';
  END IF;
  IF jsonb_typeof(itens) <> 'array' OR jsonb_array_length(itens) = 0 THEN
    RAISE EXCEPTION 'Adicione pelo menos um componente';
  END IF;

  SELECT count(*) INTO v_invalid
  FROM jsonb_array_elements(itens) AS rec
  WHERE NULLIF(btrim(rec->>'codigo_item'), '') IS NULL
     OR upper(btrim(rec->>'tipo_item')) NOT IN ('INSUMO', 'COMPOSICAO', 'COTACAO')
     OR NULLIF(btrim(rec->>'fonte_item'), '') IS NULL
     OR NULLIF(replace(rec->>'coeficiente', ',', '.'), '') IS NULL
     OR (upper(btrim(rec->>'tipo_item')) = 'COTACAO' AND NULLIF(btrim(rec->>'cotacao_id'), '') IS NULL);
  IF v_invalid > 0 THEN
    RAISE EXCEPTION 'Cada componente deve informar fonte, tipo, código e coeficiente; cotações também exigem cotacao_id';
  END IF;

  SELECT id_empresa INTO v_org
  FROM public.profiles
  WHERE id = auth.uid();
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Usuário não está vinculado a uma empresa';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(itens) AS rec
    JOIN public.cotacoes_empresa c ON c.id = NULLIF(btrim(rec->>'cotacao_id'), '')::uuid
    WHERE upper(btrim(rec->>'tipo_item')) = 'COTACAO'
      AND c.organization_id <> v_org
  ) THEN
    RAISE EXCEPTION 'A composição só pode usar cotações da empresa do usuário';
  END IF;

  SELECT organization_id, created_by
    INTO v_existing
    FROM public.catalogo_composicoes
   WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.organization_id IS DISTINCT FROM v_org
       AND v_existing.created_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Sem permissão para alterar esta composição';
    END IF;
    UPDATE public.catalogo_composicoes
       SET descricao = v_descricao, unidade = v_unidade
     WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo;
  ELSE
    INSERT INTO public.catalogo_composicoes
      (codigo, fonte, descricao, unidade, organization_id, created_by, access_mode)
    VALUES
      (v_codigo, 'PRÓPRIA', v_descricao, v_unidade, v_org, auth.uid(), 'private');
  END IF;

  DELETE FROM public.catalogo_composicao_itens
   WHERE fonte = 'PRÓPRIA' AND codigo_composicao = v_codigo;

  INSERT INTO public.catalogo_composicao_itens
    (codigo_composicao, fonte, fonte_item, tipo_item, codigo_item, cotacao_id, coeficiente)
  SELECT v_codigo,
         'PRÓPRIA',
         btrim(rec->>'fonte_item'),
         upper(btrim(rec->>'tipo_item')),
         btrim(rec->>'codigo_item'),
         NULLIF(btrim(rec->>'cotacao_id'), '')::uuid,
         replace(rec->>'coeficiente', ',', '.')::numeric
    FROM jsonb_array_elements(itens) AS rec;

  RETURN v_codigo;
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_composicao_propria(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salvar_composicao_propria(jsonb, jsonb) TO authenticated;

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
BEGIN
  v_uf_search := COALESCE(v_uf_search, 'PB');
  IF v_mes_search ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    v_mes_search := left(v_mes_search, 7);
  END IF;
  v_col_preco := CASE WHEN p_regime = 'desonerado' THEN 'preco_desonerado' ELSE 'preco_nao_desonerado' END;

  FOR v_item IN
    SELECT tipo_item, codigo_item, cotacao_id, coeficiente, fonte_item
    FROM public.catalogo_composicao_itens
    WHERE fonte = p_fonte
      AND (codigo_composicao = v_codigo OR ltrim(codigo_composicao, '0') = ltrim(v_codigo, '0'))
  LOOP
    v_codigo_item := btrim(v_item.codigo_item);
    v_item_fonte := NULLIF(btrim(v_item.fonte_item), '');

    IF upper(v_item.tipo_item) = 'COTACAO' THEN
      v_preco_item := public.calcular_cotacao(v_item.cotacao_id);
      v_custo := v_custo + COALESCE(v_preco_item, 0) * COALESCE(v_item.coeficiente, 0);
    ELSE
      IF v_item_fonte IS NULL AND upper(p_fonte) IN ('PRÓPRIA', 'PROPRIA') THEN
        IF upper(v_item.tipo_item) = 'INSUMO' THEN
          SELECT p.fonte INTO v_item_fonte
          FROM public.precos_historicos_insumos p
          WHERE (p.codigo_insumo = v_codigo_item OR ltrim(p.codigo_insumo, '0') = ltrim(v_codigo_item, '0'))
            AND (p.uf = v_uf_search OR p.uf = 'BR')
            AND (v_mes_search IS NULL OR p.mes_ref = v_mes_search)
          ORDER BY (p.uf = v_uf_search) DESC, p.mes_ref DESC LIMIT 1;
        ELSE
          SELECT c.fonte INTO v_item_fonte
          FROM public.catalogo_composicoes c
          WHERE (c.codigo = v_codigo_item OR ltrim(c.codigo, '0') = ltrim(v_codigo_item, '0'))
            AND upper(c.fonte) NOT IN ('PRÓPRIA', 'PROPRIA')
          ORDER BY c.fonte LIMIT 1;
        END IF;
      END IF;
      v_item_fonte := COALESCE(v_item_fonte, p_fonte);

      IF upper(v_item.tipo_item) = 'INSUMO' THEN
        IF v_mes_search IS NULL THEN
          EXECUTE format('SELECT %I FROM public.precos_historicos_insumos WHERE (codigo_insumo = $1 OR ltrim(codigo_insumo, ''0'') = ltrim($1, ''0'')) AND fonte = $2 AND (uf = $3 OR uf = ''BR'') ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco)
            INTO v_preco_item USING v_codigo_item, v_item_fonte, v_uf_search;
        ELSE
          EXECUTE format('SELECT %I FROM public.precos_historicos_insumos WHERE (codigo_insumo = $1 OR ltrim(codigo_insumo, ''0'') = ltrim($1, ''0'')) AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4 ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco)
            INTO v_preco_item USING v_codigo_item, v_item_fonte, v_uf_search, v_mes_search;
        END IF;
        v_custo := v_custo + COALESCE(v_preco_item, 0) * COALESCE(v_item.coeficiente, 0);
      ELSE
        v_child := public.calcular_custo_composicao(v_item_fonte, v_codigo_item, v_uf_search, COALESCE(v_mes_search, ''), p_regime);
        v_custo := v_custo + COALESCE(v_child, 0) * COALESCE(v_item.coeficiente, 0);
      END IF;
    END IF;
  END LOOP;

  v_col_preco := CASE WHEN p_regime = 'desonerado' THEN 'custo_desonerado' ELSE 'custo_nao_desonerado' END;
  IF v_mes_search IS NULL THEN
    EXECUTE format('SELECT %I FROM public.precos_historicos_composicoes WHERE (codigo_composicao = $1 OR ltrim(codigo_composicao, ''0'') = ltrim($1, ''0'')) AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND %I > 0 ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco, v_col_preco)
      INTO v_direct USING v_codigo, p_fonte, v_uf_search;
  ELSE
    EXECUTE format('SELECT %I FROM public.precos_historicos_composicoes WHERE (codigo_composicao = $1 OR ltrim(codigo_composicao, ''0'') = ltrim($1, ''0'')) AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4 AND %I > 0 ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco, v_col_preco)
      INTO v_direct USING v_codigo, p_fonte, v_uf_search, v_mes_search;
  END IF;

  IF v_direct IS NOT NULL AND upper(COALESCE(p_fonte, '')) NOT IN ('PRÓPRIA', 'PROPRIA') THEN RETURN v_direct; END IF;
  IF v_custo > 0 THEN RETURN round(v_custo, 2); END IF;
  RETURN COALESCE(v_direct, 0);
END;
$$;

GRANT EXECUTE ON FUNCTION public.calcular_custo_composicao(text, text, text, text, text) TO authenticated, service_role;
