-- Impede ciclos diretos e indiretos em composições próprias.
-- Execute somente depois do diagnóstico 00 e da correção de ciclos existentes.

CREATE OR REPLACE FUNCTION public.validar_ciclo_composicao_propria()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_origem text := ltrim(btrim(NEW.codigo_composicao), '0');
  v_ciclo boolean;
BEGIN
  IF upper(COALESCE(NEW.tipo_item, '')) <> 'COMPOSICAO'
     OR NEW.cotacao_id IS NOT NULL
     OR translate(upper(btrim(COALESCE(NEW.fonte_item, ''))), 'Ó', 'O') <> 'PROPRIA' THEN
    RETURN NEW;
  END IF;

  WITH RECURSIVE walk(cod, depth, caminho) AS (
    SELECT ltrim(btrim(NEW.codigo_item), '0'), 1,
           ARRAY[v_origem, ltrim(btrim(NEW.codigo_item), '0')]
    UNION ALL
    SELECT ltrim(btrim(i.codigo_item), '0'), w.depth + 1,
           w.caminho || ltrim(btrim(i.codigo_item), '0')
    FROM walk w
    JOIN public.catalogo_composicao_itens i
      ON translate(upper(btrim(i.fonte)), 'Ó', 'O') = 'PROPRIA'
     AND ltrim(btrim(i.codigo_composicao), '0') = w.cod
    WHERE upper(btrim(i.tipo_item)) = 'COMPOSICAO'
      AND i.cotacao_id IS NULL
      AND translate(upper(btrim(COALESCE(i.fonte_item, ''))), 'Ó', 'O') = 'PROPRIA'
      AND w.depth < 50
      AND w.cod <> v_origem
      AND (
        ltrim(btrim(i.codigo_item), '0') = v_origem
        OR NOT (ltrim(btrim(i.codigo_item), '0') = ANY(w.caminho))
      )
  )
  SELECT EXISTS (
    SELECT 1
    FROM walk
    WHERE cod = v_origem
  ) INTO v_ciclo;

  IF v_ciclo THEN
    RAISE EXCEPTION
      'Ciclo na composição: % não pode usar % direta ou indiretamente.',
      NEW.codigo_composicao, NEW.codigo_item
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validar_ciclo_composicao_propria() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validar_ciclo_composicao_propria
  ON public.catalogo_composicao_itens;

CREATE TRIGGER trg_validar_ciclo_composicao_propria
  BEFORE INSERT OR UPDATE ON public.catalogo_composicao_itens
  FOR EACH ROW
  WHEN (translate(upper(btrim(NEW.fonte)), 'Ó', 'O') = 'PROPRIA')
  EXECUTE FUNCTION public.validar_ciclo_composicao_propria();

-- Reversão:
-- DROP TRIGGER IF EXISTS trg_validar_ciclo_composicao_propria ON public.catalogo_composicao_itens;
-- DROP FUNCTION IF EXISTS public.validar_ciclo_composicao_propria();
