# OBS-023 · AEGEA Pilot & Proof of Value

## Decisão

**GO técnico para ensaio local com dados sintéticos. NO-GO para RC2 operacional.** O painel autenticado, a medição semanal e a migração foram exercitados localmente. A autorização do cliente, a revisão independente e a operação real continuam pendentes. O candidato avaliado é 8e0bfb957c4cb559f83bb2af30ba7e556081da72.

- OBS-020, PR 21 em aberto. Verificador e critérios G01–G12 reaplicados ao candidato desta sprint. [OBS-020](https://github.com/fservio/observa/pull/21).
- OBS-021, PR 22 em aberto. O dossiê anterior mantinha RC2 e GA bloqueados. [OBS-021](https://github.com/fservio/observa/pull/22).
- OBS-022, PR 23 em aberto. O ensaio local da jornada executiva passou. O aceite RC1 continuava pendente. A base encadeada desta sprint é 0568fabe599a526c1d1c7ab3962ce6667dc25f5d. [OBS-022](https://github.com/fservio/observa/pull/23).

## Arquitetura e autorização

A configuração de 30 dias reserva Teresina urbana para ADT e Picos e Parnaíba para ADP. O D1 exige uma referência de perímetro e validação explícita do escopo de um caso antes de contabilizá-lo como verificado. Teresina rural ou uma ocorrência ambígua segue para revisão humana. O código IBGE sozinho é insuficiente. As páginas das operadoras sustentam o recorte proposto. O perímetro urbano e as responsabilidades operacionais dependem de confirmação contratual. [Águas de Teresina](https://www.aguasdeteresina.com.br/agua/), [Águas do Piauí](https://www.aguasdopiaui.com.br/quem-somos/), [Picos](https://www.aguasdopiaui.com.br/aguas-do-piaui-amplia-rede-em-picos-e-beneficia-cerca-de-250-familias-no-bairro-umari/), [Parnaíba](https://www.aguasdopiaui.com.br/operacao-b-r-o-bro-reforca-abastecimento-no-litoral-e-regiao-com-investimento-de-mais-r-15-milhao/).

O painel React, em **Visão executiva → Abrir painel do piloto**, consome GET /api/pilot/areas e GET /api/pilot/weekly. Roda em staging local com origem exata em loopback, flag PILOT_PREVIEW_ENABLED=true, coletas desligadas e somente planos sintéticos. A flag é falsa nas configurações versionadas. A configuração local dispensa credenciais externas, cron, produtores, filas e R2. Mesmo que se tente acionar cron, fila ou operação externa durante a prévia, o Worker impede processamento e mantém mensagens para retentativa. A navegação só oferece o painel após confirmação do backend.

A sessão Shield define a organização e o usuário. O SQL exige concessão Atlas vigente e recorte histórico aplicável para casos e medições. Referências são da mesma organização e área. Resultados e exportações usam a mesma resposta com no-store. Mudanças de sessão e revogação devolvem acesso indisponível. O serviço limita requisições pelo Shield.

| Perfil | Painel e exportação do próprio recorte concedido | Finanças do próprio tenant | Escrita, captação e chamadas pagas |
|---|---|---|---|
| Administrador da plataforma | Leitura | Leitura | Bloqueadas |
| Administrador do tenant | Leitura | Leitura | Bloqueadas |
| Diretor | Leitura | Leitura | Bloqueadas |
| Técnico | Leitura | Sem acesso | Bloqueadas |
| Operador | Leitura | Sem acesso | Bloqueadas |

O cadastro de fontes digitais consulta sources. O de rádio verifica Voice, Radio Directory, worker, vínculo territorial e vigência, sem abrir streams. O plano inteiro aceita até 30 fontes digitais e três rádios, uma em ADT e até duas em ADP, com 60 minutos por dia e até 22 dias por rádio. O indicador de cobertura por emissora é avaliado isoladamente. Latência de transcrição e WER exigem amostras revisadas. Retenção precisa de política assinada e teste de descarte em staging. A configuração de prévia deixa Forecast sem processamento, reservado a shadow mode no eventual piloto. Publicação, ações críticas autônomas e transmissões externas permanecem bloqueadas.

Acompanhamento de ocorrências usa contagens de casos existentes com escopo verificado ou em quarentena. A parte institucional mostra o KPI de compromissos revisados. O fluxo operacional de atribuir ocorrências, editar compromissos ou deliberar por meio do Response ou do Institutional depende da operação autorizada nos respectivos módulos.

## Protocolo de medição

- Antes de começar, congelar o recorte, método, janela de trabalho, amostragem e fonte de referência por tenant, território e tipo de dado. Registrar composição da baseline anterior e diferenças de esforço. Sem baseline comparável, ganho fica sem comprovação.
- A camada de medição recebe agregados revisados em carga controlada. Exige revisor distinto do executor, ativo, com perfil autorizado e concessão territorial. Revisões são anexadas à série, mantendo medida, período, versão e referência. A interface mostra numeradores, denominadores, amostras, exclusões, mediana e p95, quando aplicáveis. Uma série insuficiente não compensa a outra.
- Precisão e recall devem compartilhar corpus de validação, TP coerentes e revisão independente de positivos e negativos. Falta de valor permanece indisponível. Uma amostra mensal deve vir de revisão dos registros brutos ou desduplicados, sem média simples dos percentis semanais.
- Após cada semana, exportar o relatório do recorte e completar o checklist de incidentes, evidências, compromissos e custos. Após 30 dias, executar o verificador complementar com métricas reais agregadas e submeter a decisão aos responsáveis.
- Guardar dados de origem no ambiente autorizado do respectivo tenant. Manter no dossiê somente indicadores agregados e referências permitidas. Formatos CSV, metodologia, modelo semanal e avaliador estão em [instruments](instruments/).

## FinOps

| Item | Situação |
|---|---|
| Custo real do piloto | Indisponível. Zero chamadas pagas no ensaio local. |
| Realizado, comprometido e incerto | Uma posição por obrigação e tenant. A conversão de reserva em realizado mantém o mesmo identificador. A liquidação pode revelar excesso real, que bloqueia novas reservas. |
| Teto preliminar | R$ 400, condicionado a aprovação e saldo. O D1 limita a exposição agregada a este teto durante os 30 dias e exige subalocação por tenant. |
| Infraestrutura em seis meses | Limite de R$ 2.500 incluindo gastos anteriores reconciliados. Sem extrato reconciliado ou referência de aprovação, o registro de reservas é recusado. |
| Trava de chamadas em operação | Os produtores pagos ainda não estão ligados ao livro do piloto. Antes de qualquer piloto real, vincular o orçamento do AI Core e os produtores autorizados à mesma reserva. |

Os valores exibidos na captura são sintéticos. Um caso concorrente em duas conexões SQLite submeteu duas reservas de R$ 120 com saldo acumulado de R$ 200, aceitando uma e bloqueando a outra. O teste não mede concorrência no Cloudflare remoto. Toda reconciliação ou alteração da posição permanece em trilha. Ainda é preciso definir responsável financeiro, política cambial e rateio dos gastos anteriores.

## Quality Assurance

| Verificação | Evidência |
|---|---|
| Instalação e compilação | npm ci com lockfile limpo em worktree descartável, typecheck e build de API e Web aprovados. Scripts de lint ausentes. |
| Testes | 153 API e 93 Web, total de 246. Três testes novos da OBS-023. Os 26 testes do avaliador fornecido passaram em execução separada. |
| D1 | 29 migrações do zero, upgrade 28→29, reaplicação, restauração e novo upgrade. Registros sintéticos preservados, integridade ok e nenhuma violação de chave estrangeira. Upgrade local em 2,95 s. |
| E2E | Seis contas, dois tenants, cinco perfis. Verificações de sessão, 404 de outro tenant, no-store, acesso financeiro, revogação pelo logout e rotas operacionais recusadas. |
| Interface | Edge a 320, 390, 768, 1024 e 1440 px, sem rolagem horizontal, seleção e download por teclado, sem erro de página. Zoom 200% em desktop. Leitor de tela pendente. |
| Rede e desempenho | Zero requisições externas observadas no navegador. Consulta semanal local com mediana 19,1 ms e p95 22,4 ms em 15 amostras após aquecimento. Chunks sob demanda somam 9,8 kB sem gzip. Esses valores não representam carga, latência nem SLA de produção. |

[Desktop](evidence/desktop.png) · [Mobile](evidence/mobile.png) · [Build e testes](evidence/qa.json) · [Navegador e API](evidence/e2e.json) · [D1 e restauração](evidence/d1.json) · [Concorrência](evidence/concurrency.json).

## Gates RC2 e bloqueadores

| Gate | Evidência e pendência |
|---|---|
| G01 | Build e testes limpos. Revisão independente pendente. |
| G02 | Ancestralidade e contratos inspecionados. Disposição definitiva do escopo aguarda revisão. |
| G03 | Sessão, perfis, território, objetos e relatórios exercitados localmente. Filas e R2 distribuídos, não exercitados nesta sprint. |
| G04 | Prévia sintética isolada sem destinos externos observados. Validação independente do perímetro pendente. |
| G05 | Teclado, cinco resoluções e zoom verificados. Leitor de tela e aceite de UX pendentes. |
| G06 | Evidência local de flags e bloqueios. Plano de ativação por tenant sem aceite. |
| G07 | Migração, reaplicação e restauração locais verificadas. Revisão independente pendente. |
| G08 | Concorrência local do saldo exercitada. Integração de produtores e validação de ACK, reprocessamento e DLQ em staging pendentes. |
| G09 | Vigência e escopo exercitados na fixture. Fontes reais, política de retenção e autorização de processamento pendentes. |
| G10 | Prévia sem chamadas externas e trava do ledger exercitada. Integração das reservas com produtores pagos e revisão do egress pendentes. |
| G11 | Tempos de restauração e recuperação local registrados. Observabilidade, alertas e ensaio de parada do piloto em staging pendentes. |
| G12 | Plano, matriz e instrumentos disponíveis. Cliente, jurídico, financeiro e responsáveis operacionais ainda precisam assinar. |

Aprovar RC2 exige aceite humano, dossiê vinculado ao commit, revisão independente dos gates e resolução formal dos P0/P1. Somente depois executar a amostragem real e avaliar o valor. [Dossiê RC2](dossier-rc2.json) · [Verificação OBS-020](gate-result.json) · [Dossiê de valor sem resultados reais](value-dossier.json).

## Instalação local e rollback

Execute npm ci e npm run build no checkout. Rode node scripts/pilot/prepare.cjs 8825. O comando imprime o diretório temporário contendo wrangler.json, fixture.sql, local.env e accounts.json, exclusivo para QA. Use o mesmo endereço e um diretório de persistência exclusivo nos três comandos abaixo. Autentique no endereço de loopback com uma conta descartável de accounts.json.

    npx wrangler d1 migrations apply DB --local --config "$P/wrangler.json" --persist-to "$P/state"
    npx wrangler d1 execute DB --local --config "$P/wrangler.json" --persist-to "$P/state" --file "$P/fixture.sql"
    npx wrangler dev --local --ip 127.0.0.1 --port 8825 --config "$P/wrangler.json" --env-file "$P/local.env" --persist-to "$P/state"

Para interromper a prévia, encerre o Worker local. Retome o checkout 0568fabe599a526c1d1c7ab3962ce6667dc25f5d e, se precisar restaurar o banco de QA, use o snapshot verificado de 28 migrações. A migração 0029 acrescenta estruturas, então desligar a flag e voltar o código anterior dispensa remoção imediata de tabelas. Num piloto futuro, congelar produtores, revogar concessões pelo fluxo autorizado, preservar logs e reservas e restaurar a partir do backup aprovado. Excluir dados somente conforme política de retenção verificada.

## Arquivos

- apps/api/migrations/0029_pilot.sql cria planejamento, autorização por escopo, medições versionadas, trilha de auditoria e controles financeiros.
- apps/api/src/pilot implementa a API de prévia e os cálculos. index.ts, types.ts e os três arquivos Wrangler conectam o Shield, a flag e as travas de execução. apps/api/test/pilot.test.ts exercita os contratos.
- apps/web/src/pilot contém o painel e seus estilos. App.tsx, DashboardPage.tsx e types.ts integram o acesso pela Visão executiva.
- scripts/pilot/prepare.cjs gera a fixture isolada. scripts/integration-gate/d1_local.py verifica a nova migração.
- docs/pilot contém dossiês, capturas, instrumentos e resultados. Nenhuma organização, fonte ou cobrança real foi criada na execução.
