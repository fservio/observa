# OBS-008 · Observa AI Core

O AI Core é um piloto de briefings internos e rascunhos editoriais. O commit base `dd859f7` contém o Nexus e herda OBS-001 a OBS-006. Nexus e Shield seguem em PRs separados. O piloto usa os dados operacionais existentes e mantém o histórico de despesas separado das rotinas antigas.

## Arquitetura e autorização

1. A Application Shell exibe AI Core em staging quando `AI_CORE_ENABLED=true` e a sessão tem perfil permitido. Cada organização precisa de habilitação explícita e orçamento diário. Os três perfis de geração são administrador de plataforma, administrador da organização e operador. A configuração e a conciliação são exclusivas do administrador de plataforma no tenant autenticado. A consulta financeira é restrita aos dois perfis administrativos.
2. Shield valida a origem, o esquema e o limite na entrada. O limite é de oito pedidos em cinco minutos por IP, tenant e usuário. O tenant e o ator vêm da sessão. Os campos de sessão enviados pelo navegador detectam troca de contexto. A chamada usa um identificador derivado de tenant, usuário e nonce e o D1 impede a reserva duplicada.
3. A recuperação usa a menção autorizada e o vínculo com incidente operacional confirmado, vigente e do mesmo município. Consulta o perfil vigente no banco e lê apenas a mensagem pública, os identificadores e o metadado de vigência. A versão une o número da revisão do incidente e o do vínculo. O ranking lexical usa o tema dentro do Observa. O provedor recebe uma instrução fixa para a tarefa, o trecho e os identificadores técnicos. Nomes e contatos estruturados, texto bruto da menção, fonte de confirmação e tema livre ficam fora do corpo externo. E-mails, documentos, telefones e links encontrados na mensagem pública recebem redução adicional. O filtro não identifica todos os dados pessoais em texto livre. A autorização de egress do piloto pressupõe mensagem pública revisada e habilitação expressa do administrador.
4. O transporte da OpenAI usa credenciais resolvidas por `resolveAIEnv`, URL fixa, Structured Outputs, `store:false`, sem ferramentas e com timeout de 45 s. A reserva ocorre antes da geração. O resultado passa por validação independente de esquema, ID, versão e citação literal. Um trecho só aparece como aprovado na origem quando reproduz integralmente a mensagem autorizada. Hipóteses e recomendações exigem revisão semântica. O servidor revalida sessão, política e versão após a geração e ao reabrir a fonte. O resultado fica apenas na sessão do navegador. O piloto não publica nem altera incidentes, casos ou alertas.

### RAG

A interface `Retrieval` separa o Gateway da origem do trecho. Uma futura busca vetorial pode recuperar candidatos, mas o adaptador deve reaplicar ACL por objeto, versão vigente, política de egress e exclusão de dados após a recuperação. Antes de indexar documentos, definir proveniência dos trechos, expiração, descarte, reindexação após revogação e isolamento de tenant nos índices, filas e caches.

## FinOps

A migração aditiva `0017_ai_core.sql` cria configuração por tenant e registros de reserva, cobrança, tokens e conciliação. O D1 reserva por instrução atômica, considerando saldo do dia UTC, configuração vigente e nonce único. O cálculo inicial usa bytes do envelope mais margem e teto da saída. A liquidação usa os tokens reportados e a tabela padrão em USD. Considera entrada à tarifa cheia mesmo quando pode haver cache. O valor é estimativa e pode exceder a reserva. Nesse caso, o excedente é registrado e reduz o saldo para novas execuções.

| Modelo com versão fixa | Entrada padrão por 1M | Saída padrão por 1M |
| --- | ---: | ---: |
| GPT-5.4 mini, `gpt-5.4-mini-2026-03-17` | US$ 0,75 | US$ 4,50 |
| GPT-5.5, `gpt-5.5-2026-04-23` | US$ 5,00 | US$ 30,00 |

Catálogo verificado em 02/12/2026 para serviço padrão. O Gateway rejeita liquidação automática quando o modelo ou a modalidade retornada difere do contratado. Validar disponibilidade no projeto e atualizar o catálogo antes de ativar outro modelo ou tarifa. [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [GPT-5.5](https://developers.openai.com/api/docs/models/gpt-5.5)

Quando há tokens válidos, recusas, resultados incompletos e saídas rejeitadas continuam contabilizados. Timeout, ausência de informação de uso e interrupção do Worker mantêm o compromisso até conciliação. A API financeira marca reservas abandonadas como desconhecidas depois de dois minutos e não as libera por prazo. `POST /api/ai-core/reconcile` exige valor e referência individual rastreável. Valida escopo, referência única no tenant e transição única. O administrador precisa de comprovante do provedor associado ao pedido, usando o ID da resposta quando disponível ou o ID enviado pelo cliente HTTP da OpenAI em conjunto com os dados do provedor. A API não consulta automaticamente a fatura nem valida a autenticidade do comprovante informado.

Comparar o agregado diário por projeto com o endpoint Costs da OpenAI, fora do Worker, com credenciais de auditoria próprias. Usar as diferenças para investigação, porque totais agregados não provam o valor de uma execução individual. Não usar a ausência de um lançamento como confirmação automática de custo zero. Classificação manual e por fila, redação institucional legada, teste de conexão e descoberta com busca web ainda passam por outros fluxos. O teto OBS-008 se aplica apenas às chamadas do piloto. [OpenAI Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)

## Testes e avaliação

- Pacote original com `bash test-local.sh`, 33 testes Node e 8 SQLite. No repositório, `npm ci`, `npm run typecheck`, `npm run build` e 184 testes (94 API, 90 web). O repositório não oferece script de lint.
- Worker e D1 locais com a migração 0017, dois tenants e cinco perfis. Na prova de concorrência pelo D1 local, 20 pedidos simultâneos fizeram duas reservas e recusaram 18 em 188,8 ms, sem passar por modelo externo. A concorrência multi-isolate e a latência no D1 remoto ainda precisam de validação.
- A suíte de integração testou egress mínimo, fonte expirada e desatualizada, ACL, nonce duplicado, extrapolação do orçamento, recusa, resposta incompleta, timeout e conciliação com referência individual. A chamada HTTP ao transporte do provedor foi substituída apenas nos testes automatizados.
- O conjunto reproduzível tem 192 consultas sintéticas, 96 de calibração e 96 de avaliação, com 24 acontecimentos e períodos disjuntos. Os 96 resultados de avaliação do contrato corresponderam às expectativas. Trechos inventados e referências de outro tenant foram rejeitados. Uma hipótese sem suporte semântico foi aceita com o rótulo de hipótese, mesmo citando um trecho existente. Qualidade editorial e resistência de um modelo real a instruções maliciosas ainda não foram medidas. [Avaliação reproduzível](../scripts/ai-core-evaluation.cjs) · [Métricas sintéticas](ai-core/metrics.json)
- Com 430 tokens de entrada e 120 de saída, exemplos calculados custam US$ 0,000863 no mini e US$ 0,005750 no GPT-5.5, arredondados para micros de dólar. O executor local de contrato teve p95 de 0,04 ms no ensaio. Esses valores não incluem rede, execução do provedor, fatura nem qualidade de resposta.
- Capturas em 1440 px e 390 px com o formulário conectado ao D1 de teste. Validação de teclado, erro de provedor não configurado e rota `/bi`. As capturas não mostram uma resposta gerada. [Desktop](ai-core/ai-core-desktop.png) · [Mobile](ai-core/ai-core-mobile.png)

### Como reproduzir a avaliação

```powershell
$qa = Join-Path $env:TEMP 'observa-ai-core-evaluation'
node node_modules/typescript/bin/tsc --strict --target ES2022 --module commonjs --lib ES2022,DOM --outDir "$qa/engine" apps/api/src/ai-core/core.ts
node scripts/ai-core-evaluation.cjs "$qa/engine/core.js" "$qa/results"
```

## Privacidade, riscos e rollback

O ledger e a auditoria da aplicação guardam identificadores, tokens, estado e duração, sem prompt integral, mensagem da fonte, resultado ou segredo. Definir retenção e acesso ao ledger com o encarregado da LGPD e o responsável financeiro. Preservar evidências de cobranças irresolvidas até conclusão e tratar IDs de atores como dados pessoais. `store:false` controla o armazenamento da resposta pela Responses API, mas o monitoramento padrão de abuso pode reter conteúdo por até 30 dias, sujeito às exceções do provedor. Revisar contrato e configurações antes de enviar dados reais. [OpenAI Data Controls](https://developers.openai.com/api/docs/guides/your-data)

Antes do piloto remoto, usar projeto autorizado com fonte sintética, orçamento limitado e preços verificados. Medir tokens, latência, latência de conciliação, precisão de citações e correção factual, abstenção em casos sem evidência, suporte semântico e qualidade editorial com revisão humana. Incluir variações adversariais com dados fictícios e situações críticas. A disponibilidade da configuração não autoriza publicar resultados.

Rollback por `AI_CORE_ENABLED=false` e, se necessário, restauração do artefato anterior. Manter 0017 e os registros financeiros para conciliação. O desligamento oculta a interface na próxima carga da sessão e bloqueia novas chamadas imediatamente. Monitorar operações iniciadas antes da mudança até verificar a situação da cobrança.
