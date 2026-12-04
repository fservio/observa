# OBS-017 · Observa Forecast

## Resultado e liberação

**GO para revisão e prévia local. NO-GO para operação.** A OBS-009 segue em NO-GO. A branch parte da base de revisão da Radio Capture OBS-016B no commit `c150caa`, com as entregas anteriores. As flags Forecast ficam falsas nas configurações Wrangler. A prévia exige staging em loopback. O caminho operacional desta implementação é restrito à avaliação em shadow mode em staging. Produção, credenciais, bancos remotos e chamadas pagas ficaram fora da sprint. [OBS-009](integration-gate/RELEASE-REPORT.md) · [PR OBS-016B](https://github.com/fservio/observa/pull/17).

## Arquitetura e dados

O Forecast Intelligence Center em `/#/forecast` usa a Application Shell e o Design System. O usuário seleciona somente opções retornadas pela API. A tela mostra observações comparáveis, pontos parciais, lacunas, tendência, referência sazonal e cenários quando admitidos pelos critérios. O gráfico tem alternativas tabulares navegáveis por teclado. Os cenários são variações descritivas e não representam probabilidades. Anomalias indicam apenas a necessidade de investigação.

A migração `0026_forecast.sql` registra escopos aprovados, certificados de cobertura e snapshots imutáveis por organização, município, indicador, dia, base e revisão. Cada área corresponde ao município dentro da concessão vigente do Atlas. Não há agregação automática entre áreas nem publicação de séries de toda uma concessionária. A API fixa o dia de origem como o último dia civil encerrado em Fortaleza, recebe somente município e indicador e revalida sessão, escopo e histórico durante a consulta. O cron de staging arquiva somente o último dia encerrado. A data de disponibilidade vem do banco. Dias não arquivados continuam faltantes. Uma revisão posterior à origem não substitui a que estava disponível naquela origem.

A base é calculada a partir do método, do escopo e do universo de fontes configuradas, incluindo versões de coleta. Mudança de fonte, método ou configuração rompe a comparabilidade. O manifesto armazena identificadores e hashes de revisão, sem conteúdo de menções, gravações ou configuração de credenciais. A cobertura precisa ser atestada por uma revisão atual na tabela interna `forecast_closures`, vinculada à base e ao dia. Não existe API de navegador para fornecer aprovações, qualidade ou valores. O caso de zero exige essa comprovação. Contagens positivas registradas sem prova aparecem como parciais. As fontes existentes ainda não produzem certificados de cobertura por dia de forma automática, e essa lacuna impede inferir séries completas a partir da saúde atual. O piloto local usa registros de teste com proveniência explícita, isolados da leitura shadow.

| Integração | Uso |
| --- | --- |
| Radar | Universo aprovado de fontes municipais, coletas concluídas e falhas de coleta do dia. O motor exige fonte esperada ativa, coleta concluída para cada fonte e classificação sem pendência quando o indicador é de manifestações. Certificado continua necessário. |
| Voice e Radio Capture | Contagem de primeiras revisões humanas por trecho de rádio, deduplicada por gravação e posição. Sem transcrição, identidade de falante ou contagem de manifestações positivas inferida por palavras-chave. A leitura exige participação no conjunto de fontes da área. |
| Nexus | Casos canônicos preservam fusões existentes. Relações candidatas locais são mostradas como contexto separado quando o Nexus autoriza, com limite de amostra e sem incorporar relações como ocorrências confirmadas. |
| Incidentes | Primeira confirmação registrada no histórico de eventos, com deduplicação por incidente. O município atual atribui a área na revisão arquivada. Mudanças posteriores entram como nova revisão. |
| Atlas e Shield | Catálogo municipal existente, concessão por área e histórico, sessão, papéis, isolamento, origem e limite de consulta. Nenhum papel concede visibilidade global. |
| Sentinel | A regra descritiva sinaliza revisão no Forecast. Em séries operacionais, a pessoa pode abrir o painel existente pelo botão de investigação. A ação não cria alertas. |
| Copilot | Leitura determinística do mesmo endpoint, dentro de uma aba no Copilot, sem chamada ao modelo e sem geração livre de números. |
| Command Center | Acesso autorizado à visão prospectiva pelo painel executivo. Exportações do painel e a rota independente `/bi` conservam seus contratos. |

Permissões de indicador são distintas. Técnicos não veem casos canônicos pelo Forecast e operadores não veem revisões de rádio. Administradores e diretores continuam sujeitos às concessões de área e ao histórico. A API limita a 40 consultas por cinco minutos por conta, organização e IP verificado. A prévia usa apenas os snapshots sintéticos da série quando eles existem e não mistura os dois conjuntos. O backend nunca usa snapshots sintéticos em modo shadow.

## Método e avaliação retrospectiva

O motor exige 28 dias completos, comparáveis e consecutivos. A tendência compara as duas últimas médias semanais e a anomalia compara o último valor com a mediana e o desvio absoluto mediano dos 27 anteriores. A referência sazonal repete o último valor do mesmo dia da semana. O candidato usa a mediana dos quatro dias equivalentes com ajuste amortecido de nível, e os cenários usam a dispersão observada como ilustração.

O backtest reserva as quatro primeiras janelas para calibração diagnóstica. Nenhum parâmetro é ajustado com as janelas finais. As janelas de sete dias seguintes são disjuntas. O histórico de cada origem é lido pelo corte fixo de 04:00 no dia civil seguinte. A avaliação usa versões dos alvos já disponíveis na leitura final. O modelo e a referência usam os mesmos dias e exclusões. O manifesto lista revisões e timestamps para cada origem. A marcação de projeção candidata exige 12 janelas finais, ganho relativo ≥10%, MAE sem piora em cada horizonte e viés absoluto sem piora. Quando esses critérios não são atendidos, usa-se a referência ou a leitura descritiva. Se o MAE da referência for zero, o percentual de ganho fica indisponível.

| Amostra sintética de teste | Candidato | Referência |
| --- | ---: | ---: |
| Dias avaliados nas 12 janelas finais | 84 | 84 |
| MAE | 5,17 | 10,17 |
| Viés médio | −0,08 | −0,17 |

Redução de MAE de 49,18% no cenário sintético de validação, sem valor de certificação. A amostra usa um padrão periódico conhecido e foi construída para exercitar a exibição da projeção. Um segundo ensaio de série constante obteve MAE de referência igual a zero e manteve a referência. Um terceiro ensaio rejeitou uma correção posterior como informação de treino na origem. Nenhuma janela operacional foi avaliada. Estabilidade em operação, falsos positivos, antecedência, efeito de mudanças na cobertura, desempenho distribuído e utilidade de gestão continuam pendentes de dados autorizados e rotulados. A prova preliminar de redução ≥10% precisa ser repetida em série real por escopo.

## Verificação e custos

- `bash test-local.sh` do pacote passou 55 testes. `npm ci`, typecheck, build e 231 testes do monorepo passaram, com 138 na API e 93 no frontend. O repositório não expõe script lint. A instalação apontou sete achados no conjunto de dependências, sem mudança de dependências.
- A atualização D1 25→26 foi exercitada localmente em 2,129 s, com backup, reaplicação e restauração. Integridade confirmada e zero violações de chaves. O cron em Worker local registrou série parcial com zero indisponível. O teste transacional registrou uma revisão em cinco tentativas concorrentes, depois promoveu uma nova revisão após prova atual.
- Exercitados isolamento, parâmetros vetados, revogação durante leitura, perfis, mudanças de calendário e compatibilidade com `/bi`. Edge em 320, 390, 768, 1024 e 1440 px, teclado, tabelas acessíveis, zoom CSS de 200%, estado de insuficiência e consulta no Copilot. A avaliação assistiva completa permanece pendente.
- Em 15 consultas de série e avaliação no Worker local, p50 de 57,77 ms e p95 de 94,55 ms. Worker de 189,95 a 196,00 KiB gzip. Forecast carregado sob demanda com 3,98 kB de JS e 0,65 kB de CSS gzip. Zero chamadas de provedor, US$ 0 de IA e custos em nuvem sem medição.
- O cron arquiva no máximo 16 escopos por disparo. Mantenha o piloto dentro dessa capacidade para incluir revisões do dia. A aprovação, a validade da fonte e a qualidade do certificado dependem dos responsáveis operacionais. A revogação bloqueia novas respostas. Conteúdo já exibido pode permanecer na tela até foco, nova consulta ou revalidação em 60 s.

[Desktop](forecast/desktop.png) · [Mobile](forecast/mobile.png) · [Medições](forecast/worker-metrics.json) · [Migração D1](forecast/d1-migration.json).

## Arquivos e rollback

- Núcleo em `apps/api/src/forecast/{engine,backtest,service,repository,route}.ts`. Migração `0026_forecast.sql` e teste integrado `apps/api/test/forecast.test.ts`.
- Integração de API no Worker, no repositório Atlas, tipos e configurações Wrangler. Verificador local em `scripts/integration-gate/d1_local.py`.
- Interface em `apps/web/src/forecast/{ForecastWorkspace.tsx,forecast.css}`, navegação, Application Shell, app, Dashboard e Sentinel.
- Relatório, capturas e medições em `docs/forecast/`.

Para rollback, voltar FORECAST_ENABLED, FORECAST_SHADOW_ENABLED e FORECAST_PREVIEW_ENABLED para false. Isso interrompe as rotas e o arquivamento controlado, sem remover snapshots. A migração é aditiva, permitindo reverter o Worker à OBS-016B. Preservar as revisões e os certificados autorizados para auditoria. Ao restaurar uma base local, conferir integridade, chaves, ordem temporal e escopos revogados antes de consultar o Forecast.
