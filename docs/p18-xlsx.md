# P18 — Extrato de conta corrente em XLSX

## Como conferir localmente

Use pnpm 10.33.0, rode `pnpm install --frozen-lockfile` e `pnpm dev`. Em **Importar**, solte arquivos CSV e XLSX juntos ou abra o seletor. O formulário só aparece depois da gravação dos CSVs nativos anteriores. Escolha uma aba visível, informe o banco e a conta e confira o resumo. **Editar identificação** permite corrigir colunas e a linha dos títulos. Escape cancela a edição. **Ver planilha original** mostra a tabela com os números físicos. A gravação só começa ao confirmar a contagem.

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
