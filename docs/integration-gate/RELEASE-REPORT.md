# Observa 2.0 · Relatório de liberação OBS-009

**Decisão: NO-GO para a versão de referência.** O candidato passou nas verificações automatizadas e na integração local com dados sintéticos. Os gates de acessibilidade, qualidade do modelo, segurança e operação distribuída permanecem abertos, assim como a aprovação humana. Produção, credenciais e bancos remotos ficaram fora do ensaio.

| Referência | Valor |
|---|---|
| Candidato auditado | `3cfba868dde7e820c53c4749e0cdb0dacf2011ac` |
| Baseline comparada | `967d76dd554a402f3a466a5a667bf084ad462b84` |
| Branch / PR | `feat/obs-009-integration-gate`, baseada em `feat/obs-008-ai-core`. [PR #9 (rascunho)](https://github.com/fservio/observa/pull/9) |
| Data e ambiente | 02/12/2026, America/Fortaleza. Windows, Node 24.12.0, Wrangler/workerd local, D1 local, Chromium do Edge e dados sintéticos |
| Responsável pela execução | Codex, neste PR |
| Responsável pela aprovação | Responsável técnico do Observa, aceite ainda pendente |

O JSON identifica o commit candidato. O commit posterior inclui somente scripts auxiliares de evidência e documentação, sem mudanças na aplicação. OBS-001 a OBS-005 estão em `main`. OBS-006, OBS-007 e OBS-008 estão empilhadas nos PRs #6–#8 e fazem parte do candidato, embora ainda estejam abertas no GitHub.

## Estado das oito entregas

| Entrega | Integração e testes observados | Lacunas, duplicações e risco |
|---|---|---|
| OBS-001 Navigation Foundation | `App.tsx`, `navigation.ts` e testes. Links diretos, atualização, histórico, rota inválida e `/bi` preservados. Caso aberto de link Nexus usa o fluxo já autorizado. | A arquitetura conserva hash para módulos e rota independente para BI. A aba passou a enviar o contexto da sessão às APIs para impedir leitura e exportação sob outra sessão. |
| OBS-002 Design System | `design-system/*` importa tokens, estilos, componentes e ponte de compatibilidade. Relatórios, evidências e telas novas usam componentes reais. Branding e testes de semântica preservados. | Estilos legados e ponte convivem. Parte das telas ainda usa controles nativos. O contraste medido é amostral. |
| OBS-003 Application Shell | `shell/*` integra navegação, permissões, busca de comandos, menu móvel e sessão. Ctrl+K, Cmd+K, Escape, foco e logout foram exercitados. | Existe regra de perfil na UI e no servidor por finalidade distinta. O backend continua sendo a autoridade. Falta validação assistiva humana. |
| OBS-004 Command Center | `command-center/*` e `DashboardPage` consomem a API. O painel exibiu 45 menções da organização sintética. Filtro, erro com dados anteriores, CSV/PDF e mapa de 224 municípios foram conferidos em conjunto com os testes de modelo. | A área executiva mantém gráficos complementares. Risco de interpretar falta de dados como normalidade segue mitigado no modelo e depende da qualidade da cobertura. |
| OBS-005 Sentinel | `sentinel/*`, migração 0015, inbox na shell e leitura compartilhada no painel. Cron concorrente local gerou dois alertas do tenant, com reconhecimento individual e coletas desativadas. Suíte SQL cobre reincidência, SLA e deduplicação. | Pressão reputacional registrada e Sentinel permanecem desabilitados por padrão. Entrega externa e cron distribuído não foram validados no ambiente remoto. |
| OBS-006 Shield | `shield/*`, migração 0016, origem, schemas, sessões, HMAC e bootstrap fechado. Testes negativos de dois tenants e cinco papéis e verificações de referência de IA. | A revisão reforçou junções históricas e vinculou a solicitação ao contexto da aba. A procedência do IP e o controle de alto volume dependem da configuração real do edge. |
| OBS-007 Nexus | `nexus/*`, API sob demanda e revisão por link autorizado. A UI analisou a amostra sintética, com limites já testados e sem fusão automática. | Sem cadastro validado, cobertura fica desconhecida e anomalia insuficiente. Falta corpus real de 300 pares e mensuração no Worker remoto. Flag desligada. |
| OBS-008 AI Core | `ai-core/*`, migração 0017 e piloto conectado ao D1 local. Testes com transporte controlado exercitaram fonte externa ao tenant, versão alterada, recusa, timeout, reserva, uso e conciliação. UI testada com provedor indisponível. | Retenção real depende do projeto autorizado. Qualidade editorial, semântica, custo faturado e latência remota continuam sem medida. Rotas legadas ainda não passam pelo ledger. Flag desligada. |

As dependências e o lockfile foram preservados. Não foi identificada incompatibilidade de instalação, compilação ou execução nas duas workspaces. O relatório de instalação manteve sete avisos conhecidos no conjunto completo de dependências, três moderados e quatro altos. A aplicabilidade à versão de referência necessita triagem.

## Matriz de aceitação

Todos os resultados abaixo referem-se ao candidato e ao ambiente registrados acima. PASS significa aprovação do cenário local do gate. O aceite da versão é independente.

| Gate | Status | Evidência e limite |
|---|---|---|
| G01 Navigation | PASS | Links, histórico, fallback, `/bi`, sessão e regras de módulo. [Integração](local-integration.json) |
| G02 Design | PASS | Tokens, branding, componentes, semântica e amostra de contraste. [Capturas](screens) |
| G03 Shell | PASS | Ctrl/Cmd+K, Escape, foco, menu móvel e logout revogado. [Integração](local-integration.json) |
| G04 Command | PASS | API e indicadores sintéticos, filtro, estado desatualizado, PDF e CSV, malha com 224 registros. [Dashboard](screens/visao-executiva-1440.png) |
| G05 Sentinel | PASS | Varredura independente, deduplicação, reincidência, SLA e recibo individual, em D1 local. [Integração](local-integration.json) |
| G06 Shield | PASS | Origem, sessões, limites, bootstrap fechado e contexto. Testes negativos adicionais no candidato. [Auditor](audit-candidate.json) |
| G07 Nexus | PASS | Processamento sob demanda, truncamento, isolamento, revisão e lacunas territoriais no escopo local. Flag desabilitada para a versão de referência. [Nexus](screens/nexus-1440.png) |
| G08 AI Core | BLOCKED | Gateway, evidência e ledger passam com transporte controlado. Falta validar o fluxo com provedor e projeto autorizados. Flag desabilitada. [Relatório OBS-008](../obs-008-ai-core.md) |
| G09 Build/CI | PASS | `npm ci`, typecheck, 95 testes API, 90 web e build. Sem script de lint. Também passaram 12 testes do auditor e 37 testes SQL do Sentinel. [Auditor](audit-candidate.json) |
| G10 Dados | PASS | Banco vazio com 17 migrações, atualização desde 0016, reaplicação, integridade, backup e restauração local. [Migração](d1-recovery.json) |
| G11 Segurança transversal | BLOCKED | Dois tenants e todos os papéis exercitados. P0/P1 encontrados foram corrigidos no código auditado. Restam triagem de dependências, verificação da configuração real do edge e auditoria independente. |
| G12 UX/A11y | BLOCKED | 60 combinações tela/largura sem rolagem horizontal global. Zoom CSS 200%, teclado, árvore acessível e contraste amostral. Falta leitor de tela e contraste completo. A senha tem nome acessível redundante. [Integração](local-integration.json) |
| G13 Performance/FinOps | BLOCKED | Bundle, LCP, API, spans D1 e processos locais medidos. Faltam perfil distribuído, custo real e contabilização das rotas legadas. [Medições](performance.json) |
| G14 Qualidade IA | BLOCKED | Testes sintéticos dos contratos passaram com fixtures. Falta adequação semântica com provedor autorizado e revisão humana. |
| G15 Operação | BLOCKED | D1 e rollback local, tempo limite e indisponibilidade testados. O comportamento de entregas concorrentes em Cloudflare Queues remoto e o SLA do ambiente não foram medidos. |
| G16 Release | BLOCKED | Candidato rastreável com evidências. Falta aceite dos responsáveis e fechamento dos gates essenciais. |

## Defeitos, correções e retestes

| ID | Severidade | Situação encontrada e correção | Estado |
|---|---|---|---|
| I09-01 | P0 | Junções de menções, casos e histórico assumiam integridade lógica dos vínculos. Filtrei por tenant os vínculos de fontes, casos e autores de eventos e os agregados dos casos, preservando dados do escopo autorizado. | Corrigido. Fixture sintética de integridade e cinco perfis verificaram segregação. |
| I09-02 | P0 | Uma aba aberta continuava a emitir solicitações depois que outra sessão substituía o cookie. A API compara o contexto informado pela aba com o contexto autenticado antes de ler ou exportar dados. | Corrigido. No navegador, a exportação da aba antiga foi bloqueada por 403. |
| I09-03 | P1 | O consumidor consultava o identificador de fonte da entrega antes de carregar o trabalho persistido. O processamento passou a usar o registro autorizado do D1 e a importar mensagens legadas somente com registros-pai do mesmo tenant. | Corrigido. Testes de filas, exclusão, retentativas e mensagens repetidas passaram. |
| I09-04 | P1 | Quando o binding de assets não entregava uma página, o Worker tratava a rota como autenticada e podia devolver 500 ao carregar um asset. A rota não API agora devolve 404 nesse fallback. | Corrigido. `/bi`, carregamento de assets e 404 sem sessão retestados. |
| I09-05 | P2 | Monitoramento tinha um botão de análise manual sem ação. Removi esse controle inerte. | Corrigido. Classificação e redação por menção permanecem acessíveis. |
| I09-06 | P2 | A árvore acessível do login inclui o controle Mostrar senha no rótulo do campo. | Aberto para ajuste de associação do rótulo e verificação assistiva. |

## Desempenho medido

Mesma base sintética e builds em worktrees separadas. 15 requisições seriadas por API após uma de aquecimento, com autenticação e leitura completa da resposta, e seis contextos novos do Edge por build para a navegação inicial de desktop. Amostras pequenas, rede local e sem limitação de banda ou CPU.

| Indicador | Baseline p50 / p95 | Candidato p50 / p95 |
|---|---:|---:|
| Dashboard API | 75,00 / 92,31 ms | 71,36 / 85,30 ms |
| Menções API | 26,75 / 45,32 ms | 28,53 / 45,75 ms |
| Relatório crítico API | 36,85 / 69,63 ms | 39,39 / 50,86 ms |
| Sentinel inbox API | 18,15 / 32,47 ms | 21,95 / 31,88 ms |
| Título do dashboard visível | 1.032,93 / 1.063,43 ms | 1.016,16 / 1.084,55 ms |
| LCP do dashboard | 628 / 828 ms | 620 / 676 ms |

O bundle web total passou de 1.383.621 para 1.383.735 bytes. Worker de 464.267 para 466.284 bytes sem mapa e de 121.589 para 121.834 bytes com gzip. Quatro acionamentos de cron no candidato levaram 107,72 ms no lote registrado. O rastreamento local acumulou 916 operações `d1_all` com média de 25,23 ms, 854 `d1_first` com 11,24 ms, 90 `d1_batch` com 6,10 ms e 54 `d1_run` com 5,13 ms, incluindo ciclos de teste diferentes. A amostra cumulativa do processo candidato registrou pico de 150.245.376 bytes de working set num processo workerd. Essa medida inclui o runtime e não representa heap por isolate nem custo do Cloudflare. Nenhuma chamada externa de IA foi executada e não houve cobrança de modelo neste ensaio. [Dados brutos](local-integration.json) · [Medidas de bundle, D1, processos e flags](performance.json)

## Banco, rollback e liberação

No D1 local, o banco vazio aplicou toda a sequência de 17 migrações em 16,021 s. O snapshot sintético 0016 passou para 0017 em 2,929 s. A reaplicação foi idempotente. A restauração local em destino separado levou 47 ms. A migração sobre a cópia restaurada foi reaplicada em 2,457 s e manteve os registros sintéticos íntegros. `PRAGMA integrity_check` retornou `ok` e `foreign_key_check` retornou zero violações. O baseline foi executado separadamente como ensaio de retorno do código. [Evidência de recuperação](d1-recovery.json)

Para rollback de código, manter coleta, Sentinel, pressão registrada, Nexus e AI Core desativados e selecionar a última versão aprovada compatível. A OBS-009 não acrescenta migração. Preservar as tabelas aditivas e os registros de cobrança. Usar restauração de dados apenas diante de corrupção confirmada, em destino isolado, verificando integridade, sessão, permissões e conteúdo antes de redirecionar tráfego. A evidência aqui cobre recuperação local de snapshot sintético, sem ensaio remoto.

**Próximos responsáveis pelo aceite.** Segurança deve triar dependências e configuração real do edge. QA deve validar leitor de tela, contraste completo e operação de filas. Operação e FinOps devem medir staging distribuído, conciliação e consumo autorizado de IA. O responsável técnico deve aceitar os riscos remanescentes e aprovar o mesmo commit validado.

## Artefatos e reprodução

- [Inventário inicial](inventory-initial.json) e [JSON do auditor com `--run-checks`](audit-candidate.json). O estado `CHECKS_PASSED` confirma os comandos automatizados. O auditor conserva `NOT_APPROVED` até decisão humana.
- [Capturas sanitizadas](screens), [resultados de integração](local-integration.json), [migração/restauração](d1-recovery.json) e [desempenho](performance.json).
- Scripts em [scripts/integration-gate](../../scripts/integration-gate). Em checkout descartável, aplicar `npm ci`, executar `audit.py --repo . --output <fora-do-repo> --run-checks`, `python -B -m unittest discover -s scripts/integration-gate -v` e `d1_local.py --repo . --output-dir <diretorio-novo-fora-do-repo>`. `ui_local.cjs` usa Playwright fornecido pelo ambiente de testes via `PLAYWRIGHT_PATH`. O modo `seed` gera os dados sintéticos. O ensaio usa Workers locais nas portas 8793/8794, com bindings locais separados e ativos compilados. Habilitações de Sentinel, Nexus e AI Core são exclusivas dessas instâncias de teste.
