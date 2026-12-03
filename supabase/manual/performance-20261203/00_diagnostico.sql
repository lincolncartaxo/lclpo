-- Diagnóstico SOMENTE LEITURA. Execute primeiro no SQL Editor.
-- Não aplica alterações e não deve ser executado como migration automática.

-- 1) Função de cálculo efetivamente instalada.
SELECT p.oid::regprocedure AS assinatura,
       pg_get_userbyid(p.proowner) AS proprietario,
       p.prosecdef AS security_definer,
       p.provolatile AS volatilidade,
       p.proconfig AS config,
       md5(p.prosrc) AS hash_corpo,
       p.prosrc ILIKE '%p_caminho%' AS tem_guarda_ciclo,
       p.prosrc ILIKE '%COTA%' AS trata_cotacao,
       p.prosrc ILIKE '%cotacao_id%' AS usa_cotacao_id,
       p.prosrc ILIKE '%v_col_preco%' AS usa_sql_dinamico
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'calcular_custo_composicao';

-- 2) Colunas importantes.
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('catalogo_composicoes', 'catalogo_composicao_itens', 'cotacoes_empresa')
ORDER BY table_name, ordinal_position;

-- 3) Volume aproximado das tabelas quentes.
SELECT relname, reltuples::bigint AS linhas_aprox,
       pg_size_pretty(pg_total_relation_size(oid)) AS tamanho_total
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname IN ('catalogo_insumos', 'catalogo_composicoes',
                  'catalogo_composicao_itens', 'precos_historicos_insumos',
                  'precos_historicos_composicoes')
ORDER BY pg_total_relation_size(oid) DESC;

-- 4) Extensão pg_trgm e schema do operador.
SELECT extname, extnamespace::regnamespace AS schema
FROM pg_extension
WHERE extname = 'pg_trgm';

-- 5) Índices atuais dos catálogos e itens analíticos.
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('catalogo_insumos', 'catalogo_composicoes', 'catalogo_composicao_itens')
ORDER BY tablename, indexname;

-- 6) Referências de composição filha que não encontram o catálogo.
SELECT ci.fonte, ci.codigo_composicao, ci.fonte_item, ci.codigo_item
FROM public.catalogo_composicao_itens ci
LEFT JOIN public.catalogo_composicoes c
  ON c.fonte = ci.fonte_item
 AND (c.codigo = ci.codigo_item
      OR ltrim(c.codigo, '0') = ltrim(ci.codigo_item, '0'))
WHERE upper(ci.tipo_item) = 'COMPOSICAO'
  AND ci.cotacao_id IS NULL
  AND translate(upper(btrim(ci.fonte)), 'Ó', 'O') = 'PROPRIA'
  AND NULLIF(btrim(ci.fonte_item), '') IS NOT NULL
  AND c.codigo IS NULL
LIMIT 100;

-- 7) Ciclos já existentes entre composições próprias.
WITH RECURSIVE arestas AS (
  SELECT ltrim(btrim(codigo_composicao), '0') AS pai,
         ltrim(btrim(codigo_item), '0') AS filho
  FROM public.catalogo_composicao_itens
  WHERE translate(upper(btrim(fonte)), 'Ó', 'O') = 'PROPRIA'
    AND upper(btrim(tipo_item)) = 'COMPOSICAO'
    AND cotacao_id IS NULL
    AND translate(upper(btrim(COALESCE(fonte_item, ''))), 'Ó', 'O') = 'PROPRIA'
), walk(origem, atual, caminho) AS (
  SELECT pai, filho, ARRAY[pai, filho] FROM arestas
  UNION ALL
  SELECT w.origem, a.filho, w.caminho || a.filho
  FROM walk w
  JOIN arestas a ON a.pai = w.atual
  WHERE w.atual <> w.origem
    AND NOT (a.filho = ANY(w.caminho))
)
SELECT DISTINCT caminho
FROM walk
WHERE atual = origem
LIMIT 50;
