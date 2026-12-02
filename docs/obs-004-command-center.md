# OBS-004 · Command Center

A partir da main aprovada em `3daaa47`, a Visão executiva e o `/bi` compartilham o Command Center. O briefing usa regras locais puras a partir da mesma resposta do dashboard. A fila ordena os agrupamentos retornados por severidade, nível de pressão, pontuação e recência. A classificação e os cálculos existentes permanecem na API. A fila, a matriz e a seção de qualidade substituem as apresentações duplicadas. Os gráficos, os filtros conectados, o SLA e as exportações PDF/CSV continuam exibindo a mesma leitura.

## Dados e governança

- O contrato existente adiciona `pressure_observed` e `hasPressureSignal`. O valor padrão histórico `normal / 0` pode ocorrer sem cálculo. A nova interface só mostra “Normal” com observação identificada ou evidência de pontuação positiva em uma resposta que antecede o campo novo. A pressão considera todos os canais da localidade, mesmo com filtros. Ela não confirma um incidente operacional.
- A leitura é marcada como desatualizada após falha de atualização ou quando o horário retornado ultrapassa dez minutos. A amostra demonstrativa permanece em seu período original. Todos os filtros, a atualização manual e as exportações ficam desativados nessa amostra.
- A consulta usa o tenant autenticado. O parâmetro opcional `expectedTenant` apenas verifica que a organização da sessão corresponde à tela e devolve 403 em caso de divergência. O servidor nunca usa esse parâmetro para selecionar o tenant. O dashboard descarta o snapshot ao receber 401/403, e a instância do painel é separada por sessão e organização. As respostas continuam sem cache compartilhado.
- O briefing fica separado em `model.ts` e não faz chamadas de IA. Uma integração futura pode receber o recorte e o horário da leitura, com sessão validada no servidor, referências de evidência, validação de saída e orçamento explícito. Nenhum endpoint de geração foi adicionado.

## Proveniência territorial

- Fonte: [IBGE, API de Malhas v3 — municípios do Piauí, qualidade mínima](https://servicodados.ibge.gov.br/api/v3/malhas/estados/22?formato=application%2Fvnd.geo%2Bjson&qualidade=minima&intrarregiao=municipio), coletada em 02/12/2026. É a versão simplificada servida pelo IBGE. A [ficha oficial da API](https://servicodados.ibge.gov.br/api/v3/malhas/estados/22/metadados) e o GeoJSON não informam o ano da edição cartográfica. O arquivo anual 2025 do GeoFTP não pôde ser baixado nesta execução. O mapa não atribui a geometria à edição 2025.
- Coordenadas da interface: longitude/latitude em graus no GeoJSON, conforme a ordem publicada pela API. O IBGE descreve SIRGAS 2000 como referência da [Malha Municipal oficial](https://www.ibge.gov.br/geociencias/organizacao-do-territorio/malhas-territoriais/15774-malhas.html). A resposta simplificada não expõe um código de CRS próprio. Não houve reprojeção nem alteração dos vértices na preparação do artefato.
- A [nota técnica do IBGE](https://www.ibge.gov.br/biblioteca/visualizacao/livros/liv102152.pdf#page=10) declara licença compatível com [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) para sua malha e derivados. A atribuição aparece na interface. O uso é para visualização de indicadores.
- Os 224 códigos únicos foram comparados por igualdade de conjuntos com a [API oficial de Localidades](https://servicodados.ibge.gov.br/api/v1/localidades/estados/22/municipios). A preparação reordenou os registros e acrescentou os nomes públicos dessa lista. Foram verificados tipo, fechamento e faixa das coordenadas dos anéis. Resultado com 224 feições e 4.871 vértices, contados com o fechamento dos anéis.
- SHA-256 da resposta original: `c2c97227ee35bea48e7449f4f549273da6055e1400c587a0eab320e6517dc9b4`.
- SHA-256 do artefato: `3bdb760207a12889b58f3765b6b0b6fae57632fd1482a320fba5ad7a0ea4d20f`.
- O mapa usa apenas o arquivo estático da aplicação, sem cookies ou redirecionamento. Os indicadores continuam na resposta autenticada e são unidos pelo código municipal. A tabela funciona sem o mapa. O seletor permite consultar os 224 municípios por teclado, inclusive os que não têm leitura de pressão.

## Validação e impacto

Instalação pelo lockfile, typecheck, 174 testes unitários e build passaram. O repositório não tem script de lint. A interface foi verificada com respostas isoladas, uma resposta autenticada real renderizada localmente e a amostra de demonstração. Foram testados zero, nulo, filtros, exportação PDF/CSV, autenticação, troca de organização, indisponibilidade do mapa, falha de atualização e leitura desatualizada. A matriz no Chrome cobriu 320, 390, 768, 1024 e 1440 px e zoom nativo de 200%.

| Transferência | OBS-003 | OBS-004 | Diferença |
| --- | ---: | ---: | ---: |
| JS/CSS inicial, gzip | 82.073 B | 83.723 B | +1.650 B |
| JS/CSS total, gzip | 408.885 B | 416.089 B | +7.204 B |
| GeoJSON, só ao abrir o mapa, gzip | — | 30.516 B | +30.516 B |

Os tamanhos gzip foram obtidos comprimindo cada arquivo com o mesmo método. O JavaScript do mapa também é carregado sob demanda. O total de JS/CSS exclui o GeoJSON. A comparação não presume latência em produção. As capturas da revisão usam dados de teste identificados visualmente. Banco, permissões, dependências e deploy permanecem fora das alterações.
