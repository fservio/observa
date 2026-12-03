# OBS-015 · Observa Editor

## Resultado

**GO para revisão e prévia local. NO-GO para operação.** A OBS-009 segue em NO-GO. A branch foi empilhada sobre a base de revisão da OBS-014, no commit `2dd48d6`. A base contém as entregas OBS-001 a OBS-014, com a OBS-014 ainda em PR de rascunho. A aprovação de minutas assistidas permanece bloqueada. As flags do Editor e de envio externo ficam em false nos três arquivos Wrangler. A prévia requer staging em loopback. Nenhuma versão foi publicada, nenhuma credencial foi alterada e nenhuma migração foi aplicada remotamente. [Relatório da OBS-009](integration-gate/RELEASE-REPORT.md) · [PR da OBS-014](https://github.com/fservio/observa/pull/14).

## Implementação

O Content Studio (`/#/editor`) usa a Application Shell e o Design System. Lista minutas, filtra por situação e formato e permite editar texto, anexar evidências, comparar duas versões e consultar a decisão e o checklist de cada revisão. O Editor preserva nota, release, serviço, imprensa, perguntas e respostas, porta-voz, interno e crise. A revisão exige conferência de afirmações, validação operacional, privacidade, canal e incertezas. O texto da minuta é renderizado como texto. O módulo não oferece distribuição externa.

A API fica sob `/api/editor`. A sessão HTTP é validada no Shield e no D1. O cliente recebe uma revisão derivada do identificador de sessão e dos privilégios, sem token. Uma revisão otimista impede que duas edições concorrentes sejam gravadas sobre a mesma versão. A criação usa nonce, a edição usa versão esperada, e cada revisão aceita uma única decisão. A auditoria registra tipo de operação, objeto, versão e resultado. O corpo da minuta, o motivo de revisão e os trechos ficam nas tabelas editoriais, fora dos metadados da auditoria.

A migração `0023_editor.sql` integra as tabelas `editor_drafts`, `editor_revisions`, `editor_decisions` e `editor_seals`, com `editor_current` para a situação corrente. Chaves compostas restringem as referências de usuário ao mesmo tenant. Triggers protegem a sequência, a autoria independente, a decisão corrente e a imutabilidade. A autorização efetiva da sessão e do revisor, o estado da minuta, a vigência, a versão e o acesso às fontes são avaliados no próprio `INSERT … SELECT` da decisão. A auditoria da escrita faz parte do mesmo batch. Aprovação vale somente para a revisão atestada. O D1 revalida fontes e permissões no momento da leitura e oculta conteúdo, citações e motivo quando a evidência deixa de estar acessível. O histórico preserva metadados da decisão.

A busca manual usa fontes do Memory para referências institucionais e mensagens operacionais aprovadas com concessão territorial do Atlas. Uma minuta que contém apenas referência institucional pode ser editada e rejeitada. O gate atual de aprovação manual exige pelo menos uma evidência operacional vigente e todos os itens do checklist. Correspondência literal demonstra presença do trecho. Decidir se o texto inteiro é sustentado, preciso e apropriado exige avaliação humana.

## Matriz de autorização

| Perfil | Leitura de minutas | Criar, editar e retirar | Aprovar ou rejeitar |
| --- | --- | --- | --- |
| Administrador de plataforma | Somente autoria própria ou atribuição | Minutas próprias | Somente se designado, com `can_approve` e sem autoria |
| Administrador da organização | Somente autoria própria ou atribuição | Minutas próprias | Somente se designado, com `can_approve` e sem autoria |
| Diretor | Somente autoria anterior ou atribuição | Sem edição | Somente se designado, com `can_approve` e sem autoria |
| Operador | Somente autoria própria ou atribuição anterior | Minutas próprias | Sem decisão |
| Técnico | Somente autoria anterior ou atribuição anterior | Sem edição | Sem decisão |

A consulta de fontes usa a autorização individual do Memory ou Atlas. A designação de revisor é obrigatória e feita na criação, dentro da mesma organização. Esta versão não altera a designação depois da criação. Há até 50 revisões por minuta e a tela lista as 100 minutas mais recentes, informando quando a lista foi limitada. O rate limit de escrita e de busca é de 45 solicitações por cinco minutos por conta, organização e IP verificado. Geração também passa pelos limites do Copilot.

## IA, evidências e Brand Voice

A geração interna reutiliza a autorização do Copilot editorial, os modelos, o ledger compartilhado, o lease e a conciliação do AI Core. A entrada do navegador contém ação, revisão, município e nonce. A API rejeita resultados fornecidos pelo navegador. O pedido ao modelo usa o formato cadastrado e somente mensagens públicas operacionais vigentes, filtradas sob o escopo territorial do autor. Fontes alteradas, sem lastro ou com texto que não passa a minimização bloqueiam a inclusão na geração. O Editor grava citações e manifesto de contexto separados. O importador rejeita fontes de contexto sem citação e versões divergentes. Edições mantêm a linhagem e a origem assistida. A revisão ainda pode rejeitar uma versão assistida. O texto livre assistido depende de avaliação semântica independente, por isso a aprovação segue bloqueada.

A integração de Brand Voice começa pela busca autorizada no Memory. O desenho futuro deve selecionar, por instalação, versões vigentes e autorizadas de manuais, vocabulários, protocolos, posicionamentos anteriores e padrões por canal. A aplicação preserva a classificação institucional. Nenhuma diretriz de cliente foi criada ou aplicada nesta sprint.

## Retenção, revogação e riscos

A política da prévia restringe leitura e edição a 180 dias da criação e oferece retirada lógica por quem criou. O selo e os registros imutáveis preservam rastreabilidade. Eliminação física e tratamento de backups dependem de política aprovada e de fluxo segregado para retenção, bloqueio legal e descarte auditado. A retirada lógica não elimina a cópia persistida. Uma revogação individual de aprovação deve ser implementada como evento append-only vinculado à decisão, com motivo, responsável autorizado, auditoria e filtragem atômica da leitura. Até lá, alterar a fonte invalida o acesso ao conteúdo e uma nova versão encerra a aprovação corrente.

O frontend consulta novamente a sessão e a minuta no foco e a cada 20 segundos. Conteúdo já lido pode permanecer visível até essa atualização. A validação e a escrita de decisão manual são atômicas. A autorização anterior ao envio de IA ainda tem uma janela entre a última leitura e o transporte, e uma operação iniciada pode consumir a reserva mesmo se a resposta for bloqueada depois. Repetir o nonce não repete a geração. Cobranças incertas permanecem no ledger para conciliação.

## Verificação e desempenho

| Verificação | Resultado |
| --- | --- |
| Pacote original | `bash test-local.sh` passou 59 testes, 40 Node e 19 SQLite. No Windows, foi usado um shim local de python3 para o executável Python instalado. |
| Monorepo | `npm ci`, `npm run typecheck`, `npm test` e `npm run build` passaram. São 126 testes na API e 93 no frontend. O repo não expõe script lint. A instalação sinalizou 7 achados no conjunto de dependências, 3 moderados e 4 altos, sem mudança nas dependências ou no lockfile. |
| Worker e D1 local | 23 migrações do zero. Atualização 22→23 em 2,298 s, reaplicação e restauração confirmadas. Backup posterior preservou 2 minutas, 3 revisões e 1 decisão sintéticas, com zero violações referenciais. |
| Concorrência e autorização | D1 local aceitou 1 de 6 edições simultâneas e 1 de 6 decisões simultâneas. A suíte cobre os cinco perfis, expiração, troca de sessão, autoaprovação, leitura entre organizações, revogação entre a última leitura e o batch e aprovação obsoleta. |
| Interface | Edge em 320, 390, 768, 1024 e 1440 px, comparação de versões, teclado, zoom CSS de 200% e carregamento de `/bi`. A amostra de contraste dos quatro controles e textos avaliados ficou entre 6,24:1 e 15,83:1. A verificação não constitui auditoria WCAG integral. |
| Latência local | p50 de 27,39 ms e p95 de 36,82 ms em 15 leituras autenticadas de uma versão aprovada, após aquecimento. |
| Bundle | Worker de 163,65 KiB para 170,20 KiB gzip (+6,55 KiB). Content Studio carrega sob demanda com 4,63 kB de JavaScript e 0,75 kB de CSS gzip. |
| Custo | US$ 0 em serviços de IA e zero chamadas externas. O ensaio de geração usa transporte controlado, com registro de consumo sintético no ledger. Custo faturado e desempenho em staging remoto ainda não foram medidos. |

### Amostra editorial

A avaliação percorreu 64 minutas sintéticas, oito cenários por formato. Passaram as oito minutas cujo corpo repete a mensagem de referência vigente. Foram barradas oito citações inventadas e oito referências com versão obsoleta na gravação. Foram impedidas na aprovação oito minutas sem fontes, oito com fonte somente institucional, oito com checklist incompleto e oito com texto malicioso sem evidência. O revisor registrou oito rejeições previstas. Entre as oito aprovações de teste houve zero afirmações operacionais críticas sem lastro, por construção das amostras. O p95 da execução API/SQLite da amostra foi de 9,58 ms. O corpus mede a defesa estrutural. A clareza, a adequação editorial, o tratamento semântico de incertezas, a qualidade do texto assistido e o tempo humano de revisão ainda requerem avaliação humana independente.

[Desktop 1440 px](editor/desktop.png) · [Mobile 390 px](editor/mobile.png) · [Medições HTTP](editor/worker-metrics.json) · [Migração D1 local](editor/d1-migration.json) · [Verificação do backup editorial](editor/backup-editor.json).

## Arquivos

- `apps/api/src/editor/{engine,repository,route}.ts`, `apps/api/migrations/0023_editor.sql` e `apps/api/test/editor.test.ts`.
- `apps/api/src/{http,index,types}.ts`, `shield/{perimeter,schemas}.ts`, `copilot/{engine,route}.ts` e três configurações Wrangler.
- `apps/web/src/editor/{EditorWorkspace.tsx,editor.css}`, `App.tsx`, `types.ts`, `navigation{,.test}.ts` e `shell/{ApplicationShell.tsx,commands.ts,commands.test.ts}`.
- `scripts/integration-gate/d1_local.py`, este relatório e o diretório `docs/editor/`.

## Rollback

Desabilitar EDITOR_ENABLED, EDITOR_PREVIEW_ENABLED, EDITOR_RELEASE_APPROVED e EDITOR_AI_EGRESS_ENABLED. Reverter o Worker para a base OBS-014 se for preciso reverter código. Preservar as tabelas aditivas para auditoria e o ledger do AI Core para conciliação. Se a reversão exigir restaurar uma base de teste, usar um backup do mesmo ambiente e validar integridade, chaves estrangeiras, contagens de minutas, decisões e reservas antes de abrir acesso.
