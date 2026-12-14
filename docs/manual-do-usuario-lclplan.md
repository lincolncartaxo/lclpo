# Manual do Usuário — LclPlan

**Versão do manual:** 1.1
**Aplicação:** LclPlan — planejamento, orçamento e acompanhamento de obras
**Idioma:** Português brasileiro
**Data:** 14 de dezembro de 2026

---

## Sumário

1. [Sobre o LclPlan](#1-sobre-o-lclplan)
2. [Acesso e navegação](#2-acesso-e-navegação)
3. [Primeiros passos](#3-primeiros-passos)
4. [Criar e administrar um orçamento](#4-criar-e-administrar-um-orçamento)
5. [Montar a planilha orçamentária](#5-montar-a-planilha-orçamentária)
6. [BDI e encargos sociais](#6-bdi-e-encargos-sociais)
7. [Cronograma físico-financeiro](#7-cronograma-físico-financeiro)
8. [QCI e contrapartida](#8-qci-e-contrapartida)
9. [Licitação e proposta vencedora](#9-licitação-e-proposta-vencedora)
10. [Exportar e compartilhar resultados](#10-exportar-e-compartilhar-resultados)
11. [Bases de preços e composições](#11-bases-de-preços-e-composições)
12. [Cotações da empresa](#12-cotações-da-empresa)
13. [Minha Empresa e permissões](#13-minha-empresa-e-permissões)
14. [Planos, suporte e administração](#14-planos-suporte-e-administração)
15. [Boas práticas](#15-boas-práticas)
16. [Solução de problemas](#16-solução-de-problemas)
17. [Checklist de entrega](#17-checklist-de-entrega)

---

## 1. Sobre o LclPlan

O LclPlan é uma aplicação web para elaborar orçamentos de obras públicas e privadas, consultar bases de preços, montar composições de preço unitário, calcular BDI e encargos sociais, estruturar cronogramas e gerar relatórios para análise, licitação e acompanhamento.

O sistema organiza o trabalho em quatro camadas:

- **Dados gerais do orçamento:** identificação da obra, localização, referência de preços e regime tributário.
- **Planilha orçamentária:** etapas, itens, quantidades, preços, descontos e BDI.
- **Relatórios de planejamento:** BDI, cronograma físico-financeiro, QCI, curva ABC e estruturas de acompanhamento.
- **Integrações e exportações:** PDF, XLSX e dados para PLE/BM do Transferegov.

> **Importante:** os dados inseridos são responsabilidade da empresa e do responsável técnico. Antes de enviar ou protocolar um documento, revise a referência de preços, as quantidades, o BDI, os percentuais do cronograma e os totais.

---

## 2. Acesso e navegação

### 2.1 Entrar no sistema

1. Acesse a página inicial do LclPlan.
2. Selecione **Entrar** ou **Começar grátis**.
3. Informe os dados da conta ou crie uma conta nova.
4. Após a autenticação, o sistema abre a área protegida da aplicação.

Caso a sessão expire, faça login novamente. Operações de composição própria, compartilhamento e dados da empresa exigem uma sessão autenticada.

### 2.2 Menu principal

Depois do login, o menu lateral apresenta as áreas disponíveis:

| Menu | Finalidade |
|---|---|
| **Orçamentos** | Criar, pesquisar, duplicar, abrir e excluir orçamentos. |
| **Cotações** | Cadastrar cotações corporativas e propostas de fornecedores. |
| **Bases** | Consultar insumos, composições, preços e composições próprias. |
| **Minha Empresa** | Consultar a empresa e administrar membros conforme a permissão. |
| **Planos** | Consultar plano, situação da assinatura e histórico de cobrança. |
| **Suporte** | Obter orientações de acesso, cobrança, cancelamento e atendimento. |
| **Administração** | Área exclusiva para administradores globais. |

Use **Orçamentos** como ponto de partida do trabalho diário. O menu **Bases** é útil para conferir códigos e preços antes de montar a planilha.

---

## 3. Primeiros passos

Antes de criar o primeiro orçamento, confira:

1. Se a sua conta está vinculada à empresa correta.
2. Se a UF da obra está definida.
3. Se existe uma base de preços para a UF desejada.
4. Qual será o regime tributário: **Desonerado** ou **Não desonerado**.
5. Qual é a referência de preços que será utilizada.

A aplicação permite consultar a base mais recente quando a referência não é escolhida. Para documentos oficiais, entretanto, prefira selecionar explicitamente a fonte e o mês da data-base.

### 3.1 Conceitos importantes

- **Fonte:** origem do preço, como SINAPI, ORSE, SICRO ou uma fonte própria.
- **UF da obra:** estado do empreendimento.
- **UF da base:** estado usado para consultar preços. Quando aplicável, o sistema também pode usar preços nacionais identificados como BR.
- **Data-base:** mês da referência dos preços, normalmente no formato `AAAA-MM`.
- **Regime:** determina o conjunto de preços e a composição do cálculo tributário.
- **BDI:** percentual aplicado sobre o custo direto para formar o preço de venda/orçamento.
- **CPU:** Composição de Preço Unitário, formada por insumos, subcomposições e/ou cotações.
- **QCI:** Quadro de Composição do Investimento, com repasse, contrapartida e total.

---

## 4. Criar e administrar um orçamento

### 4.1 Criar um orçamento

Na tela **Orçamentos**:

1. Clique em **Novo Orçamento**.
2. Informe o nome da obra ou empreendimento.
3. Informe a UF do empreendimento.
4. Selecione a UF da base de preços.
5. Selecione a fonte e a data-base.
6. Salve o orçamento.

O sistema exige nome, UF do empreendimento, UF da base e referência de preços para iniciar um orçamento consistente.

### 4.2 Pesquisar orçamentos

Na tela inicial, use a busca por:

- município;
- nome do orçamento;
- objeto da obra.

Você também pode filtrar ou organizar os orçamentos pelo status. Abra um orçamento clicando no nome ou no cartão correspondente.

### 4.3 Status do orçamento

O status ajuda a organizar o ciclo de trabalho. Use estados coerentes com o processo interno da empresa, por exemplo:

- rascunho;
- em elaboração;
- revisão;
- concluído;
- enviado ou arquivado, conforme a configuração disponível.

### 4.4 Duplicar como modelo

Para reutilizar uma estrutura:

1. Localize o orçamento na tela **Orçamentos**.
2. Clique em **Duplicar como modelo**.
3. Dê um novo nome à cópia.
4. Revise os dados gerais, referências e itens antes de continuar.

A duplicação é útil para obras semelhantes, mas não substitui a conferência das quantidades, da data-base e do local da nova obra.

### 4.5 Excluir um orçamento

Use a ação de exclusão somente depois de confirmar que o arquivo não será mais necessário. Exporte os relatórios antes de excluir.

---

## 5. Montar a planilha orçamentária

Abra o orçamento e acesse a aba **Planilha**.

### 5.1 Dados gerais

Na área de dados gerais, revise ou informe:

- nome;
- objeto;
- órgão;
- município;
- UF do empreendimento;
- UF e referência da base de preços;
- regime tributário;
- engenheiro e CREA, quando aplicável;
- interesse em enviar ao Transferegov.

Clique em **Salvar Dados Gerais**. Ao mudar a data-base, o sistema recalcula os preços quando houver correspondência. Itens sem preço na nova referência podem manter o preço anterior e são indicados por aviso para revisão.

### 5.2 Adicionar item a partir da base

1. Abra a aba **Planilha**.
2. Clique em **Adicionar item**.
3. Informe o número do item, por exemplo `1.1`.
4. Escolha **Composição** ou **Insumo**.
5. Pesquise por código ou descrição.
6. Selecione a fonte, quando necessário.
7. Confira o preço calculado.
8. Informe a quantidade.
9. Salve o item.

O prefixo do item é usado para agrupá-lo na etapa correspondente. Por exemplo, itens iniciados por `1.` são associados à etapa `1`.

### 5.3 Adicionar item manual

Use **Adicionar item manual** quando o item não estiver disponível na base ou quando for necessário registrar uma linha específica.

Preencha, no mínimo:

- item;
- descrição;
- unidade;
- quantidade;
- preço unitário;
- fonte e código, quando existirem.

Itens manuais devem ser documentados na memória de cálculo ou em observações internas para facilitar a revisão posterior.

### 5.4 Editar, substituir e excluir itens

- Use o ícone de edição para alterar ou substituir um item.
- Use o ícone de exclusão para remover uma linha.
- Confirme a exclusão quando solicitada.
- Depois de uma alteração, revise o subtotal e o total com BDI.

### 5.5 Composição de Preço Unitário

Ao clicar no ícone de CPU de uma composição, o sistema mostra os componentes usados no cálculo:

- tipo do componente;
- fonte;
- código;
- descrição;
- unidade;
- coeficiente;
- preço.

A CPU ajuda a verificar se o custo unitário está coerente com a referência selecionada.

### 5.6 Totais

A planilha apresenta, conforme a configuração:

- custo direto;
- BDI aplicado;
- total com BDI;
- participação dos itens;
- descontos e valores licitados.

Sempre confirme se os valores estão sendo exibidos no regime e na data-base desejados.

---

## 6. BDI e encargos sociais

### 6.1 Cadastrar um perfil de BDI

Na aba **BDI**:

1. Selecione um perfil existente ou clique em **Novo BDI**.
2. Informe o nome do perfil.
3. Preencha os componentes aplicáveis:
   - AC — Administração Central;
   - MI — Margem de Incerteza;
   - CF — Custo Financeiro;
   - MC — Margem/Lucro;
   - PIS;
   - COFINS;
   - INSS;
   - tributos estaduais;
   - ISS.
4. Informe `0` quando um componente não incidir.
5. Confira o BDI calculado.
6. Clique em **Salvar BDI**.

A fórmula apresentada pelo sistema é baseada nos componentes de administração, riscos, custo financeiro, lucro e tributos. A soma dos tributos deve ser menor que 100%.

O orçamento precisa manter pelo menos um perfil de BDI. Ao excluir um perfil, os itens vinculados são associados ao BDI padrão.

### 6.2 Encargos sociais

Na área de encargos sociais:

1. Escolha a modalidade, como **horista** ou **mensalista**.
2. Edite os coeficientes dos grupos disponíveis.
3. Confira o total geral.
4. Clique em **Salvar encargos**.

Os encargos devem corresponder à convenção, ao regime e à metodologia adotados no orçamento.

### 6.3 Associar BDI aos itens

A planilha permite que os itens usem o BDI padrão ou outro perfil cadastrado. Confira a coluna de BDI antes de exportar, especialmente quando houver perfis diferentes no mesmo orçamento.

---

## 7. Cronograma físico-financeiro

Abra a aba **Cronograma F/F**.

### 7.1 Configurar a quantidade de meses

1. Informe a quantidade de meses do empreendimento.
2. Salve a configuração.
3. Confira se todas as colunas mensais foram criadas.

### 7.2 Distribuir percentuais

Para cada etapa:

1. Informe os percentuais mensais.
2. Confirme que a soma da etapa é exatamente 100%.
3. Use valores decimais quando necessário.
4. Salve o cronograma.

O sistema calcula percentuais de subetapas a partir da estrutura cadastrada. Células calculadas podem aparecer como somente leitura.

### 7.3 Criar e renomear etapas

Use os comandos da área de etapas para:

- criar uma etapa;
- renomear uma etapa;
- excluir uma etapa;
- revisar os itens associados.

Renomear uma etapa atualiza as referências correspondentes na planilha e no cronograma. Ao excluir, verifique quais itens serão afetados.

### 7.4 Validações

Antes de exportar, corrija:

- etapas sem percentuais;
- etapas cuja soma não seja 100%;
- número de meses incompatível com o orçamento;
- itens sem etapa ou com prefixo incorreto.

---

## 8. QCI e contrapartida

Abra a aba **QCI** para revisar o Quadro de Composição do Investimento.

### 8.1 Informar a contrapartida

1. Localize o percentual de contrapartida.
2. Informe um valor entre 0% e 100%.
3. Salve a alteração.
4. Confira o valor de repasse e de contrapartida.

O sistema calcula automaticamente:

- repasse;
- contrapartida;
- total do investimento;
- participação percentual das linhas.

A relação é:

```text
Repasse (%) = 100% − Contrapartida (%)
```

### 8.2 Revisar o QCI

Confira se:

- o total geral coincide com o total do orçamento;
- a contrapartida foi aplicada ao subtotal e ao BDI;
- os valores de repasse e contrapartida estão coerentes com o convênio;
- o percentual informado está salvo após recarregar a tela.

---

## 9. Licitação e proposta vencedora

Na aba **Licitação**:

1. Informe o valor final da proposta vencedora.
2. Confira o desconto efetivo em relação ao orçamento original.
3. Revise os preços unitários ajustados.
4. Confira o total licitado com BDI.

Os relatórios de licitação preservam o BDI e os encargos da planilha original, aplicando o ajuste correspondente ao valor vencedor.

Use essa área para comparar:

- valor original com BDI;
- valor vencedor com BDI;
- desconto total;
- preço unitário licitado;
- total licitado.

---

## 10. Exportar e compartilhar resultados

### 10.1 Selecionar relatórios

Na área de exportação, selecione as seções desejadas, como:

- capa e dados gerais;
- planilha orçamentária;
- composição de preço unitário;
- curva ABC;
- BDI;
- encargos sociais;
- cronograma físico-financeiro;
- QCI;
- licitação.

Selecione pelo menos uma seção antes de exportar.

### 10.2 Exportar PDF

1. Selecione as seções.
2. Escolha a orientação quando disponível.
3. Clique em **Exportar PDF**.
4. Abra o arquivo e revise quebras de página, totais e cabeçalhos.

O PDF é indicado para impressão, conferência e envio.

Mantenha o PDF exportado em um local controlado pela empresa. O arquivo baixado é a cópia de entrega e não deve ser considerado substituto de um procedimento próprio de backup.

### 10.3 Exportar XLSX

1. Selecione as seções.
2. Clique em **Exportar XLSX**.
3. Abra a planilha no Excel ou programa compatível.
4. Confira fórmulas, casas decimais, percentuais e formatação.

O XLSX é indicado para análises, filtros e ajustes posteriores.

Mantenha também o XLSX junto ao PDF, com o nome da obra, data-base, revisão e data da exportação. Guarde as cópias na política de armazenamento e backup da empresa.

### 10.4 Transferegov — PLE e BM

A aba **Transferegov (PLE/BM)** aparece quando o interesse de envio ao Transferegov é ativado nos dados gerais.

Há duas modalidades:

- **PLE — Por Eventos:** organiza a execução por eventos/frentes e percentuais.
- **BM — Boletim de Medição:** usa as frentes cadastradas e o cronograma físico-financeiro.

Para gerar o arquivo:

1. Escolha PLE ou BM.
2. Informe número e ano da proposta.
3. Informe meta e submeta.
4. Corrija todos os erros apresentados pela validação.
5. Gere o JSON.
6. Revise o conteúdo antes do envio.
7. Confirme que existem credenciais válidas e autorização de acesso ao Transferegov.
8. Use o comando de envio somente após conferir os dados no portal de destino.

O sistema valida, entre outros pontos, etapas, percentuais mensais e campos obrigatórios da proposta. A geração do JSON e a disponibilidade do comando de envio não substituem credenciais válidas, autorização no Transferegov ou a conferência do protocolo no portal de destino.

### 10.5 Compartilhamento público

Quando a funcionalidade de link público estiver habilitada para o orçamento, use a ação de compartilhar para gerar um acesso por token. O destinatário não precisa entrar na área autenticada, mas somente visualizará os dados permitidos pelo link.

Revise o orçamento antes de gerar o link. Revogue links que não devam mais estar ativos.

---

## 11. Bases de preços e composições

A tela **Bases** permite consultar preços e manter itens próprios conforme as permissões da empresa.

### 11.1 Consultar bases

Use os filtros de:

- tipo: composição ou insumo;
- fonte;
- UF;
- mês;
- código ou descrição.

A tabela apresenta código, descrição, unidade, referência e preços desonerado e não desonerado quando disponíveis.

### 11.2 Pesquisar por código ou descrição

Digite parte do código ou da descrição. Para resultados confiáveis:

- informe a fonte quando souber;
- selecione a UF correta;
- selecione a data-base do orçamento;
- confira a unidade antes de adicionar o item.

Códigos com zeros à esquerda são tratados pelo mecanismo de busca de forma normalizada.

### 11.3 Criar uma composição própria

1. Clique em **Nova composição própria**.
2. Informe o código, por exemplo `PROP-001`.
3. Informe a descrição e a unidade.
4. Adicione pelo menos um componente.
5. Selecione a fonte, o tipo e o código de cada componente.
6. Informe os coeficientes.
7. Salve.

Os componentes podem ser insumos, composições auxiliares e cotações. O sistema bloqueia ciclos diretos e indiretos, como uma composição que utiliza a si mesma ou uma cadeia `A → B → A`.

### 11.4 Editar, duplicar e excluir

Nas ações da composição própria, você pode:

- abrir a CPU;
- duplicar como modelo;
- compartilhar com outra empresa, quando autorizado;
- editar;
- excluir.

Ao excluir uma composição, confirme se ela não é utilizada por outros orçamentos ou composições.

### 11.5 Compartilhar uma composição

O compartilhamento é destinado a outra organização. O proprietário ou administrador da organização deve:

1. selecionar a composição própria;
2. escolher **Compartilhar**;
3. informar a organização destinatária;
4. escolher a permissão disponível;
5. confirmar.

O acesso respeita as permissões da organização e não libera automaticamente todas as demais composições da empresa.

### 11.6 Criar um insumo próprio

1. Clique em **Novo insumo**.
2. Informe código, descrição e unidade.
3. Preencha origem, UF, mês e preços quando disponíveis.
4. Salve.

Use códigos próprios consistentes e evite reutilizar um código para itens de naturezas diferentes.

---

## 12. Cotações da empresa

A área **Cotações** permite cadastrar uma cotação uma vez e reutilizar o preço calculado em orçamentos e composições.

### 12.1 Criar uma cotação

Informe:

- tipo: serviço, material, insumo ou composição;
- unidade;
- código, quando aplicável;
- fonte;
- data da cotação;
- quantidade desejada de propostas;
- descrição;
- observação.

Clique em **Criar cotação**.

### 12.2 Adicionar propostas

Na cotação selecionada, informe:

- fornecedor;
- CNPJ, quando aplicável;
- valor cotado;
- nome do contato;
- telefone ou contato;
- e-mail;
- data da proposta.

Clique em **Adicionar proposta**. A cotação mostra a quantidade recebida em relação à quantidade desejada.

### 12.3 Método de cálculo

Escolha um dos métodos:

- **Mediana:** reduz a influência de valores muito fora do padrão;
- **Média aritmética:** calcula a média das propostas válidas;
- **Menor valor:** seleciona a menor proposta válida.

Confira o preço calculado antes de usar a cotação em uma composição.

### 12.4 Usar cotação na composição

Ao montar uma composição própria, selecione o tipo **Cotação** e associe a cotação cadastrada. O preço da composição será atualizado quando as propostas ou o método de cálculo forem alterados.

---

## 13. Minha Empresa e permissões

A tela **Minha Empresa** mostra a empresa vinculada ao usuário e os membros cadastrados.

### 13.1 Papéis

Os papéis podem incluir:

- **Owner da empresa:** responsável principal pela organização;
- **Administrador da empresa:** gerencia membros e permissões conforme a configuração;
- **Editor:** trabalha nos dados permitidos;
- **Viewer/Somente leitura:** consulta sem editar;
- **Membro:** acesso conforme as policies e configurações do ambiente.

O papel de administrador global é independente do papel dentro da empresa.

### 13.2 Adicionar membros

O fluxo indicado é:

1. peça ao novo usuário para criar uma conta na tela de login;
2. aguarde o cadastro;
3. um administrador global ou responsável autorizado vincula o usuário à empresa;
4. defina o papel adequado;
5. confirme o acesso.

Conceda o menor nível de permissão necessário para cada pessoa.

### 13.3 Composições compartilhadas

Uma composição própria pode ser disponibilizada a outra organização sem tornar todo o catálogo público. O acesso compartilhado deve ser revisado quando houver troca de equipe ou encerramento de contrato.

---

## 14. Planos, suporte e administração

### 14.1 Planos

Em **Planos**, consulte:

- plano atual;
- situação da assinatura;
- período de avaliação, quando houver;
- pagamentos e histórico de cobrança;
- gerenciamento ou cancelamento da assinatura.

O responsável da empresa deve verificar a assinatura antes de iniciar uma entrega crítica.

### 14.2 Suporte

Use a tela **Suporte** para questões de:

- acesso;
- cobrança;
- cancelamento;
- privacidade;
- dúvidas de utilização.

Ao abrir um chamado, informe o nome do orçamento, a tela, a data/hora aproximada e uma descrição do comportamento observado. Não envie senhas ou tokens.

### 14.3 Administração global

A área **Administração** é exclusiva para administradores globais. Ela pode incluir:

- empresas;
- usuários;
- permissões;
- planos;
- orçamentos globais;
- bases oficiais de preços;
- insumos e composições analíticas.

Importações de base exigem atenção especial ao formato das colunas. Para composição analítica, confira os campos `codigo_composicao`, `tipo_item`, `codigo_item` e `coeficiente`.

Depois de uma importação, confira fonte, UF, mês, quantidade de registros e alguns códigos de amostra.

---

## 15. Boas práticas

1. Defina a data-base antes de lançar a maior parte dos itens.
2. Registre a fonte e a unidade de cada item.
3. Não misture regimes desonerado e não desonerado sem documentar o motivo.
4. Use códigos próprios com um padrão interno.
5. Salve o BDI e os encargos antes de exportar.
6. Faça o cronograma somar 100% em cada etapa.
7. Revise contrapartida e repasse no QCI.
8. Mantenha cópia PDF e XLSX dos documentos entregues.
9. Dê nomes que identifiquem obra, município e revisão.
10. Não compartilhe credenciais; use membros e permissões.
11. Revise composições próprias compartilhadas após mudanças de preço.
12. Use o mês explicitamente selecionado em documentos oficiais.
13. Faça uma conferência por amostragem dos preços unitários e das CPUs.
14. Antes de enviar ao Transferegov, confirme as credenciais válidas e corrija todos os erros da validação.
15. Guarde o PDF, o XLSX, o JSON enviado e o protocolo/retorno do portal conforme a política de backup da empresa.

---

## 16. Solução de problemas

### “Nenhuma base encontrada”

Confira a combinação de fonte, UF e mês. Tente remover o filtro de mês para consultar a referência mais recente.

### “Não há preço para este item”

Verifique o código, a fonte, a UF e o regime. Consulte a CPU para descobrir qual componente está sem preço.

### “Composição própria não encontrada ou sem permissão”

Confirme se o usuário está na organização correta, se a composição foi compartilhada e se a sessão ainda está autenticada. Composições próprias não devem ser testadas no SQL Editor sem uma sessão de usuário do aplicativo.

### A composição entrou em ciclo

Revise os componentes e remova a referência direta ou indireta à própria composição. Exemplos inválidos: `A → A` e `A → B → A`.

### O cronograma não salva

Confira se a quantidade de meses está preenchida e se cada etapa possui percentuais válidos. Depois de renomear ou excluir uma etapa, revise os itens associados.

### A contrapartida não aparece no QCI

Salve o percentual na aba QCI e recarregue o orçamento. Confira se o valor está entre 0% e 100%.

### O PDF ou XLSX não foi gerado

Selecione pelo menos uma seção do relatório. Se a aba BDI estiver selecionada, preencha e salve todos os componentes necessários ou remova essa seção da exportação.

### O Transferegov rejeitou o envio

Leia a mensagem de validação, corrija proposta, ano, meta, submeta, modo PLE/BM e percentuais. Gere novamente o arquivo e revise o conteúdo antes de reenviar.

### O valor da cotação está vazio

Confira se há propostas válidas, se o método de cálculo está selecionado e se a quantidade mínima desejada foi atingida.

### O orçamento ficou diferente após mudar a data-base

Alguns itens podem não possuir preço na nova referência. O sistema sinaliza os itens sem preço novo e mantém o preço anterior quando aplicável. Revise cada aviso antes de exportar.

---

## 17. Checklist de entrega

### Dados gerais

- [ ] Nome e objeto conferidos.
- [ ] Município e UF conferidos.
- [ ] UF da base e data-base definidas.
- [ ] Regime tributário conferido.
- [ ] Responsável técnico e CREA preenchidos, quando aplicável.

### Planilha

- [ ] Todas as etapas estão organizadas.
- [ ] Todos os itens têm unidade, quantidade e preço.
- [ ] Fontes e códigos foram conferidos.
- [ ] CPUs críticas foram revisadas.
- [ ] Itens manuais estão documentados.

### Cálculos

- [ ] BDI salvo e revisado.
- [ ] Encargos sociais salvos e revisados.
- [ ] Total sem BDI conferido.
- [ ] Total com BDI conferido.
- [ ] Descontos, se houver, conferidos.

### Planejamento

- [ ] Número de meses correto.
- [ ] Cada etapa soma 100%.
- [ ] Cronograma físico-financeiro revisado.
- [ ] QCI confere com o total do orçamento.
- [ ] Contrapartida e repasse conferidos.

### Entrega

- [ ] PDF exportado e revisado.
- [ ] XLSX exportado e revisado.
- [ ] Relatórios necessários selecionados.
- [ ] Dados PLE/BM validados, se aplicável.
- [ ] Credenciais e autorização do Transferegov conferidas, se aplicável.
- [ ] PDF, XLSX, JSON e protocolo/retorno arquivados pela empresa, se aplicável.
- [ ] Link compartilhado revisado ou revogado, se aplicável.
- [ ] Cópia dos arquivos arquivada pela empresa.

---

## Histórico de revisão

| Versão | Data | Alteração |
|---|---|---|
| 1.1 | 14/12/2026 | Acrescentadas orientações de backup próprio e de credenciais/autorização para o Transferegov. |
| 1.0 | 08/12/2026 | Primeira versão do manual, cobrindo fluxos de orçamento, bases, cotações, relatórios, equipe e administração. |
