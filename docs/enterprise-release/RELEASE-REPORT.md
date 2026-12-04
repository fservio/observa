# OBS-020 · Integração e liberação empresarial

## Decisão

| Perfil | Resultado | Condição para nova avaliação |
| --- | --- | --- |
| RC1 · Executive Demo | **NO-GO formal. Prévia local funcional.** | Revisão independente dos gates G01–G06 e teste manual com leitor de tela. |
| RC2 · Controlled Pilot | **NO-GO.** | Aceite do RC1, escopo e dados autorizados por tenant, ensaio de filas e recuperação no ambiente de teste, revisão do egress, FinOps e plano de piloto. |
| GA · Enterprise Release | **NO-GO.** | Evidências independentes de qualidade e segurança, carga e SLO, recuperação de desastre, custos reconciliados e aceite contratual do cliente. |

O commit de referência do produto é d803ad988b6cbe3ba0e7a97c1f09ffe95cb1d521, baseado em 1367e18 da OBS-019. A evidência foi vinculada ao checkout destacado desse commit. A branch da OBS-020 preserva a cadeia de PRs anteriores. A documentação é entregue em um commit posterior ao candidato testado.

A verificação do pacote confirmou os 20 artefatos e 193 membros ZIP registrados no manifest. SHA-256 do manifest e7af9c9c25b8d203aea42adecb4f7e41282aff6fa4530220cd052bed8c1ba0d0. O verificador original permaneceu intacto. Produção, migrações remotas, credenciais de cliente e gastos com provedores ficaram fora da execução.

## Inventário das 20 entregas

Os estados descrevem o código atual e o limite observado. A coluna de RC1 representa a exposição no modo executivo, separada das prévias de engenharia.

| OBS | Base | Estado | Evidência e limite atual | RC1 |
| --- | --- | --- | --- | --- |
| 001 · Navegação | d2adcfe | Integrada | App.tsx, navigation.ts e transições para /bi. Rotas e teclado testados no navegador. | Sim |
| 002 · Design System | 68d4833 | Integrada | design-system e compatibilidade CSS. Contraste e semântica amostrais, revisão assistiva pendente. | Sim |
| 003 · Shell | a4cb1fe | Integrada | ApplicationShell, busca de comandos, drawer móvel e logout com revogação. | Sim |
| 004 · Command Center | 520845a | Integrada | Painel, filtros, matriz, PDF/CSV e BI. O RC1 identifica explicitamente o D1 sintético. | Sim |
| 005 · Sentinel | 118ab1a | Desabilitada | Migração 0015, inbox, episódios e reconhecimento. Cron local no ensaio de engenharia abriu alertas segregados. | Desabilitado |
| 006 · Shield | c08233b | Integrada | Migração 0016, sessão, origem, limites e exportações. Validação do ingresso no edge e revisão independente pendentes. | Sim |
| 007 · Nexus | dd859f7 | Desabilitada | Revisão de relações no laboratório. Acurácia de relações candidatas ainda limitada no conjunto sintético. | Desabilitado |
| 008 · AI Core | 967d76d | Parcialmente integrada | Migração 0017, validação, reserva e conciliação do piloto. Rotas legadas ainda não passam pelo mesmo ledger. | Desabilitado |
| 009 · Integration Gate | 3cfba86 | Refatorada | Auditoria offline e correções transversais. Reexecução automatizada aprovada e gate humano em NO-GO. | Auditoria |
| 010 · Radar | 745f37a | Parcialmente integrada | Migração 0018, fontes e cobertura em prévia. Coleta externa, autorização de fontes e custo real pendentes. | Desabilitado |
| 011 · Memory | 267ba1a | Desabilitada | Migração 0019, versão e ACL. Referências reutilizadas pelo Copilot e Editor no ensaio local. | Desabilitado |
| 012 · Atlas | 53ea4d2 | Desabilitada | Migração 0020, catálogo municipal, malha e concessões. Escopos operacionais reais precisam de autorização. | Desabilitado |
| 013 · Semantic | d5e6c6c | Parcialmente integrada | Migração 0021 e recuperação lexical/híbrida em prévia. Embeddings externos e avaliação autorizada pendentes. | Desabilitado |
| 014 · Copilot | 2dd48d6 | Parcialmente integrada | Migração 0022, evidência local e abstenção verificadas. Geração real e desempenho contratado pendentes. | Desabilitado |
| 015 · Editor | 2054e1e | Desabilitada | Migração 0023, revisão independente e referência consumida pela sala de crise no laboratório. | Desabilitado |
| 016 · Voice | 5b8f044 | Parcialmente integrada | Migração 0024, retenção, R2 privado e revisão testados com adaptadores da suíte. Transcrição externa pendente. | Desabilitado |
| 016B · Radio Capture | c150caa | Parcialmente integrada | Migração 0025, ingestão, fila e coletor Linux. Captação real e replay no runtime do piloto não validados nesta sprint. | Desabilitado |
| 017 · Forecast | c392a45 | Parcialmente integrada | Migração 0026, séries e backtest sintético na suíte. Cobertura histórica real e avaliação independente pendentes. | Desabilitado |
| 018 · Response | 98450fb | Desabilitada | Migração 0027, decisões com evidências e encerramento independente no ensaio. Escrita operacional remota bloqueada. | Desabilitado |
| 019 · Institutional | 1367e18 | Desabilitada | Migração 0028, reunião vinculada e compromisso registrados no ensaio. Coleta oficial e egress seguem bloqueados. | Desabilitado |

## Arquitetura consolidada e segurança

O React usa o Design System e a Shell para navegação. As APIs do Worker passam pelo Shield e consultam o D1 sob o tenant da sessão. As captações legadas e o Voice usam filas independentes. O R2 privado armazena áudio e o acesso depende de vínculo, vigência e autorização. Radar utiliza o serviço de coleta aprovado quando liberado. O AI Core aplica proveniência, revisão humana, controle financeiro e, nos fluxos integrados, reserva antes de egress. Nenhum pacote de exemplo foi aplicado sobre os módulos existentes e nenhuma migração nova foi introduzida.

O perfil local ENTERPRISE_DEMO limita o Worker a staging no endereço de loopback configurado. O servidor admite login, logout e leituras explícitas da visão executiva, monitoramento, casos, incidentes e relatórios. Bloqueia bootstrap, rotas fora do escopo, tarefas agendadas e processamento de filas. O D1 da demonstração usa apenas dados sintéticos e está separado do laboratório técnico. O navegador bloqueou tráfego fora da origem. A identificação dos dados sintéticos está na Shell, no BI independente, no Command Center e nos relatórios e exportações. Foi corrigida uma inconsistência que rotulava como “Dados reais” a consulta do painel ao D1 sintético.

| Perfil real | RC1 · leitura no próprio tenant | RC1 · alterações e egress | Capacidade de referência fora do RC1 |
| --- | --- | --- | --- |
| Administrador da plataforma | Sim | Bloqueados | Administração conforme papel, tenant e política do módulo. |
| Administrador do tenant | Sim | Bloqueados | Administração local, coordenação e revisão quando autorizadas. |
| Técnico | Sim | Bloqueados | Análise, revisão técnica e conclusão de tarefas próprias em módulos habilitados. |
| Diretor | Sim | Bloqueados | Leitura e aprovação independente quando o módulo, o objeto e a permissão permitem. |
| Operador | Sim | Bloqueados | Operação e contribuições conforme escopo, incluindo tarefas e rascunhos em módulos autorizados. |

A validação HTTP usou os cinco perfis do primeiro tenant e um segundo tenant. Recusou leitura direta de objetos alheios, contexto de sessão trocado, origem incorreta e 23 rotas ou operações fora do escopo por conta. Confirmou isolamento de relatórios, Cache-Control no-store e revogação após logout. O teste automatizado do perfil força flags de integração e comprova que elas não furam a restrição da demo. Inspeção básica de padrões de credenciais no HEAD não encontrou correspondências. Auditoria completa do histórico, ingresso real, R2 e filas distribuídas permanecem pendentes.

O lockfile de desenvolvimento foi atualizado após a auditoria apontar sete achados. Vite, Vitest, Wrangler e transitivas receberam versões dentro das faixas declaradas, sem alterar dependências declaradas do produto. O npm ci seguinte reportou zero avisos de vulnerabilidade conhecidos no relatório. Isso registra o resultado da consulta ao registry na data do ensaio. [Evidências QA](evidence/qa.json) · [Acesso](evidence/demo-access.json).

## Validação e qualidade

- OBS-009 reexecutada em worktree destacada e limpa com Node 24.12.0. npm ci, typecheck, 149 testes da API, 93 do frontend e build do frontend e Worker em simulação passaram. O repositório não declara script de lint. Passaram também 12 testes Python da auditoria OBS-009.
- O pacote OBS-020 passou na integridade. A suíte do verificador teve 28 aprovações e um erro de ambiente ao criar o link simbólico de teste, Windows 1314. O caso não foi excluído nem contabilizado como aprovado. A suíte Python do coletor de rádio foi iniciada e bloqueada pela indisponibilidade de fcntl no Windows e pelo Docker Linux Engine indisponível. As validações TypeScript de Voice e Radio rodaram no monorepo.
- O teste integrado no Worker de engenharia usou um único D1 sintético. Radar e Nexus consultaram o tenant de origem. O cron local do Sentinel expôs dois alertas no tenant em teste. O Copilot encontrou a referência versionada do Memory e se absteve sem evidência. O Editor aprovou a minuta com uma segunda pessoa. O Response reutilizou essa minuta e encerrou a sala com revisão independente. Institutional consultou a sala vinculada pela reunião e registrou compromisso.
- O D1 local aplicou as 28 migrações em banco vazio, atualizou o snapshot sintético de 0027 para 0028, reaplicou sem duplicar e recuperou a base. O snapshot separado do exercício preservou cinco eventos de Response, uma revisão com aprovação editorial, duas revisões institucionais e um compromisso, com integridade e chaves verificadas. As durações de laboratório não estabelecem RTO/RPO operacional.
- Edge em 320, 390, 768, 1024 e 1440 px cobriu as cinco páginas do RC1, PDF/CSV, /bi, Ctrl+K, Cmd+K, Escape, restauração de foco, menu móvel e zoom de 200% em relatórios. O título do painel teve contraste medido de 14,45:1. Houve inspeção da árvore de acessibilidade. A avaliação manual com leitor de tela, a cobertura total de contraste e a revisão assistiva qualificam o gate pendente.
- A avaliação do AI Core verificou 96 resultados sintéticos esperados na partição de avaliação, incluindo citação, escopo, versão, abstenção e revisão humana, com zero transporte. A prova avalia os controles sobre respostas simuladas. A qualidade de respostas de um modelo real segue sem medição. O ensaio sintético do Nexus mediu 50% de precisão e recall em relações candidatas. É um limite para automação dessas relações. Forecast e Semantic passaram em suas suítes de regressão, com avaliação externa em dados autorizados pendente.

[OBS-009 reexecutada](evidence/obs009.json) · [Fluxo integrado](evidence/engineering-flow.json) · [D1](evidence/d1-migrations.json) · [Recuperação](evidence/engineering-recovery.json) · [Browser](evidence/browser.json) · [AI Core](evidence/ai-core.json) · [Nexus](evidence/nexus.json).

## Desempenho e custos

Em Wrangler e D1 locais, 15 leituras após aquecimento deram p95 de 18,34 ms para o painel, 17,68 ms para menções, 15,12 ms para relatórios e 9,85 ms para incidentes. O roteiro de engenharia terminou em 691,76 ms no ensaio automatizado. Os testes utilizaram zero chamadas e US$ 0 em provedores de dados e IA. Carga remota, cobrança de infraestrutura, mão de obra, licenças, transcrição e viabilidade comercial não foram medidas. [Métricas da prévia](evidence/demo-performance.json).

## Bloqueios por gate

| Gate | Situação |
| --- | --- |
| G01 · Build | Verificado localmente. Revisão independente pendente. |
| G02 · Inventário | Inventário técnico concluído. Revisão independente pendente. |
| G03 · Segregação | Isolamento e cinco perfis verificados no escopo RC1. R2, filas e segurança independente necessitam ensaio complementar. |
| G04 · Demo isolada | Worker, Web e D1 isolados. Revisão independente pendente. |
| G05 · UX e acessibilidade | Navegador validado. Leitor de tela manual e revisão independente pendentes. |
| G06 · Flags | Restrição do servidor validada para RC1. Aprovação e ativação de RC2 por tenant pendentes. |
| G07 · D1 e backup | Migração e restauração local verificadas. Revisão independente pendente. |
| G08 · Filas | Suítes verificadas. ACK, DLQ e replay distribuídos pendentes. |
| G09 · Dados | Autorização de fontes, rádio, egress, retenção e descarte pendentes. |
| G10 · IA | Evidência, abstenção, revogação e ledger do piloto cobertos em teste. Rotas legadas aguardam política e ledger comum. |
| G11 · Operação | Ensaios locais medidos. Interrupção, retomada e observabilidade no ambiente de piloto pendentes. |
| G12 · Piloto | Plano assinado e onboarding com o cliente pendentes. |
| G13 · Carga | Carga representativa, SLO e disponibilidade pendentes. |
| G14 · Qualidade | Avaliação independente de IA e Forecast com dados autorizados pendente. |
| G15 · Segurança | Revisão independente, auditoria histórica de segredos e aceite dos riscos pendentes. |
| G16 · Continuidade | Ensaio de desastre, suporte e RPO/RTO acordados pendentes. |
| G17 · FinOps | Reconciliação de fatura, preço e custo integral pendentes. |
| G18 · Aceite | Privacidade contratual, escopo, SLA, aceite e procedimento de saída pendentes. |

## Riscos transversais e débitos

| Risco do pacote | Resultado da auditoria |
| --- | --- |
| R01 · Tenant e objetos | Sessão, objetos e exportações separados no RC1. Filas, R2 e isolamento distribuído aguardam ensaio independente. |
| R02 · Referência institucional em IA | A categoria existe no AI Core atual. Memory fornece referências aprovadas e o Copilot mantém categoria e versão. Egress da OBS-019 continua bloqueado. |
| R03 · Contabilidade de IA | Reserva e idempotência cobertas nos pilotos integrados. As rotas legadas de classificação, redação e busca precisam passar por política de egress e orçamento equivalentes antes de entrar em RC2. |
| R04 · Coletas e rádio | Prévia sem captação e sem coleta externa. Aplicar revisão de saída e homologação do coletor Linux antes de qualquer ativação. |
| R05 · D1 | Banco vazio e atualização de versão validados localmente. Políticas de expurgo, migração e recuperação de ambiente compartilhado aguardam teste operacional. |
| R06 · Território e Forecast | Atlas, Forecast e catálogo passam nas regressões. Cobertura real, escopo de concessão e qualidade com histórico autorizado permanecem pendentes. |
| R07 · Escritas sensíveis | Editor e Response passaram pela revisão independente simulada com dois usuários. Institutional guardou referências e vínculo. Retenção física e aprovação de operação pendentes. |
| R08 · Dados demonstrativos | Dados sintéticos explicitados no aplicativo, BI e exportações. O painel foi corrigido após a inspeção das capturas. |
| R09 · Filas | Adaptadores e testes locais revisados. Falta uma prova integrada de persistência, ACK, replay e DLQ sob falha distribuída. |
| R10 · Flags | Acesso direto fora do RC1 recusado no servidor, incluindo quando flags de outros módulos estão ligadas. |
| R11 · Dependências e segredos | Lockfile de desenvolvimento corrigido e auditoria sem avisos na reinstalação. Varredura histórica de segredos e análise de licenças ainda pendentes. |
| R12 · Ambientes | D1 e processos locais separados. Controle de saída do navegador e barreira no Worker exercitados. A verificação de firewall de saída do ambiente do piloto continua aberta. |

## Runbook e rollback

Para a prévia, crie um checkout do commit de referência, instale pelo lockfile e construa o frontend e o Worker. Use uma configuração Wrangler separada com a entrada apps/api/src/index.ts, os ativos apps/web/dist e um D1 vazio exclusivamente local. Configure APP_ENV=staging, WEB_ORIGIN no mesmo endereço loopback de acesso e ENTERPRISE_DEMO=true. Aplique migrações somente com --local. Carregue dados sintéticos, usuários descartáveis e o segredo local do limitador. Execute wrangler dev --local com --ip 127.0.0.1 e persistência segregada. Use um perfil de navegador com tráfego externo bloqueado. O laboratório de engenharia tem outro D1 e habilita apenas prévias escolhidas, sem credenciais de provedores.

Para interromper a prévia, encerre o processo local e mantenha o banco sintético para revisão. Em futuro piloto autorizado, suspenda egress e produtores, preserve fila, eventos e reservas incertas e selecione a versão anterior compatível com o schema. Antes de trocar o banco, restaure um snapshot em isolamento, verifique integridade, chaves estrangeiras, revisões, isolamento, filas e saldos. Qualquer restauração sobre banco compartilhado requer quiescência e tratamento explícito das gravações posteriores ao snapshot. O RPO/RTO e o responsável pela decisão devem constar no plano aprovado.

## Arquivos e dossiê

- apps/api/src/executive-demo.ts, rota principal, tipos e Shield isolam entradas HTTP, cron e filas. apps/api/test/executive-demo.test.ts valida a política no servidor.
- Apps Web, navegação, Shell, dashboard, monitoramento, casos, incidentes e Sentinel delimitam o perfil RC1 e apresentam a procedência sintética.
- package-lock.json atualiza as dependências de desenvolvimento conforme a auditoria.
- Os arquivos dossier-*.json e resultados do verificador associam cada evidência a SHA-256 e ao commit de referência. A contagem final de P0/P1 permanece sem atestado independente.

Para reproduzir a verificação, mantenha o pacote verificado fora do checkout. Execute release_gate.py --verify-bundle e depois release_gate.py --repo apontando para o checkout limpo do commit de referência, com --profile RC1, RC2 ou GA, --dossier correspondente e --evidence apontando para esta pasta de evidências. Os registros usam os estados observados e deixam revisores em branco até que uma pessoa independente registre o aceite.

[Desktop](evidence/desktop.png) · [Mobile](evidence/mobile.png) · [Login](evidence/login.png).
