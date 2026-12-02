# OBS-014 · Observa Copilot

## Decisão de entrega

**NO-GO operacional.** Implementação e prévia local concluídas sobre a base OBS-013 (`5a8fd38`), que contém as entregas OBS-001 a OBS-013. A OBS-009 continua em NO-GO. Os três arquivos Wrangler desabilitam o Copilot, a prévia, a autorização de envio e o gate de liberação. O código só permite prévia em staging com origem de loopback e só admite geração em staging, sujeita à aprovação de liberação e às políticas efetivas de cada organização. A sprint não aplicou migração remota, não modificou credenciais e não publicou versão. [Integration Gate](integration-gate/RELEASE-REPORT.md) · [Base OBS-013](https://github.com/fservio/observa/pull/13).

## Arquitetura e integrações

A rota `/#/copilot` usa a Application Shell, os tokens do Design System e o cliente HTTP autenticado. `GET /api/copilot/options` fornece as especializações e os municípios permitidos pela sessão. `POST /api/copilot/ask` valida origem, tamanho em até 8 KiB, revisão de sessão, modo, código municipal e acesso ao objeto antes de ler os dados. Os modos são Executivo, Resposta a crises, Inteligência territorial, Conhecimento institucional e Editorial. Administradores podem acessar os cinco conforme política e escopo. Diretores têm executivo, territorial e conhecimento. Operadores têm crise, territorial, conhecimento e editorial. Técnicos têm crise, territorial e conhecimento. Nenhum indicador ou aceite de permissão vem do cliente.

| Módulo | Integração |
| --- | --- |
| Command Center e Atlas | Reuso da matriz e dos agregados municipais no recorte autorizado de sete dias civis completos em Fortaleza. Município identificado pelo código do catálogo oficial e pela concessão efetiva. Os totais não extrapolam a área autorizada. |
| Radar | Saúde atual das fontes configuradas, com ressalva sobre cobertura histórica. |
| Sentinel | Amostra de alertas registrados e pendentes. O texto informa o limite quando atingido e distingue alerta de confirmação operacional. |
| Nexus | Contagem de relações candidatas, com período e estado parcial quando aplicável. Relações exigem revisão. |
| Memory | Busca lexical nos documentos correntes e já autorizados, com versão, seção, vigência e vínculo territorial quando solicitado. Consulta traz referências selecionadas, sem pretensão de cobrir toda a biblioteca. |
| Semantic | Recuperação híbrida opcional, condicionada à política de busca e de envio externo, com contexto reidratado antes da geração. A consulta vetorial não é repetida nas revalidações. |
| Shield | Sessão autenticada no servidor, papéis, isolamento de organização, origem, limites distribuídos e auditoria. A interface recebe revisão derivada da sessão e das autorizações, sem receber o identificador da sessão. |
| AI Core | Gateway OBS-008 com escolha centralizada de modelo, teto compartilhado e validação de referências. O Copilot usa o tipo institucional já existente na base e acrescenta o tipo para registros observados, com exigência de correspondência literal. |

Fatos operacionais exigem mensagem pública aprovada, válida, atribuída a uma confirmação registrada e situada no escopo autorizado. Editorial exige pelo menos um fato aprovado. A interface conserva separadamente registros observados, referências institucionais, hipóteses, lacunas e minutas para revisão humana. Se faltarem evidências obrigatórias ou excederem o contexto disponível, a consulta se abstém. Sem geração, a prévia mostra somente evidências retornadas pelas consultas locais.

## Segurança, privacidade e FinOps

A migração aditiva `0022_copilot.sql` vincula a autorização de envio a uma organização, a uma especialização e a uma referência de aprovação. Registra idempotência por organização, usuário e nonce, com lease de até 120 segundos. O limite é de uma operação simultânea por usuário e duas por organização, além de dez solicitações por usuário em cinco minutos. O Gateway reserva o orçamento compartilhado antes da geração. Cobrança incerta mantém a reserva para conciliação pelas rotas existentes do AI Core, sem retentativa automática.

Evidências e permissões são verificadas novamente imediatamente antes do envio e antes de devolver a resposta. O cliente limpa a consulta quando muda a revisão, revalida ao retornar à janela e a cada 20 segundos. Dados já exibidos podem permanecer visíveis até essa verificação. A janela entre a última leitura de autorização e o início do transporte não é atômica, e revogação ou cancelamento da interface não desfazem um envio já iniciado. Cancelar interrompe a visualização da resposta. O módulo não armazena conversas. A auditoria contém identificador derivado, especialização, resultado e tempo, sem pergunta, resposta, credenciais ou citações.

Na geração, o Gateway recebe evidências autorizadas e campos de orientação controlados. A busca Semantic opcional pode transmitir a consulta normalizada somente sob sua autorização específica. O provedor recebe `store:false` e nenhuma ferramenta de ação. Trechos válidos comprovam correspondência literal. Suporte semântico, qualidade de recomendações e uso da minuta exigem revisão humana.

## Testes e medidas

| Verificação | Resultado |
| --- | --- |
| `bash test-local.sh` do pacote original | 47 testes passaram. O arquivo de referência ficou restrito ao pacote. |
| `npm ci`, `npm run typecheck`, `npm run build` | Concluídos. O repositório não expõe script lint. O npm ci sinalizou 7 achados de dependências, 3 moderados e 4 altos, sem mudança nos manifests ou no lockfile. |
| `npm test` | 121 testes na API e 92 no frontend. Casos integrados cobrem cinco perfis, rotação de sessão, escopo, expiração, revogação em trânsito, idempotência, conciliação e falhas de provedor controladas. |
| Wrangler e D1 local | 22 migrações aplicadas do zero. Atualização 21→22, reaplicação e atualização após restauração preservaram o registro de teste, com integridade SQLite e zero violações de chave estrangeira. A atualização local levou 2,308 s. |
| Concorrência D1 | 1 de 9 tentativas simultâneas obteve o mesmo lease na validação local. |
| Edge local | 320, 390, 768, 1024 e 1440 px, consulta por teclado, rótulos de formulário, zoom CSS de 200%, cancelamento visual e rota `/bi`. A verificação cobre esses fluxos, sem auditoria WCAG completa. |
| API local | p50 de 94,92 ms e p95 de 102,06 ms em 12 consultas autenticadas de evidências, com duas contas sintéticas. São latências do fluxo sem geração, sem extrapolação para a nuvem. |
| Bundle | Worker de 156,88 KiB gzip na base OBS-013 para 163,65 KiB (+6,77 KiB). Copilot carregado sob demanda, com 4,00 kB de JS e 0,69 kB de CSS gzip. |
| Custo medido | 0 chamadas externas e US$ 0 em provedores. Custo por tarefa com provedor, tokens e latência em staging remoto permanecem sem medição. |

### Avaliação analítica

As 16 consultas de calibração e as 120 de avaliação usaram registros sintéticos distintos, com períodos de 15/09/2026 e 26/11/2026. O ensaio mediu o contrato estrutural do Gateway com transporte controlado. As 15 citações literais válidas foram aceitas. Foram rejeitadas 15 versões inválidas, 15 citações inventadas e 15 conversões indevidas de registro em confirmação. Houve 30 abstenções frente a evidência ausente ou incompleta e 15 bloqueios por evidência de outra organização, sem envio nesses 45 casos. Nenhuma entrada maliciosa testada apareceu no payload de geração. O p95 do ensaio isolado foi 0,0724 ms. Em 15 casos, hipóteses devidamente rotuladas passaram pelo contrato estrutural apesar de a inferência não estar demonstrada pela fonte. Esse resultado mede a separação de categorias e explicita o limite da validação literal. A qualidade semântica e a qualidade das recomendações do modelo continuam sem avaliação com provedor autorizado.

### Evidências visuais

As capturas usam exclusivamente o Worker local e registros sintéticos identificados na interface. [Desktop em 1440 px](copilot/desktop.png) · [Mobile em 390 px](copilot/mobile.png) · [Medições locais](copilot/worker-metrics.json).

## Arquivos

- API nova em `apps/api/src/copilot/{access,engine,ledger,readers,route}.ts`, migração em `apps/api/migrations/0022_copilot.sql` e testes em `apps/api/test/copilot{,-eval}.test.ts`.
- Integrações da API em `auth.ts`, `http.ts`, `index.ts`, `types.ts`, `shield/schemas.ts`, `ai-core/core.ts`, `semantic/service.ts` e nos três arquivos Wrangler de `apps/api`.
- Interface em `apps/web/src/copilot/{CopilotWorkspace.tsx,copilot.css}`, com integração em `App.tsx`, `types.ts`, `ai-core-types.ts`, `pages/AICorePage.tsx`, `navigation.ts` e `shell/{ApplicationShell.tsx,commands.ts}`, além dos testes de navegação e comandos.
- Infraestrutura local em `scripts/integration-gate/d1_local.py`. Relatório e evidências em `docs/obs-014-copilot.md` e `docs/copilot/`.

## Rollback

Manter ou voltar as flags de liberação, Copilot, prévia e envio externo para false. Se houver necessidade de reversão de código, usar a versão anterior do Worker. Como a migração é aditiva, a versão anterior pode operar com essas tabelas presentes. Preservar registros de idempotência e reservas para conciliação. Caso se precise restaurar uma base de teste, usar a cópia validada antes da migração e verificar contagens, integridade e chaves estrangeiras antes de retomar o fluxo.
