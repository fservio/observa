# OBS-011 · Observa Memory

**Decisão de release — NO-GO operacional.** O Memory foi validado em prévia local com dados sintéticos. A branch parte do commit `4aaf4b4`, base do [PR da OBS-010](https://github.com/fservio/observa/pull/10), que inclui a linhagem OBS-001 a OBS-009. A OBS-009 segue em NO-GO, com gates em aberto para AI Core, segurança, acessibilidade e operação. Todas as flags do Memory ficam em `false` nos ambientes versionados. [Relatório OBS-009](integration-gate/RELEASE-REPORT.md)

## Arquitetura

1. O Shield valida origem, sessão, corpo e limites por ator para cadastro e busca. Todas as leituras autenticadas devolvem `Cache-Control: no-store`.
2. O Worker mantém o upload em memória durante a inspeção. Aceita texto UTF-8 já extraído, em arquivos `.txt` de até 24.000 bytes. Rejeita sequências inválidas, controles e marcações ativas reconhecidas. Trata os trechos como texto literal. Guarda o SHA-256 dos bytes recebidos, o manifesto versionado da extração, o nome do arquivo e a página ou seção declarada. Sem página ou seção declarada, mostra “Localização não informada”. O arquivo original sai da memória após a inspeção. Os trechos extraídos e o histórico ficam no D1.
3. A migração `0019_memory.sql` cria documentos, versões, trechos e permissões. O `batch()` cadastra o rascunho sem gravações parciais. Publicação exige outro usuário com capacidade de aprovar, manifesto conferido e revisão atual. A instrução que publica também substitui a versão anterior, desabilita sua saída para IA, incrementa a revisão e registra a aprovação. A resposta usa `UPDATE … RETURNING` para identificar a versão publicada. O D1 local contou efeitos de gatilhos nos metadados de alteração, o que inicialmente gerava HTTP 409 mesmo após uma publicação concluída. [API do D1](https://developers.cloudflare.com/d1/worker-api/d1-database/)
4. A busca lexical em português filtra organização, usuário ativo, permissão do documento, aprovação e vigência antes do ranking. Retorna até oito trechos e três por documento. Mais de 200 candidatos retorna erro explícito e pede termos mais específicos. A ausência de trechos, o limite excedido e a indisponibilidade têm respostas diferentes.
5. O AI Core recebe `institutional_reference` como tipo próprio. A afirmação institucional precisa apontar para a versão e repetir uma citação literal. Somente `approved_fact` pode sustentar uma afirmação operacional confirmada. O uso exige autorização separada por documento, flags de release e envio, piloto habilitado para a organização e seleção explícita no formulário. O servidor valida o objeto da organização, aplica minimização de contatos, conserva o ledger existente e revalida acesso, vigência e versão antes da chamada e antes da resposta. A revogação bloqueia novas consultas. Existe uma janela entre a validação e a transmissão, e dados já transmitidos dependem do fluxo de retenção do provedor.
6. A página **Conhecimento** usa a Application Shell e os tokens existentes. Exibe busca, biblioteca, origens, vigência, trechos, versões, aprovações, permissões e autorização para uso pela IA. A chave de sessão/organização separa o estado local da página.

## Matriz de permissões

| Perfil | Ler e buscar | Cadastrar e versionar | Aprovar ou revogar publicação | Conceder e revogar acesso | Solicitar envio institucional | Incluir no AI Core |
| --- | --- | --- | --- | --- | --- | --- |
| Administrador da plataforma | Com permissão documental | Sim | Com capacidade de aprovação e autoria independente para publicar | Sim | Sim | Com piloto, permissão documental e envio autorizado |
| Administrador da organização | Com permissão documental | Sim | Com capacidade de aprovação e autoria independente para publicar | Sim | — | Com piloto, permissão documental e envio autorizado |
| Operador | Com permissão documental | — | — | — | — | Com piloto, permissão documental e envio autorizado |
| Técnico | Com permissão documental | — | — | — | — | — |
| Diretor | Com permissão documental | — | — | — | — | — |

Para um documento existente, as ações administrativas exigem permissão vigente sobre o objeto. Uma concessão só vale para usuário ativo da mesma organização. Rascunhos são acessíveis aos administradores com permissão. Somente o autor pode descartar seu rascunho. Publicações revogadas e substituídas preservam metadados para rastreabilidade, com os trechos bloqueados na interface e na busca.

## Validação e evidências

| Verificação | Resultado |
| --- | --- |
| `bash test-local.sh` | 32 testes Node e 21 SQLite do pacote original. |
| `npm ci`, `npm run typecheck`, `npm test`, `npm run build` | Concluídos. 105 testes na API e 90 no frontend. Os workspaces não declaram script de lint. |
| D1 local | Instalação limpa, atualização 0018 → 0019, reaplicação, backup e restauração. Integridade SQLite verificada e zero violações de chaves estrangeiras. Um backup pós-publicação preservou permissões, trechos e auditoria. |
| Concorrência no Worker local | Duas requisições de publicação da mesma versão, uma aprovada e uma rejeitada. A versão anterior ficou substituída. |
| Segurança | Cinco perfis, isolamento de duas organizações, sessão autenticada, origem, concessão expirada ou revogada, envio revogado, manifesto incorreto, fonte vencida, citação inventada e ausência de chamada ao provedor após bloqueio local. |
| Interface | Microsoft Edge nas larguras 320, 390, 768, 1024 e 1440 px. Busca por teclado, abertura da versão, leitura de trecho e atualização de página. Sem rolagem horizontal global nas larguras verificadas. |
| Recuperação | 112 consultas sintéticas, incluindo 100 com um trecho de referência, uma com dois textos divergentes, dez sem resultado legítimo e uma acima do limite de candidatos. Recuperou 102/102 trechos e confirmou 102/102 localizadores/versões esperados. Recall@8 de 100% nesse corpus sintético. |
| Latência e custo | Ranking e consulta em SQLite local p50 ≈ 0,23 ms e p95 ≈ 0,29 ms. Worker local com D1, limite e auditoria p50 de 31,72 ms e p95 de 36,72 ms, em 11 amostras após aquecimento. Zero chamadas e zero custo de provedor. Leituras e escritas D1 em nuvem dependem do volume e do plano. A tela carrega sob demanda cerca de 3,96 kB gzip de JavaScript e CSS. |

O conjunto sintético tem termos com relevância conhecida. Os resultados medem a recuperação lexical naquele corpus. Ainda faltam avaliações com documentos autorizados, sinonímia, abreviações, consultas ambíguas, carga e validação com provedor. O teste de validação do AI Core rejeita citações inventadas, versões incorretas e o uso de referência institucional como fato confirmado. Resistência de um modelo real a instruções inseridas em documentos segue pendente.

Capturas da prévia com dados sintéticos. [Desktop](memory/desktop.png) · [Mobile](memory/mobile.png) · [Histórico de versões](memory/historico.png)

## Arquivos

| Área | Arquivos |
| --- | --- |
| Dados e API | `apps/api/migrations/0019_memory.sql`, `apps/api/src/memory/{engine,repository,documents,routes}.ts`, `apps/api/src/index.ts`, `apps/api/src/types.ts`, `apps/api/src/shield/schemas.ts` |
| AI Core | `apps/api/src/ai-core/{core,routes}.ts`, `apps/web/src/ai-core-types.ts`, `apps/web/src/pages/AICorePage.tsx` |
| Conhecimento | `apps/web/src/pages/{KnowledgePage.tsx,memory.css}`, `apps/web/src/{App.tsx,api.ts,types.ts,memory-types.ts}` |
| Flags e validação | Três arquivos Wrangler versionados, `apps/api/test/memory.test.ts`, `scripts/integration-gate/d1_local.py` e evidências em `docs/memory/` |

## Limites e critérios de liberação

- **Arquivos e retenção.** A política em vigor na prévia descarta os bytes originais após inspeção. O autor pode descartar o rascunho. Revogação e vencimento retiram trechos de circulação e preservam o histórico de publicação. Antes de operar com dados reais, aprovar prazos de retenção por organização, legal hold, descarte supervisionado de versões seladas e seus backups, registro de custódia e fluxo de direitos dos titulares.
- **R2 e extração.** Se houver obrigação de guarda do original, usar bucket privado por binding e quarentena separada. Só disponibilizar leitura autenticada após a mesma verificação de ACL. Processar PDF e OCR, se aprovados, em ambiente isolado com limites de CPU e memória, inspeção antimalware e resultado de página verificável. A prévia trabalha com texto extraído e não tem parser PDF, OCR, download privado ou antivírus geral. [Bindings R2](https://developers.cloudflare.com/r2/get-started/workers-api/) · [Privacidade de buckets](https://developers.cloudflare.com/r2/buckets/create-buckets/)
- **IA e embeddings.** Sugestões de classificação e metadados aguardam autorização de finalidade, dados e orçamento. Uma evolução do `Retrieval` pode acrescentar recuperação vetorial, com indexação separada por organização, remoção por revogação, autorização de publicação e filtros de ACL, vigência, versão e envio também após o ranking.
- **Gates restantes.** Auditar configuração real do perímetro, dependências e fluxos de dados. O `npm ci` sinalizou sete ocorrências nas dependências instaladas, três moderadas e quatro altas, ainda sem triagem específica nesta sprint. Falta teste com leitor de tela, auditoria independente e validação semântica com provedor autorizado.
- **Flags.** `MEMORY_PREVIEW_ENABLED` aceita apenas origem HTTP de loopback e bloqueia o envio. Ativação operacional depende de `MEMORY_ENABLED` e `MEMORY_RELEASE_APPROVED`, com envio separado por `MEMORY_AI_EGRESS_ENABLED`. O Memory só é elegível sob `APP_ENV=staging` nesta entrega.

## Rollback

1. Desligar `MEMORY_AI_EGRESS_ENABLED`, `MEMORY_ENABLED`, `MEMORY_RELEASE_APPROVED` e a flag de prévia para interromper novas leituras e transmissões. Confirmar o estado do AI Core e verificar reservas pendentes.
2. Se necessário, voltar ao Worker anterior. A migração é aditiva. Preservar as tabelas e os registros de auditoria para investigação.
3. Para recuperar o banco, restaurar primeiro em ambiente isolado. Conferir integridade, ACL, vigência e auditoria. Uma eventual restauração remota sobrescreve o banco e exige autorização e coordenação dos dados alterados após o ponto de recuperação. [Time Travel e backups D1](https://developers.cloudflare.com/d1/reference/time-travel/)
