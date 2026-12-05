import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Clock3, Gauge, KeyRound, Plus, RadioTower, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { api, request } from "../api";
import { WebDiscoveries } from '../components/WebDiscoveries';
import type { CollectionUsageSummary, Source, User } from "../types";

const sourceTypeLabels: Record<string, string> = {
  instagram: "Instagram",
  news_portal: "Portal de notícias",
  website: "Site",
  rss: "Feed RSS",
  manual: "Entrada manual",
  webhook: "Webhook",
};

const providerLabels: Record<string, string> = {
  direct: 'Leitura direta · sem Scrapfly',
  meta: "Meta oficial",
  scrapfly: "Scrapfly",
  rss: "RSS nativo",
  google: "Google Search · legado",
  native: "Interno",
  openai: 'Busca web · OpenAI',
};

type SharedScrapfly = { configured: boolean; candidates: Array<{ id: string; name: string }> };
const sharedScrapflyPath = "/api/integrations/scrapfly/instagram";

export function SourcesPage({ user }: { user: User }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [deleteTarget,setDeleteTarget]=useState<Source|null>(null);
  const [deleteError,setDeleteError]=useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [configSource, setConfigSource] = useState<Source | null>(null);
  const [usage, setUsage] = useState<CollectionUsageSummary | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [sharedScrapfly, setSharedScrapfly] = useState<SharedScrapfly | null>(null);
  const [sharedError, setSharedError] = useState("");
  const [sharedSourceId, setSharedSourceId] = useState("");
  const [sharedOpen, setSharedOpen] = useState(false);
  const canManageSharedScrapfly = !api.demoMode && ["platform_admin", "tenant_admin"].includes(user.role);

  const [connector, setConnector] = useState('news_portal:direct');
  const canConfigure = ["platform_admin", "tenant_admin", "technician"].includes(user.role) || api.demoMode;

  useEffect(() => {
    Promise.all([api.sources(), api.collectionUsage()]).then(([sourceItems, usageSummary]) => {
      setSources(sourceItems);
      setUsage(usageSummary);
    }).catch((error: Error) => setNotice(error.message));
  }, []);

  useEffect(() => {
    setSharedScrapfly(null);
    setSharedError("");
    setSharedOpen(false);
    setSharedSourceId("");
    if (!canManageSharedScrapfly) return;
    const controller = new AbortController();
    void request<SharedScrapfly>(sharedScrapflyPath, { signal: controller.signal })
      .then(setSharedScrapfly)
      .catch(() => {
        if (!controller.signal.aborted) setSharedError("Não foi possível consultar a chave compartilhada.");
      });
    return () => controller.abort();
  }, [canManageSharedScrapfly, user.tenantId, user.id]);

  async function saveSharedKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = sharedSourceId ? { sourceId: sharedSourceId } : { apiKey: String(form.get("sharedApiKey") ?? "") };
    setSaving(true);
    setSharedError("");
    try {
      const settings = await request<SharedScrapfly>(sharedScrapflyPath, { method: "PUT", body: JSON.stringify(input) });
      setSharedScrapfly(settings);
      setSharedOpen(false);
      setSharedSourceId("");
      setNotice("Chave compartilhada do Instagram salva no cofre.");
    } catch (error) {
      setSharedError(error instanceof Error ? error.message : "Não foi possível salvar a chave compartilhada.");
    } finally {
      setSaving(false);
    }
  }

  async function removeSource(){
    if(!deleteTarget)return;setSaving(true);setDeleteError('');
    try{await api.deleteSource(deleteTarget.id);setSources(items=>items.filter(s=>s.id!==deleteTarget.id));setNotice(`Fonte ${deleteTarget.name} excluída. Histórico preservado.`);setDeleteTarget(null);}
    catch(e){setDeleteError(e instanceof Error?e.message:'Não foi possível excluir a fonte.');}
    finally{setSaving(false);}
  }
  async function runCollection(sourceId?: string) {
    try {
      setSaving(true);
      const result = await api.runCollection(sourceId);
      setNotice(api.demoMode ? 'Simulação: nenhuma coleta real foi iniciada.' : result.sourceCount === 0 ? 'Nenhuma fonte habilitada para coleta.' : 'Coleta registrada. Acompanhe em Coletas e processamento.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível iniciar a coleta.'); }
    finally { setSaving(false); }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    const form = new FormData(event.currentTarget);
    const [type = "news_portal", providerValue = "scrapfly", mode] = String(form.get("connector")).split(":");
    const provider = providerValue as Source["provider"];
    const config = provider === 'openai'
      ? { target: mode === 'instagram_search' ? 'instagram' : 'web', ...(mode === 'instagram_search' ? {scrapflySourceId:String(form.get('scrapflySourceId'))} : {}), automatic: mode === 'instagram_search' || form.get('automatic') === 'on', municipalitiesPerRun: Number(form.get('municipalitiesPerRun')), maxTermsPerRun: Number(form.get('maxTermsPerRun')), maxCandidates: Number(form.get('maxCandidates')), dailyRequests: Number(form.get('dailyRequests')), days: Number(form.get('days')) }
      : mode === 'google_search'
      ? { mode, maxTermsPerRun: Number(form.get('maxTermsPerRun')), pagesPerTerm: Number(form.get('pagesPerTerm')), maxArticlesPerRun: Number(form.get('maxArticlesPerRun')), maxRequestsPerRun: 8, creditStop: Number(form.get('creditStop')), days: Number(form.get('days')) }
      : provider === "google"
      ? { maxTermsPerRun: 10, resultsPerTerm: 10, dateRestrict: "d7" }
      : provider === "scrapfly"
        ? { renderJs: true, antiScrapingProtection: true, proxyPool: "public_datacenter_pool", country: "br" }
        : {};
    const input = {
      type,
      provider,
      name: String(form.get("name")),
      baseUrl: String(form.get("baseUrl") || ""),
      territory: String(form.get("territory") || ""),
      scope: String(form.get("scope")),
      priority: String(form.get("priority")),
      config,
    };
    try {
      const created = await api.createSource(input);
      setSources((current) => [...current, {
        id: created.id,
        ...input,
        collector_mode: mode,
        base_url: input.baseUrl,
        schedule: "three_times_daily",
        status: created.status,
      }]);
      setModalOpen(false);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível cadastrar a fonte.'); } finally {
      setSaving(false);
    }
  }

  async function saveCredentials(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configSource) return;
    setSaving(true);
    const form = new FormData(event.currentTarget);
    const credentials = Object.fromEntries(
      ["apiKey", "searchEngineId", "accountId", "accessToken", "apiVersion"]
        .map((field) => [field, String(form.get(field) || "")] as const)
        .filter(([, value]) => value.trim()),
    );
    try {
      await api.saveSourceCredentials(configSource.id, {
        label: String(form.get("label") || configSource.name),
        credentials,
      });
      setSources((current) => current.map((source) =>
        source.id === configSource.id ? { ...source, status: "active" } : source,
      ));
      if (canManageSharedScrapfly && configSource.provider === "scrapfly" && configSource.type === "instagram") {
        const savedSource = { id: configSource.id, name: configSource.name };
        setSharedScrapfly(current => current && ({
          ...current, candidates: [...current.candidates.filter(item => item.id !== savedSource.id), savedSource],
        }));
      }
      setConfigSource(null);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível salvar a credencial.'); } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <section className="page-header compact-header">
        <div><span className="eyebrow">Configuração técnica</span><h1>Fontes e APIs</h1><p>Gerencie redes sociais, portais e ciclos de coleta por território.</p></div>
        {canConfigure && <button className="primary-button" onClick={() => setModalOpen(true)}><Plus />Adicionar fonte</button>}
      </section>

      {notice && <div className="toast">{notice}</div>}
      {canManageSharedScrapfly && <section className="panel case-editor" aria-label="Chave Scrapfly do Instagram">
        <h2>Chave Scrapfly do Instagram</h2>
        <p>{sharedScrapfly?.configured ? "Chave padrão cadastrada para os perfis desta organização."
          : "Cadastre uma chave ou reaproveite a chave de um perfil. A coleta continua sujeita ao estado de cada fonte."}</p>
        {sharedError && <p role="alert">{sharedError}</p>}
        {!sharedOpen && <button className="secondary-button" disabled={saving || !sharedScrapfly}
          onClick={() => { setSharedOpen(true); setSharedError(""); }}>
          {sharedScrapfly?.configured ? "Alterar chave padrão" : "Configurar chave padrão"}
        </button>}
        {sharedOpen && <form className="settings-form" onSubmit={saveSharedKey}>
          {!!sharedScrapfly?.candidates.length && <label className="full-field">
            <span>Credencial para usar como padrão</span>
            <select value={sharedSourceId} onChange={event => setSharedSourceId(event.target.value)}>
              <option value="">Cadastrar uma nova chave</option>
              {sharedScrapfly.candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>}
          {!sharedSourceId && <label className="full-field"><span>API key da Scrapfly</span>
            <input name="sharedApiKey" type="password" autoComplete="new-password" required maxLength={512} />
          </label>}
          <div className="modal-actions full-field">
            <button type="button" className="secondary-button" disabled={saving}
              onClick={() => { setSharedOpen(false); setSharedSourceId(""); setSharedError(""); }}>Cancelar</button>
            <button className="primary-button" disabled={saving}>Salvar chave padrão</button>
          </div>
        </form>}
      </section>}
      <section className="source-summary-grid integration-summary">
        <article><span className="summary-icon aqua"><RadioTower /></span><div><strong>{sources.filter((source) => source.status === "active").length}</strong><span>fontes ativas</span></div></article>
        <article><span className="summary-icon amber"><KeyRound /></span><div><strong>{sources.filter((source) => source.status === "pending_credentials").length}</strong><span>aguardando credenciais</span></div></article>
        <article><span className="summary-icon blue"><Clock3 /></span><div><strong>3× ao dia</strong><span>consolidação automática</span></div></article>
        <article><span className="summary-icon purple"><Gauge /></span><div><strong>{(usage?.totals.providerCredits ?? 0).toLocaleString("pt-BR")}</strong><span>créditos Scrapfly · 30 dias</span></div></article>
      </section>

      <section className="panel sources-panel">
        <div className="panel-heading"><div><h2>Catálogo de fontes</h2><p>Credenciais sensíveis nunca são exibidas após o cadastro.</p></div><button className="secondary-button" disabled={saving} onClick={() => runCollection()}><RefreshCw />Executar coleta</button></div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Fonte</th><th>Provedor</th><th>Cobertura</th><th>Coleta</th><th>Última execução</th><th>Situação</th><th></th></tr></thead>
            <tbody>{sources.map((source) => (
              <tr key={source.id}>
                <td><div className="source-name"><span className={`source-type source-${source.type}`}>{source.type === "instagram" ? "IG" : source.type === "rss" ? "RSS" : "WEB"}</span><span><strong>{source.name}</strong><small>{sourceTypeLabels[source.type] ?? source.type}</small></span></div></td>
                <td><span className={`provider-badge provider-${source.provider}`}>{source.collector_mode === 'google_search' ? 'Google via Scrapfly' : source.collector_mode === 'reader_publico' ? 'Leitor público' : providerLabels[source.provider] ?? source.provider}</span></td>
                <td>{source.catalog_evidence
                  ? <><strong>{source.municipality ?? "Município a confirmar"}</strong><small className="cell-subtitle">{source.catalog_evidence}</small></>
                  : <><strong>{source.scope === "municipal" ? source.municipality ?? "A definir" : source.territory ?? (source.scope === "state" ? "Todo o Piauí" : "A definir")}</strong><small className="cell-subtitle">{source.scope === "state" ? "Estadual" : source.scope === "municipal" ? "Municipal" : "Territorial"}</small></>}
                </td>
                <td>{source.type==="instagram"?"Coleta por perfil":"06h · 12h · 18h"}{source.ig_links!=null && <small className="cell-subtitle">{source.ig_links} links no histórico · últimos 7 dias: {source.ig_reads7} leituras de legenda, {source.ig_mentions7} menções e {source.ig_classified7} classificadas</small>}{Boolean(source.pending_posts) && <small className="cell-subtitle">{source.pending_posts} links aguardando leitura</small>}{Boolean(source.failed_posts) && <small className="job-error">{source.failed_posts} publicações indisponíveis após 3 tentativas</small>}{canConfigure && ['active', 'error'].includes(source.status) && source.provider !== 'native' && <button className="text-button" disabled={saving} onClick={() => runCollection(source.id)}>Coletar esta fonte</button>}</td>
                <td>{source.last_collected_at ? new Date(source.last_collected_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "Ainda não executada"}{source.last_error && <small className="job-error" role="status">{source.last_error}</small>}</td>
                <td><span className={`status-label status-${source.status}`}>{source.status === "active" ? <CheckCircle2 /> : <CircleAlert />}{source.status === "active" ? "Ativa" : source.status === "error" ? "Falha de leitura" : source.status === "paused" ? "Pausada" : "Configurar API"}</span></td>
                <td>{canConfigure && source.provider === 'openai' && <span>Chave e modelo em Configurações de IA</span>}{source.type === "instagram" && source.provider === "scrapfly" && sharedScrapfly?.configured
                  ? <span>Chave compartilhada</span>
                  : canConfigure && ["meta", "scrapfly", "google"].includes(source.provider) && <button className="text-button" onClick={() => setConfigSource(source)}>Configurar</button>}{canConfigure&&!api.demoMode&&<button className="text-button" disabled={saving} aria-label={`Excluir ${source.name}`} onClick={()=>{setDeleteError('');setDeleteTarget(source);}}><Trash2/>Excluir</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      {usage?.openai && <p className="form-note">Busca OpenAI · últimos 30 dias: {usage.openai.requests} tentativas de API · {usage.openai.toolCalls} chamadas de ferramenta informadas · {usage.openai.inputTokens.toLocaleString('pt-BR')} tokens de entrada · {usage.openai.outputTokens.toLocaleString('pt-BR')} tokens de saída. {usage.openai.unknownUsage} tentativa(s) sem uso informado. Valores parciais em falhas; confira a cobrança no painel OpenAI. A descoberta não consome créditos Scrapfly; a leitura de links Instagram consome e aparece separadamente.</p>}
      <WebDiscoveries user={user} />

      {deleteTarget && <div className="modal-backdrop"><section className="modal panel" role="dialog" aria-modal="true" aria-labelledby="delete-source-title"><div className="modal-head"><h2 id="delete-source-title">Excluir fonte</h2><button className="icon-button" aria-label="Fechar" disabled={saving} onClick={()=>setDeleteTarget(null)}><X/></button></div><p>Excluir <strong>{deleteTarget.name}</strong> do monitoramento?</p><p>{deleteTarget.base_url}</p><p>As próximas coletas desta fonte serão canceladas e suas credenciais serão removidas. As matérias, os casos e o histórico já registrados serão preservados. Uma consulta ao provedor que já começou pode terminar.</p>{deleteError&&<p role="alert">{deleteError}</p>}<div className="modal-actions"><button className="secondary-button" disabled={saving} onClick={()=>setDeleteTarget(null)}>Cancelar</button><button className="primary-button" disabled={saving} onClick={removeSource}>{saving?'Excluindo…':'Confirmar exclusão'}</button></div></section></div>}
      {modalOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="new-source-title">
            <div className="modal-head"><div><span className="eyebrow">Nova integração</span><h2 id="new-source-title">Adicionar fonte</h2></div><button className="icon-button" onClick={() => setModalOpen(false)} aria-label="Fechar"><X /></button></div>
            <form onSubmit={submit} className="source-form">
              <label className="full-field"><span>Método de coleta</span><select name="connector" required value={connector} onChange={(e) => setConnector(e.target.value)}><option value="news_portal:direct">Portal · Leitura direta (página e RSS)</option><option value="instagram:meta">Instagram oficial · API Meta</option><option value="instagram:scrapfly">Instagram público · Scrapfly</option><option value="website:openai">Busca web via OpenAI</option><option value="website:openai:instagram_search">Instagram · Descoberta OpenAI e leitura Scrapfly</option><option value="website:scrapfly:google_search">Busca Google via Scrapfly</option><option value="website:google">Google oficial · legado (clientes antigos)</option><option value="rss:rss">Portal · Feed RSS</option><option value="news_portal:scrapfly">Portal · Scrapfly</option><option value="manual:native">Entrada manual</option><option value="webhook:native">Sistema externo · Webhook</option></select></label>
                <label><span>Nome</span><input name="name" required placeholder="Ex.: Portal Notícias de Picos" /></label>
                {connector.startsWith('website:openai') && <>
                  <p className="settings-warning full-field">Usa a chave e o modelo de Configurações de IA. A IA precisa estar habilitada e o modelo deve suportar web_search. A busca não exige chave Google. Para Instagram, a leitura utiliza a integração Scrapfly selecionada.</p>
                  <label className="full-field" hidden={!connector.endsWith(':instagram_search')}>Fonte Scrapfly para leitura<select name="scrapflySourceId" required={connector.endsWith(':instagram_search')}><option value="">Selecione</option>{sources.filter(s=>s.provider==='scrapfly' && ['active','error'].includes(s.status)).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Termos por execução (1–10)<input name="maxTermsPerRun" type="number" min={1} max={10} defaultValue={8} required /></label>
                  <label>Referências por execução (1–30)<input name="maxCandidates" type="number" min={1} max={30} defaultValue={10} required /></label>
                  <label>Tentativas diárias por fonte (UTC)<input name="dailyRequests" type="number" min={1} max={12} defaultValue={3} required /></label>
                  <label>Municípios em rodízio (1–24)<input name="municipalitiesPerRun" type="number" min={1} max={24} defaultValue={8} required /></label>
                  <label className="full-field"><input name="automatic" type="checkbox" defaultChecked disabled={connector.endsWith(':instagram_search')} /> Ler publicações e encaminhar automaticamente após conferir os termos</label>
                  <label>Janela solicitada (dias)<input name="days" type="number" min={1} max={30} defaultValue={7} required /></label>
                  <p className="form-note full-field">Uma chamada à API por execução, até duas chamadas da ferramenta e 2.000 tokens de saída. Busca estadual e municípios em rodízio. A pesquisa usa somente termos cadastrados e a lista pública de municípios; não envia dados dos casos ou incidentes internos. Na busca Instagram, os termos dos canais Instagram e todos alternam entre execuções; a busca de portais usa os termos de sites e todos. Na modalidade Instagram, até cinco publicações originais são lidas por rotina com a integração Scrapfly selecionada; o canal permanece Instagram e o serviço de descoberta fica registrado. Nos demais casos, a leitura automática reaproveita o extrator de portais; só o corpo original com termos e evidência de localização no Piauí entra na classificação. Links bloqueados ou ambíguos ficam visíveis para revisão. Não altera confirmação ou resolução de incidentes. A janela é uma orientação de pesquisa, não uma data comprovada. No modo automático, continuações reutilizam os links sem repetir a busca paga da mesma rotina. Falhas de busca contam no limite diário. Cobrança OpenAI separada dos créditos Scrapfly; não é um teto monetário. Limites definidos no cadastro.</p>
                </>}
                {connector.endsWith(':google_search') && <>
                  <p className="settings-warning full-field">Busca intermediada pelo Scrapfly, não pela API oficial Google. A chave Scrapfly será cadastrada no cofre após salvar. URL principal não é utilizada nesta modalidade.</p>
                  <label>Termos por execução (1–5)<input name="maxTermsPerRun" type="number" min={1} max={5} defaultValue={2} required /></label>
                  <label>Páginas por termo (1–2)<input name="pagesPerTerm" type="number" min={1} max={2} defaultValue={1} required /></label>
                  <label>Matérias por execução (0–5)<input name="maxArticlesPerRun" type="number" min={0} max={5} defaultValue={3} required /></label>
                  <label>Janela solicitada (dias)<input name="days" type="number" min={1} max={30} defaultValue={7} required /></label>
                  <label>Limiar de créditos por execução<input name="creditStop" type="number" min={1} max={1000} defaultValue={200} required /></label>
                  <p className="form-note full-field">Piloto: até 8 requisições somando buscas e matérias. Os primeiros termos ativos do canal Google/todos são priorizados; os demais ficam fora deste piloto. O limiar interrompe novas chamadas após atingir o consumo informado, mas a última chamada pode ultrapassá-lo. Créditos ausentes suspendem novas chamadas. Sem horário de publicação comprovado, não será calculada velocidade a partir dessas matérias.</p>
                </>}
                {connector === 'website:google' && <p className="settings-warning full-field">A Custom Search JSON API está fechada para novos clientes. Use Google via Scrapfly para esta nova integração.</p>}
              {!connector.startsWith('website:openai') && <label className="full-field"><span>URL principal</span><input name="baseUrl" type="url" placeholder="https://" /></label>}
              <label><span>Território</span><input name="territory" placeholder="Ex.: Vale do Rio Guaribas" /></label>
              <label><span>Abrangência</span><select name="scope" defaultValue="state"><option value="municipal">Municipal</option><option value="territorial">Territorial</option><option value="state">Estadual</option></select></label>
              <label><span>Prioridade</span><select name="priority"><option value="critical">Crítica</option><option value="high">Alta</option><option value="normal">Normal</option><option value="low">Baixa</option></select></label>
              <div className="form-note full-field"><KeyRound /><span>Meta, Scrapfly e Google terão uma segunda etapa segura para as credenciais. RSS e webhooks não exigem chaves nesta etapa.</span></div>
              <div className="modal-actions full-field"><button type="button" className="secondary-button" onClick={() => setModalOpen(false)}>Cancelar</button><button className="primary-button" disabled={saving}>{saving ? "Salvando…" : "Cadastrar fonte"}</button></div>
            </form>
          </section>
        </div>
      )}

      {configSource && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="credentials-title">
            <div className="modal-head"><div><span className="eyebrow">Cofre de integrações</span><h2 id="credentials-title">Configurar {configSource.name}</h2></div><button className="icon-button" onClick={() => setConfigSource(null)} aria-label="Fechar"><X /></button></div>
            <form onSubmit={saveCredentials} className="source-form">
              <div className="vault-notice full-field"><ShieldCheck /><div><strong>Armazenamento protegido</strong><span>Os dados são criptografados antes de chegar ao banco e não poderão ser consultados na interface.</span></div></div>
              <label className="full-field"><span>Identificação da credencial</span><input name="label" defaultValue={configSource.name} required /></label>
              {configSource.provider === "scrapfly" && <label className="full-field"><span>API key da Scrapfly</span><input name="apiKey" type="password" autoComplete="new-password" required placeholder="scp-live-••••••••" /></label>}
              {configSource.provider === "google" && <><label><span>API key do Google</span><input name="apiKey" type="password" autoComplete="new-password" required placeholder="Chave da Custom Search JSON API" /></label><label><span>ID do mecanismo de busca</span><input name="searchEngineId" required placeholder="Programmable Search Engine ID (cx)" /></label></>}
              {configSource.provider === "meta" && <><label><span>ID da conta profissional</span><input name="accountId" autoComplete="off" required placeholder="Instagram Account ID" /></label><label><span>Versão da Graph API</span><input name="apiVersion" required pattern="v[0-9]+\\.[0-9]+" placeholder="Ex.: vXX.0" /></label><label className="full-field"><span>Token de acesso</span><input name="accessToken" type="password" autoComplete="new-password" required placeholder="Token da integração oficial" /></label></>}
              <div className="modal-actions full-field"><button type="button" className="secondary-button" onClick={() => setConfigSource(null)}>Cancelar</button><button className="primary-button" disabled={saving}>{saving ? "Protegendo…" : "Salvar no cofre"}</button></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}


