<div align="center">
  <img src="./public/favicon.svg" alt="Lastros" width="64" height="64" />
  <h1>Lastros</h1>
  <p>Análise de extratos bancários em CSV, diretamente no navegador.<br />Sem cadastro. Sem integração bancária. Processamento local.</p>
  <p><strong><a href="https://lastros.netlify.app/">Acessar aplicação &nearr;</a></strong></p>
</div>

<p align="center">
  <img src="docs/screenshots/desktop-transacoes.webp" alt="Lastros — Interface desktop" width="100%">
</p>

## Funcionalidades

- **Importação de extratos CSV**: leitura de arquivos de conta corrente do **Banco Inter** e do **Nubank** com detecção automática de layout.
- **Visão consolidada**: consolidação de entradas, saídas, saldo líquido e volume movimentado, com filtros, busca e ordenação.
- **Filtros**: seleção de período em Transações e Análises e filtros de valor por mínimo, máximo, valor exato ou intervalo em Transações.
- **Contrapartes**: ranking de pessoas e empresas e histórico mensal por contraparte.
- **Análises**: fluxo mensal, saídas repetidas (2 ou mais lançamentos), possíveis cobranças recorrentes e movimentações atípicas em relação ao histórico, com insights financeiros refinados e isolamento de transferências entre contas próprias.
- **Tratamento de duplicatas**: arquivos ou lançamentos com duplicidade confirmada são ignorados na reimportação; lançamentos da mesma fonte que coincidem em data, valor e direção quando não há identificador bancário único no grupo são preservados e sinalizados como *possíveis duplicatas*.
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

- **Armazenamento local por origem**: os extratos são processados no cliente e gravados no **IndexedDB** do navegador, sem backend próprio nem sincronização em nuvem. Os dados ficam restritos à origem e ao perfil do navegador, podendo ser perdidos ao limpar os dados do site ou usar navegação privada.
- **Sem backup restaurável**: a exportação CSV destina-se a consulta e uso externo e não reconstrói a base interna da aplicação. Preserve os CSVs originais emitidos pelos bancos.
- **Escopo atual**: suporta apenas extratos CSV de conta corrente do Inter e do Nubank em Reais (`BRL`). Saídas repetidas indicam frequência no período (não comprovam assinatura ou periodicidade). Os sinais de recorrência e de movimentações atípicas se baseiam no histórico importado. A identificação de transferências próprias baseia-se nos padrões textuais das descrições bancárias.

## Stack tecnológica

Svelte 5 · TypeScript · Vite · IndexedDB (Dexie) · PapaParse · Vitest

## Execução local

Pré-requisitos: **Node.js 22.12+** (ou versão LTS compatível) e **pnpm 10+**.

```bash
pnpm install
pnpm dev
```

## Licença

Distribuído sob a licença **ISC** ([`LICENSE`](./LICENSE)).
