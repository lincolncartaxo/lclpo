-- Fase 3 — proteção contra ciclos, profundidade recursiva, organização canônica
-- e buscas normalizadas por código.
-- EXECUÇÃO MANUAL: aplique após 00_preflight_fase3.sql e revisão dos resultados.
-- Aplique de forma coordenada com 11_correcao_auditoria_autorizacao_cache.sql
-- (ou security/02_calculo_autorizado.sql); não deixe o wrapper antigo ativo.

CREATE OR REPLACE FUNCTION public.normalizar_fonte_composicao(p_fonte text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT CASE
    WHEN translate(upper(btrim(COALESCE(p_fonte, ''))), 'Ó', 'O') = 'PROPRIA'
      THEN 'PRÓPRIA'
    ELSE btrim(COALESCE(p_fonte, ''))
  END
$$;

REVOKE ALL ON FUNCTION public.normalizar_fonte_composicao(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalizar_fonte_composicao(text) TO authenticated, service_role;

-- Índices funcionais para comparações que ignoram zeros à esquerda.
CREATE INDEX IF NOT EXISTS catalogo_composicao_itens_parent_ltrim_idx
  ON public.catalogo_composicao_itens
  (public.normalizar_fonte_composicao(fonte), ltrim(btrim(codigo_composicao), '0'));

CREATE INDEX IF NOT EXISTS catalogo_composicao_itens_child_ltrim_idx
  ON public.catalogo_composicao_itens
  (public.normalizar_fonte_composicao(fonte_item), ltrim(btrim(codigo_item), '0'))
  WHERE upper(btrim(COALESCE(tipo_item, ''))) = 'COMPOSICAO';

CREATE INDEX IF NOT EXISTS catalogo_composicoes_codigo_ltrim_idx
  ON public.catalogo_composicoes
  (public.normalizar_fonte_composicao(fonte), ltrim(btrim(codigo), '0'));

CREATE INDEX IF NOT EXISTS catalogo_insumos_codigo_ltrim_fonte_idx
  ON public.catalogo_insumos (ltrim(btrim(codigo), '0'), fonte);

CREATE INDEX IF NOT EXISTS precos_historicos_insumos_codigo_ltrim_lookup_idx
  ON public.precos_historicos_insumos
  (ltrim(btrim(codigo_insumo), '0'), fonte, uf, mes_ref);

CREATE INDEX IF NOT EXISTS precos_historicos_composicoes_codigo_ltrim_lookup_idx
  ON public.precos_historicos_composicoes
  (ltrim(btrim(codigo_composicao), '0'), fonte, uf, mes_ref);

-- Helper privado: p_caminho contém chaves fonte:código normalizadas.
CREATE OR REPLACE FUNCTION public.calcular_custo_composicao_recursivo(
  p_fonte text, p_codigo text, p_uf text, p_mes_ref text DEFAULT '',
  p_regime text DEFAULT 'nao_desonerado', p_caminho text[] DEFAULT ARRAY[]::text[],
  p_profundidade integer DEFAULT 0
)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_custo numeric := 0;
  v_item record;
  v_preco_item numeric;
  v_child numeric;
  v_direct numeric;
  v_col_preco text;
  v_item_fonte text;
  v_fonte text := public.normalizar_fonte_composicao(p_fonte);
  v_codigo text := btrim(COALESCE(p_codigo, ''));
  v_codigo_norm text := ltrim(v_codigo, '0');
  v_uf text := upper(COALESCE(NULLIF(btrim(p_uf), ''), 'PB'));
  v_mes text := NULLIF(btrim(p_mes_ref), '');
  v_chave text;
  v_caminho text[];
BEGIN
  IF v_codigo = '' THEN
    RAISE EXCEPTION 'Código de composição vazio' USING ERRCODE = '22023';
  END IF;
  IF p_profundidade >= 50 THEN
    RAISE EXCEPTION 'Profundidade máxima de 50 níveis excedida em %/%', v_fonte, v_codigo
      USING ERRCODE = '22023';
  END IF;

  v_chave := upper(v_fonte) || ':' || COALESCE(NULLIF(v_codigo_norm, ''), '0');
  IF v_chave = ANY(COALESCE(p_caminho, ARRAY[]::text[])) THEN
    RAISE EXCEPTION 'Ciclo detectado no cálculo da composição %/%', v_fonte, v_codigo
      USING ERRCODE = '22023';
  END IF;
  v_caminho := COALESCE(p_caminho, ARRAY[]::text[]) || v_chave;

  IF v_mes ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v_mes := left(v_mes, 7); END IF;
  v_col_preco := CASE WHEN p_regime = 'desonerado'
    THEN 'preco_desonerado' ELSE 'preco_nao_desonerado' END;

  FOR v_item IN
    SELECT tipo_item, codigo_item, cotacao_id, coeficiente, fonte_item
    FROM public.catalogo_composicao_itens
    WHERE public.normalizar_fonte_composicao(fonte) = v_fonte
      AND ltrim(btrim(codigo_composicao), '0') = v_codigo_norm
  LOOP
    IF v_item.cotacao_id IS NOT NULL
       OR upper(btrim(COALESCE(v_item.tipo_item, ''))) = 'COTACAO'
       OR translate(upper(btrim(COALESCE(v_item.fonte_item, ''))), 'ÓÇÃ', 'OCA') = 'COTACAO' THEN
      v_preco_item := public.calcular_cotacao(v_item.cotacao_id);
      v_custo := v_custo + COALESCE(v_preco_item, 0) * COALESCE(v_item.coeficiente, 0);
      CONTINUE;
    END IF;

    v_item_fonte := public.normalizar_fonte_composicao(NULLIF(btrim(v_item.fonte_item), ''));
    IF v_item_fonte = '' AND v_fonte = 'PRÓPRIA' THEN
      IF upper(btrim(v_item.tipo_item)) = 'INSUMO' THEN
        SELECT p.fonte INTO v_item_fonte
        FROM public.precos_historicos_insumos p
        WHERE ltrim(btrim(p.codigo_insumo), '0') = ltrim(btrim(v_item.codigo_item), '0')
          AND (p.uf = v_uf OR p.uf = 'BR')
          AND (v_mes IS NULL OR p.mes_ref = v_mes)
        ORDER BY (p.uf = v_uf) DESC, p.mes_ref DESC LIMIT 1;
      ELSE
        SELECT c.fonte INTO v_item_fonte
        FROM public.catalogo_composicoes c
        WHERE ltrim(btrim(c.codigo), '0') = ltrim(btrim(v_item.codigo_item), '0')
          AND public.normalizar_fonte_composicao(c.fonte) <> 'PRÓPRIA'
        ORDER BY c.fonte LIMIT 1;
      END IF;
    END IF;
    v_item_fonte := COALESCE(NULLIF(v_item_fonte, ''), v_fonte);

    IF upper(btrim(v_item.tipo_item)) = 'INSUMO' THEN
      IF v_mes IS NULL THEN
        EXECUTE format(
          'SELECT %I FROM public.precos_historicos_insumos
            WHERE ltrim(btrim(codigo_insumo), ''0'') = ltrim(btrim($1), ''0'')
              AND fonte = $2 AND (uf = $3 OR uf = ''BR'')
            ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco)
        INTO v_preco_item USING v_item.codigo_item, v_item_fonte, v_uf;
      ELSE
        EXECUTE format(
          'SELECT %I FROM public.precos_historicos_insumos
            WHERE ltrim(btrim(codigo_insumo), ''0'') = ltrim(btrim($1), ''0'')
              AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4
            ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco)
        INTO v_preco_item USING v_item.codigo_item, v_item_fonte, v_uf, v_mes;
      END IF;
      v_custo := v_custo + COALESCE(v_preco_item, 0) * COALESCE(v_item.coeficiente, 0);
    ELSE
      v_child := public.calcular_custo_composicao_recursivo(
        v_item_fonte, v_item.codigo_item, v_uf, COALESCE(v_mes, ''),
        p_regime, v_caminho, p_profundidade + 1);
      v_custo := v_custo + COALESCE(v_child, 0) * COALESCE(v_item.coeficiente, 0);
    END IF;
  END LOOP;

  v_col_preco := CASE WHEN p_regime = 'desonerado'
    THEN 'custo_desonerado' ELSE 'custo_nao_desonerado' END;
  IF v_mes IS NULL THEN
    EXECUTE format(
      'SELECT %I FROM public.precos_historicos_composicoes
        WHERE ltrim(btrim(codigo_composicao), ''0'') = ltrim(btrim($1), ''0'')
          AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND %I > 0
        ORDER BY (uf = $3) DESC, mes_ref DESC LIMIT 1', v_col_preco, v_col_preco)
    INTO v_direct USING v_codigo, v_fonte, v_uf;
  ELSE
    EXECUTE format(
      'SELECT %I FROM public.precos_historicos_composicoes
        WHERE ltrim(btrim(codigo_composicao), ''0'') = ltrim(btrim($1), ''0'')
          AND fonte = $2 AND (uf = $3 OR uf = ''BR'') AND mes_ref = $4 AND %I > 0
        ORDER BY (uf = $3) DESC LIMIT 1', v_col_preco, v_col_preco)
    INTO v_direct USING v_codigo, v_fonte, v_uf, v_mes;
  END IF;
  IF v_direct IS NOT NULL AND v_fonte <> 'PRÓPRIA' THEN RETURN v_direct; END IF;
  IF v_custo > 0 THEN RETURN round(v_custo, 2); END IF;
  RETURN COALESCE(v_direct, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.calcular_custo_composicao(
  p_fonte text, p_codigo text, p_uf text, p_mes_ref text DEFAULT '',
  p_regime text DEFAULT 'nao_desonerado'
)
RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.calcular_custo_composicao_recursivo(
    p_fonte, p_codigo, p_uf, p_mes_ref, p_regime, ARRAY[]::text[], 0)
$$;

REVOKE ALL ON FUNCTION public.calcular_custo_composicao_recursivo(text,text,text,text,text,text[],integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calcular_custo_composicao(text,text,text,text,text)
  TO authenticated, service_role;

-- Proteção no write-path, além da proteção de runtime do helper.
CREATE OR REPLACE FUNCTION public.validar_ciclo_composicao_propria()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_fonte text := public.normalizar_fonte_composicao(NEW.fonte);
  v_origem text := ltrim(btrim(NEW.codigo_composicao), '0');
  v_fonte_item text := public.normalizar_fonte_composicao(NEW.fonte_item);
  v_item text := ltrim(btrim(NEW.codigo_item), '0');
  v_ciclo boolean;
BEGIN
  IF v_fonte <> 'PRÓPRIA' OR upper(btrim(COALESCE(NEW.tipo_item, ''))) <> 'COMPOSICAO'
     OR NEW.cotacao_id IS NOT NULL OR v_fonte_item <> 'PRÓPRIA' THEN RETURN NEW; END IF;
  IF v_origem = v_item THEN
    RAISE EXCEPTION 'Ciclo direto: a composição % não pode usar a si mesma', NEW.codigo_composicao
      USING ERRCODE = '22023';
  END IF;
  WITH RECURSIVE walk(cod, profundidade, caminho) AS (
    SELECT v_item, 1, ARRAY[v_origem, v_item]
    UNION ALL
    SELECT ltrim(btrim(i.codigo_item), '0'), w.profundidade + 1,
           w.caminho || ltrim(btrim(i.codigo_item), '0')
    FROM walk w
    JOIN public.catalogo_composicao_itens i
      ON public.normalizar_fonte_composicao(i.fonte) = 'PRÓPRIA'
     AND ltrim(btrim(i.codigo_composicao), '0') = w.cod
    WHERE upper(btrim(i.tipo_item)) = 'COMPOSICAO' AND i.cotacao_id IS NULL
      AND public.normalizar_fonte_composicao(i.fonte_item) = 'PRÓPRIA'
      AND w.profundidade < 50
      AND (ltrim(btrim(i.codigo_item), '0') = v_origem
           OR NOT (ltrim(btrim(i.codigo_item), '0') = ANY(w.caminho)))
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE cod = v_origem) INTO v_ciclo;
  IF v_ciclo THEN
    RAISE EXCEPTION 'Ciclo na composição: % não pode usar % direta ou indiretamente',
      NEW.codigo_composicao, NEW.codigo_item USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validar_ciclo_composicao_propria() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_validar_ciclo_composicao_propria ON public.catalogo_composicao_itens;
CREATE TRIGGER trg_validar_ciclo_composicao_propria
  BEFORE INSERT OR UPDATE ON public.catalogo_composicao_itens
  FOR EACH ROW
  WHEN (translate(upper(btrim(COALESCE(NEW.fonte, ''))), 'Ó', 'O') = 'PROPRIA')
  EXECUTE FUNCTION public.validar_ciclo_composicao_propria();

-- Padroniza organization_id de novos registros próprios.
CREATE OR REPLACE FUNCTION public.normalizar_organizacao_composicao_propria()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid;
BEGIN
  IF public.normalizar_fonte_composicao(NEW.fonte) <> 'PRÓPRIA' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id THEN
    RETURN NEW;
  END IF;
  IF NEW.organization_id IS NULL AND auth.uid() IS NOT NULL THEN
    SELECT id_empresa INTO v_org FROM public.profiles WHERE id = auth.uid();
    NEW.organization_id := v_org;
  END IF;
  IF NEW.organization_id IS NULL THEN
    RAISE EXCEPTION 'Composição própria exige organization_id' USING ERRCODE = '23502';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.is_organization_member(NEW.organization_id) THEN
    RAISE EXCEPTION 'A composição não pertence à organização do usuário' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalizar_organizacao_composicao_propria() FROM PUBLIC, anon;
DROP TRIGGER IF EXISTS trg_normalizar_organizacao_composicao ON public.catalogo_composicoes;
CREATE TRIGGER trg_normalizar_organizacao_composicao
  BEFORE INSERT OR UPDATE ON public.catalogo_composicoes
  FOR EACH ROW
  WHEN (translate(upper(btrim(COALESCE(NEW.fonte, ''))), 'Ó', 'O') = 'PROPRIA')
  EXECUTE FUNCTION public.normalizar_organizacao_composicao_propria();

ANALYZE public.catalogo_composicao_itens;
ANALYZE public.catalogo_composicoes;
ANALYZE public.catalogo_insumos;
ANALYZE public.precos_historicos_insumos;
ANALYZE public.precos_historicos_composicoes;

-- Reversão dos índices:
-- DROP INDEX IF EXISTS public.catalogo_composicao_itens_parent_ltrim_idx;
-- DROP INDEX IF EXISTS public.catalogo_composicao_itens_child_ltrim_idx;
-- DROP INDEX IF EXISTS public.catalogo_composicoes_codigo_ltrim_idx;
-- DROP INDEX IF EXISTS public.catalogo_insumos_codigo_ltrim_fonte_idx;
-- DROP INDEX IF EXISTS public.precos_historicos_insumos_codigo_ltrim_lookup_idx;
-- DROP INDEX IF EXISTS public.precos_historicos_composicoes_codigo_ltrim_lookup_idx;
