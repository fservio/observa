# OBS-005 · Observa Sentinel

Esta branch parte do commit `520845a` do PR #4, que contém o Command Center. O PR do Sentinel tem a branch da OBS-004 como base para manter a revisão separada. Depois da integração da OBS-004, a base do PR do Sentinel deve apontar para `main`.

## Alertas e processamento

A migração `0015_sentinel.sql` cria episódios de alerta, reconhecimentos individuais e o horário da última varredura bem-sucedida. Cada varredura fecha condições que deixaram de valer, abre as novas e atualiza a leitura em uma transação por organização. A restrição parcial UNIQUE permite um episódio ativo por caso e condição. Uma nova ocorrência após fechamento abre outro episódio e preserva o anterior.

- Casos abertos P1/P2 e primeira resposta próxima do prazo (30 min) ou vencida são as condições iniciais. Reconhecimento não modifica o caso. Reabertura não reinicia o SLA.
- `groupedPressureStats` usa reclamações relevantes, localização identificada, autores e fontes distintos, janelas móveis de 1h, 2h, 6h e histórico de 30 dias. `calculatePressure` aplica os limiares e a relação com o volume histórico. A pressão gravada no caso não acompanha esse recálculo à medida que a janela avança.
- A condição de pressão gravada exige `APP_ENV=staging` e `SENTINEL_RECORDED_PRESSURE_ENABLED=true`, além de última menção válida nas últimas 6h. Ela aparece como sinal preliminar, sem confirmação operacional. A flag fica desligada por padrão e não habilita essa regra em produção. Para evolução, reutilize o cálculo vigente e valide volumes e estabilidade do sinal em staging antes de liberar essa condição.
- `SENTINEL_ENABLED=false` é o padrão. O perfil separado `wrangler.sentinel.staging.jsonc` contém o cron de cinco em cinco minutos e um ID placeholder exclusivo. A agenda de produção ficou intacta. O Sentinel usa seu próprio `waitUntil` e pode rodar com `COLLECTION_ENABLED=false`. O mesmo cron preserva a semântica anterior de recuperação de filas quando a coleta está habilitada.
- A tela de histórico não faz parte desta sprint. Condições que surgem e desaparecem entre varreduras podem não ser detectadas.

## Segurança e experiência de uso

As rotas usam a sessão cookie existente e consultam autorização atual no banco. Administradores de plataforma, administradores da organização e diretores consultam o próprio tenant. Operadores e técnicos consultam apenas casos atualmente atribuídos a eles. O reconhecimento é gravado para o usuário autenticado e não pode ser enviado em nome de outro usuário. A identidade esperada na consulta apenas detecta troca da sessão no navegador. Ela não concede acesso.

Requisições de escrita exigem `Origin` igual a `WEB_ORIGIN`. Origens explícitas divergentes são recusadas também na leitura. Respostas de dados e erros usam `no-store`. O alerta persiste referências ao caso e o mínimo de evidência para a condição, sem duplicar o conteúdo de menções, contatos ou credenciais. Logs de execução registram agregados e duração, sem IDs, títulos ou dados de usuários.

O sino, o Command Center e a central consomem uma leitura compartilhada por instância autenticada. A consulta atualiza a cada 30 s com a página visível e depois de reconhecer um alerta. Falhas de rede mantêm a última leitura com aviso e suprimem o contador. Sessão inválida ou tenant divergente descarta os alertas. A demonstração não consulta nem mostra alertas. O diálogo suporta teclado, Escape e retorno de foco. O roteador atual abre a página de casos, mas não possui rota para um ID de caso. A central não oferece um link que possa abrir o caso incorreto.

## Validação e custo

A migração do pacote usava seis ramos em um SELECT composto. O SQLite local comum aceitava, mas o D1 local rejeitava. A view foi reescrita com regras em VALUES. O D1 aplicou as 15 migrações em um banco local isolado. O plano de execução de candidatos usa o índice existente `idx_cases_tenant_status`.

- 37 testes Python rodaram com `python -m unittest discover -s tests -v`. No Windows, o alias `python3` apontava para a Microsoft Store. O teste concorrente usa duas conexões SQLite independentes.
- Instalação pelo lockfile, typecheck, 174 testes Vitest e build passaram. Não há script de lint. O cron foi invocado por Wrangler local, incluindo seis invocações simultâneas, sem duplicação. Nenhuma linha foi criada em `collection_runs` ou `work_jobs`.
- A API foi exercitada no Worker local para os cinco perfis, cruzamento de organizações, atribuição, origem inválida, sessão expirada, reconhecimento individual e repetição de reconhecimento.
- O teste local usou dois tenants e quatro casos. A primeira varredura escreveu seis episódios, com 55 linhas lidas e 34 gravadas segundo o D1, incluindo índices. As varreduras seguintes leram 88 e gravaram 2 linhas cada para os checkpoints. Duração registrada de 13 a 42 ms por invocação concorrente. Mediana do inbox de 15,7 ms e p95 amostral de 32,2 ms em 24 requisições locais. Essas medições não estimam latência ou capacidade de produção.

Cada cron executa uma leitura de tenants e um lote de três instruções por tenant. A frequência configurada implica 288 invocações por dia em staging habilitado. Uma aba visível contínua consulta até 120 vezes por hora no intervalo regular, além de abertura de sessão, retorno à aba e reconhecimento. Cada consulta inclui a sessão e um lote de três instruções. O D1 contabiliza linhas lidas, gravadas e armazenamento. Workers contabiliza invocações e CPU conforme o plano. Monitore as métricas de linhas e duração por varredura antes de escalar. Redimensione a frequência ou particione a varredura por tenant se o volume se aproximar dos limites. [Preços e métricas do D1](https://developers.cloudflare.com/d1/platform/pricing/)

## Reproduzir o staging local

A partir de apps/api, depois de compilar o frontend na raiz:

```sh
npx wrangler d1 migrations apply observa-sentinel-staging --config wrangler.sentinel.staging.jsonc --local --persist-to .wrangler/sentinel-qa
npx wrangler dev --config wrangler.sentinel.staging.jsonc --local --test-scheduled --ip 127.0.0.1 --port 8789 --persist-to .wrangler/sentinel-qa --var SENTINEL_ENABLED:true
```

Use contas e casos de teste locais. Acione o cron configurado pelo Local Explorer ou pela [rota local de cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/#use-an-http-request). O Wrangler local não executa os crons automaticamente. O teste no Chrome cobriu 320, 390, 768, 1024 e 1440 px, Escape, restauração de foco, consulta compartilhada, reconhecimento, falha de rede, expiração, BI e logout. As capturas foram feitas no staging local com dados de teste identificados.

## Rollback e envio externo futuro

Para suspender, defina `SENTINEL_ENABLED=false` e aguarde a próxima publicação autorizada. Remova apenas cron dedicado, se não for compartilhado. Se precisar reverter código, restaure a versão anterior do Worker e frontend. Mantenha as tabelas aditivas e faça backup antes de qualquer retirada futura; apagar a migração não é rollback do histórico.

Uma futura outbox deve persistir a intenção de entrega na mesma transação do episódio, com organização, episódio, canal e destinatário autorizado como chave idempotente. Um despachante separado publica para uma fila dedicada, e o consumidor valida autorização, preferências e versão do episódio antes de enviar. Registre tentativa, horário, resultado e identificador do provedor. Use backoff com limite, DLQ para falhas permanentes, deduplicação de callbacks e política de retenção. O reconhecimento humano continua separado de qualquer recibo de entrega. Esta sprint não registra intenções de envio nem chama WhatsApp ou e-mail.
