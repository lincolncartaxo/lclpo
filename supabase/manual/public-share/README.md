# Links públicos de orçamento

A migration `01_links_publicos_orcamento.sql` deve ser aplicada manualmente no SQL Editor do Supabase. Ela não deve ser executada pelo frontend nem misturada às migrations automáticas do projeto.

## Ordem segura

1. Faça backup/exportação do schema antes da aplicação.
2. Execute o arquivo inteiro no SQL Editor.
3. Confirme que a tabela `public.orcamento_public_links` foi criada com RLS habilitado.
4. Confirme que `anon` não possui `SELECT` na tabela e que a única função pública concedida é `obter_orcamento_publico(text)`.
5. No LclPlan autenticado, abra um orçamento e clique em **Link público**.
6. Teste o link em uma janela anônima: planilha, memória de cálculo, cronograma, QCI, Curva ABC, impressão/PDF e Excel.
7. Gere um novo link e confirme que o anterior deixou de funcionar.
8. Revogue o link e confirme que o acesso anônimo foi bloqueado.
9. Teste um link expirado e um token alterado.

## Segurança e escopo

- O token bruto é criado no navegador e armazenado somente como hash SHA-256.
- O RPC público retorna um pacote agregado limitado ao orçamento compartilhado.
- Não são retornados `user_id`, `organization_id`, fornecedores, propostas, cotações ou tabelas de catálogo.
- O link não herda `_authenticated` e não permite alterações.
- Gerar um novo link revoga automaticamente o link ativo anterior.
- O link público deve ser tratado como uma credencial: qualquer pessoa que o possuir poderá visualizar o orçamento até sua revogação ou expiração.

## Reversão

Para remover o recurso após revogar os links existentes, remova as funções pelo nome completo e a tabela somente depois de confirmar que nenhum link ainda está em uso:

```sql
DROP FUNCTION IF EXISTS public.obter_orcamento_publico(text);
DROP FUNCTION IF EXISTS public.revogar_link_publico_orcamento(uuid);
DROP FUNCTION IF EXISTS public.listar_links_publicos_orcamento(uuid);
DROP FUNCTION IF EXISTS public.criar_link_publico_orcamento(uuid,text,timestamptz);
DROP TABLE IF EXISTS public.orcamento_public_links;
```
