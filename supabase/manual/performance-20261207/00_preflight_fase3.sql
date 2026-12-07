-- Fase 3 — preflight obrigatório. Somente leitura.
-- A expressão abaixo é a forma inline da fonte canônica usada pela Fase 3.

-- 1) Códigos próprios duplicados após normalização da fonte/código.
SELECT CASE WHEN translate(upper(btrim(COALESCE(fonte, ''))), 'Ó', 'O') = 'PROPRIA'
              THEN 'PRÓPRIA' ELSE btrim(COALESCE(fonte, '')) END AS fonte_canonica,
       ltrim(btrim(codigo), '0') AS codigo_canonico,
       count(*) AS quantidade,
       array_agg(fonte || ':' || codigo ORDER BY fonte, codigo) AS chaves
FROM public.catalogo_composicoes
GROUP BY 1, 2
HAVING count(*) > 1
ORDER BY quantidade DESC;

-- 2) Composições próprias sem organização, ou com organização inexistente.
SELECT c.fonte, c.codigo, c.organization_id, c.created_by
FROM public.catalogo_composicoes c
LEFT JOIN public.empresas e ON e.id = c.organization_id
WHERE translate(upper(btrim(COALESCE(c.fonte, ''))), 'Ó', 'O') = 'PROPRIA'
  AND (c.organization_id IS NULL OR e.id IS NULL)
ORDER BY c.fonte, c.codigo;

-- 3) Itens próprios órfãos ou com fonte própria não canônica.
SELECT ci.fonte, ci.codigo_composicao, ci.fonte_item, ci.codigo_item
FROM public.catalogo_composicao_itens ci
LEFT JOIN public.catalogo_composicoes c
  ON translate(upper(btrim(COALESCE(c.fonte, ''))), 'Ó', 'O') = translate(upper(btrim(COALESCE(ci.fonte, ''))), 'Ó', 'O')
 AND ltrim(btrim(c.codigo), '0') = ltrim(btrim(ci.codigo_composicao), '0')
WHERE translate(upper(btrim(COALESCE(ci.fonte, ''))), 'Ó', 'O') = 'PROPRIA'
  AND (c.codigo IS NULL OR ci.fonte <> 'PRÓPRIA');

-- 4) Ciclos e caminhos com mais de 50 níveis entre composições próprias.
WITH RECURSIVE walk(fonte, codigo, profundidade, caminho) AS (
  SELECT 'PRÓPRIA', ltrim(btrim(c.codigo), '0'), 0,
         ARRAY['PRÓPRIA:' || ltrim(btrim(c.codigo), '0')]
  FROM public.catalogo_composicoes c
  WHERE translate(upper(btrim(COALESCE(c.fonte, ''))), 'Ó', 'O') = 'PROPRIA'
  UNION ALL
  SELECT 'PRÓPRIA', ltrim(btrim(ci.codigo_item), '0'),
         w.profundidade + 1,
         w.caminho || ('PRÓPRIA:' || ltrim(btrim(ci.codigo_item), '0'))
  FROM walk w
  JOIN public.catalogo_composicao_itens ci
    ON translate(upper(btrim(COALESCE(ci.fonte, ''))), 'Ó', 'O') = 'PROPRIA'
   AND ltrim(btrim(ci.codigo_composicao), '0') = w.codigo
  WHERE upper(btrim(ci.tipo_item)) = 'COMPOSICAO'
    AND ci.cotacao_id IS NULL
    AND translate(upper(btrim(COALESCE(ci.fonte_item, ''))), 'Ó', 'O') = 'PROPRIA'
    AND w.profundidade < 51
    AND ('PRÓPRIA:' || ltrim(btrim(ci.codigo_item), '0')) = ANY(w.caminho)
)
SELECT * FROM walk
WHERE profundidade > 0
ORDER BY profundidade DESC;

-- 5) Estatísticas para comparar EXPLAIN antes/depois dos índices funcionais.
SELECT relname, n_live_tup, n_dead_tup, last_analyze
FROM pg_stat_user_tables
WHERE relname IN (
  'catalogo_composicoes', 'catalogo_composicao_itens', 'catalogo_insumos',
  'precos_historicos_insumos', 'precos_historicos_composicoes'
)
ORDER BY relname;
