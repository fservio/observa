# OBS-021 · Auditoria de integração e prontidão comercial

## Resumo executivo

Em 4 de dezembro de 2026, o GitHub registrava **16 PRs abertos, todos em rascunho, e cinco incorporados à main** antes do PR desta auditoria. O número aumentou em um em relação ao recorte do pacote porque a OBS-020 foi entregue no PR #21. A OBS-005 está na main. O PR #20 da OBS-019 reporta 241 testes. Esse número pertence àquele commit. A nova execução da OBS-021 confirmou 242 testes no candidato atual. A OBS-009 continua em NO-GO operacional.

A base escolhida foi a ponta do PR #21, c8aa4bf269c032f7b848d41a0c7d9469865fa7ab. Ela contém o produto da OBS-020 no commit d803ad988b6cbe3ba0e7a97c1f09ffe95cb1d521 e todo o histórico da main. A correção da associação acessível do campo de senha gerou o candidato **63074e803f6c478debe809b60efa818abc3186a0**. Os dossiês apontam para esse commit, validado em worktree limpa, independente e sem credenciais reais. Este relatório e as evidências são de um commit posterior de documentação. [PR OBS-019](https://github.com/fservio/observa/pull/20) · [PR OBS-020](https://github.com/fservio/observa/pull/21).

## Ancestralidade e PRs

main aponta para **b3a66ab74d05a394927b01f79c373f32ca73f193**, merge do PR #5. A contagem entre main e a ponta da OBS-020 era 0 commits exclusivos da main e 25 da candidata. Após a correção de login, ficou em 0 e 26. A própria main é o merge-base. Todos os heads listados pelo GitHub correspondem às refs remotas verificadas, e todos são ancestrais do candidato. Os PRs #1–#5 foram confirmados pelos commits de merge e seus segundos pais. Os PRs #6–#21 estavam CLEAN em relação às próprias bases e sem commits exclusivos na base de cada PR. Nenhum merge precisou ser executado. A consulta ao GitHub Actions retornou zero execuções no momento da auditoria.

**Mapa de PRs**

~~~text
main <- #1 OBS-001, #2 OBS-002, #3 OBS-003, #4 OBS-004, #5 OBS-005
main -> #6 Shield -> #7 Nexus -> #8 AI Core -> #9 Integration Gate
     -> #10 Radar -> #11 Memory -> #12 Atlas -> #13 Semantic
     -> #14 Copilot -> #15 Editor -> #16 Voice -> #17 Radio Capture
     -> #18 Forecast -> #19 Response -> #20 Institutional -> #21 Enterprise Release
     -> candidato OBS-021 63074e803f6c478debe809b60efa818abc3186a0
~~~

O arquivo Git contém todos os hashes completos, bases, pais, estados e caminhos alterados por PR. Executei o audit.py original da OBS-021, com o inventário fornecido, sobre a ponta da OBS-020 e sobre o candidato da OBS-021. Em ambos, o código de saída foi 0, os 20 heads do inventário estavam contidos e o auditor manteve NOT_APPROVED. O candidato amplia a base com a correção de dois arquivos de frontend. A análise estrutural confirma ancestralidade e marcadores rastreados. A cobertura funcional vem dos testes separados. [Git e diffs](evidence/git.json) · [SHAs do inventário](evidence/heads.json) · [Auditoria da OBS-020](evidence/structural-baseline.json) · [Auditoria do candidato](evidence/structural-candidate.json).

## Inventário funcional

O estado descreve a entrega e sua disponibilidade no escopo da auditoria. Nos módulos posteriores à base, acesso em prévia significa escopo local e flags explícitas. O RC1 mantém desabilitados os módulos fora do recorte executivo. A aprovação independente permanece pendente em todos os perfis de release. A disponibilidade comercial segue retida.

| OBS | PR | Estado | Verificação e limite |
| --- | --- | --- | --- |
| 001 · Navegação | #1 | Integrada | Rotas, sessão, menus e /bi verificados no candidato. |
| 002 · Design System | #2 | Integrada | Estilos compartilhados e semântica em uso. Contraste amostral e revisão assistiva pendente. |
| 003 · Application Shell | #3 | Integrada | Paleta de comandos, foco, navegação por teclado e menu móvel. |
| 004 · Command Center | #4 | Integrada | D1 sintético, filtros, indicadores, relatórios e marcadores de procedência. |
| 005 · Sentinel | #5 | Desabilitada no RC1 | Cron local produziu alertas segregados no ensaio de engenharia. |
| 006 · Shield | #6 | Integrada | Sessão, RBAC, origem, limites e contexto verificados localmente. Edge distribuído pendente. |
| 007 · Nexus | #7 | Desabilitada no RC1 | Fluxo local validado. Precisão e recall de 50% nas relações candidatas sintéticas. |
| 008 · AI Core | #8 | Parcialmente integrada | Evidências e ledger dos pilotos exercitados. Rotas legadas aguardam controle financeiro equivalente. |
| 009 · Integration Gate | #9 | Refatorada | Ferramentas e correções integradas. Nova execução automatizada aprovada e liberação operacional pendente. |
| 010 · Radar | #10 | Parcialmente integrada | Prévia e cobertura local. Coleta externa, licenças e autorização operacional pendentes. |
| 011 · Memory | #11 | Desabilitada no RC1 | Versão e ACL consumidas pelo Copilot, Editor e Institutional em engenharia local. |
| 012 · Atlas | #12 | Desabilitada no RC1 | Catálogo e ACL territorial exercitados. Concessões reais para piloto pendentes. |
| 013 · Semantic | #13 | Parcialmente integrada | Regressões lexical/híbrida na suíte. Avaliação real independente e egress pendentes. |
| 014 · Copilot | #14 | Parcialmente integrada | Evidência versionada e abstenção no Worker local. Provedor autorizado ainda sem avaliação real. |
| 015 · Editor | #15 | Desabilitada no RC1 | Revisão independente no cenário sintético e minuta reaproveitada no Response. |
| 016 · Voice | #16 | Parcialmente integrada | Segmento privado processado na fila local, com integridade, retenção e acesso revogado. Transcrição externa pendente. |
| 016B · Radio Capture | #17 | Parcialmente integrada | Ingestão de WAV, R2, fila e descarte local comprovados. Coletor Linux e operação distribuída pendentes. |
| 017 · Forecast | #18 | Parcialmente integrada | Séries, histórico e backtest sintético na suíte. Falta cobertura real e avaliação independente. |
| 018 · Response | #19 | Desabilitada no RC1 | Sala e encerramento independente exercitados localmente. Escrita operacional remota bloqueada. |
| 019 · Institutional | #20 | Desabilitada no RC1 | Reunião vinculada, evidências e compromisso registrados em engenharia. Coleta e egress bloqueados. |
| 020 · Enterprise Release | #21 | Parcialmente integrada | Demonstração isolada, relatórios e dossiês. Os gates de liberação seguem bloqueados. |

## QA, acessibilidade e limites

- Node 24.12.0. npm ci exit 0. O registry reportou zero vulnerabilidades conhecidas na instalação do lockfile.
- Typecheck, testes e build passaram na raiz e explicitamente nos dois workspaces. API com 149 testes em 42 arquivos e Web com 93 em 8 arquivos. As execuções repetidas não foram somadas. As saídas não registraram testes pulados e a busca por marcadores de skip, only e todo não encontrou ocorrências nas suítes. Nenhum script de lint foi declarado.
- A suíte Python da OBS-009 aprovou 12 testes. A OBS-021 executou 17, com 16 aprovações e erro Windows 1314 na criação do link simbólico de teste. Uma verificação complementar mostrou que a árvore de inventário ignora entradas Git do tipo link, sem alterar a suíte original. O coletor Python ficou bloqueado pela ausência de fcntl no Windows e do Docker Linux Engine. As suítes TypeScript de rádio, Voice e filas passaram.
- No D1 local, apliquei as 28 migrações do zero, atualizei um snapshot sintético de 0027 para 0028, reapliquei e restaurei. A integridade passou com zero violações de chaves estrangeiras. O backup do fluxo integrado preservou eventos de Response, decisão editorial e registros do Institutional.
- No Edge, cinco páginas da demo em cinco larguras de 320 a 1440 px, com login pelo formulário, campo de senha com nome exato, botão de visibilidade por teclado, atalhos, restauração de foco, menu mobile, PDF, CSV, zoom de 200% em relatórios e /bi. As capturas vêm do candidato com dados sintéticos. Contraste amostral do título do painel de 14,45:1. O teste humano com leitor de tela continua pendente.
- No terceiro Worker local, um WAV sintético de 15 segundos percorreu ingestão, persistência D1, R2 privado e fila até o Voice. O hash reproduzido coincidiu. Repetição idêntica manteve um registro, conflito e tenant incorreto foram recusados, e a rotação da identidade de teste bloqueou o token descartável anterior. A revogação retornou 404 no áudio e a rotina local registrou descarte. A liberação da captação Linux e dos ambientes Cloudflare distribuídos permanece pendente.
- O ensaio único de engenharia percorreu Radar, Nexus, cron Sentinel, evidência e abstenção no Copilot, aprovação independente no Editor, vínculo da minuta no Response e associação de reunião e compromisso no Institutional. Atlas, Forecast, egress, orçamento, concorrência e falhas permanecem cobertos pelas respectivas suítes locais. A qualidade de modelos reais segue sem medição. O AI Core correspondeu aos 96 resultados da partição sintética offline.

[QA e comandos](evidence/qa.json) · [D1](evidence/d1.json) · [Restauração](evidence/restored-flow.json) · [Navegador](evidence/browser.json) · [Fluxo integrado](evidence/engineering.json) · [Rádio](evidence/radio-metrics.json) · [Descarte de rádio](evidence/radio-state.json) · [Avaliação IA](evidence/ai-core.json).

## Segurança e permissões

| Perfil | RC1 · ler e exportar no tenant | RC1 · gravar operação, coletar ou chamar IA | Prévia de engenharia · capacidades condicionais |
| --- | --- | --- | --- |
| Administrador da plataforma | Sim | Bloqueado | Administração da organização e coordenação, sujeitas a sessão, tenant, objeto e concessão. |
| Administrador do tenant | Sim | Bloqueado | Administração local, coordenação, registro institucional e revisões autorizadas. |
| Técnico | Sim | Bloqueado | Contribuições de campo e conclusão de tarefas próprias onde previstas. |
| Diretor | Sim | Bloqueado | Leitura e aprovação independente conforme permissão e objeto. |
| Operador | Sim | Bloqueado | Tarefas, coordenação e minutas conforme o módulo, sujeito às regras de aprovação. |

Os testes de API usaram os cinco perfis e um segundo tenant. Os acessos entre tenants, contexto de aba incompatível e logout com origem indevida foram recusados. Houve isolamento em relatórios, cabeçalho no-store e revogação de sessão após logout. O recorte executivo bloqueou 23 rotas e operações fora do escopo por conta, além de bootstrap. As ações de autenticação foram permitidas. A validação de atomicidade das escritas de Response e Institutional continua na suíte. O teste local de rádio verifica credencial descartável, revogação e acesso ao armazenamento. Uma busca restrita a padrões de chaves privadas e tokens OpenAI no histórico Git retornou zero correspondências. Segredos de Cloudflare, outras famílias de credenciais e controles do edge precisam de revisão independente. [Permissões observadas](evidence/demo-access.json).

As correções de segregação, contexto de sessão, atribuição de filas e fallback de assets da OBS-009 estão presentes e passaram pelos testes aplicáveis. Corrigi agora o rótulo redundante no login. A OBS-009 não recebe aceite operacional com essa correção. Persistem os gates de leitor de tela, autorização de egress real, custo total, operação distribuída e sign-off. Os ensaios e a checagem do registry não constituem certificação de segurança. [Nova execução da OBS-009](evidence/obs009.json).

## Desempenho local e débitos priorizados

Depois de aquecimento e 15 leituras de cada endpoint, o p95 local foi de 18,78 ms no painel, 15,87 ms em menções, 18,74 ms em relatórios e 12,09 ms em incidentes. O WAV sintético teve ingestão de 104,62 ms e ficou disponível em 255,84 ms. As instâncias de teste não configuraram provedores externos e o custo de chamadas foi US$ 0. Carga distribuída, cobrança Cloudflare, custo de transcrição e custo integral da operação seguem sem estimativa observada. [Métricas](evidence/performance.json).

| Prioridade | Pendência que afeta a liberação |
| --- | --- |
| RC1 imediata | Revisão independente do candidato e do escopo. Ensaio manual de leitor de tela e contraste dos fluxos críticos. |
| RC2 alta | Fechar política de egress e budget das rotas legadas, com conciliação de reservas incertas. |
| RC2 alta | Validar edge, reprocessamento distribuído, ACK, DLQ, isolamento R2 e recuperação sob falha no ambiente de piloto. Homologar o coletor Linux e destinos autorizados. |
| RC2 alta | Formalizar fontes, licenças, permissões, retenção física, descarte e plano de piloto com os responsáveis. |
| GA alta | Avaliar IA e Forecast com dados autorizados, medir carga e RPO/RTO, reconciliar FinOps, obter revisão de segurança e aceite contratual. |

## Decisão por perfil e rollback

| Perfil | Evidência disponível | Recomendação |
| --- | --- | --- |
| RC1 | Fluxo executivo funcional em laboratório isolado, captura real do produto, exportações, segregação e controles de servidor. | **NO-GO formal.** Revisão independente e leitor de tela continuam pendentes. |
| RC2 | Exercícios integrados e restauração local, incluindo fila e R2 locais de rádio. | **NO-GO.** Falta comprovação distribuída, autorização operacional, egress e plano de piloto assinado. |
| GA | Evidências técnicas locais e dossiê com rastreabilidade por commit. | **NO-GO.** Falta validação independente, disponibilidade, desempenho, custo e aceite no escopo contratado. |

Os três dossiês foram processados pelo release_gate.py original da OBS-020. Bundle PASS, dossiês BLOCKED e release NOT_APPROVED, cada um com exit 1. A contagem independente de riscos abertos permanece sem atestado. Os arquivos listam o SHA-256 de cada evidência e a razão de cada gate pendente. [RC1](dossier-rc1.json) · [RC2](dossier-rc2.json) · [GA](dossier-ga.json) · [Saída do verificador](gate-results.json).

A correção desta sprint é de frontend e seu rollback de código pode voltar a c8aa4bf269c032f7b848d41a0c7d9469865fa7ab com o mesmo schema. Em eventual piloto autorizado, suspender egress e produtores e preservar trabalhos, anexos e reservas antes de restaurar código. Qualquer recuperação de dados deve usar cópia segregada e confirmar integridade, escopos e contagens antes de reabrir tráfego. O exercício ficou restrito a Workers e dados sintéticos locais. main, credenciais reais e recursos remotos permaneceram intocados.

[Desktop](evidence/desktop.png) · [Mobile](evidence/mobile.png) · [Login](evidence/login.png).
