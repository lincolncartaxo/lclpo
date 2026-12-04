-- Garante que a unidade de cada proposta seja sempre a unidade do item cotado.
-- Execute manualmente no SQL Editor do Supabase após revisar.
-- Não depende de auth.uid() e não altera a empresa da cotação.

CREATE OR REPLACE FUNCTION public.sincronizar_unidade_cotacao_proposta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_unidade text;
BEGIN
  SELECT NULLIF(btrim(c.unidade), '')
    INTO v_unidade
    FROM public.cotacoes_empresa c
   WHERE c.id = NEW.cotacao_id;

  IF v_unidade IS NULL THEN
    RAISE EXCEPTION 'A cotação vinculada deve possuir unidade';
  END IF;

  NEW.unidade := v_unidade;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sincronizar_unidade_cotacao_proposta
  ON public.cotacao_propostas;

CREATE TRIGGER trg_sincronizar_unidade_cotacao_proposta
BEFORE INSERT OR UPDATE OF cotacao_id, unidade
ON public.cotacao_propostas
FOR EACH ROW
EXECUTE FUNCTION public.sincronizar_unidade_cotacao_proposta();

-- Se a unidade do item for corrigida, replica a correção nas propostas existentes.
CREATE OR REPLACE FUNCTION public.sincronizar_unidade_propostas_da_cotacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.unidade IS DISTINCT FROM OLD.unidade THEN
    UPDATE public.cotacao_propostas
       SET unidade = NEW.unidade
     WHERE cotacao_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sincronizar_unidade_propostas_da_cotacao
  ON public.cotacoes_empresa;

CREATE TRIGGER trg_sincronizar_unidade_propostas_da_cotacao
AFTER UPDATE OF unidade
ON public.cotacoes_empresa
FOR EACH ROW
EXECUTE FUNCTION public.sincronizar_unidade_propostas_da_cotacao();

-- Corrige propostas antigas que eventualmente tenham unidade divergente.
UPDATE public.cotacao_propostas p
   SET unidade = c.unidade
  FROM public.cotacoes_empresa c
 WHERE c.id = p.cotacao_id
   AND p.unidade IS DISTINCT FROM c.unidade;

REVOKE ALL ON FUNCTION public.sincronizar_unidade_cotacao_proposta() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sincronizar_unidade_propostas_da_cotacao() FROM PUBLIC, anon;
