-- Verificação pós-aplicação da Fase 3.
-- Execute no SQL Editor autenticado após os scripts 10 e 11.

-- Deve retornar exatamente 6 linhas.
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'catalogo_composicao_itens_parent_ltrim_idx',
    'catalogo_composicao_itens_child_ltrim_idx',
    'catalogo_composicoes_codigo_ltrim_idx',
    'catalogo_insumos_codigo_ltrim_fonte_idx',
    'precos_historicos_insumos_codigo_ltrim_lookup_idx',
    'precos_historicos_composicoes_codigo_ltrim_lookup_idx'
  )
ORDER BY indexname;

-- Confirma as funções críticas e as assinaturas públicas.
SELECT p.oid::regprocedure AS assinatura,
       p.prosecdef AS security_definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS autenticado_executa
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'pode_acessar_composicao_propria',
    'calcular_custo_composicao_recursivo',
    'calcular_custo_composicao',
    'invalidar_cache_custos_base_referencial',
    'limpar_cache_custos_referencial',
    'invalidar_cache_custos_composicoes',
    'upsert_catalogo_composicoes_lote',
    'upsert_catalogo_composicao_itens_lote'
  )
ORDER BY p.proname, p.oid::regprocedure::text;

-- Confirma os triggers que permanecem após o isolamento por organização.
-- Os gatilhos globais de catalogo_composicoes e catalogo_insumos devem estar
-- ausentes; a invalidação global ocorre apenas ao final das RPCs oficiais.
SELECT c.relname AS tabela,
       t.tgname AS trigger_name,
       t.tgenabled,
       pg_get_triggerdef(t.oid) AS trigger_def
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND t.tgisinternal = false
  AND t.tgname IN (
    'trg_validar_ciclo_composicao_propria',
    'trg_normalizar_organizacao_composicao',
    'invalidar_cache_custos_base_referencial_precos_insumos',
    'invalidar_cache_custos_base_referencial_precos_composicoes'
  )
ORDER BY tabela, trigger_name;

-- Os dois gatilhos globais removidos por 13 não devem retornar linhas.
SELECT c.relname AS tabela,
       t.tgname AS trigger_name,
       t.tgenabled
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND t.tgisinternal = false
  AND t.tgname IN (
    'invalidar_cache_custos_base_referencial_insumos',
    'invalidar_cache_custos_base_referencial_composicoes'
  )
ORDER BY tabela, trigger_name;

-- O índice abaixo fecha a colisão 1001/01001 depois que o preflight for limpo.
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname = 'catalogo_composicoes_propria_codigo_norm_uk';
