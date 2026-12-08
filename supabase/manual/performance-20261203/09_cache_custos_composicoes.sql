-- Cache persistente dos custos de composições próprias.
-- EXECUÇÃO MANUAL: rode somente depois de salvar o resultado de 08.
-- Esta migration não remove dados do catálogo e não concede acesso entre empresas.

CREATE TABLE IF NOT EXISTS public.catalogo_composicoes_custos_cache (
  organization_id uuid NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  fonte text NOT NULL,
  codigo text NOT NULL,
  uf text NOT NULL DEFAULT 'PB',
  mes_ref text NOT NULL DEFAULT '',
  custo_desonerado numeric,
  custo_nao_desonerado numeric,
  erro text,
  erro_sqlstate text,
  calculado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, fonte, codigo, uf, mes_ref)
);

CREATE INDEX IF NOT EXISTS catalogo_composicoes_custos_cache_lookup_idx
  ON public.catalogo_composicoes_custos_cache (organization_id, fonte, codigo, uf, mes_ref);

ALTER TABLE public.catalogo_composicoes_custos_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.catalogo_composicoes_custos_cache FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalogo_composicoes_custos_cache TO authenticated, service_role;

DROP POLICY IF EXISTS "cache custos membros da organizacao"
  ON public.catalogo_composicoes_custos_cache;
CREATE POLICY "cache custos membros da organizacao"
  ON public.catalogo_composicoes_custos_cache
  FOR ALL TO authenticated
  USING (public.is_organization_member(organization_id))
  WITH CHECK (public.is_organization_member(organization_id));

-- A alteração de qualquer composição própria ou de uma cotação pode mudar
-- o resultado. A invalidação é por organização para evitar dependências
-- incompletas entre composições próprias aninhadas.
CREATE OR REPLACE FUNCTION public.invalidar_cache_custos_composicoes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
BEGIN
  IF TG_TABLE_NAME = 'catalogo_composicoes' THEN
    v_org := COALESCE(NEW.organization_id, OLD.organization_id);
  ELSIF TG_TABLE_NAME = 'cotacoes_empresa' THEN
    v_org := COALESCE(NEW.organization_id, OLD.organization_id);
  ELSIF TG_TABLE_NAME = 'cotacao_propostas' THEN
    SELECT c.organization_id
      INTO v_org
    FROM public.cotacoes_empresa c
    WHERE c.id = COALESCE(NEW.cotacao_id, OLD.cotacao_id)
    LIMIT 1;
  ELSE
    SELECT c.organization_id
      INTO v_org
    FROM public.catalogo_composicoes c
    WHERE c.fonte IN ('PRÓPRIA', 'PROPRIA')
      AND c.codigo = COALESCE(NEW.codigo_composicao, OLD.codigo_composicao)
    LIMIT 1;
  END IF;

  IF v_org IS NOT NULL THEN
    DELETE FROM public.catalogo_composicoes_custos_cache
    WHERE organization_id = v_org;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invalidar_cache_custos_composicoes
  ON public.catalogo_composicoes;
CREATE TRIGGER invalidar_cache_custos_composicoes
AFTER INSERT OR UPDATE OR DELETE ON public.catalogo_composicoes
FOR EACH ROW EXECUTE FUNCTION public.invalidar_cache_custos_composicoes();

DROP TRIGGER IF EXISTS invalidar_cache_custos_itens
  ON public.catalogo_composicao_itens;
DROP TRIGGER IF EXISTS invalidar_cache_custos_itens_insert_update
  ON public.catalogo_composicao_itens;
CREATE TRIGGER invalidar_cache_custos_itens_insert_update
AFTER INSERT OR UPDATE ON public.catalogo_composicao_itens
FOR EACH ROW
WHEN (NEW.fonte IN ('PRÓPRIA', 'PROPRIA'))
EXECUTE FUNCTION public.invalidar_cache_custos_composicoes();
DROP TRIGGER IF EXISTS invalidar_cache_custos_itens_delete
  ON public.catalogo_composicao_itens;
CREATE TRIGGER invalidar_cache_custos_itens_delete
AFTER DELETE ON public.catalogo_composicao_itens
FOR EACH ROW
WHEN (OLD.fonte IN ('PRÓPRIA', 'PROPRIA'))
EXECUTE FUNCTION public.invalidar_cache_custos_composicoes();

DROP TRIGGER IF EXISTS invalidar_cache_custos_cotacoes
  ON public.cotacoes_empresa;
CREATE TRIGGER invalidar_cache_custos_cotacoes
AFTER INSERT OR UPDATE OR DELETE ON public.cotacoes_empresa
FOR EACH ROW EXECUTE FUNCTION public.invalidar_cache_custos_composicoes();

DROP TRIGGER IF EXISTS invalidar_cache_custos_propostas
  ON public.cotacao_propostas;
CREATE TRIGGER invalidar_cache_custos_propostas
AFTER INSERT OR UPDATE OR DELETE ON public.cotacao_propostas
FOR EACH ROW EXECUTE FUNCTION public.invalidar_cache_custos_composicoes();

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
  v_org uuid;
  v_uf text := upper(COALESCE(NULLIF(btrim(p_uf), ''), 'PB'));
  v_mes text := COALESCE(NULLIF(btrim(p_mes_ref), ''), '');
  v_cached record;
  v_deson numeric;
  v_nao_deson numeric;
  v_erro text;
  v_erro_sqlstate text;
  v_can_cache boolean;
BEGIN
  IF p_itens IS NULL OR jsonb_typeof(p_itens) <> 'array' THEN
    RAISE EXCEPTION 'p_itens deve ser um array JSON' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_itens) > 50 THEN
    RAISE EXCEPTION 'Máximo de 50 composições por chamada' USING ERRCODE = '22023';
  END IF;

  IF v_mes ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    v_mes := left(v_mes, 7);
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
    v_org := NULL;
    v_can_cache := false;

    -- O cache só é usado para composição própria pertencente à organização
    -- corrente. Composições compartilhadas continuam no cálculo original.
    SELECT c.organization_id
      INTO v_org
    FROM public.catalogo_composicoes c
    WHERE c.fonte IN ('PRÓPRIA', 'PROPRIA')
      AND c.fonte = v_item.fonte
      AND c.codigo = v_item.codigo
    LIMIT 1;

    -- Mês vazio significa “último disponível”. A Fase 3 corrige a
    -- invalidação após reimportação, portanto este resultado também pode ser
    -- persistido e reaproveitado com segurança.
    v_can_cache := v_org IS NOT NULL
      AND public.is_organization_member(v_org);

    IF v_can_cache THEN
      SELECT *
        INTO v_cached
      FROM public.catalogo_composicoes_custos_cache c
      WHERE c.organization_id = v_org
        AND c.fonte = v_item.fonte
        AND c.codigo = v_item.codigo
        AND c.uf = v_uf
        AND c.mes_ref = v_mes
        AND c.erro IS NULL;

      IF FOUND THEN
        custo_desonerado := v_cached.custo_desonerado;
        custo_nao_desonerado := v_cached.custo_nao_desonerado;
        erro := v_cached.erro;
        erro_sqlstate := v_cached.erro_sqlstate;
        RETURN NEXT;
        CONTINUE;
      END IF;
    END IF;

    BEGIN
      v_deson := public.calcular_custo_composicao(
        v_item.fonte, v_item.codigo, v_uf, v_mes, 'desonerado'
      );
      v_nao_deson := public.calcular_custo_composicao(
        v_item.fonte, v_item.codigo, v_uf, v_mes, 'nao_desonerado'
      );
      custo_desonerado := v_deson;
      custo_nao_desonerado := v_nao_deson;
    EXCEPTION WHEN OTHERS THEN
      v_erro := SQLERRM;
      v_erro_sqlstate := SQLSTATE;
      erro := v_erro;
      erro_sqlstate := v_erro_sqlstate;
    END;

    -- Não persistir erros. Falhas de cotação, permissão ou dados incompletos
    -- devem ser reavaliadas na próxima chamada, sem ficarem presas no cache.
    IF v_can_cache AND erro IS NULL THEN
      INSERT INTO public.catalogo_composicoes_custos_cache (
        organization_id, fonte, codigo, uf, mes_ref,
        custo_desonerado, custo_nao_desonerado, calculado_em
      ) VALUES (
        v_org, v_item.fonte, v_item.codigo, v_uf, v_mes,
        custo_desonerado, custo_nao_desonerado, now()
      )
      ON CONFLICT (organization_id, fonte, codigo, uf, mes_ref)
      DO UPDATE SET
        custo_desonerado = EXCLUDED.custo_desonerado,
        custo_nao_desonerado = EXCLUDED.custo_nao_desonerado,
        erro = NULL,
        erro_sqlstate = NULL,
        calculado_em = now();
    END IF;

    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text)
  TO authenticated, service_role;

-- Testes manuais após a aplicação:
-- 1) Execute 08 novamente e compare o tempo do plano.
-- 2) Repita a mesma chamada: a segunda execução deve usar o cache.
-- 3) Edite um item de uma composição própria e confirme que o cache da
--    organização foi invalidado e o preço foi recalculado.
-- 4) Teste cotação vinculada, composição filha e tentativa de acesso com
--    usuário de outra organização.
-- 5) Altere o valor de uma cotacao_propostas e confirme a invalidação.

-- Reversão da função (volta à versão sem cache):
-- reaplique 03_rpc_lote_composicoes.sql.
-- Reversão da tabela/objetos, somente se necessário e após confirmar que
-- nenhuma outra função depende deles:
-- DROP TRIGGER IF EXISTS invalidar_cache_custos_cotacoes ON public.cotacoes_empresa;
-- DROP TRIGGER IF EXISTS invalidar_cache_custos_itens_insert_update ON public.catalogo_composicao_itens;
-- DROP TRIGGER IF EXISTS invalidar_cache_custos_itens_delete ON public.catalogo_composicao_itens;
-- DROP TRIGGER IF EXISTS invalidar_cache_custos_composicoes ON public.catalogo_composicoes;
-- DROP TRIGGER IF EXISTS invalidar_cache_custos_propostas ON public.cotacao_propostas;
-- DROP FUNCTION IF EXISTS public.invalidar_cache_custos_composicoes();
-- DROP TABLE IF EXISTS public.catalogo_composicoes_custos_cache;
