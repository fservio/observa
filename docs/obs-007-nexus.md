# OBS-007 · Observa Nexus

O Nexus sugere relações entre menções classificadas. A análise é determinística e sob demanda. As relações são hipóteses para revisão, sem fusão de casos, alteração de incidentes ou integração com o Sentinel.

## Arquitetura

- Base `c08233b`, publicada na OBS-006 e ainda em revisão no PR #6. O PR Nexus aponta para essa branch para separar os diffs.
- `apps/api/src/nexus/engine.ts` calcula Jaccard sobre tokens normalizados em português e usa URL conservadora, município, categoria e intervalo entre publicações para classificar as associações. URLs preservam fragmentos e ordem dos parâmetros relevantes. Nomes de pessoas não participam das chaves.
- `adapter.ts` consulta D1 por tenant e usa `idx_mentions_tenant_captured` para selecionar até 800 capturas recentes desde o dia UTC do início da janela. Só então filtra até 120 menções classificadas, não descartadas, com publicação na janela. A sinalização separa os limites da consulta, da amostra, do texto por registro e da lista de relações. Associação de até 48 horas. Capacidade máxima de 7.140 comparações e 200 relações retornadas. A ordem é determinística, temporal, e o corte da saída favorece os primeiros pares avaliados.
- `routes.ts` expõe `POST /api/nexus/analysis` apenas em staging com `NEXUS_ENABLED=true` e sessão de administrador. O Shield valida origem e corpo e aplica até seis execuções em cinco minutos por combinação IP, usuário e tenant. O tenant efetivo vem da sessão. Consultas de fonte e caso exigem o mesmo tenant. O retorno tem `no-store`. O Nexus não escreve registros de análise ou decisões. Os contadores de uso do Shield mantêm seu ciclo de vida existente.
- `coverage.ts` separa cadastro ausente, estado desconhecido, fontes parcialmente saudáveis e ponto cego. A UI exibe estado e horário disponíveis de cada fonte das menções relacionadas. Uma coleta recente não prova cobertura de todos os municípios. A origem editorial e a independência das fontes permanecem desconhecidas sem registro de linhagem.
- `NexusPage` usa a Application Shell e componentes de evidência do Design System. Exibe similaridade, tempo, critérios e links para as publicações e casos autorizados. A edição continua no fluxo de casos e exige as mesmas permissões. A resposta só é solicitada por ação do usuário.

## Cobertura, anomalias e desenho do cadastro

Propor uma migração separada para o cadastro de fontes esperadas com organização, código IBGE, fonte, vigência, responsável, método de cobertura e revisão auditável. Uma segunda integração deve registrar conclusão diária de cada fonte por território, com versão comum do conjunto de fontes e critérios de coleta. Alterações no cadastro e observações tardias devem gerar nova versão, com trilha de revisão. Validar o cadastro com os responsáveis locais e medir a cobertura por município, tipo de veículo e período antes de uso decisório.

O algoritmo usa o dia anterior completo no fuso America/Fortaleza e exige pelo menos 14 dias completos com a mesma versão de cobertura, entre até 28 dias comparáveis. Dias ausentes ficam sem observação. O D1 atual não comprova conclusão nem equivalência por município. A integração, portanto, retorna cobertura desconhecida e histórico insuficiente, mesmo quando há menções. O limiar é mediana + máximo de 5 ou 3 × 1,4826 × MAD, sem modelar dia da semana ou sazonalidade.

## Evidências de validação

- Pacote original com `bash test-local.sh`, 47 testes aprovados.
- Repositório com `npm ci`, `npm run typecheck`, `npm test` (90 API e 90 web), `npm run build`. O projeto não define lint.
- Worker de staging executado localmente com as 16 migrações existentes e dados sintéticos. Foram testados dois tenants e cinco perfis, bloqueios por origem, seleção e truncamento de linhas, consultas indexadas e escopo de caso/fonte. O teste concorrente da suíte de integração teve seis análises aceitas e duas recusadas por limite.
- Chromium em 1440 px e 390 px, acionamento por teclado, abertura do caso e preservação de `/bi`. [Desktop](nexus/nexus-desktop.png) · [Mobile](nexus/nexus-mobile.png). As capturas usam um ambiente identificado como staging local com dados de teste.

## Avaliação analítica

O script [nexus-evaluation.cjs](../scripts/nexus-evaluation.cjs) gera 360 pares sintéticos rotulados pelo cenário, com 180 de calibração e 180 de avaliação. Os conjuntos têm eventos e períodos disjuntos. Há três municípios, três categorias e negativos difíceis. Cada cenário tem variações controladas. Os rótulos são conhecidos pela construção do cenário e uma única revisão, sem validação independente. Os números abaixo valem para este ensaio; a amostra não estabelece representatividade operacional.

| Rótulo no conjunto de avaliação | VP | FP | FN | Precisão | Recall |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mesmo documento | 30 | 0 | 0 | 100% | 100% |
| Republicação | 30 | 0 | 0 | 100% | 100% |
| Relação temática | 30 | 30 | 30 | 50% | 50% |

Textos padronizados sobre episódios distintos viraram falsos positivos. Paráfrases com pouco vocabulário compartilhado viraram falsos negativos. Os números por município e categoria estão no [relatório gerado](nexus/metrics.json). Para o piloto, falta uma amostra representativa de pelo menos 300 pares reais de menções autorizadas, com rótulos de dois revisores, divergências adjudicadas e intervalos agrupados por acontecimento. Manter eventos e períodos separados entre calibração e avaliação. O ensaio sintético evidencia as limitações atuais, inclusive para qualquer automação futura.

Para reproduzir no PowerShell, em Node 22+ com dependências instaladas:

```powershell
$qa = Join-Path $env:TEMP 'observa-nexus-evaluation'
node node_modules/typescript/bin/tsc --strict --target ES2022 --module commonjs --lib ES2022,DOM,DOM.Iterable --outDir "$qa/engine" apps/api/src/nexus/engine.ts
node --expose-gc scripts/nexus-evaluation.cjs "$qa/engine/engine.js" "$qa/results"
```

## Desempenho e rollout

| Sinais no motor Node | Pares possíveis | Tempo p50 | Tempo p95 | CPU processo p95 | Delta máximo de heap amostrado |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 30 | 435 | 5,59 ms | 13,55 ms | 31 ms | 4,54 MiB |
| 60 | 1.770 | 15,94 ms | 24,44 ms | 32 ms | 7,90 MiB |
| 120 | 7.140 | 65,12 ms | 125,81 ms | 109 ms | 33,54 MiB |

Foram 15 execuções por tamanho com 285 tokens gerados por sinal em cenário denso. O heap foi observado após cada execução, sem GC forçado entre chamadas. Essa medida inclui alocações ainda não recuperadas, não o pico instantâneo do isolate. No Worker local, duas respostas com 120 sinais e 200 relações levaram 55 e 117 ms e ocuparam cerca de 85 KiB cada. Cada análise aceita faz duas leituras de amostra limitadas no D1, além da sessão e do contador Shield.

O benchmark Node não mede CPU faturada, latência ou memória no Cloudflare remoto. O pior cenário local supera o orçamento de 10 ms do Workers Free. Confirmar plano, perfilar CPU e memória e verificar D1 com distribuição representativa antes de habilitar staging remoto. Se a execução síncrona exceder os limites, particionar por município, categoria e janela com sobreposição de 48 h e avaliar execução assíncrona com fila e contrato de retenção. [Limites do Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/)

Para rollback, colocar `NEXUS_ENABLED=false` e restaurar o artefato anterior se necessário. A rota, a navegação e a paleta deixam de disponibilizar a análise quando a sessão for recarregada. Não há migração Nexus para reverter nem decisões persistidas.
