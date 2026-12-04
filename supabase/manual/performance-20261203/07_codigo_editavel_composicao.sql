-- Permite editar o código de uma composição própria com segurança.
-- Execute manualmente no SQL Editor do Supabase após revisar.
-- A alteração é transacional e atualiza:
--   * a composição própria;
--   * os itens analíticos da própria composição;
--   * referências em outras composições próprias;
--   * itens de orçamento que usam o código antigo.

CREATE OR REPLACE FUNCTION public.salvar_composicao_propria(payload jsonb, itens jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_codigo text := NULLIF(btrim(payload->>'codigo'), '');
  v_codigo_anterior text := COALESCE(NULLIF(btrim(payload->>'codigo_anterior'), ''), v_codigo);
  v_descricao text := NULLIF(btrim(payload->>'descricao'), '');
  v_unidade text := NULLIF(btrim(payload->>'unidade'), '');
  v_existing record;
  v_exists boolean;
  v_invalid integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sessão inválida';
  END IF;
  IF v_codigo IS NULL OR v_descricao IS NULL THEN
    RAISE EXCEPTION 'Código e descrição são obrigatórios';
  END IF;
  IF v_codigo_anterior IS NULL THEN
    RAISE EXCEPTION 'Código anterior é obrigatório ao editar a composição';
  END IF;
  IF jsonb_typeof(itens) <> 'array' OR jsonb_array_length(itens) = 0 THEN
    RAISE EXCEPTION 'Adicione pelo menos um componente';
  END IF;

  SELECT count(*) INTO v_invalid
  FROM jsonb_array_elements(itens) AS rec
  WHERE NULLIF(btrim(rec->>'codigo_item'), '') IS NULL
     OR upper(btrim(rec->>'tipo_item')) NOT IN ('INSUMO', 'COMPOSICAO', 'COTACAO')
     OR NULLIF(btrim(rec->>'fonte_item'), '') IS NULL
     OR NULLIF(replace(rec->>'coeficiente', ',', '.'), '') IS NULL;
  IF v_invalid > 0 THEN
    RAISE EXCEPTION 'Cada componente deve informar fonte, tipo, código e coeficiente';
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
    WHERE NULLIF(btrim(rec->>'cotacao_id'), '') IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM public.cotacoes_empresa c
        WHERE c.id = NULLIF(btrim(rec->>'cotacao_id'), '')::uuid
          AND c.organization_id = v_org
      )
  ) THEN
    RAISE EXCEPTION 'A composição só pode usar cotações existentes da empresa do usuário';
  END IF;

  SELECT organization_id, created_by
    INTO v_existing
    FROM public.catalogo_composicoes
   WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo_anterior
   FOR UPDATE;
  v_exists := FOUND;

  IF NOT v_exists THEN
    RAISE EXCEPTION 'Composição própria não encontrada: %', v_codigo_anterior;
  END IF;
  IF v_existing.organization_id IS DISTINCT FROM v_org
     AND v_existing.created_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Sem permissão para alterar esta composição';
  END IF;

  IF v_codigo_anterior IS DISTINCT FROM v_codigo
     AND EXISTS (
       SELECT 1 FROM public.catalogo_composicoes
        WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo
     ) THEN
    RAISE EXCEPTION 'Já existe uma composição própria com o código %', v_codigo;
  END IF;

  -- Impede recálculos por linha durante a renomeação e a substituição da CPU.
  PERFORM set_config('app.bulk_composicao_save', 'on', true);

  UPDATE public.catalogo_composicoes
     SET codigo = v_codigo, descricao = v_descricao, unidade = v_unidade
   WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo_anterior;

  -- Preserva referências de composições próprias filhas.
  UPDATE public.catalogo_composicao_itens
     SET codigo_item = v_codigo
   WHERE translate(upper(btrim(fonte_item)), 'Ó', 'O') = 'PROPRIA'
     AND codigo_item = v_codigo_anterior;

  -- Move a própria CPU para a nova chave antes da substituição em lote.
  UPDATE public.catalogo_composicao_itens
     SET codigo_composicao = v_codigo
   WHERE fonte = 'PRÓPRIA' AND codigo_composicao = v_codigo_anterior;

  -- Preserva referências de orçamentos já criados.
  UPDATE public.orcamento_itens
     SET codigo = v_codigo
   WHERE fonte = 'PRÓPRIA' AND codigo = v_codigo_anterior;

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

  PERFORM public.recalcular_orcamentos_da_composicao('PRÓPRIA', v_codigo);
  PERFORM set_config('app.bulk_composicao_save', 'off', true);

  RETURN v_codigo;
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_composicao_propria(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salvar_composicao_propria(jsonb, jsonb) TO authenticated;
