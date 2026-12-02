# OBS-006 · Observa Shield

A sprint adiciona controles na entrada da API, no login, no bootstrap e na aprovação dos rascunhos de IA. A base é o commit `b3a66ab` de `main`, com OBS-001 a OBS-005. A aplicação continua usando os mesmos hashes de senha, cookies e contratos de leitura. A migração `0016_shield.sql` acrescenta tabelas para contadores e inicialização.

## Modelagem de ameaças

| Ameaça | Controle implementado | Risco remanescente |
| --- | --- | --- |
| Gravação de outra origem, corpo inválido ou consumo excessivo na entrada | Origem exata nas gravações, CORS restrito, métodos explícitos, limites em bytes e esquemas por rota | XSS na origem autorizada exige controles próprios no frontend. Limites adicionais no edge reduzem tráfego antes do Worker. |
| Tentativas de senha e abuso de bootstrap | Janela de cinco minutos com 60 tentativas por IP para login, 12 por IP, organização e conta, e 3 por IP para bootstrap. Contadores atômicos e HMAC em D1. Bootstrap fechado por padrão e marcador persistente em transação | NAT pode atingir o limite agregado. IPs distribuídos e rotação de IPv6 exigem controles complementares. Uma falha de proteção devolve 503 no login. |
| Sessão expirada ou acesso após alteração de privilégio | Consulta de sessão, usuário, perfil e tenant a cada requisição. Logout apaga a sessão. Cookie inválido recebe 401. Cookie seguro em HTTPS de produção e de staging | Incidente de sessão roubada exige revogação administrativa e gestão de identidade. |
| Requisições entre organizações | Contexto do tenant vem da sessão. Casos, menções, incidentes, relatórios, Sentinel, credenciais e filas mantêm o escopo pela sessão ou registro do trabalho. Identificadores de tela `expectedTenant` e `expectedUser` servem para detectar mudança de sessão | Documentos ainda são área de interface sem API documental. Uma integração documental deverá autorizar metadados, blobs, índices vetoriais e links de exportação. |
| Instruções maliciosas em conteúdo coletado ou saída de IA fora do contrato | Conteúdo enquadrado como dados externos, esquemas estritos, ferramentas de geração desabilitadas, referências verificadas no tenant, aprovação humana com permissão e versões operacionais no banco | Uma referência válida só comprova que o registro existe e pertence ao escopo. A consistência factual do texto continua sujeita a revisão humana. A busca web de descoberta continua sendo um fluxo separado com acesso externo preexistente. |
| Vazamento por registros de falha | Eventos de segurança com campos permitidos, ID gerado pelo Worker e códigos. Auditoria funcional existente preservada. Falhas novas de classificação e fila registram mensagens fixas | Revisar a configuração da conta Cloudflare, políticas dos provedores e dados históricos. Avisos de coletores legados têm rotinas próprias de diagnóstico e requerem revisão adicional antes de política central de retenção. |

## Validação

- Pacote isolado com `bash test-local.sh`, 45 testes Node e 5 testes SQL.
- D1 local com as 16 migrações. Worker local com dados e segredos efêmeros. Bootstrap concorrente retornou 201 e 409. Em 14 logins concorrentes na mesma combinação de conta e IP, 12 retornaram 401 e 2 retornaram 429 com `Retry-After`. Outra conta na mesma rede conseguiu entrar.
- No Worker local, login, leitura autenticada do dashboard e logout responderam 200. A sessão revogada e o cookie malformado responderam 401. Origens inválidas responderam 403 e corpos inválidos ou acima do limite responderam 400 e 413. A rota `/bi` retornou o HTML da aplicação.
- O cron executado pelo Local Explorer removeu 4 de 4 contadores expirados e deixou zero execuções de coleta. [Documentação de Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- O repositório passou em `npm ci`, `npm run typecheck`, `npm test` (87 API, 89 web) e `npm run build`. O audit das dependências de produção retornou zero vulnerabilidades conhecidas. O projeto não possui script de lint.
- A suíte de integração verifica dois tenants, cinco papéis, indisponibilidade de D1, IPv6 normalizado, origem ausente, contexto de IA atribuído pelo servidor, referências externas, permissão humana e versões operacionais. As integrações de IA em teste são simuladas com conteúdo sintético.

## Custos e desempenho

As leituras da API não recebem consultas D1 adicionais pelo perímetro. O login usa um incremento para o IP e outro após validação do corpo para a combinação IP, tenant e e-mail. Bootstrap usa um incremento e transação apenas quando liberado. A limpeza horária usa o índice de expiração e remove até 1.000 linhas por execução. Medir o backlog de expirados e ajustar o lote ou a frequência se houver acúmulo. O ensaio de 14 requisições simultâneas levou 368 ms no ambiente local. A capacidade e a latência do D1 remoto dependem do volume e da região. A sprint mantém o teto da saída estruturada e a quantidade de chamadas a modelos.

## Ativação e rollback

1. Selecionar o Worker e banco exclusivos de staging. Fixar a origem HTTPS, confirmar que o tráfego chega pelo edge autorizado da Cloudflare e revisar Workers intermediários, hostname e disponibilidade da origem. Validar que o IP chega pela infraestrutura. Em subrequisições de Workers na mesma zona, a Cloudflare documenta que o valor pode refletir o cabeçalho do Worker intermediário. [Cabeçalhos HTTP da Cloudflare](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
2. Aplicar `0016_shield.sql` e confirmar índice e marcador para bancos com usuários. Provisionar `SHIELD_RATE_SECRET` com pelo menos 32 bytes aleatórios pelo gerenciador de segredos do ambiente. Manter `SHIELD_BOOTSTRAP_ENABLED=false` em instalações inicializadas. Em instalação nova, habilitar temporariamente por um canal autorizado e voltar a desabilitar após uso.
3. Verificar login de origens legítimas, logs, NAT, latência de D1, códigos 429 e 503, e execução do cron `17 * * * *` sem coletas. A validação desta entrega ocorreu no ambiente local.
4. Em caso de regressão, restaurar o último artefato aprovado e os triggers dessa versão. As tabelas adicionadas podem ficar no D1 e não exigem alteração de sessões, senhas ou registros de negócio. Preservar evidências de eventos e investigar a causa antes de reativar.

## Evolução enterprise

- **Identidade:** pilotar SSO com OIDC e MFA no provedor. Vincular emissor e sujeito a cada organização, validar concessões de perfil no servidor, proteger a conta de emergência e testar revogação antes de exigir SSO.
- **Edge:** avaliar WAF, Turnstile e proteção por prefixo IPv6 em staging. Dimensionar os limites com cenários de NAT corporativo e múltiplas contas para medir bloqueios indevidos.
- **Consumo de IA:** registrar uso por tenant, modelo e tarefa. Aplicar limites por janela, autorização de custo antes da chamada e alertas por aproximação do orçamento. Medir cobrança por tarefa de descoberta e geração separadamente.
- **LGPD:** documentar finalidade, acesso, descarte e papéis em conjunto com o encarregado. HMAC é pseudonimização. Proposta de retenção para avaliação do encarregado: contadores até a limpeza horária, eventos de segurança por 30 dias e auditoria funcional conforme matriz contratual e legal. Revisar o que o edge e os provedores coletam e retêm, restringir o acesso e validar a exclusão em backups e exportações.
