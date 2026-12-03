-- Retorna a CPU de uma composição em uma única chamada do frontend.
-- O cálculo dos componentes continua no banco, mas elimina consultas por subitem na rede.
-- Execute somente depois de validar 03_rpc_lote_composicoes.sql.

CREATE OR REPLACE FUNCTION public.obter_cpu_composicao_lote(
  p_fonte text,
  p_codigo text,
  p_uf text DEFAULT 'PB',
  p_mes_ref text DEFAULT ''
)
RETURNS TABLE (
  id bigint,
  codigo_composicao text,
  fonte text,
  tipo_item text,
  codigo_item text,
  cotacao_id uuid,
  coeficiente numeric,
  fonte_item text,
  descricao text,
  unidade text,
  preco_desonerado numeric,
  preco_nao_desonerado numeric,
  erro text,
  erro_sqlstate text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_item record;
  v_fonte_item text;
  v_deson numeric;
  v_nao_deson numeric;
  v_quote numeric;
  v_descricao text;
  v_unidade text;
  v_uf text := upper(COALESCE(NULLIF(btrim(p_uf), ''), 'PB'));
  v_mes text := NULLIF(btrim(p_mes_ref), '');
  v_codes text[];
BEGIN
  IF NULLIF(btrim(p_fonte), '') IS NULL OR NULLIF(btrim(p_codigo), '') IS NULL THEN
    RAISE EXCEPTION 'Fonte e código da composição são obrigatórios' USING ERRCODE = '22023';
  END IF;

  IF v_mes ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    v_mes := left(v_mes, 7);
  END IF;

  FOR v_item IN
    SELECT ci.id, ci.codigo_composicao, ci.fonte, ci.tipo_item,
           ci.codigo_item, ci.cotacao_id, ci.coeficiente, ci.fonte_item
    FROM public.catalogo_composicao_itens ci
    WHERE ci.fonte IN (p_fonte, 'PRÓPRIA', 'PROPRIA')
      AND ci.codigo_composicao = p_codigo
    ORDER BY ci.id
  LOOP
    id := v_item.id;
    codigo_composicao := v_item.codigo_composicao;
    fonte := v_item.fonte;
    tipo_item := v_item.tipo_item;
    codigo_item := v_item.codigo_item;
    cotacao_id := v_item.cotacao_id;
    coeficiente := v_item.coeficiente;
    v_fonte_item := NULLIF(btrim(v_item.fonte_item), '');
    v_descricao := NULL;
    v_unidade := NULL;
    v_deson := 0;
    v_nao_deson := 0;
    erro := NULL;
    erro_sqlstate := NULL;
    v_codes := ARRAY[
      btrim(v_item.codigo_item),
      lpad(btrim(v_item.codigo_item), 8, '0')
    ];

    BEGIN
      -- Cotação é uma fonte corporativa e não depende de UF/data-base.
      IF v_item.cotacao_id IS NOT NULL
         OR upper(COALESCE(v_item.fonte_item, '')) = 'COTAÇÃO' THEN
        SELECT c.codigo, c.descricao, c.unidade
          INTO codigo_item, v_descricao, v_unidade
        FROM public.cotacoes_empresa c
        WHERE c.id = v_item.cotacao_id;

        SELECT public.calcular_cotacao(v_item.cotacao_id)
          INTO v_quote;
        v_fonte_item := 'COTAÇÃO';
        v_deson := COALESCE(v_quote, 0);
        v_nao_deson := COALESCE(v_quote, 0);
      ELSE
        -- Para componentes próprios legados sem fonte_item, infere a fonte.
        IF v_fonte_item IS NULL
           AND translate(upper(btrim(p_fonte)), 'Ó', 'O') = 'PROPRIA' THEN
          IF upper(v_item.tipo_item) = 'INSUMO' THEN
            SELECT p.fonte
              INTO v_fonte_item
            FROM public.precos_historicos_insumos p
            WHERE (p.codigo_insumo = v_item.codigo_item
                   OR ltrim(p.codigo_insumo, '0') = ltrim(v_item.codigo_item, '0'))
              AND p.uf IN (v_uf, 'BR')
              AND (v_mes IS NULL OR p.mes_ref = v_mes)
            ORDER BY (p.uf = v_uf) DESC, p.mes_ref DESC
            LIMIT 1;
          ELSE
            SELECT c.fonte
              INTO v_fonte_item
            FROM public.catalogo_composicoes c
            WHERE (c.codigo = v_item.codigo_item
                   OR ltrim(c.codigo, '0') = ltrim(v_item.codigo_item, '0'))
              AND translate(upper(c.fonte), 'Ó', 'O') <> 'PROPRIA'
            ORDER BY c.fonte
            LIMIT 1;
          END IF;
        END IF;

        v_fonte_item := COALESCE(v_fonte_item, p_fonte);
        IF upper(v_item.tipo_item) = 'COMPOSICAO' THEN
          SELECT public.calcular_custo_composicao(v_fonte_item, v_item.codigo_item, v_uf, COALESCE(v_mes, ''), 'desonerado'),
                 public.calcular_custo_composicao(v_fonte_item, v_item.codigo_item, v_uf, COALESCE(v_mes, ''), 'nao_desonerado')
            INTO v_deson, v_nao_deson;
        ELSE
          IF v_mes IS NULL THEN
            SELECT p.preco_desonerado, p.preco_nao_desonerado
              INTO v_deson, v_nao_deson
            FROM public.precos_historicos_insumos p
            WHERE (p.codigo_insumo = v_item.codigo_item
                   OR ltrim(p.codigo_insumo, '0') = ltrim(v_item.codigo_item, '0'))
              AND p.fonte = v_fonte_item
              AND p.uf IN (v_uf, 'BR')
            ORDER BY (p.uf = v_uf) DESC, p.mes_ref DESC
            LIMIT 1;
          ELSE
            SELECT p.preco_desonerado, p.preco_nao_desonerado
              INTO v_deson, v_nao_deson
            FROM public.precos_historicos_insumos p
            WHERE (p.codigo_insumo = v_item.codigo_item
                   OR ltrim(p.codigo_insumo, '0') = ltrim(v_item.codigo_item, '0'))
              AND p.fonte = v_fonte_item
              AND p.uf IN (v_uf, 'BR')
              AND p.mes_ref = v_mes
            ORDER BY (p.uf = v_uf) DESC
            LIMIT 1;
          END IF;
        END IF;

        IF upper(v_item.tipo_item) = 'COMPOSICAO' THEN
          SELECT c.descricao, c.unidade
            INTO v_descricao, v_unidade
          FROM public.catalogo_composicoes c
          WHERE c.fonte = v_fonte_item
            AND (c.codigo = v_item.codigo_item
                 OR ltrim(c.codigo, '0') = ltrim(v_item.codigo_item, '0'))
          LIMIT 1;
        ELSE
          SELECT i.descricao, i.unidade
            INTO v_descricao, v_unidade
          FROM public.catalogo_insumos i
          WHERE i.fonte = v_fonte_item
            AND (i.codigo = v_item.codigo_item
                 OR ltrim(i.codigo, '0') = ltrim(v_item.codigo_item, '0'))
          LIMIT 1;
        END IF;
      END IF;

      fonte_item := v_fonte_item;
      descricao := COALESCE(v_descricao, '');
      unidade := COALESCE(v_unidade, '');
      preco_desonerado := COALESCE(v_deson, 0);
      preco_nao_desonerado := COALESCE(v_nao_deson, 0);
    EXCEPTION WHEN OTHERS THEN
      fonte_item := v_fonte_item;
      descricao := COALESCE(v_descricao, '');
      unidade := COALESCE(v_unidade, '');
      preco_desonerado := NULL;
      preco_nao_desonerado := NULL;
      erro := SQLERRM;
      erro_sqlstate := SQLSTATE;
    END;

    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.obter_cpu_composicao_lote(text, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obter_cpu_composicao_lote(text, text, text, text)
  TO authenticated, service_role;

-- Teste depois da aplicação:
-- SELECT * FROM public.obter_cpu_composicao_lote('PRÓPRIA', 'LCL-005', 'PB', '2026-06');
