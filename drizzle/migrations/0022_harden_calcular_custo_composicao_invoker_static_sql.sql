CREATE OR REPLACE FUNCTION public.calcular_custo_composicao(
  p_fonte text,
  p_codigo text,
  p_uf text,
  p_mes_ref text DEFAULT ''::text,
  p_regime text DEFAULT 'nao_desonerado'::text
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
DECLARE
  v_custo numeric := 0;
  v_item record;
  v_preco_item numeric;
  v_child numeric;
  v_direct numeric;
  v_item_fonte text;
  v_uf_search text := upper(NULLIF(btrim(p_uf), ''));
  v_mes_search text := NULLIF(btrim(p_mes_ref), '');
  v_codigo text := btrim(p_codigo);
  v_codigo_item text;
  v_is_desonerado boolean := (p_regime = 'desonerado');
BEGIN
  v_uf_search := COALESCE(v_uf_search, 'PB');
  IF v_mes_search ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    v_mes_search := left(v_mes_search, 7);
  END IF;

  FOR v_item IN
    SELECT tipo_item, codigo_item, cotacao_id, coeficiente, fonte_item
    FROM public.catalogo_composicao_itens
    WHERE fonte = p_fonte
      AND (codigo_composicao = v_codigo OR ltrim(codigo_composicao, '0') = ltrim(v_codigo, '0'))
  LOOP
    v_codigo_item := btrim(v_item.codigo_item);
    v_item_fonte := NULLIF(btrim(v_item.fonte_item), '');

    IF v_item.cotacao_id IS NOT NULL OR upper(COALESCE(v_item.fonte_item, '')) = 'COTAÇÃO' THEN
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
        SELECT CASE WHEN v_is_desonerado THEN preco_desonerado ELSE preco_nao_desonerado END
        INTO v_preco_item
        FROM public.precos_historicos_insumos
        WHERE (codigo_insumo = v_codigo_item OR ltrim(codigo_insumo, '0') = ltrim(v_codigo_item, '0'))
          AND fonte = v_item_fonte
          AND (uf = v_uf_search OR uf = 'BR')
          AND (v_mes_search IS NULL OR mes_ref = v_mes_search)
        ORDER BY (uf = v_uf_search) DESC, mes_ref DESC
        LIMIT 1;

        v_custo := v_custo + COALESCE(v_preco_item, 0) * COALESCE(v_item.coeficiente, 0);
      ELSE
        v_child := public.calcular_custo_composicao(v_item_fonte, v_codigo_item, v_uf_search, COALESCE(v_mes_search, ''), p_regime);
        v_custo := v_custo + COALESCE(v_child, 0) * COALESCE(v_item.coeficiente, 0);
      END IF;
    END IF;
  END LOOP;

  SELECT CASE WHEN v_is_desonerado THEN custo_desonerado ELSE custo_nao_desonerado END
  INTO v_direct
  FROM public.precos_historicos_composicoes
  WHERE (codigo_composicao = v_codigo OR ltrim(codigo_composicao, '0') = ltrim(v_codigo, '0'))
    AND fonte = p_fonte
    AND (uf = v_uf_search OR uf = 'BR')
    AND (v_mes_search IS NULL OR mes_ref = v_mes_search)
    AND (CASE WHEN v_is_desonerado THEN custo_desonerado ELSE custo_nao_desonerado END) > 0
  ORDER BY (uf = v_uf_search) DESC, mes_ref DESC
  LIMIT 1;

  IF v_direct IS NOT NULL AND upper(COALESCE(p_fonte, '')) NOT IN ('PRÓPRIA', 'PROPRIA') THEN
    RETURN v_direct;
  END IF;
  IF v_custo > 0 THEN
    RETURN round(v_custo, 2);
  END IF;
  RETURN COALESCE(v_direct, 0);
END;
$function$;