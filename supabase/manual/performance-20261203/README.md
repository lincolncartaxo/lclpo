# Performance 2026-12-03 — execução manual controlada

Estes arquivos **não devem ser executados em conjunto** e não são uma migration automática. Eles foram separados para aplicação manual no SQL Editor.

## Ordem obrigatória

1. Execute `00_diagnostico.sql` e salve o resultado.
2. Envie os resultados para revisão antes de aplicar alterações.
3. Se não houver ciclos ou referências órfãs críticas, execute `01_indices_busca_trgm.sql`.
4. Valide buscas na aba Bases e o tamanho dos índices.
5. Execute `03_rpc_lote_composicoes.sql`.
6. Teste a RPC com uma composição real e dois regimes.
7. Só depois execute `02_trigger_anti_ciclo.sql`.
8. Teste criação, edição, composição filha, cotação e tentativas de ciclo.
9. Execute `04_rpc_cpu_composicao.sql`.
10. Teste a CPU de uma composição própria dentro do LclPlan autenticado.
11. Execute `05_fix_timeout_salvamento_composicao.sql` para corrigir o salvamento em lote
    de composições próprias e o cálculo de cotações vinculadas por `cotacao_id`.
12. Execute `06_unidade_propostas_cotacao.sql` para sincronizar a unidade das propostas
    com a unidade do item cotado, inclusive nas propostas antigas.
13. Execute `07_codigo_editavel_composicao.sql` para permitir a alteração transacional do
    código, mantendo atualizadas as referências da CPU e dos orçamentos.
14. Teste edição de composição com código e cotação, cadastro de proposta e só depois publique o frontend.
15. Execute `08_diagnostico_rpc_cache.sql` e salve o plano da RPC antes do cache.
16. Execute `09_cache_custos_composicoes.sql` somente depois de revisar o plano.
17. Repita o diagnóstico 08, compare o tempo e valide invalidação após alteração
    de composição, cotação e proposta antes de considerar o cache ativo em produção.

## Importante

- Não executar os dez arquivos de uma vez.
- Não aplicar `02_trigger_anti_ciclo.sql` se o diagnóstico retornar ciclos existentes.
- As RPCs em lote reduzem chamadas do frontend, mas ainda usam o cálculo recursivo atual; são uma etapa intermediária.
- O frontend já consome `calcular_custos_composicoes_lote` na listagem de composições próprias e `obter_cpu_composicao_lote` na CPU. Portanto, não publique o frontend em um ambiente onde `03_rpc_lote_composicoes.sql` e `04_rpc_cpu_composicao.sql` ainda não tenham sido aplicados.
- A validação da cotação deve ocorrer dentro do LclPlan autenticado como membro da organização; o SQL Editor não possui `auth.uid()`.
- O arquivo `05_fix_timeout_salvamento_composicao.sql` deve ser aplicado depois dos arquivos
  de RPC/trigger já validados. Ele altera a função de salvamento e precisa ser testado com
  uma composição própria real, contendo ao menos uma cotação da mesma empresa.
- O arquivo `06_unidade_propostas_cotacao.sql` corrige propostas existentes e impede que
  novas propostas gravem unidade diferente da unidade cadastrada na cotação.
- O arquivo `07_codigo_editavel_composicao.sql` exige que a composição anterior pertença
  à empresa do usuário e rejeita códigos próprios já existentes.
- O arquivo `08_diagnostico_rpc_cache.sql` é somente diagnóstico e deve ser executado
  antes e depois do cache para comparar o tempo real no banco.
- O arquivo `09_cache_custos_composicoes.sql` cria cache apenas para composições próprias
  da organização atual, com RLS e invalidação por alteração de composição ou cotação.
  A versão atual também invalida por alteração em `cotacao_propostas` e restringe os
  gatilhos de itens às fontes `PRÓPRIA`/`PROPRIA`. Mês vazio, que significa “mais recente”,
  nunca é persistido no cache. A atualização das bases referenciais deve ser seguida por
  nova execução do diagnóstico e, se necessário, limpeza manual do cache da organização.
- Os arquivos `pnpm-lock.yaml` e `pnpm-workspace.yaml` não fazem parte desta alteração.

## Reversão

- Índices: use os `DROP INDEX` documentados no próprio arquivo.
- RPC: remover somente se necessário com `DROP FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text);`.
- Trigger: use os comandos de reversão no arquivo 02.
