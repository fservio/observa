# Indicadores e aceitação — metas propostas
Congelar definição, escopo e metas antes da coleta avaliada. Medir por tenant (ADT/ADP); discriminar município e tipo de fonte no relatório, sem ocultar lacunas por agregação. Avaliador independente documenta método, seleção aleatória/estratificada, período, duplicidades, itens excluídos e evidências. Amostras abaixo do mínimo são inconclusivas, jamais aprovadas.
| KPI | Fórmula | Meta | Mínimo por tenant |
|---|---|---|---|
| Cobertura | janelas executadas / janelas previstas | >= 95% | 20 |
| Precisão de sinais | TP/(TP+FP) | >= 85% | 30 sinais revisados |
| Recall de sinais | TP/(TP+FN) | >= 80% | 30 manifestações relevantes identificadas independentemente |
| Detecção digital | p95 publicação → disponibilidade, min | <= 30 | 20 timestamps válidos |
| Reconhecimento | p95 sinal → reconhecimento humano durante janela, min | <= 60 | 20 |
| Atribuição | p95 reconhecimento → responsável e prazo, min | <= 60 | 20 |
| Fatos críticos rastreáveis | fatos com suporte revisado / fatos críticos revisados | 100% | 20 |
| Revisão editorial | mediana de tempo útil minuta → decisão, min | <= 60 | 10 |
| Compromissos no prazo | concluídos no prazo / compromissos vencidos no período (inclui abertos vencidos) | >= 90% | 10 |
| Rádio (se aprovado) | p95 fim do trecho → transcrição disponível, min | <= 5 | 20 |
| Rádio (se aprovado) | cobertura de janelas por estação/tenant | >= 95% | 10 por estação; consolidar menor taxa |
| Rádio (se aprovado) | WER = (S+D+I)/N palavras de referência | <= 25% | 1000 palavras rotuladas |
Metas adicionais: zero incidentes críticos e P0/P1 abertos, ausência de vazamento nos testes negativos; limites orçamentários respeitados; autorização vigente; revisão independente. Nenhum erro factual operacional crítico em minutas aprovadas da amostra. Bloqueios não compensáveis.
## Métodos
TP: alerta relevante; FP: alerta irrelevante; FN: manifestação relevante não detectada. Recall exige revisão de corpus independente incluindo itens não alertados; não estimar a partir apenas dos alertas. Excluir duplicatas segundo regra congelada. WER pode exceder 100%; não é índice de confiança.
p95 nearest rank ceil(0,95*n), mediana usual. Latências não negativas; horas fora da janela humana excluídas apenas com relógio de tempo útil pactuado; reportar também tempo corrido e exclusões. Ausência de timestamp não é zero; se menos de 90% dos itens elegíveis possuem timestamps válidos, resultado inconclusivo (dossiê informa eligible e values).
Baseline: amostra comparável do processo anterior, período/escopo/método/tipo de ocorrência e esforço; relatar mediana e p95, sem inferência causal. Tempo de trabalho em minutos não é tempo corrido. Se sem baseline, não afirmar ganho observado; decisão de expansão fica pendente.
## Avaliador local
pilot_eval.py recebe dossiê JSON agregado (dados de origem mantidos em ambiente autorizado). Exige números, referências de evidência, amostra, responsável e revisão independente declarados. Verifica consistência formal e metas; NÃO autentica evidências, não mede sozinho, não aprova RC2/GA, nem integra ao backend. Campos null = não medido. O modelo em dossier.template.json não possui dados reais. Radio fora do escopo requer decisão expressa do cliente no dossiê (campo radio_scope = excluded + referência). Se autorizado, validar por tenant e estação, sem compensação por médias.
