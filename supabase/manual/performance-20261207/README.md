# Performance 2026-12-07 — Fase 3

Esta fase endurece o cálculo de custos de composições e deve ser aplicada manualmente no SQL Editor do Supabase. Ela não é uma migration automática e não deve ser executada sem revisar o preflight.

## Objetivos

- impedir ciclos diretos e indiretos no cadastro de composições próprias;
- interromper cálculos com profundidade maior que 50 níveis, mesmo se uma estrutura legada escapar do trigger;
- usar uma chave canônica de fonte (`PRÓPRIA`/`PROPRIA`) e exigir `organization_id` em novos registros próprios;
- acelerar comparações que ignoram zeros à esquerda com índices funcionais baseados em `ltrim(btrim(código), '0')`;
- manter a assinatura pública usada pelo frontend e pela RPC em lote;
- autorizar composição própria por acesso público, criador, admin, organização ou compartilhamento;
- invalidar o cache quando uma base referencial ou histórico de preços for reimportado.

## Ordem de aplicação

1. Execute `00_preflight_fase3.sql`. O resultado das consultas 1 a 4 deve ser revisado: duplicidades, organizações ausentes, órfãos e ciclos devem ser corrigidos antes de prosseguir.
2. Aplique `10_fase3_protecao_recursao_organizacao_ltrim.sql` e `11_correcao_auditoria_autorizacao_cache.sql` (ou `02_calculo_autorizado.sql` no pacote de segurança) como uma mudança coordenada, sem deixar o cálculo protegido pela versão 10 sem o wrapper autorizado da versão 11/02.
3. Antes de reaplicar `13_correcao_isolamento_cache_importacoes.sql`, confira as definições em produção com `pg_get_functiondef`. Em seguida, execute a versão corrigida: ela não substitui as RPCs de importação por versões antigas, preserva a limpeza de itens obsoletos, marcadores, vírgula decimal e validação de `tipo_item`, não apaga a coluna `classe` quando o payload não a envia e acrescenta a invalidação global ao final da carga usando uma função comum `RETURNS void`.
4. Se a versão anterior da 13 já foi aplicada, execute `15_corrige_invalidacao_importacao.sql`. Ela corrige a chamada inválida da função de trigger `invalidar_cache_custos_base_referencial()` e reaplica as duas RPCs sem alterar a lógica do importador.
5. Depois de resolver os duplicados apontados pelo preflight, execute `14_indice_unico_composicoes_proprias.sql` fora do horário de uso. O script falha de propósito se ainda houver colisões após `ltrim(btrim(codigo), '0')`.
6. Execute `12_verificacao_fase3.sql`; a primeira consulta deve retornar exatamente seis índices, a consulta dos gatilhos globais removidos deve retornar zero linhas e as demais devem confirmar funções e gatilhos esperados.
7. Como usuário autenticado, teste: composição simples, composição filha, composição com cotação, código com zeros à esquerda, edição sem troca de organização e tentativa de ciclo. Teste também uma composição própria pública, do criador, de membro da organização, compartilhada e de usuário sem permissão.
8. Execute a RPC `calcular_custos_composicoes_lote` em dois regimes, repetindo uma chamada com mês explícito e outra com mês vazio para confirmar o cache.
9. Reimporte/atualize uma linha de `precos_historicos_insumos` ou `precos_historicos_composicoes` e confirme que o cache da organização foi invalidado.
10. Faça uma importação pequena de composições e itens analíticos e confirme que a carga não falha ao limpar o cache.
11. Compare o plano da busca de um componente antes/depois; o plano esperado deve considerar os índices funcionais quando a consulta usar a forma normalizada.

## Verificações rápidas

```sql
SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname LIKE '%ltrim%'
ORDER BY indexname;

SELECT public.calcular_custo_composicao('PRÓPRIA', '<codigo>', 'PB', '2026-06', 'desonerado');
SELECT public.calcular_custo_composicao('PRÓPRIA', '<codigo>', 'PB', '2026-06', 'nao_desonerado');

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
```

A tentativa de inserir uma relação `A -> A` ou uma cadeia `A -> B -> A` deve falhar com SQLSTATE `22023`. Uma cadeia com mais de 50 níveis também deve falhar com `22023` no cálculo. Falhas de cotação e dados ausentes continuam sendo tratadas pela RPC de lote conforme a Fase 2; não são persistidas como cache válido.

## Observações de segurança e compatibilidade

O helper recursivo não é executável por `authenticated`; somente o wrapper público existente permanece disponível. O wrapper chama `pode_acessar_composicao_propria`, que espelha a policy efetiva incluindo `access_mode = 'public'`, `created_by`, admin, organização e `composicao_shares`. Registros legados com `PROPRIA` são tratados logicamente, sem reescrita destrutiva.

A padronização é lógica, não uma reescrita destrutiva dos códigos/fontes existentes. Isso evita quebrar chaves estrangeiras legadas. A fonte própria é comparada por `normalizar_fonte_composicao`, enquanto os valores gravados pelo fluxo oficial continuam sendo `PRÓPRIA`. O índice único da migration 14 deve ser criado somente depois da resolução dos duplicados já existentes.

As RPCs `upsert_catalogo_composicoes_lote(jsonb)` e `upsert_catalogo_composicao_itens_lote(jsonb)` devem ser conferidas com `pg_get_functiondef` no banco antes de qualquer reaplicação. Antes de reaplicar a 13 ou a 15, verifique também se há valores úteis em `catalogo_composicoes.classe`:

```sql
SELECT count(*) AS composicoes_com_classe
FROM public.catalogo_composicoes
WHERE classe IS NOT NULL;
```

A migration 13 preserva a definição atual de produção e somente acrescenta a invalidação global ao final; o upsert de composições não inclui `classe`, pois o importador atual não envia esse campo e não deve apagar valores existentes. A migration 15 existe para bancos que já aplicaram a 13 anterior: ela separa a limpeza comum da função de trigger, pois funções `RETURNS trigger` não podem ser chamadas diretamente por `PERFORM`.

## Reversão

Para desfazer somente a parte de índices, use os `DROP INDEX` comentados no final de `10_fase3_protecao_recursao_organizacao_ltrim.sql`. Para retornar ao cálculo anterior, reaplique a função de cálculo da Fase 2/arquivo `05_fix_timeout_salvamento_composicao.sql` e remova os objetos do script `11` somente após confirmar que não há dependências.
