# OBS-012 · Observa Atlas

**Decisão: NO-GO operacional.** A branch `feat/obs-012-atlas` parte do candidato OBS-011 `b1091c8`, que inclui a sequência OBS-001–011. A OBS-009 continua em NO-GO. Permanecem pendentes G08 (AI Core autorizado), G11 (segurança), G12 (acessibilidade) e G15 (operação). A sprint foi exercitada em ambiente local. Os dados operacionais de teste são sintéticos. As flags Atlas estão desativadas nos três arquivos Wrangler versionados. [OBS-011](https://github.com/fservio/observa/pull/11) · [OBS-009](integration-gate/RELEASE-REPORT.md)

## Arquitetura e recortes

- **Catálogo e mapa.** O Worker cruza os códigos de `municipalities` com um complemento imutável de território de desenvolvimento e população do Censo. A interface reutiliza leitor, projetor e malha do Command Center. Há cinco camadas, busca por nome ou código e tabela com seleção por teclado. Se a malha falhar, a tabela continua disponível.
- **Municipal DNA.** A ficha mostra identidade, código IBGE, território SEPLAN, população municipal do Censo, saúde atual das fontes, manifestações, casos, incidentes e histórico. O recorte compreende 7, 30 ou 90 dias completos em America/Fortaleza, com início inclusivo e fim exclusivo. Manifestações são contadas pela captura, com classificação concluída e exclusão de descartes. Casos canônicos são contados pelo cadastro, uma vez em seu município principal. Registros fundidos e descartados ficam fora. Incidentes são contados pela data de cadastro e a ficha mantém o status registrado, apontando confirmação indisponível quando falta evidência vigente. O histórico usa os 20 registros mais recentes e os status vigentes no momento da leitura.
- **Qualidade analítica.** O recorte usa apenas registros acessíveis. Zero representa nenhuma linha elegível no recorte consultado. Uma autorização que começa depois do início do intervalo produz um subtotal identificado como parcial. Município sem período autorizado devolve nulo. O agregado territorial apresenta subtotais e só marca total quando há observações completas de todos os municípios no escopo. As linhas de um caso com menções em vários municípios contribuem uma única vez pelo caso canônico. População do IBGE é exibida como contexto demográfico. A capacidade de cálculo de taxas do núcleo fica inativa para o escopo de serviço. Saúde de fontes atuais não estabelece cobertura histórica nem representatividade.
- **Integrações.** Radar fornece saúde de fontes configuradas, com a semântica da cobertura Nexus. O Atlas calcula relações candidatas locais usando o correlacionador Nexus para a amostra autorizada de até sete dias, com indicação de truncamento. Sentinel lista episódios já registrados para casos vinculados ao município. Memory exige vínculo municipal revisado por versão, versão aprovada e vigente, além de autorização documental. O Command Center preserva seus KPIs e leva da matriz territorial ao Atlas, com o código municipal quando disponível. A implementação prepara um contrato local de contexto para o AI Core sem cadastrar um endpoint de geração ou transmitir dados.
- **Operação.** A migração aditiva `0020_atlas_scope.sql` armazena concessões por organização, ator e código IBGE com data de vigência, limite histórico e referência da autorização. Armazena também vínculos das versões Memory com municípios. Os registros de monitoramento, casos, incidentes, fontes, alertas e documentos permanecem em suas tabelas originais. O Atlas oferece leitura, sem API de cadastro de concessões ou vínculos.

## Fontes oficiais e versões

A correspondência deriva do Anexo Único da Lei nº 6.967/2017. A transcrição foi revisada contra o anexo e comparada ao catálogo do IBGE, aceitando apenas nomes normalizados ou as diferenças explícitas de grafia e nome oficial. Foram conferidos **224 códigos únicos**, todos associados a um dos 12 territórios, sem lacunas ou dupla atribuição. Exemplo relevante: o anexo legal inclui Piripiri no TD02 e mantém São Francisco do Piauí no TD07. A SEPLAN confirma o uso dos 12 territórios. [Anexo oficial](https://sapl.al.pi.leg.br/media/sapl/public/normajuridica/2017/4102/4102_texto_integral.pdf#page=4) · [Perfis SEPLAN](https://www.seplan.pi.gov.br/ciet/publicacoes/perfil-dos-territorios)

| Fonte | Edição e consulta | SHA-256 | Condições de uso |
| --- | --- | --- | --- |
| [IBGE Localidades](https://servicodados.ibge.gov.br/api/v1/localidades/estados/22/municipios) | API v1, resposta de 02/12/2026 | `f485605d2fd236462fb59f1c61dceed09aa105dc6b0c9224a60745277a3db8bb` | Dados públicos com atribuição. Licença específica da resposta não informada. |
| [SEPLAN, anexo publicado pela ALEPI](https://sapl.al.pi.leg.br/norma/4102) | Lei nº 6.967, 03/04/2017, consulta de 02/12/2026 | `94c1ae38f73734da9756760c4bb409967d804dabd6fdd94bf53b9cd09a19af46` | Correspondência factual extraída de ato oficial. O PDF não integra o repositório. |
| [IBGE Censo](https://sidra.ibge.gov.br/tabela/4714) | SIDRA 4714, variável 93, população residente de 2022. Resposta de 02/12/2026 | `4290029c8bd7e2560864ffb7afb0019effd99767905beea7cdcf3f8e8771d1e6` | Estatística agregada pública com atribuição. Licença específica da resposta não informada. |
| [IBGE Malhas](https://servicodados.ibge.gov.br/api/docs/malhas?versao=3) | API v3, município, qualidade mínima, reaproveitada da OBS-004. Consulta original de 02/12/2026 | `c2c97227ee35bea48e7449f4f549273da6055e1400c587a0eab320e6517dc9b4` na origem. `3bdb760207a12889b58f3765b6b0b6fae57632fd1482a320fba5ad7a0ea4d20f` no GeoJSON versionado com LF. | A nota do IBGE para a MMD e seus derivados descreve licença compatível com CC BY 4.0. [Nota do IBGE](https://www.ibge.gov.br/biblioteca/visualizacao/livros/liv102152.pdf#page=10) |

A resposta simplificada tem longitude/latitude em graus, no padrão GeoJSON. O IBGE documenta SIRGAS 2000 para a MMD. O arquivo simplificado não informa código de CRS específico ou ano da malha. Os polígonos são de visualização, com simplificação feita pelo IBGE. Nenhum vértice foi alterado na sprint. O artefato apresentou 224 geometrias válidas, anéis fechados, coordenadas no recorte esperado e zero interseções com sobreposição de área no teste de topologia. [Proveniência OBS-004](obs-004-command-center.md) · [Ficha da MMD](https://www.ibge.gov.br/geociencias/organizacao-do-territorio/malhas-territoriais/15774-malhas.html)

## Segurança e permissões

| Perfil | Indicadores e histórico | Radar | Nexus | Sentinel e Memory |
| --- | --- | --- | --- | --- |
| Administrador da plataforma, administrador da organização | Com autorização vigente da área | Sim, quando Radar disponível | Sim, quando Nexus disponível | Herdam as permissões e a disponibilidade de cada módulo |
| Técnico | Com autorização vigente da área | Sim, quando Radar disponível | — | Herdam as permissões e a disponibilidade de cada módulo |
| Operador, diretor | Com autorização vigente da área | — | — | Herdam as permissões e a disponibilidade de cada módulo |

O Shield autentica a sessão, valida origem e desabilita cache compartilhado. A organização vem da sessão, e o cliente só envia código, período ou termo de busca. Cada leitura operacional cruza a organização, o município e o grant vigente do ator. O servidor confere novamente o escopo antes da resposta. Um município fora da área autorizada recebe apenas o perfil público. O histórico devolve data, tipo e status de registro, sem texto, URL, nome ou localização individual. As permissões no Atlas se somam às dos módulos de origem.

## Testes e desempenho

| Verificação | Resultado |
| --- | --- |
| Pacote | `bash test-local.sh` passou nos 41 testes. |
| Repositório | `npm ci`, `npm run typecheck`, `npm test`, `npm run build` concluídos. 109 testes na API e 91 no frontend passaram. Lint não está configurado. |
| Dados e segurança | Catálogo e malha com os mesmos 224 códigos. Cinco perfis e dois tenants exercitados. Testes cobrem revogação, janelas parciais, zero e nulo, fontes antigas, vínculo Memory, evidência revogada e caso multiterritorial. |
| D1 | Instalação limpa, migração 0019 → 0020, reaplicação e restauração da cópia local. Integridade verificada, zero violações de chave estrangeira. |
| Navegador | Microsoft Edge em 320, 390, 768, 1024 e 1440 px. Seleção por teclado, filtros, URL direta, fallback sem malha e /bi. Zoom CSS de 200% verificado em desktop. |
| Worker/D1 local | 15 leituras por rota após aquecimento. Visão estadual p50 26,57 ms e p95 29,99 ms. Ficha municipal p50 27,44 ms e p95 29,53 ms. [Métricas](atlas/atlas-latency.json) |

A comparação gzip usa o mesmo compactador para a base OBS-011 e esta branch. O carregamento inicial de JS/CSS foi de **83.839 B → 84.147 B**. O total de JS/CSS foi de **432.211 B → 439.454 B**. O módulo sob demanda ocupa **6.511 B** mais **839 B** de geometria compartilhada. A malha existente ocupa **30.320 B** gzip no checkout usado no ensaio. No build do Worker, o gzip passou de **137,09 KiB para 146,72 KiB**. As medições de latência usam dados sintéticos e três municípios autorizados, sem estimar latência ou custo em nuvem. O custo de provedor foi US$ 0.

Capturas com dados operacionais sintéticos. [Desktop](atlas/desktop.png) · [Mobile](atlas/mobile.png)

## Arquivos e rollback

- Dados territoriais e backend em `apps/api/src/atlas/`, migração `0020_atlas_scope.sql`, registro da rota, tipos e flags Wrangler.
- Atlas e tipos da interface em `apps/web/src/pages/AtlasPage.tsx`, `atlas.css` e `apps/web/src/atlas-types.ts`, com integração à navegação, Application Shell e Command Center.
- Testes em `apps/api/test/atlas.test.ts`, nos testes de navegação e registro de comandos e em `scripts/integration-gate/d1_local.py`. Evidências em `docs/atlas/`.

Para interromper o piloto, desligar `ATLAS_ENABLED`, `ATLAS_RELEASE_APPROVED` e `ATLAS_PREVIEW_ENABLED`. Em seguida, se necessário, voltar ao Worker anterior, mantendo a migração aditiva e os registros para auditoria. Uma restauração de banco exige snapshot, verificação de integridade e coordenação dos registros posteriores. O procedimento exercitado nesta sprint foi local.

## Condições de liberação

Validar formalmente a matriz de áreas e datas de cada concessionária. Os grants e os vínculos Memory dependem de carga documental revisada. As fontes atuais não comprovam a cobertura em períodos anteriores. A operação em nuvem, o custo sob carga, o leitor de tela e a auditoria independente seguem pendentes. A instalação reportou três achados moderados e quatro altos nas dependências da base, ainda sem triagem específica. Dimensões socioeconômicas, culturais e institucionais devem entrar com fontes versionadas e finalidade autorizada. O AI Core exige autorização adicional antes de utilizar qualquer contexto do Atlas externamente.
