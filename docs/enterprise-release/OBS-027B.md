# OBS-027B · Recuperação de dados e inteligência contínua

Verificação em 4 de dezembro de 2026, no horário de Fortaleza.

## Política vigente

A OBS-026D define R$ 400 por mês civil, compartilhados por organizações e serviços. A autorização expressa da OBS-027B cobre o envio à OpenAI de trechos públicos elegíveis da coorte de 472 falhas históricas. O sublimite de R$ 20 integra o teto mensal. O cron existente de cinco minutos publica até 50 trabalhos por disparo, incluindo fluxo RSS prioritário quando houver. O envio possui reserva atômica e autorização de uso único. O valor reservado continua exposto até conciliação de cobrança incerta. A reserva de classificação usa PTAX de venda com margem prudencial e R$ 6,45 por dólar na referência observada de 3 de dezembro. A autorização de recuperação não abrange compartilhamento externo de acervo institucional ou conteúdo privado.

## Recuperação

O ponto de partida foi 1.268 menções, 796 classificadas, 472 falhas e 284 casos. As 472 falhas anteriores tinham 1.416 tentativas registradas com erro genérico. A nova rotina registra modelo fixado, código HTTP, categoria, latência, tokens e estimativa de custo. Erros de autenticação e cota pausam o programa do tenant, erros permanentes não são repetidos e os transitórios recebem retentativas limitadas com espera exponencial e jitter. Cada trabalho leva a impressão digital do texto de origem e uma concessão temporária de execução. A rotina preserva o conteúdo original, revisões humanas e casos existentes.

No grupo inicial de dez, houve nove respostas HTTP 200, seis classificações concluídas, duas em revisão e dois itens inelegíveis após a verificação. Um item inelegível era um relato confirmado de São João dos Patos, no Maranhão, antes mantido em revisão e sem classificação final aplicada. As respostas do piloto somaram 7.493 tokens de entrada e 1.147 de saída, com p95 observado de 3.898 ms e estimativa de US$ 0,010785. Os testes locais verificam concorrência, deduplicação, bloqueio por tenant, cota, origem e sublímite.

A triagem exige fonte pública correspondente, termo ativo aplicável ao canal e indício territorial no início do texto. Títulos de arquivo inconsistentes com a publicação ficam em revisão antes do envio. A evidência literal é verificada no trecho efetivamente enviado. A precisão analítica depende de revisão independente. A reportagem sobre aumento de produção de água em Pedro II exemplifica uma classificação adequada: [Teresina em Foco](https://teresinaemfoco.com.br/noticia/22991/producao-de-agua-tratada-em-pedro-ii-aumenta-56-em-pouco-mais-de-um-ano).

## Radar

O inventário original de 276 fontes contém 223 contas Instagram/Scrapfly, 50 portais diretos e três fontes de descoberta OpenAI. As 276 continuam pausadas: Instagram e descoberta requerem validação de modo, custo ou autorização específica; os portais diretos aguardam validação individual do método de coleta. Ausência de RSS funcional num endereço documenta o estado daquele endpoint. A verificação encontrou 404 no feed testado do Riachaonet e redirecionamento no endereço testado de Conecta Piauí.

Dois novos registros RSS de baixo custo foram homologados, Governo do Piauí e Somos Notícia. Foram verificados TLS, conteúdo RSS, URLs oficiais, robots e sedes de referência. O Worker privado `observa-radar-rss` aceita dois pares exatos de host/URL por service binding. Valida robots, rejeita redirecionamentos, restringe a saída à rede pública via `global_fetch_strictly_public` e limita o tempo e tamanho da resposta. Os feeds públicos são consultados em janelas de oito horas, separadas por fonte; falhas de uma fonte recuam sem pausar as demais. A fila existente mantém sua DLQ. [Governo do Piauí](https://www.pi.gov.br/feed/) · [Somos Notícia](https://somosnoticia.com.br/feed/) · [Cloudflare Fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/).

As primeiras janelas foram registradas como agendadas e concluídas às 13h40. Governo do Piauí encontrou uma menção e criou uma. Somos Notícia retornou zero itens com os termos ativos. Não houve cobrança de API para os feeds. Às 13h45 uma chamada classificada por OpenAI terminou como Obras e manutenção. A origem e a referência da publicação foram preservadas. O Sentinel continuou executando no mesmo cron. Seus alertas dependem dos casos, severidades e SLAs elegíveis. A menção nova sobre obras não estabelece incidente operacional. [Publicação original sobre Monsenhor Gil](https://www.pi.gov.br/aguas-do-piaui-revitaliza-pocos-em-monsenhor-gil-para-melhorar-o-abastecimento-confira-o-cronograma/).

O painel informa última e próxima coleta, taxa de sucesso observada, falhas consecutivas, backlog, novas menções, duplicidades, latência e custos do provedor. A referência de 95% de janelas bem-sucedidas depende de uma série representativa. Os primeiros 2/2 resultados demonstram a execução do fluxo. A validação de deduplicação concorrente está na suíte local.

## Nexus e acervo

A inspeção independente e intencional dos quatro primeiros pares suspeitos encontrou quatro incompatibilidades entre os assuntos das matérias originais. A inspeção dirigida encontrou 0 pares adequados, 4 inadequados e 0 inconclusivos nessa seleção. O resultado não estima a precisão geral. Os exemplos exibiam rótulos de seção ou nomes editoriais como título e matérias sobre esportes, política, orçamento ou assistência social sob a categoria Falta de água. Foi acrescentada uma salvaguarda de aderência entre título e caminho informativo da publicação, também aplicada às sugestões locais. As correspondências pelo mesmo documento continuam exigindo URL canônica e sobreposição textual alta. Os recortes parciais são sinalizados. [Futebol em Angical](https://www.portalr10.com/blogs-e-colunas/180143/angical-tera-rodada-dupla-pelo-campeonato-municipal-neste-fim-de-semana/) · [Ação social em Aroazes](https://www.portalr10.com/blogs-e-colunas/180144/aroazes-promove-capoterapia-com-idosos-do-grupo-flor-da-idade-durante-o-setembro-amarelo/) · [Orçamento em Miguel Leão](https://www.portalr10.com/blogs-e-colunas/180148/miguel-leao-realiza-audiencia-publica-para-discutir-orcamento-de-2027/).

A coleção D1 contém zero documentos Memory, zero vetores Semantic, zero políticas de modo Copilot e zero concessões territoriais vigentes. A sessão administradora confirmou que nenhuma especialização do Copilot está disponível. O RSS manteve o vínculo com a menção pública no Radar e com o caminho de evidências do Nexus. A aprovação de um documento institucional e a permissão de uso externo permanecem atos distintos. Nenhum documento ou concessão foi criado para simular o fluxo.

## Segurança e reversão

Desabilitar as duas políticas Radar suspende novas coletas dessas fontes. Pausar o programa do tenant suspende novos envios históricos. Revogar a autorização histórica via configuração do Worker desabilita o fluxo de classificação metered. Para reverter o runtime, promover a versão anterior do Worker pelo histórico de implantações. As migrações aditivas 0036 e 0037 e os registros financeiros devem ser conservados para auditoria. Os bookmarks D1 foram registrados antes de cada migração. O Worker de egress é privado e tem versionamento próprio. O PR #25 permanece em revisão.

## Validações e critérios de leitura

A suíte final passou com 173 testes da API e 93 da interface. Typecheck e build passaram. As migrações 0036 e 0037 foram aplicadas primeiro em D1 local. Testes específicos cobriram entrega concorrente, isolamento, reserva de uso único, verificação da origem, sublímite, cota do provedor e histórico integrado. O smoke test autenticado confirmou a leitura individual da tentativa Radar no painel e a ausência de especializações liberadas no Copilot.

Das seis classificações concluídas no piloto, quatro categorias foram conferidas pelas matérias originais, todas consistentes no aspecto avaliado. Dois originais ficaram sem confirmação independente. Uma publicação relevante sobre a ETA Sul permaneceu inelegível na triagem do registro arquivado, embora um endereço público alternativo do veículo confirme a relevância. Isso documenta uma limitação de recuperação, além das métricas de classificação. [Manutenção em Teresina](https://portalatualize.com/aguas-de-teresina-realiza-manutencao-e-preve-falta-de-agua-na-zona-sul-nesta-sexta-feira/) · [Obras em Floriano](https://www.florianonews.com/noticia/vereador-joao-neto-celebra-a-implantacao-de-rede-de-distribuicao-de-agua-na-zona-rural-nuz3) · [Relato em Palmeira do Piauí](https://portalpontox.com/noticias/apos-reclamacoes-de-moradores-aguas-do-piaui-emite-nota-sobre-abastecimento-de-agua-em-palmeira-do-piaui/64633) · [Ocorrência na ETA Sul](https://controle.conectapiaui.com.br/noticia/geral/alerta-ocorrencia-eletrica-na-eta-sul-afeta-abastecimento-de-agua-em-teresina-22942.html).

O Nexus passou a pedir vocabulário compartilhado nas manchetes antes de aceitar sugestões calculadas a partir do texto, reduzindo vínculos induzidos por rodapés e chamadas laterais repetidas. A medida pode omitir paráfrases com títulos muito diferentes. Em novas classificações, o município só é acrescentado quando o resultado concorda com o nome oficial no início identificado da publicação. Na primeira menção RSS foi verificada a correspondência em Monsenhor Gil, IBGE 2206407, registrada com trilha de auditoria. A localização da sede da fonte não estabelece área operacional.

Publicação anterior à correção de relevância: `2b7f0d9`, Worker `6a5c654a-a69f-4b04-bf15-63676b9e95c5`. Worker privado Radar: `cac8a47b-0e53-4c1e-88cc-490c238e6bb7`. [PR #25](https://github.com/fservio/observa/pull/25).

O OEI permanece sem pontuação representativa. Execução do Radar, classificação de novas menções e reserva FinOps passaram a ter observações em produção. Cobertura territorial, qualidade histórica, sucesso a 95% e autonomia com documentos exigem acompanhamento. Aprovação de documentos ocorre na tela Conhecimento, em Aprovar e publicar. Modos do Copilot e direitos de uso externo exigem política aprovada da organização. Contexto territorial exige concessão de acesso vigente ao usuário. A instalação de origem não apresentava acervo institucional para transferir.

### Triagem complementar de endpoints

| Portal | Resposta verificada | Estado |
| --- | --- | --- |
| Piauí em Foco | RSS HTTP 200 com 10 entradas e publicação mais recente em dezembro e caminho permitido em robots | Pendente de homologação do escopo da fonte |
| Cidade Luz | RSS HTTP 200 com 10 entradas e publicação mais recente em dezembro e caminho permitido em robots | Pendente de homologação do escopo da fonte |
| Portal Atualize | RSS HTTP 200 com 10 entradas e publicação mais recente em dezembro e caminho permitido em robots | Pendente de adequação ao limite de citação e validação do escopo |
| Portal Ponto X | RSS HTTP 200 com 50 entradas. Robots distingue agentes gerais e agentes associados a IA | Pendente de validação de uso dos trechos por IA |
| Folha Atual | HTTP 200 com HTML e zero entradas RSS no endereço testado | RSS testado indisponível |
| Canal 121 | HTTP 301 no endereço testado | Pendente de verificar URL canônica diretamente |

O teste de um endpoint não qualifica todo o portal como indisponível. Os 276 registros originais foram inventariados por tipo e política e continuam pausados; apenas a amostra teve sondagem de rede individual. [Limite editorial do Portal Atualize](https://portalatualize.com/politica-de-privacidade-cookies-e-termos-de-uso/).

## Incidente de dados e restauração

Uma atualização manual de geografia executada para a primeira menção RSS atingiu os campos `municipality`, `municipality_code` e `municipality_key` das 1.269 menções, além do item pretendido. A chamada da CLI Windows com SQL multilinha não preservou o limite pretendido da instrução. A recuperação histórica foi pausada ao detectar o problema. O recorte do Nexus das 13h57 foi invalidado.

O reparo restaurou os três campos das 1.268 menções importadas usando a proveniência já registrada e verificando tenant, identificadores, versões e hashes. Houve conferência individual dos resultados com a origem aprovada. Resultado: 1.268 correspondências e zero divergências. Os 669 municípios originalmente desconhecidos voltaram a constar como ausentes. A notícia nova reteve o município verificado, que já era o resultado correto para ela. Permaneceram registradas 1.269 menções, 284 casos, os eventos de classificação e as reservas financeiras. A checagem de chaves estrangeiras retornou zero violações.

O primeiro reparo em lote atingiu o limite de CPU do D1. A recuperação por atualizações indexadas, validada localmente e aplicada por arquivo, completou as 1.268 operações. A fila voltou ao cron existente após a conferência e a gravação do evento de auditoria. Consultas de mutação operacional usam arquivo SQL, escopo por chave e verificação de cardinalidade. A versão publicada também vincula novas localizações somente quando a manchete corrobora a identificação oficial.

O recorte Nexus refeito após a restauração retornou 120 menções, zero relações lexicais exibíveis e 51 títulos insuficientes naquele recorte parcial. As sugestões de similaridade ainda exigem revisão independente. A diferença frente a avaliações anteriores reflete a mudança da regra e da amostra.

## Dimensões do OEI

| Dimensão | Evidência desta execução |
| --- | --- |
| Coleta e cobertura | Duas fontes ativas em 278 cadastradas e duas primeiras janelas concluídas. As 276 fontes legadas aguardam homologação individual |
| Processamento e classificação | Baseline de 796/1.268. A coorte autorizada e os resultados de captura nova são medidos separadamente |
| Qualidade da IA | Amostra do piloto avaliada por confronto das categorias com a publicação original. Menor que as 100 avaliações previstas na rubrica do OEI |
| Automação | Cron de cinco minutos, fila, consumo, persistência e varredura do Sentinel observados. A revisão humana foi preservada |
| Disponibilidade | Aplicação autenticada e API verificadas no período, com 401 sem sessão. A recuperação do D1 exigiu reexecução do reparo por atualização indexada. Falta série para o SLA |
| Desempenho | p95 do piloto de nove respostas, com escopo de classificação. Sem medição representativa da navegação em produção |
| Segurança e integridade | Testes de isolamento e limite passaram. A restauração geográfica foi auditada, com zero divergências após comparar as 1.268 menções e zero violações de chave estrangeira |
| Eficiência financeira | Estimativas por tokens e reservas em reais mensuradas. O realizado em reais depende de conciliação |

Os pesos e critérios da OBS-027 permanecem. As primeiras execuções melhoram a evidência disponível. O indicador agregado continua indisponível.

As classificações que o modelo registrou explicitamente como irrelevantes passaram a sair da visão ativa, mantendo texto, resultado e auditoria. Foram corrigidos 19 itens elegíveis identificados no histórico já processado. O ajuste preservou registros vinculados a casos e revisões humanas. O código publicado é `4cdad52` no Worker `5d37897a-e30c-4ba9-87ce-a734e12be4bd`. A última suíte aprovada teve 173 testes API e 93 Web.

## Encerramento da coorte histórica

Medição de produção às 14h30min42s de Fortaleza, em 4 de dezembro de 2026. O cron da rodada final e a varredura Sentinel estão confirmados. A coorte histórica está integralmente triada e sem itens pendentes.

| Destino das 472 menções | Total |
| --- | ---: |
| Classificação concluída | 100 |
| Revisão por texto de origem sem comprovação | 156 |
| Revisão humana após retorno da IA | 37 |
| Revisão por território inconclusivo | 12 |
| Inelegível após teste de origem, termo ou texto mínimo | 166 |
| Inelegível por publicação de fora do Piauí | 1 |
| Falha técnica nova, pendência ou item em voo | 0 |

O acervo original passou de 796/1.268 para 896/1.268 classificações concluídas, de 62,8% a 70,7%. Dentre as 100 classificações recuperadas, 25 estão descartadas da visão ativa por irrelevância. Revisões não representam incidentes. As metas de 90% e 95% de conclusão do acervo não foram atingidas. Os 205 itens retidos precisam de revisão ou evidência de origem, e os 167 inelegíveis não foram reapresentados automaticamente.

A recuperação registrou 138 respostas HTTP 200 e 3.298 ms de latência p95. Somou 123.410 tokens de entrada e 16.741 de saída. O custo estimado por tokens foi de US$ 0,167944, equivalente a cerca de US$ 1,22 por mil chamadas nessas condições, ou US$ 1,68 por mil classificações concluídas quando se incluem as chamadas que ficaram para revisão. A classificação da nova menção RSS acrescentou US$ 0,000999. A exposição de recuperação foi de R$ 5,52 dentro do sublímite de R$ 20. A exposição mensal total foi de R$ 5,64, com R$ 394,36 disponíveis no teto de R$ 400. Esses valores em reais são reservas/exposições e ainda dependem da conciliação do provedor.

O Radar registrou duas janelas reais concluídas, uma menção nova classificada, zero duplicidades observadas e duas fontes ativas em 278 cadastradas. A série é insuficiente para homologar a meta de 95% das janelas. Memory e Semantic tinham zero documentos e vetores, e Copilot registrou zero operações reais. As permissões territoriais e de uso externo correspondentes continuam pendentes. O OEI segue sem pontuação agregada representativa.
