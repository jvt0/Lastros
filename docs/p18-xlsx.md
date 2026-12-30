# P18 — Extrato de conta corrente em XLSX

## Como conferir localmente

Use pnpm 10.33.0, rode `pnpm install --frozen-lockfile` e `pnpm dev`. Em **Importar**, solte arquivos CSV e XLSX juntos ou abra o seletor. O formulário só aparece depois da gravação dos CSVs nativos anteriores. Escolha uma aba visível, informe o banco e a conta e confira o resumo. **Revisar identificação** permite corrigir colunas e a linha dos títulos. Escape cancela a edição. **Ver planilha original** mostra a tabela com os números físicos. A gravação só começa ao confirmar a contagem.

O script abaixo gera em diretório temporário a matriz fictícia de `src/importers/xlsx.fixture.json` como `conta.xlsx`, a divergência de E22 como `erro.xlsx`, duas abas em `duas.xlsx`, a medição em `grande.xlsx`, capturas sintéticas e backup de teste. Para reproduzir com o build servido em localhost, rode `pnpm build` e `pnpm preview --host 127.0.0.1 --port 4173 --strictPort`. Em outro terminal na raiz do projeto, com Chrome instalado, use:

```sh
externo=$(mktemp -d)
npm install --prefix "$externo" playwright-core@1.66.1 write-excel-file@4.1.24
NODE_PATH="$externo/node_modules" CHROME=/opt/google/chrome/chrome node docs/p18-navegador.cjs
```

O gerador independente e o Playwright são ferramentas externas de teste. O aplicativo funciona localmente sem esses pacotes. `pnpm test` inclui a suíte binária em memória com XML sintético e ZIP, sem precisar abrir o navegador.

## Leitura e limites

Avaliei [read-excel-file 9.3.33](https://gitlab.com/catamphetamine/read-excel-file) (MIT, navegador, [sem aviso direto na consulta](https://security.snyk.io/package/npm/read-excel-file)). A representação de valores convertidos exigiria uma segunda inspeção do pacote para limitar a expansão, identificar fórmulas com cache e preservar as grafias numéricas e posições. O leitor específico usa [zip.js 2.31.0](https://github.com/gildas-lormeau/zip.js) (BSD-3-Clause) e [saxes 6.0.0](https://github.com/lddubeau/saxes) (ISC, com xmlchars 2.2.0 MIT). Versões conferidas no registro npm e fixadas no lockfile. Em 30/12/2026, `pnpm audit --prod` não indicou avisos nesses três pacotes. Indicou três avisos de severidade alta nas dependências anteriores, [nanoid](https://github.com/advisories/GHSA-28wg-ghj8-5hjv), [nanoid](https://github.com/advisories/GHSA-xwg4-73v4-xw9w) e [PapaParse](https://github.com/advisories/GHSA-2m3w-6mh6-8j3w). Não houve atualização dessas dependências.

O worker é criado somente ao abrir XLSX e encerrado no sucesso, erro, cancelamento ou após 20 segundos. O Vite prepara suas dependências no desenvolvimento para evitar a recarga automática na primeira leitura. O worker verifica diretório, tamanho declarado, bytes recebidos, CRC, tipos de conteúdo e relações locais. Só expande XML e relações. Não segue links, não interpreta fórmulas e rejeita macros, criptografia e DTD. A dimensão declarada não dimensiona a tabela.

| Recurso | Limite |
| --- | ---: |
| ZIP | 8 MiB |
| Entradas e expansão | 256 e 32 MiB |
| Abas | 32 |
| Linha e coluna físicas | 25.000 e 64 |
| Células explícitas nas abas visíveis | 150.000 |
| Posições de linhas esparsas e tabela retangular da prévia | 300.000 |
| Caracteres de células com tipos e formatos | 8 milhões |
| Caracteres por valor, título e formato | 8.192, 256 e 512 |
| Strings compartilhadas e mesclas por aba | 150.000 strings no livro e 10.000 mesclas por aba |
| Elementos e profundidade por XML analisado | 600.000 e 48 |

Suporte ao subconjunto convencional OOXML de Excel com XML UTF-8, workbook em xl/workbook.xml e relações de planilha. Variantes de empacotamento, formatos personalizados incomuns, valores numéricos em notação científica, arquivos protegidos e outras famílias de planilha podem exigir nova exportação. O livro inteiro compartilha o orçamento. Uma parte estrutural inválida pode impedir a leitura das demais abas. O leitor é conservador com fórmulas, erros, tipos incompatíveis e dados ocultos na aba escolhida, inclusive em colunas auxiliares. Reexiba os dados e confira os valores antes de gerar outra cópia. A visualização original apresenta conteúdo tabular, sem reproduzir estilos gráficos do Excel. A conferência de saldos cobre linhas de controle com data e valor assinado. Uma coluna de saldo em cada pagamento não vira controle. Datas fora de ordem ou totalmente empatadas sem indicação de abertura não autorizam inferir a ordem do fluxo.

## Identidade e conferência

O adaptador mantém as células brutas, os tipos e os formatos em JSON em `raw.linhaOriginal` e a linha física em `raw.indexNoArquivo`. O nome de exibição inclui a aba. Não há dedução da instituição. A aba passa diretamente ao motor tabular genérico. O dia civil vem da data mapeada, sem usar o horário de detalhes. O sistema 1900 rejeita o serial 60. A leitura de centavos usa a representação decimal e os totais usam bigint. A conferência percorre os intervalos em ordem contábil, antes de qualquer deduplicação. O fluxo de persistência mantém a ordem física.

A identidade é SHA-256 em hexadecimal minúsculo do UTF-8 de `JSON.stringify(["xlsx:v1", sha256Hex(bytesOriginais), nomeExatoDaAba])`. O nome do arquivo fica fora do cálculo. O hash continua com 64 dígitos hexadecimais e as regras de conflito por conta permanecem iguais. Salvar o livro novamente pode mudar os bytes. Coincidências sem ID confiável seguem para a revisão de sobreposições. O número de documento não é ID confiável. IDs numéricos são recusados para vinculação. O ID textual requer confirmação explícita e usa a mesma tupla de instituição e conta do CSV.

Na confirmação, o store relê o arquivo, confere aba e hash binário e reconstrói a prévia. Banco, conta, seleção, geração e conflito de origem são conferidos na escrita Dexie compartilhada com o pipeline. Não há migração, modelo novo, mudança de fingerprints ou versão nova de backup. As leituras v1–v3 e a geração local seguem o protocolo existente.

## Verificação sintética

As 29 linhas renderam 21 lançamentos e sete controles nas linhas 2, 5, 9, 12, 22, 25 e 29. Os seis intervalos fecharam. Em centavos, 180.000 + 138.050 − 461.008 = −142.958. Fluxo de −322.958. Os dois Pix de 10.000 centavos permaneceram independentes. Alterar apenas E22 em um centavo impediu a gravação. Remoção de movimento, tipo invertido e documento em controle foram testados separadamente.

Chrome 159.0.8154.58 headless, perfil temporário e IndexedDB real. O teste cobriu arraste misto com escrita lenta, erro e cancelamento na fila, troca de seção, edição e Escape, falha de gravação com reversão do cadastro, reimportação renomeada, duas contas, disputa entre abas, restauração e geração obsoleta. A revisão de 21 pares CSV/XLSX passou de 43 para 22 pagamentos incluindo um CSV nativo independente. Após classificação, backup, restauração, recarga e remoção do XLSX, a classificação sobreviveu e o CSV exportado conservou os dois Pix e nenhum controle. A prévia não excedeu a largura da página a 320, 393, 768 e 1440 px. Não foram usados aparelhos físicos, Firefox ou Safari.

Em uma execução local com 10.000 movimentações textuais de seis colunas (340.321 bytes), o worker levou 95 ms até entregar o livro e o caminho completo até a prévia visível levou 194 ms, incluindo a leitura. O JS inicial foi de 393,48 para 406,12 kB (gzip de 128,16 para 132,40 kB). O worker separado mede 163,37 kB, cerca de 68,09 kB em gzip. Tempos dependem do ambiente.

## P18.1 — Auditoria do leitor

Antes das correções, a execução direcionada teve 23 falhas em 64 casos, incluindo um ensaio temporário de leitura do arquivo simples gerado pelo openpyxl. O gerador e a verificação equivalente no navegador ficaram no repositório. Todos os dados são fictícios.

| Achado | Causa e correção | Regressão |
| --- | --- | --- |
| A | A chamada opcional pulava o desempilhamento quando não havia callback. Cada fechamento agora remove o elemento antes de consultar o pai. | O arquivo simples do openpyxl abre. Dois conjuntos de células em abas distintas usam o 81º estilo. Uma árvore com 49 níveis continua bloqueada. |
| B | A validação tratava IDs internos como texto sem reconhecer a moeda implícita. A lista de formatos internos numéricos aceitos exclui 5–8, 42 e 44. | O valor 123.45 com formato 7 é recusado. Formatos numéricos, contábeis sem símbolo e BRL explícito preservam 12.345 centavos. |
| C | O reconhecimento dependia de separadores de data. A validação agora distingue literais e diretivas de apresentação dos campos ativos e verifica moedas, percentuais e vírgulas de escala. | O serial 45678 em coluna monetária é recusado com yyyy, mm, dd e hhmmss. Há controles para duração, percentual, escala e data serial na coluna correta. |
| D | Caminhos fixos e o fallback de formato ocultavam metadados. As relações locais determinam as partes de estilos e strings. O índice da célula tem precedência sobre linha, coluna e estilo zero. | Estilo zero alternativo em USD, formato 164 sem definição e relação externa bloqueiam a importação. Strings em caminho absoluto interno são lidas. |
| E | A prévia rejeitava a convenção invertida antes da conferência compartilhada de direção. A interface agora só sugere uma convenção com indicadores inequívocos e consistentes nas movimentações. | Pagamento 100 e recebimento −50 produzem R$ 100,00 de saídas e R$ 50,00 de entradas. A convenção oposta produz dois conflitos. Pix e TED acionam a pergunta contextual. |

Para repetir os cinco arquivos adicionais com o servidor e o diretório externo da seção inicial, instale o openpyxl em ambiente temporário e rode o ensaio ampliado.

```sh
uv pip install --target "$externo/python" openpyxl==3.1.5
PYTHONPATH="$externo/python" python docs/p181-openpyxl.py "$externo/livros"
OPENPYXL_DIR="$externo/livros" NODE_PATH="$externo/node_modules" node docs/p18-navegador.cjs
```

O Chrome 159 headless verificou os totais em campos separados e a pergunta contextual. Nos dois livros inválidos, a primeira linha de dados era válida. Mesmo com banco e conta preenchidos, o botão permaneceu desabilitado. As contagens de arquivos, transações, instituições, contas e modelos no IndexedDB real permaneceram iguais às iniciais. O ensaio de falha durante a escrita em transações também confirmou a reversão do banco e da conta. A matriz preservou os dois Pix de R$ 100, os seis intervalos conciliados e o bloqueio da diferença de um centavo.

A suíte completa passou com 1.164 testes em 58 suítes, acréscimo de 55 sobre a baseline de 1.109. Passaram também o build, o svelte-check sem erros ou avisos e a verificação de espaços do Git.

O leitor não converte moedas nem tenta reproduzir toda a gramática de apresentação do Excel. Formatos internos desconhecidos e diretivas personalizadas não reconhecidas podem exigir reexportação. As relações aceitam caminhos simples relativos ao workbook ou absolutos dentro do pacote. Segmentos de navegação, escapes percentuais e destinos externos para essas partes são rejeitados. Os limites do ZIP e do XML permanecem os da P18. A verificação de navegador cobriu Chrome em perfil temporário.

## P18.2 — Identificação assistida em CSV e XLSX

### Fluxo e comparação

O extrato reconhecido abre com o arquivo, a origem, a prévia paginada, as contagens, os totais e a conferência entre saldos quando disponível. A tabela técnica que antes ocupava o formulário fica dentro de **Revisar identificação**, junto com a edição de colunas e as opções avançadas. O original continua acessível na prévia. Quando há uma decisão pendente, a pergunta vem antes da origem. Ao responder, o foco segue para a próxima pergunta ou para a conta. Escape cancela uma edição e devolve o foco ao botão.

Capturas da mesma fila fictícia, antes e depois da alteração visual. O estado inicial já continha o trabalho local de datas.

| Largura | Antes | Depois |
| --- | --- | --- |
| 320 px | — | [Prévia](screenshots/p18-2/depois-320.png) |
| 393 px | [Formulário](screenshots/p18-2/antes-393.png) | [Prévia](screenshots/p18-2/depois-393.png) e [pergunta de data](screenshots/p18-2/pergunta-393.png) |
| 768 px | — | [Prévia](screenshots/p18-2/depois-768.png) |
| 1440 px | [Formulário](screenshots/p18-2/antes-1440.png) | [Prévia](screenshots/p18-2/depois-1440.png) |

Para comparar as perguntas, executei as funções de sugestão e de rascunho do commit publicado `a38b739` em cópia temporária e conferi o fluxo atual com dados sintéticos. Cada pergunta conta uma decisão de interpretação. Banco, conta, seleção de aba e botão final ficam fora da contagem. Um bloqueio sem pergunta aparece separado.

| Exemplo | v1.3.0 | P18.2 |
| --- | --- | --- |
| XLSX com saldo anterior em 30/11 e Pix em 05/12, direção explícita | 1 de data | 0 |
| CSV em 30/11, valor −50 e tipo Saída | 2 de separador e sinal | 0 |
| CSV em 05/06, −1,00 e tipo Saída | 2 de data e sinal | 1 de data |
| CSV em 30/11, −1,00 sem indicador ou saldos | 1 de direção | 1 de direção |
| CSV em 05/05 com crédito e débito separados | Formato pendente, sem pergunta útil | 0 |
| CSV com abertura de 20,00, saída de 10,50 e saldo de 9,50 | Bloqueado por saldo | 0 |
| XLSX da matriz de 21 movimentações | 0 | 0 |

### Decisões do motor

- A sugestão antiga limitava a amostra a 30 linhas. O XLSX excluía os saldos dessa amostra, mas a pergunta buscava o exemplo na tabela original e trocava os componentes sem validá-los. Assim, o mês podia ser 30. A alteração local de datas foi incorporada. `suggestDateFormat` intersecta os formatos válidos para o calendário em toda a coluna escolhida, inclusive nos controles. O exemplo contém duas datas ISO válidas e distintas. Um conflito ou dia impossível interrompe a identificação e localiza o problema. Trocar a coluna no editor refaz essa verificação.
- O adaptador XLSX usa o mesmo leitor e worker. Seriais 1900 e 1904 e células ISO do tipo `d` fornecem o dia civil independentemente da ordem textual. O serial 60 do calendário 1900 é recusado. Uma data nos detalhes nunca determina a data contábil.
- `csv.amount.ts` confere os indicadores de direção de todas as movimentações. Valores inteiros sem pontuação têm a mesma leitura nos dois formatos. Um agrupamento como 1.234 sem evidência de centavos exige confirmação da quantia. Se o sinal estiver em aberto, uma variação não nula conciliada integralmente pode confirmar a convenção de valores assinados. Sem evidência suficiente, a pergunta usa uma movimentação do arquivo.
- `balances.ts` compartilha a separação de controles e a conferência em centavos entre os formatos. Aceita os rótulos exatos Saldo anterior, Saldo do dia, Saldo e S A L D O, data e valor assinado, sem documento ou outros campos preenchidos. Uma linha suspeita bloqueia a operação. Os intervalos são comparados em ordem contábil, antes de deduplicar. Sem ordem segura a tela informa que a conferência não foi possível. Permanecem os limites para saldos em colunas, sinais invertidos nos controles e valores sem data.
- A linha original e os campos de identificação ficam separados. A descrição antiga juntava lançamento e detalhes e o store exibia tudo quando faltava uma contraparte. `statementDetails.ts` reconhece operações específicas, por exemplo Pix enviado, compra com cartão e pagamento de telefone. Separa o prefixo válido DD/MM HH:mm sem atribuir ano. Preserva números e a grafia do nome, com duas equivalências exatas para CAIXA ECONOMICA FEDERAL e CLARO S.A. Campos ausentes, marcadores genéricos e formatos desconhecidos podem ficar sem contraparte. A opção de extração pode ser desativada no editor. Uma descrição sem contraparte não recebe regra coletiva. Uma linha assistida sem contraparte normalizada não fundamenta uma cobrança recorrente.
- O campo existente `raw` guarda, quando disponíveis, `lancamento`, `detalhes`, `dataDetalhe`, `horaDetalhe` e `documento`, além de `linhaOriginal` e da posição. A tela de transações permite consultar os dados originais. Para CSV de três colunas com Descrição, o formato combinado “operação · detalhes” exige evidência de uma operação conhecida com data e hora. Isso mantém a comparação com a grafia da prévia antiga.
- Na revisão, duas ocorrências repetidas no mesmo arquivo só ganham comparação adicional por data e hora dos detalhes se todas as repetições da chave tiverem esse complemento. Horários iguais não criam uma correspondência única. Complementos contraditórios vetam a união. Sem ID estável continua sendo necessária a confirmação. O documento não serve de ID no formato assistido.
- A titularidade era inferida por substring na concatenação de descrição e contraparte. Isso incluía “POR CONTA PROPRIA” dentro de razões sociais. Agora são comparados rótulos inteiros e indicações explícitas de mesma titularidade em transferências. Os parsers Inter e Nubank fornecem os campos anteriores à limpeza do nome. Permanecem as convenções históricas para os rótulos exatos “Transferência entre contas” e “Conta própria”. O reconhecimento depende da semântica desses rótulos no banco e não verifica o CPF do titular.

### Instituição e limites

O repositório contém a matriz sintética da P18 e os parsers nativos de CSV do Inter e Nubank. Não encontrei o arquivo EXT-INC-12-26.xlsx no projeto nem evidência local que vincule exclusivamente o layout ao Banco do Brasil. Por isso, o reconhecimento é estrutural e assistido, com origem genérica e banco e conta informados ou selecionados pela pessoa. A assinatura exige, em ordem, Data, Lançamento, Detalhes, Número do documento, Valor e Tipo de lançamento. Aceita também N° documento ou Nº documento e Tipo Lançamento. Uma semelhança parcial conserva o fluxo genérico. Texto livre ainda pode ser inconclusivo. Confira as contrapartes sugeridas antes de confirmar.

### Dados já importados na v1.3.0

Nenhuma leitura ou restauração reprocessa os registros antigos. A descrição integra o fingerprint de linhas sem ID e uma nova importação recebe outro ID de arquivo. O mesmo conteúdo continua bloqueado na mesma conta. Renomear, salvar uma cópia alterada ou mudar a conta para contornar o bloqueio pode deixar lançamentos duplicados ou separar classificações.

1. Feche as demais abas, baixe o backup JSON e guarde-o em local privado com os arquivos originais. Exporte o CSV para comparar valores e classificações. O CSV de consulta não substitui o backup.
2. Use outro perfil de navegador com base vazia para testar a restauração do JSON. Verifique contas, totais, regras de Pessoas, exceções individuais, etiquetas e decisões de sobreposição. Preserve o perfil principal.
3. Abra o original na nova prévia e compare por arquivo, aba e linha física, data, centavos, direção e detalhes. Cancele sem gravar na base principal. Se o problema for apenas de categoria, ajuste a classificação individual ou coletiva na própria base.
4. Para um extrato isolado, sem vínculos com outros arquivos, ensaie a substituição apenas no perfil de teste restaurado. Registre antes as regras e exceções. Remova ali o extrato antigo, importe o original uma vez na mesma conta e reaplique as regras coletivas verificadas, depois as exceções e etiquetas por linha. Confira contagens, totais, saldos, titularidade e cada classificação. A remoção pode apagar regras sem ocorrências restantes. Não há transferência automática de regras entre chaves distintas.
5. Se a comparação for completa, guarde um backup separado da cópia corrigida. Só substitua a base principal após conferir que não recebeu alterações desde o primeiro backup. Restaurar substitui toda a base. Se houver múltiplas origens, correspondências incertas ou classificações que não puderem ser reproduzidas, mantenha o original. Uma correção automática desses casos exigiria reprocessamento explícito com prévia dos vínculos e das regras. Essa operação não faz parte desta versão.

O schema, as versões do backup e os algoritmos de fingerprint não mudaram. O store continua relendo os arquivos na confirmação e escrevendo cadastro, extrato e transações atomicamente, sob as mesmas verificações de geração e conta.

### Validação sintética da P18.2

A baseline publicada tinha 1.164 testes. A árvore recebida passou em 1.177 testes em 58 suítes. O resultado final foi de 1.225 testes em 59 suítes. Passaram `pnpm test`, `pnpm build`, `svelte-check --tsconfig ./tsconfig.json` e `git diff --check`. O Svelte Check foi executado a partir do diretório temporário de ferramentas da P18, sem alterar o pacote.

| Conferência | Resultado |
| --- | --- |
| Matriz de 21 lançamentos | 2 entradas de R$ 1.380,50 no total e 19 saídas de R$ 4.610,08 no total |
| Saldos | R$ 1.800,00 iniciais, fluxo de −R$ 3.229,58 e saldo final de −R$ 1.429,58. Sete saldos e seis intervalos conferidos |
| Diferença de R$ 0,01 | Importação bloqueada. Nenhuma escrita parcial |
| Sobreposição e backup | 43 registros visíveis antes da decisão e 22 após confirmar 21 pares, incluindo o CSV nativo independente. Dois Pix de R$ 100,00 preservados. Classificação mantida após restauração, recarga e remoção do XLSX |
| Titularidade | R$ 170,01 de saídas, dos quais R$ 50,00 próprios e R$ 120,01 de terceiros nas categorias e no fluxo mensal |

Para reproduzir, use o ensaio ampliado da P18.1 acima. O script em `docs/p18-navegador.cjs` também testa a importação sem editor, em perfis novos, com IndexedDB real a 320, 393, 768 e 1440 px. Chrome 159 headless em localhost. Foram exercitados Tab, Enter, Escape, retorno de foco, mensagem de data inválida, ausência de excesso horizontal na página, falha de escrita, disputa entre abas, restauração, recarga e os cinco livros do openpyxl. A validação ficou limitada ao Chrome de desktop com larguras simuladas e dados fictícios.
