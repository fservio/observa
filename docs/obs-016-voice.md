# OBS-016 · Observa Voice

## Resultado

**GO para revisão e prévia local. NO-GO para operação.** A OBS-009 segue em NO-GO. A branch parte do commit `2054e1e`, a base de revisão da OBS-015, que incorpora as entregas OBS-001 a OBS-015. `VOICE_ENABLED`, `VOICE_AI_EGRESS_ENABLED`, `VOICE_RELEASE_APPROVED` e `VOICE_PREVIEW_ENABLED` ficam em false nos três arquivos Wrangler. A prévia exige staging em loopback e bloqueia envio externo. A sprint não publicou Worker, não fez merge, não mudou credenciais e não executou migrações remotas. [OBS-009](integration-gate/RELEASE-REPORT.md) · [OBS-015](https://github.com/fservio/observa/pull/15).

## Arquitetura, proveniência e interfaces

O Voice Intelligence Center (`/#/voice`) usa a shell e o Design System. O cadastro identifica emissora, programa, método e origem, município IBGE, autorização de uso, prazo de retenção, responsável pela revisão e aprovação separada de envio externo quando aplicável. Administração pode cadastrar, enviar arquivos em suas próprias fontes e revogá-las. A API exige titular e revisor distintos da mesma organização, com permissões territoriais. A indicação de transmissão pública autorizada é declaração do responsável e depende de conferência da documentação de direitos. O módulo não captura comunicações, não executa URLs e não identifica pessoas por voz.

`0024_voice.sql` cria fontes, gravações, segmentos, transcrições e o ledger de áudio. A ingestão valida WAV PCM canônico a 16 kHz, mono, 16 bits, até 600 segundos. O original autorizado é escrito em R2 privado após registro de ingestão no D1. A gravação só aparece como disponível depois de gravados o manifesto e seus segmentos. O identificador registra a origem e o horário de transmissão informado, quando verificado. Sem horário verificado, o valor permanece desconhecido. O manifesto conserva SHA-256 do original e de cada trecho e offsets em amostras. A busca por um intervalo com energia baixa usa os seis segundos anteriores ao ponto de corte de 60 s. O fallback conserva todas as amostras, com possibilidade de corte no meio de fala. Os segmentos são reconstruídos por ranges do original privado e seus hashes são verificados independentemente no processamento e ao servir áudio.

As filas do staging transportam apenas tipo, organização, gravação e offset do segmento. A chave persistente evita ingestão duplicada por fonte e hash e reserva duplicada por trecho. A escrita de reserva, a mudança de estado do segmento, a versão de transcrição e a disposição orçamentária são vinculadas em batches D1 conforme a fase. O Worker respeita a validade e as permissões do proprietário antes de processar, antes de enviar e dentro da escrita do resultado. O cron recupera despachos não concluídos. A configuração de staging encaminha falhas esgotadas para DLQ. Falha antes de reservar pode ser retentada. Um trabalho com reserva possivelmente enviada segue para conciliação, sem repetir o envio. A entrega na DLQ em ambiente distribuído continua pendente.

O player é servido por endpoint autenticado, com acesso por gravação e trecho, nova verificação depois da leitura do R2 e resposta sem cache. A revisão independente cria uma versão imutável e mantém o histórico até a retenção terminar. A pesquisa consulta a versão mais recente de cada trecho e a interface indica origem automática ou humana. Nenhuma saída fornece timestamps de palavras, identificação de falante ou confiança estimada. Temas lexicais são exibidos para conferência, inclusive quando uma negação acompanha a expressão. Não geram alertas.

## FinOps e provedor

O adaptador usa o endpoint multipart fixo da OpenAI, timeout de 30 s, limite de resposta e redirecionamento recusado. A configuração do servidor permite `gpt-transcribe`, recomendado para transcrição de arquivo no idioma original. O modelo tem tarifa pública de **US$ 0,0045 por minuto** na documentação consultada em 03/12/2026. O serviço aceita até 25 MB por arquivo. Os limites da aplicação são menores. O módulo não usa modelos legados descontinuados. [Guia de transcrição](https://developers.openai.com/api/docs/guides/speech-to-text) · [Modelo e preço](https://developers.openai.com/api/docs/models/gpt-transcribe).

O ledger registra duração em amostras, modalidade áudio em tabela própria, moeda USD e revisão do preço. A reserva usa minutos arredondados para cima e participa do mesmo teto diário por organização que AI Core, Copilot e Semantic. Não há contagem fictícia de tokens. O êxito da transcrição mantém um valor estimado até haver referência de cobrança individual. Cobrança incerta mantém a reserva, e a conciliação registra valor faturado, comprovante individual e responsável financeiro. A captura informa que se trata de arquivo fornecido. Processamento e armazenamento têm contadores operacionais separados de latência e bytes. Esses estágios não têm faturamento conciliado neste piloto. As rotas legadas que já estavam fora do ledger continuam fora do limite compartilhado.

## Autorização, integrações e retenção

| Perfil | Escopo |
| --- | --- |
| Administrador de plataforma | Cadastro, ingestão e revogação das próprias fontes com concessão territorial. Revisão quando designado e com aprovação habilitada. Conciliação financeira na própria organização quando habilitada. |
| Administrador da organização | Cadastro, ingestão e revogação das próprias fontes com concessão territorial. Revisão quando designado e com aprovação habilitada. |
| Diretor e técnico | Leitura e revisão das fontes designadas, dentro da área autorizada e com aprovação habilitada para a escrita. |
| Operador | Sem gestão ou revisão. Uma eventual atribuição de leitura anterior segue sujeita a sessão, escopo territorial e situação da fonte. |

A integração efetiva com Shield cobre sessão, origem, auditoria, rate limit e isolamento por tenant e objeto. O Atlas fornece a relação territorial e os limites históricos. A leitura de mídia, pesquisa e revisão usam autorização aplicada em SQL. As regras não confiam na organização indicada pelo cliente. A auditoria de mutações registra identificadores, contagem e versão sem transcrição ou conteúdo privado. A interface atualiza a autorização e o conteúdo periodicamente. Um trecho já carregado no navegador pode permanecer disponível até a atualização. A revogação não desfaz um envio à IA que já começou.

Para os módulos seguintes, a referência tem organização, fonte, gravação, trecho, hash, versão e intervalo. Radar deverá receber relatos revisados com a origem, sem criar confirmação. Nexus deverá usar relações candidatas, sem fusão automática. Semantic e Memory deverão revalidar vigência e permissão e descartar derivados quando o original for revogado. Copilot e Editor poderão receber referências revisadas explicitamente autorizadas, sempre como relato. Sentinel deverá exigir encaminhamento humano e sua própria regra de validação. Nenhum desses encaminhamentos está ativo nesta sprint.

O primeiro prazo entre vigência da fonte e retenção da gravação encerra o acesso. A revogação bloqueia acesso e a manutenção remove objeto privado e versões de texto, retendo identificadores e metadados necessários à rastreabilidade financeira. A restauração no mesmo ambiente deve reaplicar o estado de revogação antes de expor a mídia. A política de descarte de backups e reconciliação de objetos órfãos precisa de validação operacional avalizada antes de habilitar dados reais.

### Captura de streams e normalização

A avaliação de arquitetura favoreceu um serviço isolado e com recursos limitados para FFmpeg, com entrada por objeto temporário autorizado, processos sem rede, limites de CPU, memória, tempo e tamanho, lista restrita de protocolos locais e saída validada novamente pelo Worker. A ferramenta não estava instalada no ambiente de teste. A normalização não foi executada. A compatibilidade WebAssembly dos Workers não implica suporte direto ao binário ou às suas dependências. A futura captura por stream requer autorização específica, origem administrada por lista de permissão e controle de DNS, destinos, redirecionamentos e rede de saída antes de qualquer conector. [FFmpeg: protocolos](https://ffmpeg.org/ffmpeg-protocols.html) · [Workers: WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) · [Queues: limites](https://developers.cloudflare.com/queues/platform/limits/) · [R2: limites](https://developers.cloudflare.com/r2/platform/limits/).

## Verificação

| Ensaio | Resultado |
| --- | --- |
| Pacote e monorepo | `bash test-local.sh` passou 55 testes. `npm ci`, typecheck, build e 223 testes do monorepo passaram, 130 na API e 93 no frontend. O repositório não tem script lint. A instalação indicou sete achados no conjunto de dependências, sem alteração de versões ou lockfile. |
| D1, R2 e Queues locais | Migrações 23→24 em 2,448 s, reaplicação e restauração com integridade e zero violações de chaves. A ingestão guardou 1.984.044 bytes de uma amostra de 62 s. Dois segmentos foram validados pela fila e o player recuperou o hash esperado. |
| Concorrência, privacidade e provedor | O D1 aceitou uma de cinco revisões simultâneas no Worker local. Testes cobriram bloqueio entre organizações, autoria da revisão, origem recusada, R2 corrompido, deduplicação, orçamento compartilhado, cobrança incerta e revogação durante o transporte controlado. |
| Recuperação e retenção | Cópia conjunta de D1 e R2 com o Worker parado. O hash do trecho e duas versões revisadas foram preservados ao iniciar com a cópia. Revogação devolveu 404 e a manutenção removeu o objeto R2 e as versões de texto locais. |
| Interface | Edge em 320, 390, 768, 1024 e 1440 px, navegação por teclado, zoom CSS a 200%, metadados do player carregados e rota `/bi` aberta. Teste amostral, sem auditoria assistiva completa. |
| Latência local | 142,75 ms para o upload incluindo registro D1 e R2. Os dois segmentos foram validados em 252,82 ms desde o início do upload, incluindo consulta de estado. A leitura de detalhes teve p95 de 18,39 ms em 15 amostras autenticadas. |
| Bundle | Worker de 170,20 para 182,26 KiB gzip. O módulo de UI carregado sob demanda adicionou 4,99 kB de JS e 0,68 kB de CSS gzip. |
| Custo medido | Zero chamadas externas e US$ 0 de IA. Custos de operação em nuvem, custo por minuto real e tempo de revisão humana permanecem sem medida. |

[Desktop](voice/desktop.png) · [Mobile](voice/mobile.png) · [Medições locais](voice/worker-metrics.json) · [D1](voice/d1-migration.json) · [Backup e descarte](voice/voice-backup.json).

### Qualidade de transcrição

O áudio local contém tons e silêncio, sem fala, e as versões de revisão registram essa condição. Ele valida o fluxo, sem servir como medição de WER, recall, falsas ocorrências, negações ou topônimos. A transcrição automatizada foi exercitada com transporte controlado usando somente conteúdo sintético. O piloto com três emissoras e 60 minutos rotulados permanece pendente de gravações e autorização de envio. A avaliação deve comparar a saída com transcrições humanas independentes, classificar negações e ocorrências por trecho e medir terminologia regional, municípios, latência, custo faturado e tempo de revisão. WER de até 25% e recall a partir de 85% são metas para esse piloto.

## Arquivos e rollback

- API em `apps/api/src/voice/{access,engine,openai-provider,route,topics,wav,worker}.ts`, migração `0024_voice.sql` e testes em `apps/api/test/voice.test.ts`.
- Integração em `apps/api/src/index.ts`, `types.ts`, `shield/{perimeter,schemas}.ts`, nos ledgers de AI Core, Copilot e Semantic e nos três arquivos Wrangler.
- Interface em `apps/web/src/voice/{VoiceCenter.tsx,voice.css}`, integrada a `api.ts`, `App.tsx`, navegação e Application Shell.
- Evidências em `docs/voice/`. O verificador D1 de recuperação foi atualizado em `scripts/integration-gate/d1_local.py`.

Para rollback, desligar liberação, prévia e envio e manter o trabalho de retenção enquanto houver dados. Preservar tabelas aditivas, o ledger e a DLQ para conciliação. Antes de reativar gasto num Worker anterior que ainda não soma o ledger de áudio, considerar o saldo reservado e conciliado. Restaurar D1 e R2 do mesmo ponto de recuperação, validar hashes, vigências, revogações e histórico, e reabrir acesso apenas depois das verificações.
