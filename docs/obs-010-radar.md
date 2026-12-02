# OBS-010 · Observa Radar

**NO-GO para ativação operacional.** A sprint foi desenvolvida sobre `c81bbdc`, que contém o candidato e as evidências da OBS-009. O relatório da [Integration Gate](integration-gate/RELEASE-REPORT.md) segue em NO-GO. A implementação Radar está no commit `745f37a`. As flags `RADAR_ENABLED`, `RADAR_DISCOVERY_ENABLED`, `RADAR_RELEASE_APPROVED` e `RADAR_PREVIEW_ENABLED` são falsas nos três arquivos Wrangler versionados. Nenhum ambiente remoto recebeu a versão.

## Integração realizada

| Área | Integração |
| --- | --- |
| Descoberta e revisão | O Worker monta até oito consultas por operação a partir do município oficial e de temas públicos de saneamento. Resultados de um intermediário autorizado passam por validação de consulta e HTTPS e são deduplicados por domínio, tenant e município. Guarda a referência, o provedor, tema, consulta, data e decisão de revisão. Aprovar uma candidata registra a decisão sem cadastrá-la como fonte ativa ou gerar trabalho de coleta. |
| Cobertura | O Radar registra quais fontes existentes são esperadas para cada município. Combina estado, última coleta, falhas e bloqueios e distingue cobertura desconhecida, parcial, ponto cego e fontes atualizadas. A cobertura alimenta o Nexus quando a prévia Radar ou a execução estiver disponível em staging. Os 224 códigos cadastrados coincidem com os retornados no [catálogo oficial de municípios do Piauí](https://servicodados.ibge.gov.br/api/v1/localidades/estados/22/municipios). |
| Agendamento | O motor usa prioridade cadastrada, intervalo de 15 a 1.440 min, espera progressiva e promoção de fontes atrasadas. Reusa `collection_runs`, `work_jobs` e o par produtor/consumidor de Queues existente. Em staging operacional futuro, os RSS integrados ao Radar não concorrem com o cron legado. O lote depende de `COLLECTION_ENABLED` e das aprovações Radar. |
| FinOps | A migração 0018 introduz orçamento em micros de dólar, reservas, limites, política de fontes e cadastros territoriais. Em um lote transacional D1, a reserva cria o registro persistente e o trabalho da fila ou nenhum deles. O consumo usa transição atômica e não reenvia uma chamada externa de resultado incerto. O teto diário é por tenant. Os limites de janela são dois por domínio, até 12 por conector RSS verificado e até quatro lotes de busca para o provedor, subordinados ao limite do destino. Há limite de três tentativas diárias por fonte. A atualização de orçamento e a conciliação são restritas ao administrador de plataforma no tenant. |
| Conteúdo | O RSS passa pelo parser e filtro por termos existentes. A coleta mantém fonte e data original quando disponível e deixa o município do acontecimento em aberto. Coletas válidas sem menções atualizam a saúde da fonte. Menções seguem no fluxo normal de classificação e ficam disponíveis para análise revisável no Nexus. O Radar não transforma hipóteses do Nexus em alertas ou fusões. |
| Interface | A Application Shell exibe a prévia Radar somente em staging e para perfis autorizados. O painel mostra fontes, saúde, histórico, próxima coleta quando disponível, frequência, motivos, candidatas, cobertura e orçamento. O técnico pode consultar. Administradores autorizados revisam candidatas e cadastro territorial. |

## Limites de segurança e operação

O Worker Observa não abre conexões públicas para endereços descobertos. O adaptador só chama rotas fixas do Service Binding `RADAR_EGRESS`. Para RSS, valida HTTPS e host exato da política, recusa redirecionamentos e exige o contrato de acesso do intermediário. Aplica timeout de 12 s, limite de 128 KiB para JSON e 90 kB para XML. Endereços candidatos são referências para revisão humana, com parâmetros de consulta removidos.

O filtro de URL e o identificador de política não comprovam validação DNS/IP nem proteção contra DNS rebinding. A conexão externa teria de ocorrer em um serviço isolado, auditado e provisionado separadamente, com IP público validado e fixado à conexão, bloqueio de redes privadas e reservadas, restrição de saltos, política de robots, termos e licença. O binding não está configurado. Nenhum conector de saída foi aprovado. Os conectores anteriores continuam usando seus fluxos existentes. [Cloudflare Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) · [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html)

Os testes verificam o contrato com intermediário sintético e a recusa de destino divergente, redirecionamento e ativação sem aprovação. DNS, IP no momento da conexão, controles externos de robots e execução distribuída no Cloudflare permanecem pendentes. A expansão é determinística. A integração com o AI Core depende de autorização e de fluxo seguro próprio. Os termos cadastrados no produto foram preservados e nenhum dado privado compõe as consultas externas.

A referência de conciliação é individual e informada por um administrador a partir do comprovante do fornecedor. A API impede repetições e preserva a cobrança desconhecida. Reservas comprovadamente não iniciadas vencem sem cobrança. `Retry-After` alimenta bloqueios compartilhados do domínio e do provedor. O custo real e a conciliação com fatura ainda não foram medidos. A reserva controla chamadas Radar, separadas dos débitos de conectores legados.

## Evidências

- `bash test-local.sh`: 51 testes do pacote passaram.
- `npm ci`, `npm run typecheck`, `npm test` e `npm run build`: 99 testes da API e 90 da web. O projeto não declara lint. A instalação manteve os avisos de dependências já registrados no gate anterior.
- Teste local de dois tenants e cinco perfis, deduplicação, descoberta por transporte controlado, revisão sem coleta, filtros, orçamento, fila existente, entrega repetida, falha, janela de bloqueio e conciliação isolada. A fila foi exercitada no teste de integração por um adaptador de teste, mantendo o mesmo produtor e consumidor de negócio.
- Worker com D1 local e somente a prévia de interface habilitada. A leitura de 224 municípios teve p50 de **41,33 ms** e p95 de **56,55 ms**, em 15 leituras após aquecimento. Em 20 reservas concorrentes com a mesma cota, duas passaram. O ensaio realizou zero requisições pagas ou visitas a portais. O bundle sob demanda do Radar ficou em aproximadamente **3 kB gzip**. [Métricas](radar/metrics.json)
- [Desktop](radar/radar-desktop.png), [mobile](radar/radar-mobile.png) e [revisão de candidatas](radar/radar-candidatas.png). Capturas com dados sintéticos em D1 e o estado de coleta/descoberta desabilitada.

- Banco vazio com 18 migrações, upgrade local 0017→0018, reaplicação idempotente e restauração com preservação da amostra. Integridade OK e zero violações referenciais. [Recuperação D1](radar/d1-recovery.json) · [Auditor](radar/radar-audit.json)

## Retorno e liberação

Manter ou colocar `RADAR_ENABLED=false` e `RADAR_DISCOVERY_ENABLED=false`. Para retirar a interface de prévia, usar `RADAR_PREVIEW_ENABLED=false`. Se necessário, restaurar a versão anterior da aplicação e conservar as tabelas aditivas, revisões e histórico financeiro para conciliação. Reservas iniciadas exigem verificação individual; não reenviar uma execução incerta. A migração foi testada apenas localmente.

O GO exige fechar a OBS-009, validar e autorizar o serviço externo e seus provedores, aprovar as fontes e respectivos termos, verificar filas e orçamento sob concorrência distribuída e calibrar precisão e custo por sinal útil em amostra autorizada. Cobertura cadastrada descreve a saúde de observação das fontes e não estabelece qualidade do saneamento.
