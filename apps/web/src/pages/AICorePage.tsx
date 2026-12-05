import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, request } from "../api";
import { EmptyState, LoadingState, PageHeader } from "../design-system";
import type { CoreResult, PilotConfig, PilotSettings, SourceEvidence } from "../ai-core-types";
import type { Mention, User } from "../types";
import "./ai-core.css";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const label = { reported: "Relato", confirmed: "Trecho operacional aprovado na origem", hypothesis: "Hipótese", institutional_reference: "Referência institucional", observed_record:"Registro do sistema" };

function List({ heading, items }: { heading: string; items: string[] }) {
  return <section className="panel ai-core-panel"><h2>{heading}</h2>
    {items.length ? <ul>{items.map((item, i) => <li key={i}>{item}</li>)}</ul> : <p>Nenhum item retornado.</p>}
  </section>;
}

function PilotAdmin({ config, busy, onSave }: { config: PilotConfig; busy: boolean; onSave: (settings: PilotSettings) => void }) {
  const [settings, setSettings] = useState(config.settings);
  return <details className="panel ai-core-panel"><summary>Configuração do piloto</summary>
    <form className="settings-fields ai-core-settings" onSubmit={event => { event.preventDefault(); onSave(settings); }}>
      <label className="ai-core-toggle"><input type="checkbox" checked={settings.enabled} onChange={event => setSettings({ ...settings, enabled: event.target.checked })} /> Habilitar para esta organização</label>
      <label>Orçamento diário em dólar<input required type="number" min="0.000001" max="1000" step="0.000001"
        value={settings.dailyMicroUsd ? settings.dailyMicroUsd / 1_000_000 : ""}
        onChange={event => setSettings({ ...settings, dailyMicroUsd: Math.round(Number(event.target.value) * 1_000_000) })} /></label>
      <label>Modelo para briefing<select value={settings.routineModel}
        onChange={event => setSettings({ ...settings, routineModel: event.target.value })}>
        {config.models.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}
      </select></label>
      <label>Modelo para redação<select value={settings.strategicModel}
        onChange={event => setSettings({ ...settings, strategicModel: event.target.value })}>
        {config.models.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}
      </select></label>
      <button className="secondary-button" disabled={busy}>Salvar configuração</button>
    </form>
  </details>;
}

export function AICorePage({ user }: { user: User }) {
  const [config, setConfig] = useState<PilotConfig | null>(null);
  const [mentions, setMentions] = useState<Pick<Mention,"id"|"title"|"municipality">[]>([]);
  const [task, setTask] = useState<"briefing" | "editorial">("briefing");
  const [mentionId, setMentionId] = useState("");
  const [query, setQuery] = useState("");
  const [includeMemory, setIncludeMemory] = useState(false);
  const [useSemantic, setUseSemantic] = useState(false);
  const [result, setResult] = useState<{ mentionId: string; value: CoreResult } | null>(null);
  const [source, setSource] = useState<SourceEvidence | null>(null);
  const [failure, setFailure] = useState("");
  const [sourceFailure, setSourceFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sourcePending, setSourcePending] = useState(false);
  const generation = useRef<AbortController | null>(null);
  const inspection = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.pilotConfig(controller.signal).then(setConfig).catch((error: Error) => { if (!controller.signal.aborted) setFailure(error.message); });
    return () => { controller.abort(); generation.current?.abort(); inspection.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!config?.settings.enabled) return;
    let active = true;
    const id=new URLSearchParams(window.location.hash.split("?")[1]).get("mencao");
    const selected=id && /^[A-Za-z0-9_.:-]{1,128}$/u.test(id)
      ? request<Pick<Mention,"id"|"title"|"municipality">>("/api/semantic/mentions/"+encodeURIComponent(id)) : Promise.resolve(null);
    Promise.all([api.mentions(),selected]).then(([items,report]) => {
      if (!active) return;
      setMentions(report && !items.some(item=>item.id===report.id)?[report,...items]:items);
      if (report) setMentionId(report.id);
    })
      .catch((error: Error) => { if (active) setFailure(error.message); });
    return () => { active = false; };
  }, [config?.settings.enabled]);
  async function save(settings: PilotSettings) {
    if (!config || saving) return;
    setSaving(true);
    setFailure("");
    try {
      const updated = await api.savePilotConfig(settings);
      setConfig({ ...config, settings: updated }); setResult(null); setSource(null);
    } catch (error) { setFailure(error instanceof Error ? error.message : "Falha ao salvar a configuração."); }
    finally { setSaving(false); }
  }
  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (generation.current) return;
    const controller = new AbortController();
    generation.current = controller;
    inspection.current?.abort();
    setBusy(true); setResult(null); setFailure(""); setSource(null); setSourceFailure(""); setSourcePending(false);
    try {
      const value = await api.generatePilot({ task, mentionId, query:query.trim() || "Resuma o relato e identifique o que está confirmado e o que permanece em aberto.", includeMemory: Boolean(config?.memoryEgress && includeMemory), useSemantic: Boolean(config?.semanticEgress && includeMemory && useSemantic) }, user, controller.signal);
      if (!controller.signal.aborted) setResult({ mentionId, value });
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : "Falha na geração.");
    } finally {
      generation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function inspect(id: string, version: string) {
    if (!result) return;
    inspection.current?.abort();
    const controller = new AbortController();
    inspection.current = controller;
    setSource(null); setSourceFailure(""); setSourcePending(true);
    try {
      const value = await api.pilotEvidence(result.mentionId, id, version, controller.signal);
      if (!controller.signal.aborted) setSource(value);
    } catch (error) {
      if (!controller.signal.aborted) setSourceFailure(error instanceof Error ? error.message : "Fonte indisponível.");
    } finally {
      if (!controller.signal.aborted) { setSourcePending(false); inspection.current = null; }
    }
  }
  const value = result?.value;
  return <div className="ai-core-page">
    <PageHeader title="AI Core" description="Prepare briefings e rascunhos internos a partir das evidências da menção selecionada." />
    {config?.canManage && <PilotAdmin config={config} busy={busy || saving} onSave={save} />}
    {config && !config.settings.enabled && <EmptyState title="Piloto desativado para esta organização" description="O administrador da plataforma pode configurar modelos e orçamento para habilitar a análise." />}
    {config?.settings.enabled && <form className="panel ai-core-panel settings-fields" onSubmit={generate}>
      <label>Tarefa<select value={task} disabled={busy} onChange={event => setTask(event.target.value === "editorial" ? "editorial" : "briefing")}>
        <option value="briefing">Briefing interno</option><option value="editorial">Rascunho editorial</option>
      </select></label>
      <label>Menção<select required value={mentionId} disabled={busy} onChange={event => setMentionId(event.target.value)}>
        <option value="">Selecione uma menção recente</option>
        {mentions.map(mention => <option key={mention.id} value={mention.id}>{mention.title || mention.id} · {mention.municipality || "Município não identificado"}</option>)}
      </select></label>
      <label>Pergunta sobre a menção (opcional)<input placeholder="Ex.: qual problema os moradores relatam?" value={query} maxLength={250} disabled={busy} onChange={event => setQuery(event.target.value)} /></label>
      {config.memoryEgress && <label className="ai-core-toggle"><input type="checkbox" checked={includeMemory} disabled={busy} onChange={event => setIncludeMemory(event.target.checked)} /> Consultar documentos institucionais autorizados para envio</label>}
      {config.semanticEgress && includeMemory && <label className="ai-core-toggle"><input type="checkbox" checked={useSemantic} disabled={busy} onChange={event => setUseSemantic(event.target.checked)} /> Usar recuperação híbrida com consulta minimizada ao provedor</label>}
      <p className="workflow-help">Ao gerar a análise, o Observa resume o relato, cita a fonte e indica o que tem confirmação operacional.</p>
      <button className="primary-button" disabled={busy || saving || !mentionId}>Gerar análise</button>
    </form>}
    {(!config && !failure || busy) && <LoadingState label={busy ? "Gerando análise com evidências…" : "Carregando configurações…"} />}
    {failure && <p className="form-error" role="alert">{failure}</p>}
    {value && <div className="ai-core-results" aria-live="polite">
      <section className="panel ai-core-panel">
        <h2>Resultado para revisão humana</h2>
        <p>Modelo {value.model} · Custo estimado {money.format(value.estimatedMicroUsd / 1_000_000)}</p>
        <p>A conferência de fontes valida a versão e o trecho citado. Revise o suporte de cada afirmação, inclusive as hipóteses.</p>
        {value.answer.claims.map((claim, index) => <article className="ai-core-claim" key={index}>
          <h3>{label[claim.kind]}</h3><p>{claim.text}</p>
          {claim.refs.map(ref => <blockquote key={ref.id}>
            <p>{ref.quote}</p><button type="button" className="text-button" onClick={() => inspect(ref.id, ref.version)}>Conferir fonte · versão {ref.version}</button>
          </blockquote>)}
        </article>)}
        <details><summary>Fontes retornadas</summary><ul>{value.sources.map(item => <li key={item.id}>
          <button type="button" className="text-button" onClick={() => inspect(item.id, item.version)}>{item.id} · versão {item.version}</button>
        </li>)}</ul></details>
        {sourcePending && <p role="status">Verificando a versão da fonte…</p>}
        {sourceFailure && <p role="alert" className="form-error">{sourceFailure}</p>}
        {source && <div className="ai-core-claim"><h3>{source.kind === "public_report" ? "Publicação monitorada" : "Fonte vigente"}</h3>{source.title && <p>{source.title}{source.locator && ` · ${source.locator}`}</p>}<p>{source.text}</p>{source.url && <a href={source.url} target="_blank" rel="noopener noreferrer">Abrir publicação original</a>}</div>}
      </section>
      <List heading="Lacunas informacionais" items={value.answer.gaps} />
      <List heading="Recomendações para revisão" items={value.answer.nextSteps} />
      {value.answer.draft && <section className="panel ai-core-panel"><h2>Rascunho editorial · Aguardando revisão</h2><p>{value.answer.draft}</p></section>}
    </div>}
  </div>;
}
