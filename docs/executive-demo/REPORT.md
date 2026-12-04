# OBS-022 · Demonstração executiva integrada

## Entrega e decisão

A jornada guiada foi implementada no Observa React sobre a base OBS-021, commit fc2c6902c6d2a9272c96e9ac3119eeacb1c807a3. O candidato de produto é o commit d9e7a1b. No perfil autenticado de demonstração, abra **Visão executiva → Abrir jornada executiva**. O protótipo HTML recebido serviu de referência para a sequência. A tela usa a Shell, a sessão e os componentes do próprio produto.

**GO técnico para ensaio interno local. NO-GO formal para RC1.** A revisão independente, o teste manual com leitor de tela e o aceite humano seguem pendentes. RC2 e GA conservam os bloqueios da OBS-021. A execução ficou em ambiente local com dados descartáveis. [Base OBS-021](https://github.com/fservio/observa/pull/22).

## Escopo verificado

| Etapa | O que aparece | Origem e limite |
| --- | --- | --- |
| Visão executiva | Cenário de abastecimento e acesso ao painel | Painel real do Observa sobre D1 sintético. Sem previsão por falta de histórico comparável. |
| Radar e Voice | DEMO-E01 e DEMO-E02 com fonte e versão da amostra | Leitura autenticada no D1. DEMO-E02 é transcrição fictícia em texto. Radar, Nexus e Voice operacionais indisponíveis. |
| Copilot | Síntese predefinida quando as duas referências estão disponíveis | Texto preparado, com relatos, fatos desconhecidos e lacunas. Nenhum modelo ou serviço é acionado. |
| Response | Checklist em memória e acesso ao caso sintético DEMO-C01 | O caso pertence ao módulo existente. A sala operacional do Response e o encerramento ficam indisponíveis no RC1. |
| Editor | Minuta predefinida e checklist de discussão | A aprovação e a publicação ficam bloqueadas. O roteiro indica revisão independente no produto operacional. |
| Institutional | Agenda ilustrativa e compromisso DEMO-I01 | Exemplos escritos para o roteiro. Sem convite, registro operacional ou obrigação jurídica. |
| Valor e piloto | Definições de métricas e proposta de decisão | São critérios a pactuar. Ganhos, cobertura e custos operacionais continuam sem medição. |

Os checklists, a etapa atual e a abertura da síntese vivem apenas no estado da sessão de interface. Reiniciar ou recarregar a página limpa essas marcas. A fixture não é atualizada pelos passos do roteiro.

## Permissões e isolamento

| Perfil | Painel, jornada e exportações de leitura no próprio tenant | Operações, IA externa, captação, aprovação e publicação |
| --- | --- | --- |
| Administrador da plataforma | Permitidos | Bloqueados |
| Administrador do tenant | Permitidos | Bloqueados |
| Técnico | Permitidos | Bloqueados |
| Diretor | Permitidos | Bloqueados |
| Operador | Permitidos | Bloqueados |

O Worker exige staging em loopback e ENTERPRISE_DEMO=true. O endpoint de referências usa a identidade do Shield e cruza menção e fonte no mesmo tenant. O teste confirma 404 com a flag desligada. O segundo tenant recebe amostra indisponível, e a síntese fica inacessível sem as duas referências.

O gerador prepara um D1 separado e sintético, sem bindings de filas ou R2 e sem provedores configurados. A política do Worker bloqueia as rotas operacionais do RC1. O navegador de teste bloqueou destinos fora da origem local. Foram observadas zero tentativas externas pelo navegador e zero chamadas de provedores. A política de firewall da máquina de apresentação continua sujeita à TI.

## Validação

- npm ci aprovado em worktree isolada. Typecheck, build do frontend e build do Worker em simulação passaram. **243 testes** no candidato, 150 na API e 93 no frontend. O teste do endpoint inclui referência fora do escopo e seção desabilitada.
- Aplicadas 28 migrações no D1 local, seguidas pela carga sintética. As rotas autenticadas foram verificadas em seis contas de dois tenants e cinco perfis. O logout invalidou o acesso. Quatorze rotas e operações fora do escopo foram recusadas por conta no roteiro de regressão.
- Edge passou por sete etapas em 320, 390, 768, 1024 e 1440 px. Foram validados teclado, foco, reset, zoom de 200% nas sete etapas em desktop, link ao caso e proveniência da amostra. O contraste amostral do título foi de 14,45:1. A árvore de acessibilidade foi inspecionada. Teste humano com leitor de tela e contraste completo seguem pendentes.
- O Python deste ambiente não contém a biblioteca Playwright do teste do HTML original. Os 11 testes do HTML são os reportados no pacote. O ensaio acima é independente, com o produto compilado e Edge real.
- Foram executados G01 a G06 com o dossiê e o verificador original OBS-020 contra o checkout limpo do candidato. O verificador manteve o dossiê bloqueado. Nenhum revisor foi declarado sem aceite.

[Desktop](evidence/desktop.png) · [Mobile](evidence/mobile.png) · [Referências](evidence/evidence.png) · [Editor](evidence/editor.png) · [Testes de navegador e API](evidence/e2e.json) · [Dossiê RC1](dossier-rc1.json) · [Resultado do verificador](gate-result.json).

## Arquivos

- apps/web/src/executive-demo concentra a jornada React e seus estilos. App.tsx e DashboardPage acrescentam o acesso apenas no perfil executivo.
- apps/api/src/executive-demo.ts e index.ts aplicam o perímetro existente e servem as duas referências sintéticas. O teste de API cobre separação de tenant, flag e no-store.
- scripts/executive-demo/prepare.cjs prepara configuração isolada, fixture e contas descartáveis num diretório temporário.
- docs/executive-demo contém este relatório, o roteiro e o dossiê.

## Preparação local e reset

Após checkout do candidato e build, execute os comandos abaixo em PowerShell ou adapte as variáveis ao shell da máquina de apresentação. O preparado usa a porta 8823 e a instância possui credenciais descartáveis guardadas no arquivo accounts.json. A conta inicial é apresentacao@example.invalid. Mantenha esse arquivo no diretório local e evite projetá-lo durante o login.

~~~powershell
npm ci
npm run build
$demoDir = node scripts/executive-demo/prepare.cjs 8823
$demoConfig = Join-Path $demoDir 'wrangler.json'
$demoDB = Join-Path $demoDir 'd1'
$env:WRANGLER_SEND_METRICS = 'false'
node node_modules/wrangler/bin/wrangler.js d1 migrations apply DB --local --config $demoConfig --persist-to $demoDB
node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config $demoConfig --persist-to $demoDB --file (Join-Path $demoDir 'fixture.sql')
node node_modules/wrangler/bin/wrangler.js dev --local --ip 127.0.0.1 --port 8823 --config $demoConfig --persist-to $demoDB --env-file (Join-Path $demoDir 'local.env')
~~~

Execute em perfil sem segredos de produção e com rede de apresentação restrita ao loopback, conforme a política da TI. Acesse http://127.0.0.1:8823 e abra a jornada na Visão executiva. Para limpar apenas as marcações do roteiro, selecione Reiniciar demonstração. Para renovar o ambiente, encerre o Worker e rode o preparador novamente. Ele cria outro diretório, outro banco e contas novas. Para rollback de código, selecione a base OBS-021. A OBS-022 não altera o schema.
