# OBS-013 · Observa Semantic

**Decisão: NO-GO operacional.** A branch parte de `dc66331`, candidato OBS-012 que contém a sequência OBS-001 a OBS-012. A OBS-009 permanece em NO-GO. Os gates de segurança, FinOps, qualidade e validação com provedor autorizado continuam pendentes. As flags Semantic permanecem desabilitadas nos três arquivos Wrangler. A prévia local usa loopback e bloqueia envio externo. [OBS-012](https://github.com/fservio/observa/pull/12) · [OBS-009](integration-gate/RELEASE-REPORT.md)

## Arquitetura e integrações

- **Busca.** O Memory mantém sua busca lexical. O candidato vetorial é obtido em D1 a partir de todos os trechos elegíveis no recorte, inclusive os que não contêm as palavras pesquisadas. O piloto avalia até 200 candidatos, devolve até oito trechos e 24 KB e informa truncamento, cobertura e resultados omitidos. A similaridade de cosseno exige espaço compatível e usa limiar inicial de 0,55. A fusão por Reciprocal Rank Fusion usa `k=60`. A interface mostra posição relativa, origem e versão. A presença de resultado similar exige revisão da evidência.
- **Gateway.** O servidor resolve credenciais pelo mecanismo existente, valida política por organização e finalidade e minimiza dados evidentes como e-mail, links e números de contato. Confere a sessão, as permissões e a versão imediatamente antes de enviar. O endpoint fixo é `/v1/embeddings`, com timeout de 15 s, resposta limitada, validação de modelo, dimensão e consumo, sem retentativa automática. Há uma pequena janela entre a revalidação do banco e a transmissão. A minimização não estabelece anonimização. [Contrato OpenAI](https://developers.openai.com/api/reference/resources/embeddings/methods/create)
- **Persistência.** A migração aditiva `0021_semantic.sql` vincula vetores privados do D1 ao tenant, trecho, versão, modelo, revisão e dimensão. O SHA-256 inclui os identificadores e o texto minimizado efetivamente indexado. Vetores da consulta existem apenas em memória. A revogação da permissão individual bloqueia uso imediatamente. Revogação ou substituição documental, retirada de autorização de envio e desativação da política documental invalidam os vetores associados. Exclusões de trechos ou versões usam a chave estrangeira com cascata quando permitidas pelo Memory. Vetores vencidos não participam da leitura. O expurgo físico programado por prazo ainda depende da política de retenção.
- **Contabilidade.** Os embeddings têm tarefas de consulta e indexação distintas no ledger. AI Core e Semantic debitam o mesmo teto diário do tenant, com uma única reserva atômica por operação. Identidade e nonce identificam a consulta. A indexação usa a identidade do espaço e do conteúdo para evitar duplicidade mesmo com dois operadores ou nonces distintos. Falhas após início da transmissão mantêm valor reservado até conciliação individual. A conciliação impede reuso da referência nos dois ledgers. O escopo financeiro abrange AI Core OBS-008 e Semantic. Rotas legadas e outros produtos continuam fora desse teto.
- **AI Core.** O usuário opta pela recuperação híbrida. O adaptador exige cobertura vetorial completa no conjunto autorizado e revalida tipo, versão e conteúdo após a recuperação. A autorização é verificada de novo antes da geração e antes de devolver a resposta. O tipo `institutional_reference` permanece distinto de `approved_fact`, conforme OBS-011. A integração não transforma documentos institucionais em confirmação operacional.
- **Nexus, Radar e Atlas.** Nexus usa trigramas locais para sugerir pares candidatos no mesmo município e tema, dentro de 48 horas. A heurística de polaridade reduz algumas divergências de negação. O painel exige revisão humana e não altera casos. Radar acrescenta um modo de preparar consultas do catálogo usando o recorte Atlas, com consulta existente preservada e nenhum disparo automático. Atlas pode abrir a busca territorial pelo código IBGE. A busca exige vínculo municipal revisado, autorização da área e permissão documental vigente.

## Configuração e custos

O espaço inicial é `text-embedding-3-small`, revisão interna `memory-minimized-v1`, 768 dimensões. A revisão representa a versão do tratamento de texto e do índice. A configuração valida as dimensões de cada modelo. As tarifas de referência em 02/12/2026 são US$ 0,02 por milhão de tokens para `text-embedding-3-small` e US$ 0,13 para `text-embedding-3-large`, na modalidade padrão. Os máximos configurados são 1.536 e 3.072 dimensões, respectivamente. A reserva por bytes é conservadora e o valor final usa os tokens informados pelo provedor. [Modelo pequeno](https://developers.openai.com/api/docs/models/text-embedding-3-small) · [Modelo grande](https://developers.openai.com/api/docs/models/text-embedding-3-large) · [Dimensões](https://developers.openai.com/api/docs/guides/embeddings)

Custo externo observado da busca lexical, dos ensaios vetoriais locais, da consulta e da indexação de teste: **US$ 0**. O transporte em testes de cobrança é controlado e retorna consumo de exemplo. Falta medir tokens, custo por tarefa, latência do provedor e D1 em nuvem com uma autorização explícita. O build local aumentou o gzip do Worker de 146,72 KiB para 156,88 KiB. O JavaScript e CSS diretamente associados a Conhecimento passaram de aproximadamente 3,96 kB para 6,22 kB gzip.

## Avaliação analítica

Corpus sintético versionado no teste `semantic-evaluation.test.ts`. Foram avaliadas **240 consultas**, 192 com evidência rotulada e 48 fora do domínio, e 96 trechos. Os casos incluem 12 temas de saneamento, expressões populares, seis municípios, datas distintas, negação, versões arquivadas e republicação. As métricas de ranking usam as 192 consultas com evidência conhecida. Falsos positivos incluem resultados irrelevantes em todas as consultas.

| Modo | Recall@8 | MRR@8 | nDCG@8 | Precisão de trechos | Falsos positivos | Consultas sem evidência que retornaram algo | p95 local do ranking |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Lexical Memory | 93,75% | 0,683 | 0,729 | 16,25% | 1.608 | 48/48 | 2,49 ms |
| Vetorial, trigramas | 47,66% | 0,423 | 0,436 | 28,54% | 338 | 0/48 | 0,97 ms |
| Híbrido, trigramas + RRF | 85,42% | 0,681 | 0,708 | 14,58% | 1.640 | 48/48 | 2,81 ms |

A busca híbrida desse ensaio atingiu 80% de Recall@8 e ficou **8,33 pontos percentuais abaixo** da lexical. A meta de ganho de cinco pontos não foi atingida. O ensaio mediu o próprio algoritmo de trigramas, com abstenção e vizinhos ambíguos no corpus. A qualidade dos embeddings OpenAI permanece sem medição. A comparação também expôs baixa precisão e falta de abstenção no modo lexical e híbrido para o conjunto fora do domínio. No teste de pares Nexus, os critérios locais recuperaram 24 de 24 republicações, com zero falsos positivos entre 72 negativos estruturados. Esses valores não estimam precisão em operação.

## Segurança, testes e evidências

O Shield aplica autenticação, origem, esquemas e limite por ator. O browser recebe apenas metadados e trechos autorizados. Os vetores permanecem no servidor. A camada de dados cruza usuário ativo, tenant, documento, vigência, versão e permissão. Em recortes Atlas, verifica também a área e o vínculo territorial. Há uma segunda leitura autoritativa antes de devolver a busca híbrida e antes de geração com AI Core. O histórico financeiro não grava texto de consulta ou documento.

| Verificação | Resultado |
| --- | --- |
| Pacote original | 46 testes passaram em `bash test-local.sh`. |
| Repositório | `npm ci`, `npm run typecheck`, `npm test` e `npm run build` passaram. 115 testes na API e 91 no frontend. Lint não configurado. O teste legado de compatibilidade de senha atingiu o limite de 5 s em uma execução simultânea com o navegador e passou na repetição sequencial. |
| Segurança e regressão | Dois tenants, cinco perfis, bloqueio de egress em prévia, autorização Memory e Atlas, incompatibilidade de revisão/dimensão, revogação durante resposta do transporte, proteção de cache, reserva incerta e conciliação. |
| D1 | Migração 0020 → 0021, instalação limpa, reaplicação e restauração em banco local. Integridade verificada e zero violações de chave estrangeira. |
| Worker e corrida | Em 12 buscas lexicais após o aquecimento, p50 de 32,36 ms e p95 de 47,95 ms. Em 12 reservas simultâneas de teste entre os dois ledgers, uma coube no teto. [Medições](semantic/worker-metrics.json) |
| Interface | Microsoft Edge a 320, 390, 768, 1024 e 1440 px, com busca por teclado, resultado vazio, bloqueio híbrido e abertura da versão a partir da referência. |

Capturas da prévia lexical com documentos sintéticos. [Desktop](semantic/desktop.png) · [Mobile](semantic/mobile.png)

## Arquivos, reindexação e rollback

- Núcleo, adaptadores e rotas em `apps/api/src/semantic/`. Migração em `apps/api/migrations/0021_semantic.sql`. Contratos e integração em Shield, AI Core, Nexus e configuração Wrangler.
- Interface em `apps/web/src/pages/SemanticSearch.tsx` e `semantic.css`. Links e controles em Conhecimento, Atlas, Radar, Nexus e AI Core.
- Testes em `apps/api/test/semantic*.test.ts`, verificador D1 e evidências em `docs/semantic/`.

**Reindexação.** Aprovar revisão, modelo, dimensão e limite de custo. Depois, indexar trechos autorizados do novo espaço com controle de concorrência e acompanhar cobertura. O novo espaço deixa os antigos inelegíveis. Conservar o histórico financeiro e descartar os espaços obsoletos conforme política aprovada. O custo deve ser reconciliado antes de tentar novamente indexações com resultado financeiro desconhecido. A revisão ou o conteúdo gera nova identidade para a indexação.

**Vectorize após o piloto.** O limite publicado é de 1.536 dimensões e `topK` de até 100 quando a consulta retorna IDs e dispensa valores e metadados. Uma evolução precisa de índice por espaço vetorial, namespace por tenant, IDs opacos e reidratação dos resultados pelo D1 com a ACL vigente. O namespace sozinho não concede acesso. Planejar exclusões verificáveis na origem e no índice e medir custo no plano assentado. O piloto usa busca exata em D1. [Limites do Vectorize](https://developers.cloudflare.com/vectorize/platform/limits/) · [Consulta de vetores](https://developers.cloudflare.com/vectorize/best-practices/query-vectors/) · [Filtros de metadados](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/)

**Rollback.** Desabilitar envio, release, módulo e prévia. Conservar os ledgers e as reservas para conciliação. Se necessário, retornar ao Worker anterior e manter as tabelas aditivas. Se houver autorização futura para instalar este Worker em outro ambiente, aplicar 0021 antes de ativar o novo binário, pois o AI Core consulta o ledger de embeddings mesmo com o Semantic desabilitado. Restaurar backups primeiro em ambiente isolado, conferindo ACL, integridade e registros de custo.

**Riscos para liberação.** Triar os sete achados reportados por `npm ci` nas dependências da base. Realizar auditoria de egress, validação de retenção e medições de carga. Avaliar qualidade em corpus autorizado e independente, com calibração de abstenção, negação, município e tempo. O D1 local não valida concorrência e custo distribuídos em produção.
