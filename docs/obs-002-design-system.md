# OBS-002 · Design System Observa v1.0

O frontend ativa o design system com `data-observa-design="v1"`. Os tokens definem superfícies, tipografia, cores semânticas, foco e movimento. A camada de compatibilidade aplica esses padrões ao CSS legado. A identidade da instalação continua em `apps/web/src/branding.ts`. O gradiente de login e os controles legados usam as cores da instalação. Os novos componentes usam a paleta semântica do Observa.

## Uso

- Use `PageHeader`, `Button`, `MetricCard`, `LoadingState`, `EmptyState` e `ErrorState` para os estados e ações das novas telas.
- Use `EvidenceCard` com a origem, a situação de validação e a referência temporal recebidas do fluxo operacional. Os rótulos distinguem verificado, relato não confirmado, hipótese de IA e informação indisponível. Entradas desconhecidas caem em indisponível. Severidade desconhecida aparece como não classificada.
- Conhecimento é o piloto visual. O painel indica a indisponibilidade da integração documental e seus indicadores. Os antigos botões sem ação foram retirados.
- Relatórios usa os componentes compartilhados para cabeçalho, exportação e falhas. O menu móvel permite fechar com Escape e devolve o foco ao acionador.

## Comparação

Base `ed6a200` (OBS-001). O bundle inicial considera os JS e CSS referenciados pelo HTML. O total soma os assets do Vite. A compressão gzip foi calculada por arquivo com o mesmo procedimento nas duas builds.

| Medida | Antes | Depois | Diferença |
| --- | ---: | ---: | ---: |
| Inicial bruto | 251.535 B | 266.735 B | +15.200 B |
| Inicial gzip | 75.753 B | 78.772 B | +3.019 B |
| Total bruto | 1.188.485 B | 1.201.702 B | +13.217 B |
| Total gzip | 403.243 B | 405.749 B | +2.506 B |

A tipografia usa fontes instaladas no sistema. A remoção do import do Google Fonts elimina a requisição externa de fonte. Os módulos continuam carregados sob demanda. Nenhuma dependência foi adicionada.

## Revisão

A validação em Chromium usa respostas simuladas em um domínio de teste. As capturas estão marcadas como QA local. Os dez módulos, o login e o BI foram exercitados a 320, 390, 768, 1024 e 1440 px. O login anterior excedia o viewport em 14 px a 320 px. A versão candidata não apresentou overflow horizontal global nos cenários testados. Foram aprovados 130 testes unitários, typecheck e build. O projeto não tem script de lint. A avaliação de acessibilidade cobre navegação por teclado, foco, movimento reduzido, reflow e pares de contraste. Para ampliar a validação, audite os módulos com leitor de tela e confira o contraste das marcas de outras instalações. A auditoria de dependências reportou sete alertas nas ferramentas de desenvolvimento e zero nas dependências de produção. A atualização dessas ferramentas cabe em uma entrega própria.

Para reverter, use a reversão do commit da OBS-002. Remover a atribuição do atributo no ponto de entrada desliga os estilos condicionais.
