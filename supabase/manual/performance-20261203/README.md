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
10. Teste a CPU de uma composição própria antes do push que altera o frontend.

## Importante

- Não executar os quatro arquivos de uma vez.
- Não aplicar `02_trigger_anti_ciclo.sql` se o diagnóstico retornar ciclos existentes.
- A RPC em lote reduz chamadas do frontend, mas ainda usa o cálculo recursivo atual; ela é uma etapa intermediária.
- O frontend ainda não foi alterado para consumir a RPC. Isso será feito em um push separado após a validação do banco.
- A RPC `04_rpc_cpu_composicao.sql` também só será consumida pelo frontend após teste manual no banco.
- Os arquivos `pnpm-lock.yaml` e `pnpm-workspace.yaml` não fazem parte desta alteração.

## Reversão

- Índices: use os `DROP INDEX` documentados no próprio arquivo.
- RPC: remover somente se necessário com `DROP FUNCTION public.calcular_custos_composicoes_lote(jsonb, text, text);`.
- Trigger: use os comandos de reversão no arquivo 02.
