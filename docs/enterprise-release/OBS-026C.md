# OBS-026C · Carga histórica e ativação interna

Registro histórico. A OBS-026D substituiu a exigência geral de conciliação prévia para novas despesas com orçamento mensal vigente. A OBS-027B autoriza especificamente a recuperação histórica limitada. Consulte [OBS-026D](OBS-026D.md) e [OBS-027B](OBS-027B.md).

Verificação em 4 de dezembro de 2026. A versão do Worker `9ec2316e-b8e5-4787-8b4c-5d53eed46ffc` foi publicada a partir do commit `cf52afe19d4068c3641ebf8807c130dea7488a4b`. A migração `0034_bootstrap_origin.sql` já estava aplicada. Os agendamentos do Worker foram preservados e o agendamento de coleta permanece bloqueado pela configuração.

## Dados em produção

| Conjunto | Evidência após a carga |
| --- | --- |
| Fontes | 101 no catálogo, zero ativas, mais dois registros preservados como excluídos |
| Termos | 260 ativos |
| Menções | 1.268 importadas, com 796 classificações concluídas e 472 falhas históricas |
| Casos | 284 casos e 579 vínculos com menções |
| Memory | Zero documentos. A instalação de origem não contém o acervo do módulo |
| Incidentes operacionais | Zero incidentes importados |

A última captura do acervo é de 13 de outubro de 2026 às 06h07, horário de Brasília. O processo preservou datas, identificadores de origem e vínculos, sem transferir credenciais, sessões ou objetos de armazenamento. A reaplicação foi validada no D1 local. A verificação de chaves estrangeiras em produção retornou zero violações. Os dados do cliente e os inventários da carga permanecem fora do repositório.

## Capacidades e limites verificados

| Módulo | Resultado |
| --- | --- |
| Shield, Command Center e BI | Sessão autenticada usada para validar o Nexus e as configurações de IA. As rotas públicas /, /bi e /api/health responderam 200 e a consulta de menções sem sessão retornou 401 |
| Nexus | A janela histórica de 90 dias analisou 120 menções classificadas e exibiu 86 relações entre menções distantes até 48 horas. A interface sinalizou limite de candidatos e da amostra, com 116 textos lidos parcialmente. As relações exigem revisão |
| Radar | A configuração interna está disponível. Sete de oito URLs candidatas responderam 200. O feed Somos Notícia retornou RSS com itens. A rota /feed/ verificada de Riachaonet retornou 404. A verificação HTTP não executou coletas do Observa. Zero novas coletas |
| Sentinel | A varredura interna registrou checkpoint em produção. O histórico não disparou alertas automaticamente. O fluxo volta a considerar os casos quando atualizados localmente |
| Memory, Semantic, AI Core e Copilot | Memory está acessível sem acervo. Semantic, AI Core e Copilot seguem desabilitados. Zero documentos, embeddings e consultas reais do Copilot nesta execução |
| OpenAI | Em nova verificação, a OpenAI aceitou a credencial criptografada e confirmou o modelo configurado no catálogo. O teste consultou metadados, sem enviar conteúdo ou executar inferência |
| Editor | Interface interna disponível. Geração externa desabilitada. Zero minutas produzidas nesta execução |
| Voice e Radio Capture | Desabilitados. Zero capturas e transcrições. Infraestrutura, direitos de captação e limites financeiros carecem de homologação |
| Atlas | Módulo interno disponível sob as permissões do tenant. Áreas e concessões continuam condicionadas ao cadastro autorizado |
| Response e Institutional | Leitura interna disponível. Escrita em produção segue desabilitada e sem homologação nesta execução |
| Forecast | Restrito ao modo de avaliação em paralelo. Séries operacionais ainda insuficientes para ativação |
| Piloto e Customer Success | Preparação e onboarding administrativos disponíveis. A execução segue condicionada à aprovação RC2 e ao aceite do cliente |

A correção do catálogo foi publicada no Worker `13e6e92e-5289-45b2-b7c0-bafe9a00c7b4` a partir de `d34baf2`. O teste autenticado encontrou `gpt-5.4-mini-2026-03-17`, `text-embedding-3-small` e `gpt-transcribe` entre os modelos disponíveis. O Worker trata redirecionamentos explicitamente e rejeita caracteres incompatíveis com o cabeçalho HTTP. Passaram 159 testes da API, 93 do Web, typecheck e build. As políticas financeiras continuam bloqueando novas reservas.

## Controle financeiro

O proprietário determinou que novas reservas e operações pagas permanecessem bloqueadas. Realizado, comprometido, infraestrutura acumulada e cobranças incertas seguem sem conciliação. A taxa de planejamento não equivale a uma cotação operacional aprovada. Nenhuma despesa desconhecida foi lançada como zero. A execução registrou zero novos envios medidos e não iniciou chamadas pagas. A liquidação com provedor ficou pendente em produção. Os valores individuais, comprovantes e dados de negociação permanecem fora deste relatório.

Para retomar a homologação, registre comprovantes, datas, valores realizados, comprometidos e incertos no [Controle financeiro](https://observa.fabioservio.workers.dev/#/visao-executiva?painel=finops). Registre a taxa BRL/USD aprovada e o intervalo de vigência junto das políticas por tenant e serviço. Use [Configurações de IA](https://observa.fabioservio.workers.dev/#/configuracoes) para verificar o acesso ao catálogo e [Fontes](https://observa.fabioservio.workers.dev/#/fontes) para revisar escopo e cadência antes da coleta.

## QA e reversão

Passaram typecheck, build, dry-run do Worker, 159 testes da API, 93 do Web, 38 do Sentinel em Python e 31 do onboarding. O teste do Nexus também validou a janela de 90 dias com segregação entre organizações. O ensaio D1 local reproduziu contagens, vínculos e reaplicação idempotente. A versão anterior está no histórico do Worker e existe um ponto de recuperação D1 antes da carga. Para uma reversão de dados, restaure primeiro em um banco separado e compare o estado. Uma restauração integral sobre produção pode descartar gravações posteriores ao ponto.

**Resultado operacional.** Histórico autorizado e análise interna em produção. Coleta contínua, inferência externa, rádio e piloto permanecem sem liberação operacional.
