-- Diagnóstico manual da RPC de custos próprios.
-- Execute ANTES de aplicar 09_cache_custos_composicoes.sql e salve o plano.
-- Substitua PB e 2026-06 se necessário. A consulta usa até 30 composições
-- próprias visíveis para o usuário autenticado.

EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)
SELECT *
FROM public.calcular_custos_composicoes_lote(
  (
    SELECT jsonb_agg(jsonb_build_object('fonte', fonte, 'codigo', codigo))
    FROM (
      SELECT fonte, codigo
      FROM public.catalogo_composicoes
      WHERE translate(upper(btrim(fonte)), 'Ó', 'O') = 'PROPRIA'
      ORDER BY codigo
      LIMIT 30
    ) amostra
  ),
  'PB',
  '2026-06'
);

-- Verificação simples da amostra e dos tempos de execução sem plano detalhado.
SELECT fonte, codigo, custo_desonerado, custo_nao_desonerado, erro, erro_sqlstate
FROM public.calcular_custos_composicoes_lote(
  (
    SELECT jsonb_agg(jsonb_build_object('fonte', fonte, 'codigo', codigo))
    FROM (
      SELECT fonte, codigo
      FROM public.catalogo_composicoes
      WHERE translate(upper(btrim(fonte)), 'Ó', 'O') = 'PROPRIA'
      ORDER BY codigo
      LIMIT 30
    ) amostra
  ),
  'PB',
  '2026-06'
);

-- Depois de aplicar 09, repita exatamente o EXPLAIN acima.
-- O segundo plano deve mostrar leituras na tabela de cache e reduzir
-- substancialmente o tempo da segunda execução.
