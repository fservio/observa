# OBS-018 · Observa Response

## Resultado e base

**GO para revisão técnica e prévia local. NO-GO operacional.** A OBS-009 permanece em NO-GO. A branch parte de c392a45, ponta da revisão da OBS-017 com as entregas anteriores encadeadas. As quatro variáveis Response ficam em false nas configurações Wrangler. A leitura fora do loopback exige staging e aprovação explícita. A versão entregue aceita alterações somente na prévia local, com a flag de escrita explícita. A operação dos módulos de casos e incidentes conserva seus contratos. [Relatório OBS-009](integration-gate/RELEASE-REPORT.md) · [Base OBS-017](https://github.com/fservio/observa/pull/18).

## Arquitetura

A rota /#/response integra a Application Shell e o Design System. Cada organização pode criar uma sala por incidente autorizado. A sala passa por rascunho, atividade, aprovação de encerramento e encerramento. A reabertura inicia outro ciclo e exige justificativa. Tarefas têm responsáveis autorizados, reatribuição, conclusão e cancelamento justificado. O Action Tracker apresenta os prazos internos no horário de Fortaleza e diferencia atrasos, conclusões e cancelamentos. A cronologia preserva revisões, responsáveis e referências. Uma revisão pós-crise pode ser registrada em cada ciclo encerrado.

A solicitação de encerramento exige resolução confirmada no incidente vinculado e tratamento de todas as tarefas. A aprovação independente revalida a evidência. O evento de fechamento registra o encerramento administrativo da sala. O estado operacional continua sob controle do módulo de incidentes.

| Integração | Fonte e limite |
| --- | --- |
| Radar | Manifestações registradas e vinculadas ao incidente no território autorizado. |
| Voice | Contagem territorial de trechos revisados por humano nos últimos sete dias, dentro da vigência e da participação na fonte. |
| Nexus e Atlas | Relações autorizadas na janela territorial de sete dias, município oficial e concessões vigentes. A proximidade não constitui vínculo operacional. |
| Sentinel | Alertas abertos de casos canônicos ligados ao incidente na área autorizada. |
| Forecast | Sinal territorial de investigação, quando há projeção admissível e dados operacionais. A confirmação continua no módulo de incidentes. |
| Memory | Referências autorizadas, com versão atual aprovada, origem e vigência. |
| Copilot | Acesso ao módulo autorizado para análise humana. O Response não encaminha notas automaticamente nem chama modelos. |
| Editor | Minutas aprovadas com referências autorizadas, incluindo vínculo ao mesmo incidente. |
| Shield | Sessão, organização, proteção de origem, limite de requisições, autorização por objeto e auditoria. |

O catálogo de playbooks indexa versões aprovadas do Memory em seis categorias. Abastecimento, qualidade da água, esgoto, faturamento, obras e comunicação aparecem com estado vazio até que existam protocolos aprovados e cadastrados. Cada vínculo exige versão, categoria e referência de aprovação. O acesso herda vigência e escopo do Memory. Os arquivos recebidos não incluíam protocolos institucionais aprovados. O provisionamento dos vínculos continua administrativo, por processo controlado de dados.

## Autorizações

A sessão autenticada determina organização e usuário. Todo perfil precisa de concessão territorial vigente no Atlas e de acesso histórico à data de criação do incidente. As permissões abaixo também exigem que o estado da sala permita a ação. O perfil de administrador não concede acesso entre organizações.

| Perfil | Leitura dentro do escopo | Coordenar | Contribuir | Aprovar encerramento |
| --- | --- | --- | --- | --- |
| Administrador da plataforma | Sim | Sim | Sim | Com permissão de aprovação e independência |
| Administrador da organização | Sim | Sim | Sim | Com permissão de aprovação e independência |
| Operador | Sim | Sim | Sim | — |
| Técnico | Sim | — | Registrar decisões e concluir tarefas próprias | — |
| Diretor | Sim | — | — | Com permissão de aprovação e independência |

O titular novo de uma tarefa precisa estar ativo, pertencer à organização, ter papel de contribuição e acesso territorial à sala. A consulta limita o contexto ao município congelado na abertura. A mudança do território do incidente bloqueia o acesso à sala anterior até a organização resolver o escopo. Uma ocorrência que abranja municípios distintos requer incidentes e autorizações apropriados. Esta entrega evita agregar ou compartilhar automaticamente históricos territoriais.

## Evidência de atomicidade

O motor reconstrói o estado a partir do histórico imutável. O serviço valida a transição e passa a revisão esperada à persistência. O mesmo INSERT SELECT que grava o evento revalida sessão, usuário, organização, concessão territorial, incidente, versão esperada, papel e permissão, autor da solicitação anterior, responsável e conjunto de referências vigente. Uma alteração concorrente no histórico invalida a revisão esperada. A gravação do evento e a auditoria condicionada ao resultado ficam no mesmo batch transacional do D1. O relógio da operação é do servidor.

Índices e gatilhos rejeitam segundo evento de abertura, sequência incompatível, chave de idempotência duplicada e tentativa de sobrescrever ou apagar histórico. A chave é limitada ao usuário e à organização, com hash do comando e da revisão. Repetições compatíveis recuperam o recibo somente enquanto ainda houver autorização. A API também limita tamanho de comandos, quantidade de tarefas e eventos e pagina a cronologia.

O teste de integração revoga a concessão imediatamente antes do batch, depois da primeira verificação. Em outra execução, atualiza a versão da evidência nesse intervalo. Os dois comandos falham e preservam o histórico. Os exercícios no Worker local complementam essa verificação. Duas aprovações concorrentes da mesma revisão produziram HTTP 201 e 409 em cada cenário, com um único evento gravado.

## Testes, exercício e desempenho

| Validação | Resultado |
| --- | --- |
| bash test-local.sh do pacote | 80 testes aprovados |
| npm ci | Instalação concluída. Auditoria sinalizou 3 vulnerabilidades moderadas e 4 altas no conjunto preexistente. |
| npm run typecheck | API e frontend aprovados |
| npm test | 141 testes de API e 93 de frontend aprovados |
| npm run build | Frontend e compilação de simulação do Worker aprovados |
| Lint | Sem script configurado |
| D1 | Instalação do zero, atualização de 0026 para 0027, reaplicação e restauração local aprovadas |
| Recuperação de dados | Snapshot local recuperado com 3 salas, 29 eventos e 29 registros de auditoria. Integridade aprovada e nenhuma violação de chave estrangeira. |
| Interface | Edge em 320, 390, 768, 1024 e 1440 px. Seleção e expansão por teclado, foco visível, layout sem rolagem horizontal da página, zoom de 200% no desktop e abertura de /bi. |
| Segurança | Autorização por objeto, isolamento de tenant, origem, sessão expirada, autoaprovação, revogação, evidência desatualizada, concorrência, repetição e reabertura cobertas na suíte local. |

Os roteiros sintéticos exercitaram interrupção no abastecimento, questionamento de faturamento e acesso com escopo diferente entre Teresina e Picos. Em cada cenário, a atribuição e a conclusão dentro do prazo ficaram rastreáveis. A coordenação teve a autoaprovação rejeitada. A segunda aprovação concorrente foi rejeitada. A evidência versionada, a decisão e a revisão pós-crise permaneceram no histórico após a reabertura. No cenário territorial, o técnico com acesso a Teresina não pôde consultar a sala de Picos nem receber tarefa nessa sala.

| Cenário | Ativar sala | Atribuir tarefa | Até a revisão pós-crise |
| --- | ---: | ---: | ---: |
| Abastecimento | 72,03 ms | 103,22 ms | 305,07 ms |
| Faturamento | 54,29 ms | 82,89 ms | 282,20 ms |
| Multiterritorial | 61,16 ms | 139,70 ms | 341,65 ms |

Os tempos são acumulados a partir da criação da sala e correspondem à execução automatizada do roteiro HTTP. A avaliação verificou rastreabilidade, responsabilidade, prazo e presença de referência vigente. A qualidade do julgamento humano, os tempos reais de atendimento e a conformidade regulatória exigem exercício com os responsáveis.

Nas 15 leituras após aquecimento, a mediana foi 34,28 ms e o p95 local, 46,55 ms. O chunk do Response, carregado por rota, pesa 5,24 kB de JavaScript e 0,75 kB de CSS em gzip. O Worker compilado mede 204,54 KiB em gzip. Houve zero chamadas pagas e US$ 0 em serviços externos. Latência, faturamento do D1 e desempenho sob carga em infraestrutura remota permanecem sem medição.

[Evidência do Worker](response/worker-metrics.json) · [Migração D1](response/d1-migration.json) · [Recuperação](response/response-backup.json) · [Teste no navegador](response/browser-results.json) · [Desktop](response/desktop.png) · [Mobile](response/mobile.png).

## Operação, retenção e rollback

O histórico de salas encerradas permanece acessível pela API por 180 dias após o último evento do ciclo concluído, conforme a autorização territorial. O append-only preserva a trilha física. Arquivamento, descarte auditável, prazo físico e exercício de recuperação em ambiente segregado precisam de política institucional antes da liberação. A política deve abranger cópias e backups. Anotações devem se limitar aos fatos e às ações necessários à coordenação.

Para reproduzir a prévia em uma instância isolada, execute as migrações com Wrangler usando --local e persistência separada. Configure APP_ENV=staging e WEB_ORIGIN em loopback, habilite RESPONSE_PREVIEW_ENABLED e RESPONSE_WRITE_ENABLED e atribua concessões Atlas aos usuários sintéticos. Faça login e acesse /#/response. A suíte apps/api/test/response.test.ts cria seus próprios dados temporários. Não use dados reais na prévia de teste.

Para interromper acesso, desabilite as flags Response e restaure o build anterior, preservando a migração aditiva e os eventos. Para recuperação, restaure uma cópia em ambiente isolado, execute verificações de integridade e chaves externas, compare salas, revisões e auditoria e comprove os escopos. Um ambiente compartilhado requer restauração coordenada para evitar perda de alterações dos demais módulos após o ponto de recuperação.

Para reavaliar o NO-GO, são necessárias a saída do Integration Gate, a aprovação dos protocolos e da retenção física, um exercício humano, validação com tecnologias assistivas e dados autorizados em staging, além de evidência de desempenho e custos em carga representativa.

## Arquivos

- apps/api/migrations/0027_response.sql, apps/api/src/response e apps/api/test/response.test.ts implementam persistência, engine, API, integrações e testes.
- apps/api/src/http.ts, index.ts, types.ts e shield/schemas.ts conectam proteção de origem, limites, flags e sessão ao Response.
- Os três arquivos de configuração Wrangler declaram as flags desabilitadas.
- apps/web/src/response integra Crisis Room, componentes e estilos. App.tsx, navigation.ts, shell e types.ts conectam rota, permissões e central de comandos.
- scripts/integration-gate/d1_local.py e docs/response registram a validação e os artefatos locais.
