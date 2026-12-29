# P17.2 — Isolamento de extratos genéricos por instituição e conta

A P17.2 introduz o schema Dexie v4 e o backup v2. A P17.2.1 mantém ambas as versões. A importação genérica continua disponível apenas pelo motor interno. O upload da aplicação continua aceitando Inter e Nubank. O mapeamento genérico permanece transitório.

## Identidade e fluxo de importação

- `institutions` contém `id` e `name`. `accounts` contém `id`, `institutionId` e `name`. Os IDs locais são gerados por `nanoid()` com 21 caracteres. A conta tem ID único em toda a tabela e pertence a uma instituição. O nome pode se repetir.
- `accounts.repo.ts` permite criar instituições e contas, consultar o cadastro e renomear uma conta. A alteração de nome mantém a chave e todos os vínculos. Não se pede agência, número bancário ou documento fiscal. Nome do arquivo, banco exibido, descrição e modelo não participam da resolução da conta.
- A seleção explícita da conta define `file.scopeId = account.id` em `runImportPipeline`, inclusive se nenhuma linha tiver ID bancário. A relação com a instituição passa pela conta. A transação continua referenciando o extrato por `fileId`. O histórico exibe os nomes atuais do cadastro ou indica conta não confirmada para extratos genéricos sem vínculo.
- A configuração `trustedBankId` só se aplica quando há uma coluna confiável. Nesse caso, o chamador passa ao parser a coluna e os IDs da conta selecionada e da respectiva instituição. A identidade bancária usa a serialização JSON canônica de `["generic:v1", institutionId, accountId, idBancario]`. Antes da deduplicação, qualquer ID bancário em uma nova importação genérica exige conta vinculada e instituição cadastrada. ID simples, tupla divergente, versão desconhecida ou marcador de ausência dentro da tupla abortam o lote. Sem ID confiável, a conta continua opcional.
- Quando o CSV traz uma célula vazia ou marcador de ausência, o parser mantém a linha sem ID. O fingerprint por linha continua incluindo o arquivo e a posição. Compras iguais em linhas distintas e períodos sobrepostos sem ID são preservadas. Com ID confiável, a mesma instituição, conta e ID mantêm o fingerprint bancário anterior. Divergência de data, direção ou centavos aborta o lote. IDs iguais em contas distintas geram fingerprints diferentes.

## Migração e conflitos

`DB_STORES_V3` preserva a definição anterior. Na instalação limpa o Dexie cria diretamente as seis tabelas da v4. Ao abrir uma v3, a transação de mudança de versão cria o cadastro vazio, substitui o índice único global de hash e preenche apenas `files.scopeId`. Uma falha aborta mudanças de dados e de índices juntas. A migração não recalcula IDs, fingerprints, hashes nem contagens e não altera transações, classificações, modelos, configurações ou geração local.

`UNSCOPED` é a string vazia. Ela é uma chave válida no IndexedDB e garante que os extratos antigos, os nativos e os genéricos sem confirmação participem do índice composto. Uma propriedade ausente ficaria fora do índice. Nenhuma identidade antiga é promovida automaticamente a conta local.

O hash continua sendo o SHA-256 do texto em UTF-8 após remover o BOM inicial e os retornos de carro. `fileHash` é compartilhado pelo upload nativo e pelos testes de integração. O índice `hash` permite consultar todas as correspondências com `getFilesByHash`. Para uma conta confirmada, `getFileByHash(hash, scopeId)` usa o índice único `[scopeId+hash]`. Para o escopo padrão `UNSCOPED`, consulta o hash original e confere o escopo de cada correspondência.

| Situação para o mesmo hash | Decisão |
| --- | --- |
| Mesma conta confirmada, mesmo após renomear | Bloquear |
| Contas confirmadas distintas, inclusive da mesma instituição | Permitir |
| Um dos lados sem escopo, em qualquer ordem | Bloquear |
| Ambos sem escopo, inclusive importadores nativos | Bloquear |

O índice composto sozinho não cobre o conflito com uma origem desconhecida. Dentro de uma única transação de escrita, o pipeline verifica a geração, consulta o cadastro e todos os arquivos com o hash, valida os IDs, compara fingerprints e coincidências e grava o extrato e suas linhas. Escritas concorrentes compartilham as tabelas e são serializadas pelo IndexedDB. A leitura do CSV e o cálculo do hash ocorrem antes dessa transação.

O chamador deve guardar a geração lida com a prévia e passá-la como `expectedGeneration`. O valor padrão `null` só é aceito quando a base ainda não tem marcador. Edições do cadastro também conferem a geração. A limpeza completa pelo store e a restauração renovam o marcador dentro da transação. A verificação de escrita independe da entrega de notificações entre abas.

### Abas de versões diferentes

O Dexie de um cliente v3 pode reabrir a base migrada e gravar um extrato sem `scopeId`. A leitura local trata o campo ausente como `UNSCOPED` imediatamente, mesmo com a v4 já aberta. A cada abertura e na exportação, a v4 compara as contagens da tabela e do índice composto. Se divergirem, lê os registros originais e grava o escopo vazio apenas nos arquivos sem o campo e com hash único. O reparo ocorre em transação, sem depender de troca de geração. A prévia de restauração continua somente leitura. A validação de JSON v2 externo continua exigindo o campo.

Se um arquivo sem escopo colidir com outro de mesmo hash, a consulta plural preserva todas as correspondências. A consulta individual sem conta e a exportação indicam conflito. Não há descarte, fusão ou atribuição automática de conta. É preciso revisar a colisão antes de gerar um backup v2 válido.

## Análises e exclusão

`indexFileScopes` monta a relação entre extrato e conta a partir da mesma leitura das transações. O store repassa esse índice às análises, inclusive após filtros de período e aplicação das classificações. Na importação são consultados os arquivos das movimentações encontradas por origem e dia. Sem relação disponível, a análise trata a origem como desconhecida.

- `accountScope` e `evidenceKey` separam origem, conta e chave financeira de dia UTC, direção e centavos. Os genéricos sem escopo formam um grupo próprio de origem incerta. Eles conservam o tratamento de possíveis duplicatas entre si e não eliminam evidência de conta confirmada. Inter e Nubank conservam a separação por origem.
- `countPossibleDuplicates` exige mais de uma linha no grupo e ao menos uma sem ID. Na importação só as novas linhas contam, embora o histórico participe da comparação. Em `insights` a contagem corresponde à seleção atual. A contagem do extrato registra a situação no momento da importação.
- `independentTransactions` aplica a chave dentro de cada grupo analítico. Nas séries mensais, Inter e Nubank continuam combináveis. Os genéricos sem conta formam séries próprias, separadas das nativas e das séries de cada conta confirmada. Atípicas mantêm a janela consolidada por contraparte e direção, com evidências independentes de contas distintas.
- Totais, categorias, etiquetas e agrupamento por contraparte consideram todos os lançamentos aceitos. Os cálculos continuam em centavos inteiros, com agregações monetárias em `bigint`. A P15 conserva padrões compartilhados e exceções por lançamento.
- Ao salvar uma classificação individual ou coletiva, o editor envia também a regra original do rascunho. A transação compara a regra persistida daquele alvo com a original e a pretendida, após normalização. Se outra aba já gravou o mesmo resultado, a operação é idempotente. Uma alteração conflitante exige recarga, inclusive ao limpar uma regra.
- A exclusão de um extrato verifica o vínculo e os nomes exibidos da conta e da instituição antes de remover suas linhas e classificações órfãs na mesma transação. Mudar somente outra conta não impede a exclusão. Contas e instituições permanecem reutilizáveis. A limpeza integral inclui o cadastro, mesmo após remover o último extrato. Alterações concorrentes do cadastro invalidam a limpeza baseada em uma visão antiga.

## Backup e restauração

A exportação gera apenas v2. O leitor aceita as versões 1 e 2. O número do formato é independente da versão do pacote.

| Formato | Validação e conversão |
| --- | --- |
| v1 | Exige as quatro tabelas originais, os campos originais, hashes globalmente únicos, referências, contagens, fingerprints, classificações e checksum originais. Só depois adiciona cadastros vazios e `UNSCOPED` a cada arquivo em memória. |
| v2 | Exige também `institutions`, `accounts` e `scopeId` explícito em cada extrato. Verifica IDs, nomes, unicidade, vínculos, origem genérica para contas confirmadas, política de hash e coerência das tuplas bancárias. |

Um extrato antigo pode conter IDs bancários opacos ou tuplas `generic:v1` anteriores ao cadastro. Eles são preservados sem inferência de conta. Uma tupla que aponta para uma conta local cadastrada não pode perder o vínculo do extrato. O backup não transporta a geração local. O checksum Adler-32 detecta corrupção acidental e não autentica a origem. O JSON contém dados financeiros em texto claro.

A leitura para exportação, a detecção de dados locais, a comparação com a prévia e a reposição cobrem as seis tabelas. A confirmação relê a base e rejeita mudanças posteriores à prévia, inclusive renomeações. Limpeza, reposição e renovação da geração compartilham a transação. Falhas preservam a base anterior.

## Verificação e limites

- `src/db/migration.test.ts` cobre instalação limpa, atualização e falha de escrita com reabertura da v3. `src/backup/v1.fixture.json` foi gerado com o codificador de `016107a` e dados sintéticos.
- `src/importers/accountIsolation.test.ts` usa arquivos idênticos e o cálculo real de hash para verificar reimportação, sobreposição, evidências, totais, vínculos, exclusão, concorrência e backups.
- A validação automatizada no navegador usou o motor Chromium do Google Chrome 159, perfil temporário, duas abas na mesma origem local e IndexedDB real. Incluiu falha de migração, disputas de importação, renomeação, análises após recarga, restauração v1/v2, falha no último lote, geração obsoleta e limpeza.
- Não há interface de mapeamento ou gestão de contas, persistência dos novos modelos, reatribuição retroativa, fusão de contas ou sincronização externa. Origens desconhecidas continuam sujeitas a coincidências entre si. A escolha da conta e a confiança no ID dependem de confirmação explícita. Clientes limitados ao backup v1 não leem o formato v2.
