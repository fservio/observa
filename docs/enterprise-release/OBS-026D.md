# OBS-026D · Orçamento operacional mensal

A autorização OBS-027B acrescenta o sublimite de R$ 20, dentro do teto compartilhado, para a recuperação das falhas históricas em lotes. Consulte [OBS-027B](OBS-027B.md).

Publicação em 4 de dezembro de 2026. Commit `f018774`. Worker `97780f52-42c9-4824-bb57-22d95ef25c7b`. Migração D1 `0035_finops_monthly.sql`.

## Política em vigor

O orçamento de novas despesas é de R$ 400 por mês civil em Fortaleza, compartilhado por todas as organizações e serviços. O saldo não utilizado não é acumulado. O D1 reserva e contabiliza na mesma operação do produtor. O envio consome uma única autorização vinculada à reserva, com verificação de organização ativa. As reservas válidas em PTAX continuam aptas ao envio quando vira o mês ou expira a cotação usada. Compromissos recorrentes cadastrados, reservas pendentes e exposições incertas continuam abatidos do saldo. Despesas já realizadas entram pelo período em que foram registradas no livro financeiro.

O painel existente informa a partir de 75%. O trecho final do orçamento fica reservado para os briefings internos e a infraestrutura essencial, incluindo Workers, filas, armazenamento e VPS. A escolha vem do serviço e da tarefa registrada pelo servidor. Novas reservas são recusadas ao atingir o teto. Operações internas sem custo e consultas a dados existentes continuam disponíveis.

A conciliação histórica segue separada. Não foram lançadas despesas, compromissos históricos ou recorrências sem evidência. Não há base para garantir os limites acumulados. R$ 2.500 de infraestrutura e R$ 50.000 no programa são referências de acompanhamento.

## Câmbio e liquidação

USD/BRL usa a cotação de venda do Banco Central. A atualização é programada de segunda a sexta no cron existente, às 18h17 no horário de Fortaleza. A consulta busca a última publicação disponível, incluindo o fechamento anterior em feriados e fins de semana. O cache conserva a cotação por até sete dias contados da publicação. Sem referência válida, apenas novas reservas denominadas em USD são recusadas.

A primeira cotação foi carregada da API do BCB em 4 de dezembro. A cotação de venda publicada em 3 de dezembro foi R$ 5,6065 por USD. O D1 registrou R$ 6,45 por USD para reservas, incluindo margem de 15% e arredondamento para cima ao centavo. Essa taxa é uma estimativa prudencial. O cron foi configurado e a coleta foi testada com a API oficial e com a fixture local. O primeiro disparo programado após a publicação ainda não havia ocorrido no momento da entrega. [Banco Central, dados abertos](https://dadosabertos.bcb.gov.br/pt_BR/dataset/dolar-americano-usd-todos-os-boletins-diarios).

O backoffice usa `POST /api/finops/reconcile`, com sessão de administrador da plataforma na organização da obrigação, identificador do lançamento, cobrança real em centavos de real e referência individual do comprovante. O D1 só concilia estados incertos, bloqueia reutilização da mesma referência na organização e preserva o histórico. Referências e valores de testes locais não foram gravados como despesas em produção.

## Validação real

| Operação OpenAI | Modelo | Estimativa baseada no uso | Exposição mantida |
| --- | --- | ---: | ---: |
| Geração estruturada | `gpt-5.4-mini-2026-03-17` | US$ 0,000132 | R$ 0,07 |
| Embedding técnico | `text-embedding-3-small` | US$ 0,000001 | R$ 0,01 |
| Total | 2 chamadas | US$ 0,000133 | R$ 0,08 |

O painel e o D1 confirmaram R$ 399,92 disponíveis após as duas chamadas. O valor realizado em BRL aguarda o comprovante do provedor. Os testes enviaram somente texto de diagnóstico fixo. Nenhum documento, menção, relato, gravação ou outro dado de cliente foi enviado.

## Estado dos módulos

| Módulo | Estado verificado |
| --- | --- |
| AI Core | Habilitado para a organização configurada. O diagnóstico de geração respondeu em produção. Um briefing operacional exige evidência vigente e autorizada |
| Semantic | Interface e integração de embeddings habilitadas. A chamada técnica respondeu. A indexação de documentos aguarda acervo e permissões vigentes |
| Copilot e Editor | Interfaces e integração de geração habilitadas. A geração de conteúdo operacional exige modos e evidências autorizados. Nenhuma consulta de cliente ou minuta foi criada nesta validação |
| Nexus | Disponível com histórico. A validação anterior analisou 120 menções e exibiu 86 relações para revisão |
| Memory | Disponível. A biblioteca de produção está vazia e o envio de seus conteúdos continua desabilitado |
| Atlas | Disponível. O recorte operacional depende de escopos territoriais autorizados |
| Radar | Painel acessível. A execução depende do serviço de saída verificado e do escopo autorizado das fontes. A coleta automática continua pausada |
| Voice e Radio Capture | Dependem de streams autorizados, armazenamento privado, fila, fila de falhas e ambiente de captura homologados. Nenhuma gravação ou transcrição foi produzida |
| Response e Institutional | Consulta interna acessível. A escrita em produção ainda depende da homologação com escopos e casos autorizados |
| Forecast | Disponível em modo de avaliação em paralelo, aguardando séries reais suficientes |
| Pilot Intelligence Center e Customer Success | Onboarding administrativo disponível. O centro do piloto operacional depende de RC2, aceite e escopos. Sua prévia sintética continua restrita ao ambiente local |

## QA e reversão

Passaram 162 testes da API e 93 do Web, typecheck, build, dry-run e migração D1 local. Os ensaios cobriram saldo compartilhado, prioridade, cotação ausente, despacho concorrente e conciliação entre organizações. A sessão administrativa abriu os módulos internos em produção. O acesso sem sessão continua protegido.

Em caso de reversão operacional, desabilite o envio medido ou restaure a versão anterior do Worker, mantendo a migração e o livro de obrigações para preservar a evidência financeira. Existe um ponto de recuperação anterior à migração. Uma restauração de dados deve ser ensaiada em um D1 separado.
