# OBS-003 · Application Shell

A OBS-003 parte da `main` no commit `a8a9912`, que contém a navegação por URL da OBS-001 e o design system da OBS-002. O novo shell organiza as dez páginas existentes em Inteligência, Resposta, Conhecimento e Administração. O cabeçalho mostra organização, área e página ativa. A rota `/bi` conserva sua interface independente.

## Interação e segurança

- A busca local aceita acentos e sinônimos. Abra com Ctrl+K, Cmd+K ou pelo cabeçalho. Use as setas para percorrer os resultados, Enter para abrir e Esc para fechar. O diálogo devolve o foco ao acionador no cancelamento e direciona o foco ao conteúdo na seleção. Campos de edição, modais existentes e o detalhe móvel do Monitoramento têm precedência sobre o atalho.
- O catálogo de comandos, o menu e o atalho de configurações usam a mesma política de acesso da OBS-001. A resolução do fragmento continua validando a página solicitada. Diretor e operador caem na Visão executiva ao abrir Configurações diretamente no modo conectado.
- A organização exibida vem da sessão autenticada. A paleta pesquisa apenas o catálogo local de páginas. Não há novas chamadas de API, troca de organização, ações fictícias, alteração de sessão no servidor ou dependências adicionais. A autorização continua no backend.
- O logout usa o endpoint existente. Em caso de falha, o usuário permanece na sessão atual, recebe um aviso e pode tentar novamente. O mesmo tratamento vale para o BI.

## Validação

A instalação pelo lockfile, o typecheck, o build e 142 testes unitários passaram. O repositório não tem script de lint. O Chrome local, com respostas simuladas, exercitou os dez módulos, login, logout, falha de logout, BI, histórico e recarga, permissões dos cinco perfis, teclado, foco, modais de Fontes e Termos e o detalhe móvel do Monitoramento.

A matriz cobre 320, 390, 768, 1024 e 1440 px sem overflow horizontal global. O zoom de 200% foi aplicado no próprio Chrome em um perfil descartável. A janela de teste passou de 1280 a 640 pixels CSS e de DPR 1 a 2. A navegação, a paleta, o BI e textos extensos foram conferidos nesse cenário. A verificação de foco foi automatizada. A avaliação com leitor de tela real permanece como revisão manual.

## Bundle

A comparação usa o mesmo lockfile e o mesmo método gzip por arquivo. O bundle inicial corresponde a JS e CSS referenciados pelo HTML. O total inclui os demais arquivos gerados em assets.

| Medida | OBS-002 | OBS-003 | Diferença |
| --- | ---: | ---: | ---: |
| Inicial bruto | 266.735 B | 280.975 B | +14.240 B |
| Inicial gzip | 78.772 B | 82.073 B | +3.301 B |
| Total bruto | 1.201.702 B | 1.215.716 B | +14.014 B |
| Total gzip | 405.749 B | 408.885 B | +3.136 B |

Os módulos continuam carregando sob demanda. A comparação mede tamanho transferível, sem inferir tempo de carregamento em rede. Reverta o commit da OBS-003 para restaurar o shell anterior.
