# P17.2 — Proposta de isolamento de extratos por conta

Esta proposta está em revisão. A P17.1.1 mantém a persistência atual.

## Limitação observada

O pipeline identifica um lançamento sem ID bancário pelo arquivo e pela linha, além dos campos financeiros. Duas compras iguais em arquivos diferentes são preservadas. Quando existe ID confiável, o importador genérico já inclui instituição e conta no identificador antes de chamar o pipeline.

Ainda existem três situações em que a origem `generic` é ampla demais.

- `files.&hash` exige unicidade global. Duas contas podem exportar conteúdo idêntico. O segundo arquivo seria recusado mesmo com contas diferentes.
- `countPossibleDuplicates` consulta `[source+dateTs]` e agrupa por dia, direção e centavos. Se faltar ID em pelo menos uma linha, a contagem pode sinalizar coincidências entre contas.
- `independentTransactions` usa a origem e a mesma chave financeira dentro de cada grupo analítico. Linhas sem ID de contas diferentes podem representar uma única evidência ou ser desconsideradas na presença de uma linha identificada. Isso pode afetar recorrências e outros indicadores. As transações armazenadas e os totais financeiros do lote aceito permanecem íntegros.

## Proposta

1. Separar a escolha de instituição e conta da confiança na coluna de ID. Usar chaves locais estáveis e opacas, independentes do nome exibido, do nome do arquivo e do modelo. O usuário deve poder reutilizar uma conta mesmo sem ID bancário por lançamento.
2. Vincular o escopo confirmado ao extrato. Passá-lo à análise por meio de uma relação entre arquivo e conta. Incluir o escopo na chave de agrupamento de possíveis duplicatas e evidências independentes. Manter os fingerprints e as chaves financeiras existentes. Continuar preservando todos os lançamentos sem ID, inclusive entre períodos sobrepostos da mesma conta.
3. Na prévia, distinguir coincidências da mesma conta de coincidências de origem incerta. Quando faltar escopo, manter o tratamento conservador e apresentar a incerteza. Nunca inferir uma conta a partir de descrições ou nomes de arquivos. Não atribuir retroativamente contas a arquivos antigos.
4. Até uma migração aprovada, manter a recusa de hashes repetidos e explicar o possível conflito entre contas. Para admitir conteúdo idêntico em contas confirmadas distintas, avaliar unicidade por escopo e hash original. A consulta e a escrita devem permanecer na mesma transação com a verificação de geração da base. O histórico sem escopo precisa de uma regra explícita de conflito antes de liberar essa mudança.

## Condições para a integração

A persistência do escopo e a alteração da unicidade exigem revisão conjunta do schema, repositórios, validação de backup e restauração de backups antigos. O formato atual restringe os campos dos extratos e exige hashes únicos. O vínculo de conta deve sobreviver à restauração sem exigir dados bancários sensíveis. Categorias, etiquetas e regras compartilhadas de contraparte devem preservar sua semântica.

Validar contas distintas com o mesmo CSV, reimportação da mesma conta em abas concorrentes, sobreposição com e sem ID, histórico sem escopo, exclusão de arquivos e restauração. Conferir separadamente totais financeiros, contagem de possíveis duplicatas e evidências analíticas.
