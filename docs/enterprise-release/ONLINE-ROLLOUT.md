# Observa online · 4 de dezembro de 2026

A publicação do Observa foi atualizada da OBS-013 para o candidato que reúne o código até a OBS-023. O Worker ativo é observa, no domínio https://observa.fabioservio.workers.dev. O código vem de 8e0bfb957c4cb559f83bb2af30ba7e556081da72. A configuração que ativa o Sentinel foi versionada em e49d3f4d1bbb1cf798132833b16090054abb2d15 na branch release/observa-online.

| Evidência | Resultado |
| --- | --- |
| Compilação | Typecheck, build e simulação da configuração de produção passaram. |
| Testes | 153 da API, 93 do Web e 37 do Sentinel passaram. |
| Banco D1 | Oito migrações aplicadas, 0022 a 0029. Reconsulta confirmou 29 migrações e um tenant ativo. |
| Site | Página inicial, BI, health e arquivo compilado do painel do piloto retornaram HTTP 200. |
| Sentinel | Primeira varredura em produção concluída às 10h55min04s de Fortaleza, com registro para o tenant ativo. |
| Perímetro | A tela de login renderizou no Edge nos dois endereços. Sessão e inbox sem autenticação retornaram 401. A validação autenticada em produção depende de uma sessão autorizada. |
| Versão Cloudflare | 04c69dc0-3886-4580-8d0e-41b522e57bf2. Versão anterior ao deploy da sessão d37b1de1-2354-4ad8-bd29-d5089c34080f. |

## Disponibilidade e liberação

| Área | Estado e dependência |
| --- | --- |
| Aplicação principal, Shield, painel e BI | Versão consolidada publicada. Os fluxos já existentes no ambiente usam o banco Observa e as sessões da instalação. |
| Sentinel | Liberado para alertas internos de casos e SLA, com agendamento a cada cinco minutos. Pressão reputacional registrada continua desativada. |
| Coletas externas | Pausadas. Para retomar, é necessário confirmar fontes e prestadores autorizados, critério de custo e cadência. |
| Nexus, Atlas, Memory, Response e Institutional | Código implantado. Os módulos continuam limitados ao ambiente de testes pelo backend. Uma liberação em produção exige compatibilizar flags e rotas com as mesmas permissões e validar recortes, evidências e permissões com dados autorizados. |
| Radar, AI Core, Semantic, Copilot e Editor | Código implantado, com execução bloqueada. Liberar leitura e processamento externo separadamente, revisar limites e egress, testar o consumo e validar casos de indisponibilidade. |
| Voice e Radio Capture | Código e tabelas implantados. Faltam bindings de R2 e fila de produção, roteamento para o consumidor de produção, autorização de fontes, ensaio de retenção e trava de gastos. |
| Forecast | Código e tabelas implantados. Avaliação em shadow mode depende de escopo e baseline autorizados. |
| AEGEA Pilot | Prévia ainda exige ambiente local e planos sintéticos. Operação real depende de desenho de produção, grants, segregação formal entre concessionárias, integração da reserva financeira e aprovação RC2. |

[Relatório OBS-023](../pilot/REPORT.md) · [Dossiê RC2](../pilot/dossier-rc2.json).

## Recuperação

Para regressão de aplicação, selecione a versão anterior revisada no Cloudflare. A programação do Sentinel é configuração separada do Worker e deve ser verificada ao reverter. As migrações deste rollout são aditivas. Para regressão de código, mantenha o schema e as gravações pós-deploy. A restauração integral do D1 depende de interrupção das escritas e revisão das transações posteriores ao marcador. Foi confirmado um marcador do Time Travel antes da migração, mantido no histórico operacional do rollout.
