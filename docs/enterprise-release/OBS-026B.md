# OBS-026B · Onboarding, controles financeiros e preparação da coleta

Produção verificada em 4 de dezembro de 2026. Commit c64e60b0fea95efe11a20977b5142da1fd37afbb. Worker 8d8cbdd6-d4a3-4620-a7a7-929ba9f85d0c com 100% do tráfego e D1 com 32 migrações. Página inicial, BI e health responderam 200. O onboarding sem sessão retornou 401.

## Entregas

O **Customer Success → Preparação da implantação** recebeu as 11 etapas G12 da OBS-025. O registro aceita apenas códigos de evidência e grava revisões em trilha por organização. A aprovação exige um revisor autorizado diferente do autor. Os modelos de responsabilidades, atendimento, treinamento e aceite e o verificador offline estão em [Onboarding](../onboarding/README.md). O dossiê sem evidências continuou bloqueado nas fases G12, piloto e recorrência. A tela não dá início ao piloto.

A OBS-024 foi revisada em leitura privada. O modelo tem dois cenários de operação e variações com fórmulas. As premissas compatíveis com o controle em centavos foram separadas da proposta, dos valores internos e das receitas estimadas. Os limites operacionais seguem R$ 2.500 de infraestrutura nos primeiros seis meses e R$ 50.000 no programa. O modelo comercial, as margens e os preços internos permanecem nos arquivos originais. A publicação não registrou projeção como despesa realizada nem como receita contratada.

A migração 0032 liga quatro livros de consumo ao FinOps dentro da mesma transação de reserva: AI Core (incluindo Copilot e Editor), Semantic, transcrição Voice/Radio Capture e egress gerenciado do Radar. Quando existe uma política aprovada para o serviço e o tenant, a reserva usa os micros de dólar do produtor e a taxa de câmbio conservadora, versionada e vigente em centavos. O D1 recusa reserva sem saldo ou conciliação. O consumo declarado permanece como exposição até a conciliação individual. Timeouts, ausência de uso e estimativas não liberam saldo. Foram verificados os quatro adaptadores em banco local, com três exposições pendentes e uma liquidação comprovada na fixture.

A regra atual de produção continua bloqueando as chamadas legadas e os fluxos externos sem homologação. O livro central ainda não cobre a captação física de áudio, armazenamento, VPS e chamadas avulsas de APIs fora do gateway Radar. A integração financeira local não autoriza habilitar esses produtores. O D1 de produção ainda tem zero políticas de medição e obrigações registradas.

## Inventário e catálogo

A consulta agregada à instalação separada da AEGEA encontrou **101 fontes cadastradas e nenhuma ativa**. São 47 registros de Instagram com Scrapfly, 51 portais de leitura direta e 3 fontes com OpenAI. A base contém 260 termos, 1.268 menções e 284 casos. A tabela de versões documentais do Memory está ausente nessa instalação. A consulta verificou schema e totais. Nenhum conteúdo privado, documento, credencial ou histórico foi exportado.

O [catálogo inicial](../radar/bootstrap/candidates.json) contém 8 candidatas e 50 expressões. Ele distingue portais observados, referências oficiais e feeds com disponibilidade e condições ainda pendentes. As páginas das duas concessionárias e do Governo do Piauí foram consultadas. A cadência e a permissão de coleta carecem de confirmação por fonte. [Águas de Teresina](https://www.aguasdeteresina.com.br/) · [Águas do Piauí](https://www.aguasdopiaui.com.br/) · [Governo do Piauí](https://www.pi.gov.br/).

O comando abaixo gera relatório em simulação. O modo de carga foi testado exclusivamente em SQLite de QA e recusa tenant fora desse escopo. O teste registrou 8 fontes e 50 termos pausados, zero credenciais e zero novas inserções na reaplicação.

    python -B scripts/bootstrap/catalog.py docs/radar/bootstrap/candidates.json

A carga operacional requer autorização de reutilização por conjunto e por tenant. Documentos, menções e casos exigem análise de procedência, retenção e permissões antes de qualquer importação.

## Estado operacional

| Área | Estado e evidência desta onda |
| --- | --- |
| Command Center, BI, Shield, Sentinel, Nexus | Operação anterior preservada. O Command Center consultou a base real do Observa, que ainda não tem menções. |
| Customer Success | Fluxo administrativo de onboarding disponível. Cadastro, disputa de revisão e revisão independente exercitados em QA com dois tenants. Pendências verificadas em sessão autenticada de produção sem gravar aceite de teste. |
| FinOps | Migração publicada e ponte transacional exercitada em QA. A instalação permanece sem conciliação, compromissos ou cotação autorizada. |
| Radar | Inventário interno disponível. O catálogo da OBS-026B é candidato. Coletas reais aguardam autorização. |
| Memory e Atlas | Interfaces internas preservadas. O Observa tem zero documentos Memory e concessões Atlas. Busca semântica e indexação externa continuam indisponíveis. |
| AI Core, Semantic, Copilot e Editor | Editor manual preservado. Geração e embeddings aguardam chave da OpenAI, política financeira com câmbio e autorizações de egress. |
| Voice e Radio Capture | Zero transcrições, streams autorizados e novos provisionamentos. Falta aprovação de custo e hospedagem Linux, bucket de áudio privado, fila e DLQ. |
| Response e Institutional | Em leitura até existir escopo territorial autorizado para homologar escrita, autorização por objeto, concorrência e histórico. |
| Forecast | Em *shadow mode* com zero séries autorizadas. A base AEGEA ainda não permite inferir disponibilidade de séries comparáveis. |
| Pilot Intelligence Center | A preparação administrativa está disponível no Customer Success. A execução real segue pendente de segregação ADT/ADP, evidências do piloto e RC2. |

O checkpoint do Sentinel após a publicação foi verificado às 11h35min04s de Fortaleza. Os contadores consultados em produção apontaram zero coletas, documentos, menções, execuções de embeddings, análises do AI Core, transcrições e escopos Atlas. As flags de coleta, rádio e egress continuam desabilitadas. As flags internas da OBS-026 foram preservadas.

## Validação e recuperação

- npm ci, typecheck, 157 testes de API, 93 de Web e build passaram. Também passaram os 37 testes Python do Sentinel e os 31 do onboarding.
- O D1 local foi testado com 32 migrações, reaplicação e restauração. A preparação das duas migrações remotas foi precedida por marcador de recuperação.
- O fluxo administrativo foi conferido no navegador autenticado e exibiu 0 de 11 referências revisadas. A autorização operacional continua independente deste registro.
- Para regressão de código, use a versão anterior do Worker f89120af-f02c-4305-8404-98ea9c77b2f7. As tabelas são aditivas. A restauração D1 deve preservar as gravações posteriores ao marcador de Time Travel.
- Chamadas pagas, novas despesas contratadas e importações produtivas nesta onda somam zero operações. Faturas históricas continuam sem conciliação. O custo mensal efetivo depende de volumes, contratos e câmbio autorizados.

## Próximas liberações

1. Registrar no FinOps o extrato reconciliado, a alocação por tenant e a taxa de câmbio aprovada. Configurar a chave criptografada por tenant em Configurações de IA, para separar os acessos. OPENAI_API_KEY do Worker permanece ausente e é somente alternativa de instalação. Validar permissão, limite e primeiro teste real.
2. Formalizar permissão das fontes e dos conjuntos reutilizáveis. Liberar inicialmente os feeds elegíveis. Para áudio, indicar stream autorizado e política de retenção antes de contratar capacidade.
3. Formalizar perímetro, vigência, série histórica e responsável por concessões. Homologar operações de escrita e liberar o piloto apenas após os gates aplicáveis.

[Registro da OBS-026](OBS-026.md) · [PR #25](https://github.com/fservio/observa/pull/25).
