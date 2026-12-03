-- Reduz as chamadas do frontend para cálculo de composições próprias.
-- Execute somente depois de confirmar a função calcular_custo_composicao no diagnóstico 00.

CREATE OR REPLACE FUNCTION public.calcular_custos_composicoes_lote(
  p_itens jsonb,
  p_uf text DEFAULT 'PB',
  p_mes_ref text DEFAULT ''
)
RETURNS TABLE (
  fonte text,
  codigo text,
  custo_desonerado numeric,
  custo_nao_desonerado numeric,
  erro text,
  erro_sqlstate text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_item record;
BEGIN
  IF p_itens IS NULL OR jsonb_typeof(p_itens) <> 'array' THEN
    RAISE EXCEPTION 'p_itens deve ser um array JSON' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_itens) > 50 THEN
    RAISE EXCEPTION 'Máximo de 50 composições por chamada' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN
    SELECT DISTINCT
           NULLIF(btrim(value->>'fonte'), '') AS fonte,
           NULLIF(btrim(value->>'codigo'), '') AS codigo
    FROM jsonb_array_elements(p_itens)
  LOOP
    IF v_item.fonte IS NULL OR v_item.codigo IS NULL THEN
      RAISE EXCEPTION 'Cada item deve informar fonte e código' USING ERRCODE = '22023';
    END IF;

    fonte := v_item.fonte;
    codigo := v_item.codigo;
    custo_desonerado := NULL;
    custo_nao_desonerado := NULL;
    erro := NULL;
    erro_sqlstate := NULL;

    BEGIN
      custo_desonerado := public.calcular_custo_composicao(
        v_item.fonte, v_item.codigo, p_uf, p_mes_ref, 'desonerado'
      );
      custo_nao_desonerado := public.calcular_custo_composicao(
        v_item.fonte, v_item.codigo, p_uf, p_mes_ref, 'nao_desonerado'
      );
    EXCEPTION WHEN OTHERS THEN
      erro := SQLERRM;
      erro_sqlstate := SQLSTATE;
    END;

    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text)
  TO authenticated, service_role;

-- Teste depois da aplicação:
-- SELECT * FROM public.calcular_custos_composicoes_lote(
--   '[{"fonte":"PRÓPRIA","codigo":"CODIGO_REAL"}]'::jsonb,
--   'PB', '2026-06'
-- );
