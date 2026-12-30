<div align="center">
  <img src="./public/favicon.svg" alt="Lastros" width="64" height="64" />
  <h1>Lastros</h1>
  <p>Análise de extratos bancários em CSV e XLSX, diretamente no navegador.<br />Sem cadastro. Sem integração bancária. Processamento local.</p>
  <p><strong><a href="https://lastros.netlify.app/">Acessar aplicação &nearr;</a></strong></p>
</div>

<p align="center">
  <img src="docs/screenshots/desktop-transacoes.webp" alt="Lastros — Interface desktop" width="100%">
</p>

## Novidades da v1.3.1

- **P18.2 · Importação assistida.** CSV e XLSX reconhecidos abrem com conta de origem, prévia, totais e conferência de saldos quando disponível. O Lastros valida as datas em toda a coluna, inclusive nos saldos informativos, e só pergunta quando restam interpretações válidas distintas. Datas inválidas, formatos contraditórios e divergências na conferência bloqueiam a importação.
- **P18.2 · Identificação dos lançamentos.** No layout assistido, o Lastros separa contraparte, operação e detalhes, preservando os dados originais. Confirme o banco e a conta desse extrato. A identificação de transferências próprias exige indicação explícita de titularidade. [Detalhes técnicos e procedimento para dados importados na v1.3.0](docs/p18-xlsx.md#p182--identificação-assistida-em-csv-e-xlsx).
- **P18.3 · Classificação em Transações.** No desktop, a etiqueta após a coluna **Valor** abre diretamente o modal existente. No celular, a ação **Classificar** fica na transação expandida. [Captura da tabela](docs/screenshots/p18-3/desktop-com-scroll.png) · [Captura no celular](docs/screenshots/p18-3/mobile-expandido.png).

## Funcionalidades

- O Lastros importa automaticamente extratos de conta corrente do **Inter** e do **Nubank** nos formatos reconhecidos.
- Para **outros bancos**, selecione a conta ou crie uma usando um nome de sua escolha. Confira a prévia, o período e os totais do arquivo antes de confirmar a importação.
- Para **extratos XLSX**, selecione uma aba visível, informe o banco e a conta e confira a prévia. Se precisar ajustar as colunas ou a linha dos títulos, use **Revisar identificação**. A prévia confere o fluxo entre saldos de controle em ordem comparável antes da importação.
- Escolha uma **categoria** e várias **etiquetas** para cada transação ou defina um padrão por contraparte. Os ajustes individuais têm prioridade. Filtre os lançamentos e veja as saídas por categoria em Análises.
- **Visão consolidada**: consolidação de entradas, saídas, saldo líquido e volume movimentado, com filtros, busca e ordenação.
- **Filtros**: seleção de período em Transações e Análises e filtros de valor por mínimo, máximo, valor exato ou intervalo em Transações.
- **Contrapartes**: ranking de pessoas e empresas e histórico mensal por contraparte.
- **Análises**: fluxo mensal, saídas repetidas (2 ou mais lançamentos), possíveis cobranças recorrentes e movimentações atípicas em relação ao histórico, com insights financeiros refinados e isolamento de transferências entre contas próprias.
- Na **revisão de extratos**, confira movimentações que se repetem em arquivos diferentes. O Lastros vincula automaticamente lançamentos compatíveis com o mesmo identificador bancário confiável. As demais coincidências contam separadamente até você confirmar a união. Você pode desfazer essa decisão.
- Em **Importar**, salve um backup local em JSON ou confira a prévia de um backup antes de substituir os dados deste navegador.
- **Exportação CSV**: exportação das transações para análise externa.
- **Interface responsiva**: layout refinado para filtros, tabela de transações e visualização em dispositivos móveis.

<details>
  <summary>Visualizar interface mobile</summary>
  <br>
  <p align="center">
    <img src="docs/screenshots/mobile-transacoes.webp" alt="Lastros — Transações no celular" width="32%">
    &nbsp;&nbsp;
    <img src="docs/screenshots/mobile-analises.webp" alt="Lastros — Análises no celular" width="32%">
  </p>
</details>

## Privacidade e limitações

- **Armazenamento local por origem**: os extratos CSV e as planilhas XLSX são processados no navegador e gravados no **IndexedDB** do navegador, sem backend próprio nem sincronização em nuvem. Os dados ficam restritos à origem e ao perfil do navegador, podendo ser perdidos ao limpar os dados do site ou usar navegação privada.
- O **backup JSON** contém dados financeiros em texto aberto. Guarde-o em local privado. A exportação CSV serve para consulta externa. Preserve também os extratos originais.
- O importador aceita extratos em **reais (BRL)** com data, descrição e uma coluna de valor com sinal ou duas colunas separadas de crédito e débito. Alguns layouts exigem ajustes em **Revisar identificação**. Se uma linha for inválida, o arquivo inteiro fica pendente. Verifique cada lançamento antes de confirmar e use a mesma conta em importações futuras.
- A importação aceita **CSV** e layouts **XLSX** compatíveis. Arquivos XLS e XLSM, planilhas protegidas por senha ou com macros ficam fora do suporte. O leitor XLSX aceita arquivos de até 8 MiB e 32 abas e não executa fórmulas.
- A prévia mostra os totais do arquivo antes da verificação de duplicatas. Só marque um identificador como confiável se o banco atribuir um código único e estável a cada movimentação daquela conta.
- As sugestões de recorrência e de movimentações atípicas dependem do histórico importado. O Lastros identifica transferências próprias por indicações explícitas de titularidade nos dados do extrato.

## Stack tecnológica

Svelte 5 · TypeScript · Vite · IndexedDB (Dexie) · PapaParse · zip.js · saxes · Vitest

## Execução local

Pré-requisitos: **Node.js 22.12+** (ou versão LTS compatível) e **pnpm 10+**.

```bash
pnpm install
pnpm dev
```

## Licença

Distribuído sob a licença **ISC** ([`LICENSE`](./LICENSE)).
