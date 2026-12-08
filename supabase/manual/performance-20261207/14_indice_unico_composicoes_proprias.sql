-- Fase 3 — isolamento adicional por código próprio normalizado.
--
-- Códigos que diferem apenas por zeros à esquerda são tratados como o mesmo
-- código pelo cálculo. O índice impede que duas organizações criem, por
-- exemplo, 1001 e 01001 como composições próprias distintas.
--
-- Pré-requisito: execute o item 1 de 00_preflight_fase3.sql e resolva os
-- duplicados existentes. Esta migration falha de propósito se ainda houver
-- colisões, em vez de escolher silenciosamente um registro.
--
-- CREATE INDEX bloqueia escritas na tabela durante a criação. Execute fora do
-- horário de uso ou troque conscientemente por uma estratégia CONCURRENTLY
-- fora desta transação.

BEGIN;

DO $$
DECLARE
  v_duplicados integer;
BEGIN
  SELECT count(*)
    INTO v_duplicados
  FROM (
    SELECT ltrim(btrim(codigo), '0') AS codigo_canonico
    FROM public.catalogo_composicoes
    WHERE public.normalizar_fonte_composicao(fonte) = 'PRÓPRIA'
    GROUP BY ltrim(btrim(codigo), '0')
    HAVING count(*) > 1
  ) d;

  IF v_duplicados > 0 THEN
    RAISE EXCEPTION
      'Existem % códigos próprios duplicados após normalização. Resolva o preflight antes de criar o índice único.',
      v_duplicados
      USING ERRCODE = '23505';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS catalogo_composicoes_propria_codigo_norm_uk
  ON public.catalogo_composicoes (ltrim(btrim(codigo), '0'))
  WHERE public.normalizar_fonte_composicao(fonte) = 'PRÓPRIA';

COMMIT;

-- Verificação:
-- SELECT indexname, indexdef
-- FROM pg_indexes
-- WHERE schemaname = 'public'
--   AND indexname = 'catalogo_composicoes_propria_codigo_norm_uk';
