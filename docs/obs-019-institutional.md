# OBS-019 · Observa Institutional

## Resultado e base

**GO para revisão técnica e prévia local. NO-GO operacional.** A branch feat/obs-019-institutional descende diretamente de 98450fb, ponta do PR da OBS-018. O histórico da base contém as entregas anteriores. A OBS-009 segue em NO-GO. A disponibilidade e a escrita do Institutional exigem staging em loopback e flags explícitas. As quatro flags ficam em false nas configurações. A sprint não executou deploy, merge, migração remota, alteração de credenciais nem chamadas pagas. [Integration Gate](integration-gate/RELEASE-REPORT.md) · [Base OBS-018](https://github.com/fservio/observa/pull/19).

## Arquitetura e escopo

O Institutional Command Center em /#/institutional usa a Application Shell e o Design System. A consulta filtra por município e instituição, e a agenda também aceita intervalo de datas. O módulo separa indicadores da consulta de métricas de cobertura. As datas são apresentadas no horário de Fortaleza.

- O diretório guarda categoria, competência, vigência, referência e relações documentadas entre instituições no mesmo município. O vínculo territorial vem da concessão Atlas. A instalação entrega o cadastro vazio e não mantém perfis pessoais de representantes.
- Atos têm identidade estável por instituição, categoria e número, com versões imutáveis. Publicação, etapa observada, disponibilidade e vigência documentada são campos distintos. Uma norma decorrente de proposição usa identidade própria e vínculo documentado. Alterações e revogações também são registrados com referência. O usuário registra o que consta nos documentos e mantém a responsabilidade pela interpretação jurídica.
- Reuniões preservam estado, intervalo, referência da ata ou documento e vínculo opcional a um incidente autorizado. Reuniões canceladas permanecem visíveis na agenda. Os comandos ficam restritos ao registro interno.
- Compromissos documentam responsável, origem, prazo interno opcional e reunião, quando aplicável. Conclusão, cancelamento e reabertura exigem justificativa e referência. Reabertura preserva responsável e prazo. A consulta distingue falta de prazo de prazo vencido.
- O briefing institucional sintetiza determinísticamente os atos, reuniões e compromissos autorizados. Cada item conserva a referência. O Copilot oferece acesso a essa leitura sem encaminhar conteúdo ao provedor.

A migração 0028 cria o histórico versionado do diretório, o histórico de compromissos e uma visão do estado atual. As referências vêm do Memory e do escopo Atlas, reutilizando a validação de evidências do Editor. A leitura seleciona a última revisão antes de aplicar sua validade. Uma revisão do catálogo arquivada, expirada ou com fonte revogada sai da visão operacional. O histórico pode mostrar uma fonte substituída quando o usuário ainda tem acesso ao documento, ao território e à versão atual aprovada. Uma fonte substituída não pode autorizar novas gravações. Uma justificativa histórica perde visibilidade quando sua referência deixa de ser acessível.

| Integração | Entrega |
| --- | --- |
| Radar | Consulta ao catálogo de quatro fontes oficiais candidatas e acesso à cobertura autorizada no Radar. O conector e o agendamento seguem pendentes de aprovação. |
| Atlas | Catálogo municipal, concessão vigente, início de visibilidade histórica e acesso ao recorte territorial. |
| Memory | Referência aprovada, localizador, versão e link para o documento autorizado. |
| Nexus | Contagem de relações territoriais candidatas em sete dias e indicação de amostra parcial, quando disponível. |
| Sentinel | Contagem de alertas abertos de casos associados a incidentes vinculados a reuniões autorizadas. |
| Response | Acesso direto à sala ativa vinculada à reunião, sujeito à autorização e disponibilidade do Response. |
| Copilot | Acesso ao briefing determinístico com as referências autorizadas do próprio Institutional. |
| Editor | Acesso ao fluxo existente de minutas e reutilização da visão de evidências. A associação direta de uma minuta a um registro institucional fica pendente. |
| Shield | Sessão, proteção de origem, escopo, permissões, limites de requisições e trilha de auditoria. |

## Autorizações e atomicidade

Todo perfil está sujeito à sessão, ao tenant, à concessão territorial e ao acesso à referência documental e ao objeto. A identidade da sessão é a autoridade. Um identificador de tenant enviado pelo navegador não define a gravação.

| Perfil | Ler no escopo | Cadastrar e versionar | Criar, cancelar ou reabrir compromisso | Concluir compromisso |
| --- | --- | --- | --- | --- |
| Administrador da plataforma | Sim | Sim | Sim | Sim |
| Administrador da organização | Sim | Sim | Sim | Sim |
| Operador | Sim | — | — | Somente o próprio |
| Técnico | Sim | — | — | Somente o próprio |
| Diretor | Sim | — | — | — |

O serviço valida a transição a partir do histórico e da sequência esperada. O INSERT SELECT revalida a sessão, o tenant, o perfil, o município, a instituição, a reunião, o responsável elegível e as versões atuais das fontes no mesmo comando D1 que grava o evento. A sequência esperada impede a perda de alterações concorrentes. A auditoria condicional ao sucesso é escrita no mesmo batch transacional. Chave persistente por autor e organização e hash do comando permitem retornar um recibo em repetição compatível. Gatilhos bloqueiam atualização, exclusão, substituição e reordenação dos eventos. O banco também confere correspondência entre colunas e conteúdo canônico.

Os testes revogaram individualmente sessão, concessão territorial, responsável e evidência após a validação inicial, imediatamente antes do batch. Cada operação falhou sem gravar evento ou auditoria adicionais. O teste no Worker local enviou duas conclusões concorrentes da mesma revisão. Apenas uma gravou, com respostas 201 e 409. A validação também cobriu isolamento entre organizações, chave repetida, histórico de versões, revogação e substituição de referência, bloqueio de mudança da categoria do ato, arquivo lógico e reuniões canceladas no pacote.

## Fontes oficiais validadas para consulta

| Fonte | O que foi verificado | Situação para coleta |
| --- | --- | --- |
| [Diário Oficial do Piauí](https://www.diario.pi.gov.br/doe/) | Catálogo por edição, número e data no índice consultado. O órgão responsável confirma o portal oficial. A abertura direta pela ferramenta foi inconclusiva. [SEGOV](https://www.segov.pi.gov.br/governo-lanca-diario-oficial-do-estado-eletronico-mais-agil-e-facil-de-pesquisar) | Interface automatizada, permissões e limites pendentes. |
| [SAPL ALEPI](https://sapl.al.pi.leg.br/) | Seções distintas de matérias legislativas e normas aprovadas para consulta. [Ajuda do SAPL](https://sapl.al.pi.leg.br/sistema/ajuda/consultas) | A menção à licença do software SAPL não comprova licença de reutilização do conteúdo. Autorização e limites do conector pendentes. |
| [Câmara Municipal de Teresina](https://www.teresina.pi.leg.br/) | Agenda pública, competências e acesso à produção legislativa. | O rodapé reserva direitos. Permissões de reutilização e limites de coleta pendentes. |
| [Legislação da PGE do Piauí](https://www.pge.pi.gov.br/legislacao/) | Índice departamental e acesso ao projeto Legibus para consulta a atos normativos. | Permissões de reutilização, acesso automatizado e limites pendentes. |

O cadastro versionado source-candidates.json mantém as quatro fontes como candidatas desabilitadas. A verificação conferiu a procedência e as interfaces públicas disponíveis. O teste não mediu disponibilidade contínua, completude, licenciamento de republicação ou vazão de coleta.

## Testes e medidas

| Verificação | Resultado |
| --- | --- |
| bash test-local.sh | 55 testes Node e 13 SQLite aprovados |
| npm ci | 137 pacotes instalados. Auditoria sinalizou 3 vulnerabilidades moderadas e 4 altas nas dependências preexistentes. |
| npm run typecheck | API e frontend aprovados |
| npm test | 148 testes da API e 93 do frontend aprovados |
| npm run build | Worker em simulação e frontend aprovados |
| Lint | Sem script de lint configurado |
| D1 | Instalação do zero, migração 0027 → 0028, reaplicação e recuperação aprovadas |
| Recuperação de dados | Snapshot recuperado com integridade aprovada, zero violações de chave estrangeira, quatro revisões, três eventos de compromisso e sete registros de auditoria |
| Navegador | Edge em 320, 390, 768, 1024 e 1440 px, sem transbordamento horizontal da página. Seleção e histórico por teclado, agenda, compromissos, fontes, zoom 200% no desktop, briefing via Copilot e abertura de /bi. |

O exercício local registrou uma reunião realizada, uma proposição publicada em sua segunda versão e um compromisso interno vencido, concluído e reaberto. Os quatro registros correntes tinham referência autorizada verificável pelo sistema. A proposição conservou sua categoria e nenhuma vigência jurídica foi inferida. Os tempos acumulados foram 122,90 ms para registrar a reunião, 215,96 ms para versionar a proposição, 362,12 ms até atribuir o compromisso e 488,98 ms até concluir e reabrir. Esses tempos medem o fluxo HTTP automatizado, sem espera ou deliberação humana.

Nas 15 leituras após aquecimento, a mediana foi 56,37 ms e o p95 local, 78,94 ms. O Worker compilado mede 214,45 KiB em gzip, ante 204,54 KiB na OBS-018. A rota é carregada sob demanda e adiciona 6,39 kB de JavaScript e 0,60 kB de CSS em gzip. O exercício realizou zero chamadas externas, com US$ 0 em serviços externos. O faturamento do D1 e a latência sob carga remota permanecem sem medição.

[Desktop](institutional/desktop.png) · [Mobile](institutional/mobile.png) · [Métricas](institutional/worker-metrics.json) · [Migração D1](institutional/d1-migration.json) · [Recuperação](institutional/backup-results.json) · [Navegador](institutional/browser-results.json).

## Segurança operacional, limitações e rollback

- A retenção online mostra compromissos concluídos ou cancelados por 180 dias após o último evento. Registros administrativos suportam validade e arquivo lógico. A trilha física permanece imutável. O descarte físico e a retenção de backups precisam de procedimento institucional auditado antes da liberação.
- O piloto usa um município por registro, limita a consulta operacional a 150 itens por conjunto e sinaliza quando há resultado parcial. As revisões e os eventos têm histórico paginado, com limites de 250 revisões, 1.000 eventos e 512 KiB por compromisso. A reatribuição e a alteração de prazo em compromissos já criados permanecem pendentes.
- Agenda e diretório trabalham com registros documentados inseridos por pessoas autorizadas. Conectores Radar, cobertura oficial, validação jurídica externa, suporte do AI Core para o novo contexto institucional e revisão humana com tecnologias assistivas continuam pendentes. O módulo opera sem egress de IA mesmo com tentativa de alterar a flag.
- Para prévia isolada, aplique a migração com Wrangler no modo local, use WEB_ORIGIN em loopback e habilite explicitamente INSTITUTIONAL_ENABLED e INSTITUTIONAL_WRITE_ENABLED. Conceda um município Atlas e um documento institucional aprovado e ligado ao mesmo município por usuário. Utilize dados de teste no exercício.
- Para rollback, desabilite as flags e restaure o build anterior. Preserve a migração aditiva e o histórico. Se houver recuperação de dados, restaure primeiro em ambiente segregado, valide integridade e chaves, compare revisões e auditoria e confirme os escopos. Uma restauração sobre o D1 compartilhado exige coordenação para preservar alterações legítimas dos outros módulos.
- A passagem a GO requer encerramento dos bloqueios da OBS-009, exercício humano com dados autorizados, política de descarte, revisão de segurança e acessibilidade e aprovação de conectores e do contrato de processamento externo antes de qualquer egress.

## Arquivos

- apps/api/migrations/0028_institutional.sql cria o histórico e as restrições. apps/api/src/institutional concentra engine, serviço, validação, repositório, rotas e catálogo.
- apps/api/src/index.ts, http.ts, types.ts, shield/schemas.ts e os três arquivos Wrangler integram sessão, origem, payload e flags.
- apps/web/src/institutional implementa o Command Center. App.tsx, navegação, Shell, Copilot e Response conectam a rota e os atalhos condicionados a permissões.
- Os testes do Institutional e do registro de comandos, o script local de recuperação e os artefatos em docs/institutional documentam a validação.
