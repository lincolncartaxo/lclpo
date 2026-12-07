# Performance 2026-12-07 — Fase 3

Esta fase endurece o cálculo de custos de composições e deve ser aplicada manualmente no SQL Editor do Supabase. Ela não é uma migration automática e não deve ser executada sem revisar o preflight.

## Objetivos

- impedir ciclos diretos e indiretos no cadastro de composições próprias;
- interromper cálculos com profundidade maior que 50 níveis, mesmo se uma estrutura legada escapar do trigger;
- usar uma chave canônica de fonte (`PRÓPRIA`/`PROPRIA`) e exigir `organization_id` em novos registros próprios;
- acelerar comparações que ignoram zeros à esquerda com índices funcionais baseados em `ltrim(btrim(código), '0')`;
- manter a assinatura pública usada pelo frontend e pela RPC em lote.

## Ordem de aplicação

1. Execute `00_preflight_fase3.sql`. O resultado das consultas 1 a 4 deve ser revisado: duplicidades, organizações ausentes, órfãos e ciclos devem ser corrigidos antes de prosseguir.
2. Execute `10_fase3_protecao_recursao_organizacao_ltrim.sql` uma única vez.
3. Repita as consultas de verificação abaixo e confirme que os índices funcionais aparecem em `pg_indexes`.
4. Como usuário autenticado, teste: composição simples, composição filha, composição com cotação, código com zeros à esquerda, edição de composição e tentativa de ciclo.
5. Execute a RPC `calcular_custos_composicoes_lote` em dois regimes, repetindo uma chamada com mês explícito para confirmar que o cache da Fase 2 continua funcionando.
6. Compare o plano da busca de um componente antes/depois; o plano esperado deve considerar os índices funcionais quando a consulta usar a forma normalizada.

## Verificações rápidas

```sql
SELECT indexname
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname LIKE '%ltrim%'
ORDER BY indexname;

SELECT public.calcular_custo_composicao('PRÓPRIA', '<codigo>', 'PB', '2026-06', 'desonerado');
SELECT public.calcular_custo_composicao('PRÓPRIA', '<codigo>', 'PB', '2026-06', 'nao_desonerado');
```

A tentativa de inserir uma relação `A -> A` ou uma cadeia `A -> B -> A` deve falhar com SQLSTATE `22023`. Uma cadeia com mais de 50 níveis também deve falhar com `22023` no cálculo. Falhas de cotação e dados ausentes continuam sendo tratadas pela RPC de lote conforme a Fase 2; não são persistidas como cache válido.

## Observações de segurança e compatibilidade

O helper recursivo não é executável por `authenticated`; somente o wrapper público existente permanece disponível. O trigger de organização preenche `organization_id` quando houver usuário autenticado e perfil correspondente, e rejeita novos registros próprios sem organização. Registros legados sem organização são reportados pelo preflight e não são alterados automaticamente.

A padronização é lógica, não uma reescrita destrutiva dos códigos/fontes existentes. Isso evita quebrar chaves estrangeiras legadas. A fonte própria é comparada por `normalizar_fonte_composicao`, enquanto os valores gravados pelo fluxo oficial continuam sendo `PRÓPRIA`.

## Reversão

Para desfazer somente a parte de índices, use os `DROP INDEX` comentados no final de `10_fase3_protecao_recursao_organizacao_ltrim.sql`. Para retornar ao cálculo anterior, reaplique a função de cálculo da Fase 2/arquivo `05_fix_timeout_salvamento_composicao.sql` e remova os triggers `trg_validar_ciclo_composicao_propria`, `trg_normalizar_organizacao_composicao` e as funções específicas da Fase 3 somente após confirmar que não há dependências.
