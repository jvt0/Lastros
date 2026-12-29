# P17.2.2 — Extratos sobrepostos

Revisado na **P17.2.4** após a auditoria independente. [Resultados da P17.2.4](#auditoria-independente-p1724) e [rodada anterior](#auditoria-independente-p1723).

O Lastros conta uma movimentação uma vez quando o identificador bancário permite reconhecê-la ou quando o usuário confirma a correspondência. Até a confirmação, cada lançamento sem identificação suficiente permanece nos totais. A revisão é opcional e fica em **Importar**.

## Modelo de origem e identidade

A base mantém as seis tabelas do IndexedDB v4 e o índice único de fingerprint. A relação muitos-para-muitos usa os próprios registros de extrato, as transações e uma lista de decisões locais. Assim, reexportar milhares de IDs conhecidos requer gravar um lote de ocorrências no novo arquivo, sem reindexar cada pagamento existente.

| Dado | Onde fica | Garantia |
| --- | --- | --- |
| Primeira ocorrência ativa | `transactions` | O ID e o fingerprint continuam iguais. Uma linha sem ID bancário conserva a identidade por arquivo e posição. |
| Outra ocorrência do mesmo ID bancário | `files.linkedRows` | Contém a linha inteira com a mesma identidade, seu próprio arquivo, posição, descrição, contraparte e dados brutos. |
| Contagens originais | `files` | `rowCount = validRowCount + ignoredRowCount`. A parte vinculada das linhas sem efeito financeiro inicial fica em `linkedRowCount`. As contagens descrevem o momento da importação. |
| Confirmação ou separação manual | `settings`, chave `lastros:overlap:v1` | Cada decisão tem ID, ação e pares de IDs de lançamento e de arquivo. Um lote pertence a um único par de arquivos. |
| Classificações | Chaves P15 em `settings` | O vínculo preserva as linhas e as regras individuais. A classificação coletiva continua limitada à contraparte. |

`getTransactionsByFileId` recupera as ocorrências do extrato. `attachOrigins` reúne as origens bancárias para a leitura. `buildLedger` em `src/overlap/ledger.ts` aplica as decisões e devolve um representante por componente. Tanto `findAll` como o store usam essa projeção. A leitura direta da tabela de transações contém também as linhas originais de confirmações manuais, portanto é inadequada para somar valores financeiros.

O store aplica as regras de classificação à projeção antes de gerar a lista de exibição, os totais, as análises por pessoa, o histórico, os fluxos, categorias, rankings, indicadores e o CSV. Os valores unitários continuam em centavos inteiros seguros. Totais e impacto estimado usam `bigint`. O CSV exporta uma linha por pagamento visível. O backup transporta os originais.

## Critérios de decisão

### Identificação bancária

- O pipeline conserva o domínio do identificador por origem. Remove marcadores de ausência e respeita zeros à esquerda, pontuação e caixa de IDs válidos. O Nubank fornece a coluna de identificador. O layout nativo do Inter não fornece ID confiável.
- Um novo ID genérico exige a tupla canônica da P17.2 com instituição, conta confirmada e valor válido. O pipeline confere cadastro, arquivo, escopo e identidade já persistida dentro da escrita.
- Mesmo ID confiável exige dia, centavos, direção, moeda e precisão iguais. Alteração do texto ou da posição é admitida. Divergência financeira aborta o arquivo inteiro. Dois IDs diferentes impedem a união, inclusive por uma cadeia de decisões. Repetir o mesmo ID em posições distintas do próprio extrato exige revisar o arquivo.
- O hash de conteúdo continua bloqueando a reimportação quando a conta é a mesma ou quando pelo menos um lado não tem conta confirmada. Somente contas confirmadas diferentes podem importar o mesmo conteúdo. A coincidência de banco, isoladamente, não confirma conta.

### Sequências e coincidências

As funções puras `detectCandidates` e `buildSuggestions` ficam em `src/overlap/detection.ts`.

1. O índice separa origem e escopo. Para dois genéricos sem conta exige também o mesmo nome de banco normalizado e não vazio. Uma conta confirmada e outra desconhecida ficam separadas. Nenhuma sugestão cadastra ou atribui conta.
2. Cada chave inclui dia UTC, direção, moeda, precisão, centavos e contraparte normalizada. Quando ambas as contrapartes estão ausentes, exige a mesma descrição normalizada não vazia. Descrições diferentes são possíveis com a mesma contraparte. Não há comparação aproximada de nomes.
3. Os parsers nativos preservam o registro bruto, inclusive aspas e quebras internas, e a linha física inicial. O motor estruturado sem linha explícita registra a ordem recebida. Para dados antigos usa-se a posição recuperável do registro ou de `row-N`. Ordem ausente, repetida ou com datas não monotônicas impede o lote. A ordenação da tabela visual não participa.
4. Saldo do Inter em formato brasileiro válido e horário explícito válido em HH:mm ou HH:mm:ss servem como verificações adicionais. Só na comparação, `timeForComparison` completa os segundos ausentes com zeros. Assim, 08:12 equivale a 08:12:00 e difere de 08:12:01. A exibição, `timeOfDay`, os dados brutos e o backup conservam a grafia original. Ao comparar pagamentos distintos, o motor verifica todas as ocorrências dos dois grupos. Uma única divergência conhecida impede a união, mesmo havendo linhas sem esse dado. Ausência ou formato inválido não produz evidência. A coincidência de horário nunca gera uma união automática.
5. Uma chave única em cada extrato serve de âncora. As âncoras devem manter a mesma ordem ou uma inversão global, conforme a direção das datas ou, em um único dia, a ordem relativa das âncoras. Um cruzamento impede lotes para o par. Entre duas âncoras, as distâncias precisam coincidir e cada posição intermediária precisa ser compatível. Uma lacuna interrompe o trecho.
6. O lote exige pelo menos três registros contíguos, dois extremos inequívocos e pelo menos dois pares para revisar. Um ID compartilhado pode ancorar o trecho sem aparecer na redução financeira. As repetições só entram quando delimitadas pelo contexto. Um trecho de duas linhas ou uma âncora isolada gera apenas revisões individuais. Após uma decisão parcial, confirmações podem sustentar o contexto. Uma separação corta o trecho sem aproximar as linhas adjacentes. Dois pares inequívocos contíguos que restam de um lote podem continuar juntos. Uma repetição isolada após um corte interno entre referências válidas só admite revisão individual.
7. Uma chave presente em mais de 16 arquivos é ignorada pelo detector de sugestões. O limite restringe o produto de pares de arquivos por chave. Dentro de cada par, os intervalos são disjuntos. O custo predominante é a ordenação das posições e âncoras, com índice em memória proporcional ao número de ocorrências. Milhares de pagamentos indistinguíveis não geram uma matriz de comparações.

O indicador de possíveis duplicatas é mais amplo do que as sugestões revisáveis. Pode sinalizar coincidência de dia, valor e direção sem um alinhamento seguro. Quando o detector não encontra um par inequívoco, preserva as linhas sem propor um alinhamento arbitrário.

## Revisão e integridade

A interface mostra os arquivos, origem, período, evidências, valores e redução estimada das entradas e saídas. Permite revisar um par, confirmar o lote, manter os lançamentos separados ou voltar depois. Sem conta confirmada, a pessoa precisa marcar que os extratos são da mesma conta antes de consolidar. Nada vem marcado. O diálogo usa foco inicial, Escape, retorno do foco e páginas de até 12 pares. A revisão individual exibe as duas origens fora da paginação. Voltar à sequência restaura página, rolagem e foco no par. Uma comparação vazia desabilita as decisões. No celular as duas origens aparecem em sequência.

- As confirmações formam uma floresta de relações. O motor rejeita ciclos, pares repetidos, duas ocorrências do mesmo arquivo em um componente, IDs divergentes e incompatibilidades financeiras, de escopo ou de evidências. Uma separação bloqueia nova união entre os componentes enquanto vigorar. A ação afeta apenas os pagamentos envolvidos.
- Os dados financeiros vêm da linha com ID bancário ou, na ausência de ID, da menor chave persistida do componente. Descrição, titularidade, contraparte, ID e fingerprint vêm da mesma linha. As classificações são aplicadas depois. A regra individual conserva a chave da linha que a recebeu. Editar a exceção pelo pagamento atualiza as regras iguais já existentes no grupo. Sem exceção anterior, a edição fica na linha visível.
- Uma divergência de titularidade entre origens impede uma nova sugestão de união. Confirmações antigas continuam reversíveis. O aviso também considera as reexportações automáticas do mesmo ID. O valor bruto entra uma vez e a titularidade da linha principal determina se o pagamento entra nos totais de terceiros. Remover essa linha pode alterar esses totais. A orientação sobre decisões anteriores aparece apenas se houver divergência entre principais unidas manualmente e o histórico estiver acessível.
- A revisão distingue as ocorrências comparadas dos pagamentos exibidos em Transações. Regras individuais incompatíveis ou mudanças de classificação entre contrapartes diferentes bloqueiam a união. A separação e os pares restantes continuam disponíveis. Na mesma contraparte, uma exceção pode prevalecer sobre o padrão e a revisão exibe o resultado previsto.
- As linhas permanecem na base durante a revisão. Desfazer remove a decisão, recompõe os componentes e volta a expor as regras anteriores. Edições explícitas posteriores continuam valendo. O histórico é local e sobrevive à recarga e à restauração.
- `independentTransactions` preserva evidências confirmadas ou explicitamente separadas em recorrências e atípicas. `countPossibleDuplicates` desconta separações e reconhece pagamentos distintos alinhados nos mesmos arquivos. Outros pagamentos continuam sujeitos à análise. Duas cobranças independentes no mesmo mês podem tornar uma série mensal ambígua.
- Ao remover uma origem bancária principal, uma linha sobrevivente assume o mesmo ID com seus próprios metadados. Se a descrição bancária mudou, a relação manual redirecionada pode registrar o ID bancário sobrevivente como quinto campo, sem conservar referência ao arquivo apagado. A identidade financeira e o escopo continuam obrigatórios.
- Remover o vértice intermediário de A–B–C mantém A–C. O motor redireciona as relações a um vizinho confirmado, separa lotes que passaram a citar arquivos diferentes e transfere a exceção individual se necessário. Remove relações sem alvo e regras órfãs. Um padrão de contraparte permanece enquanto houver uma ocorrência daquela contraparte. Não se atribui o padrão automaticamente a outro nome.

## Compatibilidade, backup e abas

A migração transacional v3 → v4 da P17.2 continua preenchendo apenas o escopo ausente. Bases v4 sem os campos opcionais já são legíveis. Nenhum fingerprint histórico é recalculado. Uma contagem histórica de duplicatas ignoradas não revela quais linhas se perderam, portanto não se criam vínculos retroativos.

O leitor aceita backups v1, v2 e v3. A exportação usa v2 quando os dados cabem no contrato anterior e v3 quando existem campos de vínculo ou decisões. A validação cobre o checksum, o cadastro, os hashes, os fingerprints, os valores, as posições, as referências e o grafo de decisões. Por arquivo, a soma das linhas principais e vinculadas deve ser igual a `validRowCount + linkedRowCount`. A diferença entre contagem histórica de vínculos e vínculos ainda secundários exige linhas principais com ID bancário confiável. Em v3, o índice físico do arquivo e o identificador nativo `row-N` devem concordar e ser únicos no conjunto de linhas principais e vinculadas. A ordem estruturada tem verificação própria. IDs genéricos e identificadores históricos opacos não são convertidos em números de linha. A prévia informa a quantidade financeira projetada. O JSON continua em texto claro e o checksum detecta corrupção acidental, sem autenticar a autoria.

Importação, remoção, decisão, desfazer e reposição usam transações Dexie de escrita. A revisão relê na mesma transação a geração, o cadastro, os extratos, as linhas, as regras e as decisões e compara com a leitura exibida. Uma mudança em outra aba pode invalidar a revisão mesmo sem notificação. A restauração relê o estado anterior, rejeita prévia desatualizada e renova a geração no mesmo commit. A exclusão também protege a última origem quando outra aba removeu uma origem compartilhada.

Ao abrir uma classificação individual, o store associa o contexto à regra original do rascunho em memória. Isso preserva o alvo mesmo se a própria aba reler os dados. Ao salvar, a transação confere a geração, as linhas principais do pagamento, os IDs, hashes e escopos dos extratos, as uniões relevantes, o padrão herdado e os alvos das exceções. Promover outra origem ou reutilizar o ID para outra operação exige recarregar. Uma reexportação que mantém a principal, uma união alheia ou uma gravação equivalente da mesma regra não invalida por si só a edição. A regra coletiva continua vinculada à contraparte.

Ao criar o primeiro vínculo ou decisão, a geração passa a um objeto com a mesma geração lógica e a marca `overlap: 1`. Clientes P16/P17.2 que exigem uma string falham ao tentar gravar com o marcador novo. A marca fica fora do backup e é reinstalada ao restaurar dados de sobreposição. Uma aba antiga já aberta pode continuar exibindo uma visão desatualizada e deve ser recarregada com a versão atual. A v1.1.0 ignora esse protocolo e pode reabrir e gravar na base. Feche as abas antigas antes de continuar a usar a versão atual.

### Recuperação local

`src/db/repositories/local.repo.ts` lê as seis tabelas em uma transação de escrita ao carregar a projeção e ao exportar. Uma exclusão tardia pode deixar uma ocorrência bancária completa sem sua principal ou uma decisão com um arquivo ausente. A recuperação reaproveita a mesma lógica de promoção e redirecionamento da remoção normal, transfere exceções recuperáveis e remove regras sem alvo. O plano é validado antes de gravar e o resultado é relido e validado antes de confirmar. Se falhar, a transação é revertida. A aba aberta atualiza a projeção ao exportar o backup e relê a base para gerar o CSV.

Uma referência faltante dentro de um arquivo ainda presente, um ID inconsistente, contas incompatíveis ou valores contraditórios entre cópias impedem o reparo. Os registros ficam preservados. A recuperação oferecida nesse caso é restaurar um backup válido em **Importar**. O programa não pode recriar a única cópia de uma linha apagada, recuperar uma limpeza integral ou impedir que código antigo ainda em execução volte a gravar.

Um novo arquivo que introduza horário ou saldo incompatível em uma união manual é recusado por inteiro. Desfaça a decisão antes de repetir a importação. Se a versão anterior já gravou a contradição, a leitura local suspende as uniões manuais entre o ID bancário afetado e as linhas sem ID do componente. Os totais e o CSV passam a mostrá-las separadamente. **Desfazer uniões incompatíveis** exige confirmação para gravar essa mudança e retomar a revisão e o backup. Cancelar mantém o histórico. A importação de JSON externo continua estrita mesmo se o arquivo tiver checksum válido.

Antes da deduplicação, `runImportPipeline` verifica a geração e chama `readImportOrigins` dentro da transação de escrita das seis tabelas. A verificação independe da lista exibida. Lê os arquivos e as configurações, consulta por chave as principais citadas em `linkedRows`, decisões e exceções e usa o índice de contraparte para os padrões sem origem secundária. Com isso, toda ponta de decisão e toda cópia bancária têm sua principal conferida, inclusive quando a aba nunca viu o arquivo excluído. Se faltar uma referência, o importador usa a recuperação integral de `readLocalData` na mesma transação. Uma falha posterior reverte tanto a promoção quanto o novo arquivo. A releitura do store ao fim do lote pode então recuperar a base sem o arquivo recusado.

A contagem de coincidências consulta o índice por origem e dia, seleciona valores e direções relevantes e aplica os componentes confirmados na transação de importação. A contagem do novo arquivo respeita o escopo da conta. As contagens anteriores continuam históricas. O importador reutiliza os arquivos conferidos e reavalia as suspensões com os extremos das decisões e suas origens, inclusive as que a aba desconhecia.

## Casos verificados

| Entradas | Resultado |
| --- | --- |
| A com Supermercado de R$ 50. B repete o ID e traz Farmácia de R$ 25. | A → B → excluir A → excluir B resulta em R$ 50 → R$ 75 → R$ 75 → zero. Excluir B antes de A deixa R$ 50 e depois zero. |
| Mercado, Farmácia, João, João, Uber contra Farmácia, João, João, Uber, Restaurante | Quatro pares. As saídas passam de R$ 658 para R$ 400 após a confirmação. O CSV conserva seis pagamentos, inclusive dois de R$ 100 para João. |
| Só pagamentos idênticos, intervalo com repetição a mais, ou ordem cruzada | Nenhum lote ambíguo. As âncoras inequívocas podem ser revisadas individualmente. |
| Mesmo valor e contraparte com saldos explícitos diferentes | Sem sugestão de união. |
| Mesmo ID bancário e valor divergente | Importação revertida. |
| Mesma pessoa com IDs distintos ou contas distintas | Movimentações independentes. |

Os testes em `src/overlap` incluem séries determinísticas de até 128 repetições, somas acima do limite seguro de um inteiro JavaScript, falhas simuladas, restauração, decisões concorrentes e remoção de origens em ordens diferentes. As suítes anteriores de migração, isolamento e backup continuam ativas.

## Medições e navegador da P17.2.2

Google Chrome 159.0.8154.58, perfil temporário, IndexedDB real e dados sintéticos. Cada cenário contém dois arquivos do Inter de tamanho igual, mesma descrição, contraparte e direção, sem saldo. No cenário distinto, o valor é 10.000 + índice em centavos e o dia avança a cada cem linhas. No repetitivo, todas as linhas têm a mesma data e valor. Tempos em milissegundos pela mediana de três execuções após aquecimento com mil linhas.

| Linhas totais | Cenário | Detecção e índice | Construção de sugestões | Persistência | Pares |
| ---: | --- | ---: | ---: | ---: | ---: |
| 10.000 | Distinto | 6,0 | 0,6 | 1.315,0 | 5.000 |
| 10.000 | Repetitivo | 2,8 | < 0,1 | 1.536,3 | 0 |
| 50.000 | Distinto | 21,5 | 4,3 | 9.396,9 | 25.000 |
| 50.000 | Repetitivo | 16,4 | < 0,1 | 9.945,8 | 0 |

As duas primeiras colunas de tempo isolam `detectCandidates` e `buildSuggestions`. A persistência mede a transação com `files.bulkAdd` e `transactions.bulkAdd` até o commit em base vazia. Não inclui leitura do CSV, normalização ou renderização. Em uma execução adicional do store, com dados distintos, confirmar 5.000 pares levou 105,5 ms e desfazer levou 83,6 ms. Para 25.000 pares foram 453,5 ms e 407,0 ms. Incluem revalidação e gravação. São medições locais, sem garantia de latência em outros dispositivos.

O fluxo no Chrome cobriu upload, revisão, adiamento, confirmação, rejeição, desfazer, recarga, exportação, restauração e remoção. Duas abas na mesma origem exercitaram decisão oposta, remoção, mudança de categoria, terceiro arquivo e restauração durante a revisão. Também foram verificadas bases v3 e v4 e restaurações v1, v2 e v3. Os testes de layout verificaram colisões, largura global, teclado e retorno de foco.

| Estado | Capturas reais |
| --- | --- |
| Vínculo automático | [Nubank](screenshots/p17-2-2/vinculo-1440.png) |
| Aviso em Importar | [393 px](screenshots/p17-2-2/pendencias-393.png) · [1440 px](screenshots/p17-2-2/pendencias-1440.png) |
| Sequência | [320 px](screenshots/p17-2-2/sequencia-320.png) · [393 px](screenshots/p17-2-2/sequencia-393.png) · [768 px](screenshots/p17-2-2/sequencia-768.png) · [1440 px](screenshots/p17-2-2/sequencia-1440.png) |
| Revisão | [Par](screenshots/p17-2-2/par-393.png) · [Coincidência](screenshots/p17-2-2/coincidencia-393.png) · [Confirmação](screenshots/p17-2-2/confirmar-393.png) |
| Decisões | [Conflito](screenshots/p17-2-2/conflito-1440.png) · [Histórico](screenshots/p17-2-2/decisoes-1440.png) |
| Visão geral | [Antes](screenshots/p17-2-2/totais-1440.png) · [Depois](screenshots/p17-2-2/consolidado-1440.png) |

## Limites

O detector favorece a preservação. Pode perder um trecho se os extremos forem repetitivos, a descrição e a contraparte mudarem juntas, houver lacunas, mudanças de ordem ou uma chave muito difundida. Saldos são evidências auxiliares declaradas pelo extrato. Arquivos de outras contas do mesmo banco sem escopo exigem a conferência da pessoa. A revisão relê a base integralmente e o armazenamento de linhas brutas aumenta o espaço ocupado. Uma base grande ou próxima da quota do navegador pode levar mais tempo ou falhar atomicamente. A interface de CSV genérico, cadastro visual, templates e sincronização permanecem fora desta entrega.

## Auditoria independente P17.2.3

A execução partiu da árvore de trabalho P17.2.2 em `develop/v1.2.0`, HEAD `f00605b1b27fea3f6be911c939858d218407fc05`. Os dois builds históricos vieram de `git archive` desse HEAD e da tag local `v1.1.0` (commit `5fb97fcf9ba49b3b9d6a3e3c345dba30237876d9`). O build inicial da candidata foi preservado fora da árvore antes das correções.

### Resultados

| Achado | Falha reproduzida na candidata | Verificação após a correção |
| --- | --- | --- |
| A | Duas exclusões pela v1.1.0 deixaram a base ilegível e sem backup. | Seis casos de duas abas aprovados. B manteve os R$ 75,00 no vínculo bancário e na decisão manual. |
| B | Quatro casos falharam. Limpar a categoria podia trocar titularidade, fingerprint e saídas para terceiros. | A divergência impede a nova união. O backup antigo é legível com aviso. Limpar a exceção preservou o CSV e os R$ 50,00 para terceiros no cenário restaurado. Etiquetas e recorrência foram verificadas no Vitest. |
| C | Uma falha. A comparação mostrava Saúde dos dois lados e terminava em Casa. | A tela mostrou Mercado/Casa e Farmácia/Saúde, bloqueou a união e permitiu separar. O store também recusou a confirmação. |
| D | Três falhas. O histórico pôde unir 08:00 e 18:00. | Nas seis ordens de A, B e C, duas movimentações e R$ 100,00, sem sugestão. Testados promoção, evidência tardia, recarga, desfazer e rejeição de JSON incompatível. |
| E | Uma falha. Restava um lote de R$ 200,00 após rejeitar os extremos. | Sem lote dos Pix. Dez linhas e R$ 658,00. Desfazer as duas separações recompôs a sequência de quatro pares. |
| F | A página 2 exibiu zero ocorrências nas quatro larguras. | Duas ocorrências do par 13 em 320, 393, 768 e 1440 px. As 16 combinações dessas larguras com 12, 13, 24 e 25 pares passaram. |
| G | Duas falhas de posição em v3. | Codificador, leitor e prévia recusaram colisão e índice contraditório. No Chrome, dois JSONs produzidos pela candidata anterior com checksum válido foram rejeitados sem alterar a base. |
| H | Uma falha. O arquivo C exibiu uma coincidência mesmo após a união de A e B. | Contagens A/B/C de 0/1/0 com a união e 0/1/1 com a pendência. A contagem de B foi mantida. |

Antes das correções, o comando dos cinco arquivos independentes resultou em **10 aprovações e 12 falhas**. Depois, **22 de 22** passaram. A suíte completa passou em **783 casos de 50 arquivos**, com 716 testes anteriores, 22 independentes e 45 regressões próprias. As contagens de 716 e de 726 aprovações em 738 casos antes das correções vieram da auditoria. Nesta execução, a reprodução inicial do Vitest usou os 22 casos independentes. Os arquivos originais da auditoria foram conferidos byte a byte. O build de produção e `git diff --check` passaram.

**Duas abas.** Em cada prova, a primeira aba importou A. A candidata abriu na mesma origem, importou B e, no Inter, confirmou o par. A primeira aba tentou remover A. A candidata atual preservou B na remoção automática e recusou a exclusão manual desatualizada. O HEAD recusou as duas exclusões. A v1.1.0 conseguiu remover A nos dois casos, com versões físicas do IndexedDB 30 → 40 → 41. A versão declarada pelo app permanece 4. No Nubank, B ficou com uma principal de R$ 25,00 e uma vinculada de R$ 50,00 até a recuperação do ID 001. No Inter, B já tinha as duas principais e a decisão perdeu o outro extremo. Nos dois casos, o reparo deixou B como único arquivo e duas principais, sem vínculo pendente ou referência a A.

Seis provas adicionais da v1.1.0 cobriram baixar o backup antes de recarregar, com e sem classificações, e exportar o CSV primeiro. A reabertura e a restauração reproduziram o CSV e os dados do backup, v3 no Nubank e v2 no Inter. A exclusão da ponte de A–B–C preservou a decisão entre os sobreviventes e a exceção individual. O cenário combinado A e D permitiu desfazer a união suspensa e restaurar o v3. Uma falha simulada durante a promoção reverteu as gravações no Vitest.

**Controles.** O segundo extrato invertido de João passou de dez linhas e R$ 658,00 para seis linhas e R$ 400,00 com dois Pix de R$ 100,00. Uma segunda aba não conseguiu aplicar a decisão oposta. Restaurar o v3 e desfazer recuperou o CSV original. A restauração da amostra v1, exportação em v2 e nova restauração conservaram os dados e o CSV. A revisão por teclado cobriu voltar à sequência, posição da rolagem, foco, Escape, confirmação da mesma conta, confirmação do último par e desfazer. Um teste adicional fechou a revisão e moveu imediatamente o foco para Decisões anteriores. O evento tardio de fechamento agora preserva esse foco.

### Reprodução e escopo

Ambiente local com Node 26.13.1, pnpm 10.33.0, TypeScript 6.0.2, Svelte 5.55.4, Vite 8.0.7, Vitest 4.1.3, Dexie 4.4.2, Playwright 1.66.0-alpha-2026-11-18 externo e Google Chrome 159.0.8154.58 em modo headless. Os scripts usaram dados sintéticos, perfis descartáveis e IndexedDB real. A suíte usa fake-indexeddb 6.2.5.

Com os testes independentes já em `src/overlap`, execute a partir da raiz. Defina `AUDITORIA` como o diretório externo extraído com acesso ao Playwright e `CHROME` como o executável local. Para reproduzir a falha original em A e F, use como primeiro argumento dos scripts o build da árvore P17.2.2 anterior às correções.

```bash
pnpm exec vitest run src/overlap/auditoria-p17-2-2-*.test.ts --maxWorkers=3
pnpm test
pnpm build
git diff --check
historico=$(mktemp -d)
for ref in v1.1.0 f00605b; do
  mkdir "$historico/$ref"
  git archive "$ref" | tar -xf - -C "$historico/$ref"
  ln -s "$PWD/node_modules" "$historico/$ref/node_modules"
  (cd "$historico/$ref" && pnpm build)
done
CHROME="$CHROME" node "$AUDITORIA/paginacao.cjs" "$PWD/dist"
CHROME="$CHROME" node "$AUDITORIA/versoes.cjs" "$PWD/dist" "$historico/v1.1.0/dist" "$historico/f00605b/dist"
```

Para B, classifique individualmente a linha de mesma titularidade e tente revisar. Para C, atribua Casa a Mercado e Saúde a Farmácia pelo editor coletivo. Para D, repita as seis permutações em perfis vazios. Para o caso tardio, confirme A com C e só então importe B. Para E, separe primeiro Farmácia e depois Uber. Para H, compare duas bases, uma com A e B confirmados antes de importar C e outra pendente. Os CSVs estão nas pastas correspondentes de `cenarios/` do pacote externo.

**Arquivos da P17.2.3 em relação à candidata.** A projeção e a revisão mudaram em `src/overlap/{ledger,review,detection}.ts`, `src/analytics/classification.ts`, `src/App.svelte`, `src/components/RevisaoExtratos.svelte` e `src/stores/financeStore.svelte.ts`. A persistência e a importação mudaram em `src/db/repositories/{local,backup,transactions}.repo.ts`, `src/backup/format.ts` e `src/pipeline/import.pipeline.ts`. As regressões estão em `src/overlap/{payment,evidence,recovery,sequence}.test.ts` e `src/backup/positions.test.ts`, além dos cinco arquivos independentes `src/overlap/auditoria-p17-2-2-*.test.ts`. Este documento foi atualizado. O schema, os formatos de backup, as dependências e as capturas anteriores foram mantidos.

Não foram repetidos os benchmarks de 10 mil e 50 mil linhas, o diagnóstico separado de svelte-check, testes em Firefox, Safari ou aparelhos físicos. As medições e capturas acima registram a P17.2.2. A verificação da tag foi local, sem consulta remota ou acesso à produção.

## Auditoria independente P17.2.4

A referência foi a árvore de trabalho P17.2.3 em `develop/v1.2.0`, HEAD `f00605b`. Os seis arquivos do pacote foram reconstruídos fora do projeto e conferidos por SHA-256. Apenas os três testes entraram no repositório, sem alteração de conteúdo. A candidata antes das correções, o build corrigido e a tag local `v1.1.0` (commit `5fb97fc`, via `git archive`) ficaram em diretórios distintos.

### Resultados por achado

| Achado | Antes | Depois |
| --- | --- | --- |
| I · Exclusão por uma aba antiga | 2 falhas no Vitest e 1 no Chrome. C gravou R$ 900 sobre o ID com uma cópia de R$ 100. A leitura falhou também na reabertura. | C recusado por inteiro. Só B permaneceu, com R$ 125, CSV e backup utilizáveis. Uma falha simulada ao inserir C reverteu também a promoção. |
| J · Classificação individual | 2 falhas no Vitest e 2 no Chrome. A categoria de Mercado chegou a Farmácia após promoção ou reimportação. | Os dois salvamentos pediram recarga. Farmácia ficou sem a categoria tanto na tela quanto no backup, nos valores de R$ 50 e R$ 220. |
| K · Titularidade | 2 falhas no Vitest e 2 no Chrome. Faltou aviso nas duas ordens dos extratos. | Uma saída de R$ 50 em ambas as ordens. A parcela de terceiros passou de R$ 50 a zero ou de zero a R$ 50 ao remover a principal. O aviso persistiu na restauração, sem sugerir decisão manual, e sumiu com a divergência. |
| L · Horários | 4 falhas no Vitest e 2 no Chrome. Grafias equivalentes impediam a revisão direta ou a importação tardia. | Nas duas ordens, Café e Cinema totalizaram R$ 63,10. O histórico sobreviveu à restauração. Segundos divergentes ainda vetam a união e a entrada do arquivo conflitante. |

Os 25 testes independentes passaram de **15 aprovações e 10 falhas** para **25 aprovações**. O script externo passou de **0/7 para 7/7**, sem exceções JavaScript nas duas execuções. A suíte completa aprovou **822 testes em 54 arquivos** (783 anteriores, 25 do pacote e 14 controles adicionais). O build de produção, `git diff --check` e a verificação de espaços nos arquivos não rastreados passaram. O Node emitiu o aviso de depreciação DEP0205 sobre `module.register()`.

**Importação em três abas.** A v1.1.0 importou A e o removeu depois de outra aba importar B. Uma terceira aba, aberta antes de A, tentou importar C com Cinema de R$ 20 na primeira linha de dados e o ID repetido na segunda. Com R$ 900, nenhuma linha entrou. Com R$ 100, B assumiu a origem principal e C acrescentou apenas Cinema, totalizando R$ 145. A classificação individual foi preservada nos dois casos. Após restaurar e recarregar, a edição individual e o padrão coletivo persistiram na nova aba.

**Dois Pix legítimos.** Os extratos do Inter em ordens inversas produziram quatro pares. O CSV passou de dez linhas e R$ 658 a seis linhas e R$ 400, mantendo os dois Pix de R$ 100 para João, com saldos de R$ 783 e R$ 683. A segunda aba recebeu o aviso de recarga ao tentar manter os pares separados. Restaurar o v3 e reabrir reproduziu o CSV consolidado. Desfazer e reabrir recuperou o CSV inicial byte a byte.

### Custo da verificação antes da importação

No Chrome, cada base sintética começou com 10.000 linhas Nubank de R$ 1 e os dois pagamentos de A e B. Em uma base havia um vínculo automático. Na outra, um extrato adicional repetiu 5.000 IDs da base. Foram importados quatro arquivos de uma compra nova cada, sem reparar dados. A tabela mostra a mediana das últimas três transações de escrita e uma execução adicional de C compatível após a v1.1.0 excluir A. Os tempos em ms vão da abertura da transação IndexedDB até a confirmação, sem leitura do CSV, renderização ou recarga da tela.

| Vínculos | P17.2.3 sem reparo | P17.2.4 sem reparo | P17.2.4 com recuperação e C |
| ---: | ---: | ---: | ---: |
| 1 | 2,3 | 2,3 | 549,0 |
| 5.001 | 2,5 | 142,4 | 721,2 |

A instrumentação de `transactions` registrou 1 ou 5.001 leituras por chave e nenhuma chamada a `getAll` nessa tabela durante a escrita normal da P17.2.4. Na recuperação houve duas leituras integrais, para planejar e conferir o reparo. A atualização da tela continua lendo a base uma vez ao fim do lote. Como `linkedRows` fica dentro de `files` sem índice próprio, o custo cresce com as cópias e os IDs referenciados. Quando quase todos os lançamentos são referenciados, o ganho de consultar um subconjunto diminui. Os valores são medições locais. A v1.1.0 ainda pode gravar e excluir a última cópia de um lançamento.

### Reprodução e arquivos da P17.2.4

Ambiente local com Node 26.13.1, pnpm 10.33.0, TypeScript 6.0.2, Svelte 5.55.4, Vite 8.0.7, Vitest 4.1.3, Dexie 4.4.2 e fake-indexeddb 6.2.5. No navegador foram usados Playwright externo 1.66.0-alpha-2026-11-18 e Google Chrome 159.0.8154.58 headless, com perfis descartáveis, IndexedDB real e arquivos sintéticos. Os builds locais compartilharam a mesma origem por interceptação de requisições. Não foram testados Firefox, Safari ou aparelhos físicos nesta rodada.

Com os testes já copiados, defina `PACOTE` como o diretório externo dos seis arquivos, `NODE_PATH` como o caminho dos módulos externos com Playwright e `CHROME` como o executável local. Para repetir o resultado inicial, use o build preservado da P17.2.3 como primeiro argumento do script.

```bash
pnpm exec vitest run src/overlap/auditoria-p17-2-3-*.test.ts --maxWorkers=3
pnpm test
pnpm build
historico=$(mktemp -d)
git archive v1.1.0 | tar -xf - -C "$historico"
ln -s "$PWD/node_modules" "$historico/node_modules"
(cd "$historico" && pnpm build)
NODE_PATH="$NODE_PATH" CHROME="$CHROME" node "$PACOTE/validar.cjs" "$PWD/dist" "$historico/dist"
git diff --check
git diff --stat
git status --short --branch --untracked-files=all
```

Arquivos desta rodada em relação à candidata recebida

- Importação e persistência em `src/pipeline/import.pipeline.ts`, `src/db/repositories/local.repo.ts` e `src/db/repositories/classification.repo.ts`.
- Store e interface em `src/stores/financeStore.svelte.ts`, `src/components/EditorClassificacao.svelte` e `src/App.svelte`.
- Evidências e projeção em `src/overlap/detection.ts` e `src/overlap/ledger.ts`.
- Testes em `src/overlap/{recovery,payment,evidence}.test.ts`, `src/stores/classificationDraft.test.ts` e nos três arquivos `src/overlap/auditoria-p17-2-3-*.test.ts`.
- Este documento, `docs/p17-2-2-extratos-sobrepostos.md`.

Os scripts e builds de comparação ficaram fora do projeto. Permaneceram inalterados o schema, os formatos de backup, a validação de JSON externo, as dependências, o README, a versão, a CI e o deploy. O upload genérico continua desabilitado.
