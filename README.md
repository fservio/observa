# Observa

Plataforma de monitoramento de reputação com painel executivo, fontes e termos de busca, classificação assistida por IA, incidentes, casos e relatórios. Esta instalação tem banco, filas e credenciais próprios.

## Estado inicial

- Banco sem fontes, termos, ocorrências ou credenciais de provedores. O administrador é criado pelo bootstrap protegido.
- Buscas desligadas: `COLLECTION_ENABLED=false` no servidor e nenhum cron configurado. Coletas manuais e execução das filas também estão bloqueadas.
- As migrações incluem um catálogo público de municípios do Piauí e políticas de classificação de saneamento. Os filtros geográficos e categorias ainda usam esse escopo; outros setores e estados exigem adaptação funcional, além da troca de marca.
- A seção Conhecimento ainda é uma interface inicial; não é uma base documental de IA implementada.

## Desenvolvimento

Requer Node.js 22 ou superior. Execute `npm ci`, `npm run db:migrate --workspace @observa/api`, `npm run dev:api` e `npm run dev` em terminais separados. Configure segredos locais em `apps/api/.dev.vars`, nunca no Git.

Validação: `npm run typecheck`, `npm test` e `npm run build`.

## Identidade e implantação

Edite `apps/web/src/branding.ts` para nome, símbolo, logotipo e cores principais. O logotipo pode apontar para um arquivo em `apps/web/public`. A personalização é aplicada ao reconstruir o frontend. O nome da organização nos relatórios vem do cadastro do tenant.

Configure os recursos exclusivos da instalação em `apps/api/wrangler.production.jsonc`. O Worker serve a API e o frontend no mesmo domínio; não é necessário um projeto Pages. `npm run deploy` constrói e publica ambos. Ajuste `WEB_ORIGIN` para o domínio utilizado. O frontend de produção usa sempre a API no mesmo domínio.

Os segredos `CREDENTIALS_ENCRYPTION_KEY` (32 bytes em base64url) e `BOOTSTRAP_TOKEN` devem ser criados por instalação com Wrangler. O endpoint `POST /api/auth/bootstrap` recebe organização, slug, nome, e-mail e senha, com cabeçalho `X-Bootstrap-Token`. Após criar o administrador, remova o segredo de bootstrap. Nenhum segredo de OpenAI ou Scrapfly é incluído; cadastre-os pela interface quando necessário.

## Ativar buscas posteriormente

Cadastre fontes, termos e credenciais; confirme os limites de consumo. Altere `COLLECTION_ENABLED` para `true` e publique novamente. Só configure crons após autorização operacional. Os horários do Cloudflare usam UTC. Sem termos correspondentes, o conteúdo não segue para classificação por IA. A chave global não bloqueia ações explícitas de classificação ou redação por IA; elas dependem das credenciais e configurações próprias.

## Segurança e isolamento

Não compartilhe banco, filas ou chave de criptografia entre instalações. Cookies de sessão usam o nome `observa_session`. `.local-secrets`, `.dev.vars`, arquivos `.env` privados e artefatos locais estão excluídos do Git. O administrador inicial recebe uma senha nova; usuários e senhas de outras instalações não são importados.


## Navegação

Cada módulo tem um endereço como `/#/monitoramento` ou `/#/relatorios`. A página é restaurada ao recarregar, e o histórico do navegador permite voltar e avançar entre módulos. Endereços inválidos e módulos indisponíveis para o perfil exibem a Visão executiva. O painel independente continua disponível em `/bi`.

O menu e o atalho de configurações usam a mesma regra de acesso da interface. A autorização das operações continua no servidor.
