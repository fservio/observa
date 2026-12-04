import { useEffect, useState } from "react";
import { KeyRound, Save, ShieldCheck, Sparkles } from "lucide-react";
import { api } from "../api";
import type { AISettings, User } from "../types";

export function SettingsPage({ user }: { user: User }) {
  const allowed = ["platform_admin", "tenant_admin", "technician"].includes(user.role);
  const [settings, setSettings] = useState<AISettings | null>(null);
  const [model, setModel] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!allowed && !api.demoMode) return;
    let active = true;
    api.aiSettings().then((value) => {
      if (active) { setSettings(value); setModel(value.model); setEnabled(value.enabled); }
    }).catch((error: Error) => { if (active) setNotice(error.message); });
    return () => { active = false; };
  }, [allowed]);
  if (!allowed && !api.demoMode) return <p>Acesso restrito a administradores e técnicos.</p>;
  const dirty = settings && (model !== settings.model || enabled !== settings.enabled || Boolean(apiKey));
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try {
      setSettings(await api.saveAISettings({ model, enabled, apiKey: apiKey || undefined }));
      setApiKey(""); setNotice("Configuração salva. Teste a conexão para verificar o modelo e a chave.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Não foi possível salvar."); }
    finally { setBusy(false); }
  }
  async function test(probe?: "text" | "embedding") {
    setBusy(true); setNotice("");
    try {
      const result=await api.testAI(probe);
      setNotice(result.mode==="probe"
        ? `Teste pago confirmado com ${result.model}. ${result.estimatedMicroUsd == null ? "Consumo não informado." : `Estimativa de US$ ${(result.estimatedMicroUsd / 1_000_000).toFixed(6)}.`}`
        : result.mode==="catalog"
        ? "Credencial aceita para consulta. "+(result.selectedAvailable?"Modelo configurado disponível. ":"Modelo configurado ausente do catálogo. ")+
          "Modelos encontrados: "+(result.availableModels?.join(", ")||"nenhum do catálogo previsto")+"."
        : `Conexão e resposta estruturada confirmadas com ${result.model}.`);
    }
    catch (error) { setNotice(error instanceof Error ? error.message : "Falha no teste."); }
    finally { setBusy(false); }
  }
  return <div>
    <section className="page-header compact-header"><div><span className="eyebrow">Configurações</span><h1>Inteligência artificial</h1><p>OpenAI para classificação e sugestões de resposta de {user.tenantName}.</p></div></section>
    {notice && <div className="toast" role="status">{notice}</div>}
    {api.demoMode && <p className="settings-warning">Prévia demonstrativa. O cadastro de chaves e o teste ficam disponíveis no ambiente conectado. Não insira credenciais nesta prévia.</p>}
    {!settings ? <p>Carregando configuração…</p> : <form className="panel settings-panel" onSubmit={save}>
      <div className="panel-heading"><div><h2><Sparkles size={20} /> OpenAI</h2><p>{settings.configured ? `Credencial configurada ${settings.credentialSource === "cms" ? "pelo CMS" : "no servidor"}.` : "Nenhuma credencial configurada."} Salvar não confirma o funcionamento da integração.</p></div></div>
      <fieldset disabled={busy || api.demoMode} className="settings-fields">
        <label>Modelo<input required value={model} maxLength={120} onChange={(event) => setModel(event.target.value)} placeholder="Identificador do modelo" /><small>Use um modelo disponível na sua conta e compatível com respostas estruturadas.</small></label>
        <label><span><KeyRound size={16} /> Chave da API</span><input type="password" autoComplete="new-password" value={apiKey} disabled={!settings.vaultReady || busy || api.demoMode} onChange={(event) => setApiKey(event.target.value)} placeholder={settings.configured ? "Deixe vazio para manter a chave atual" : "Insira a chave da OpenAI"} /><small>A chave salva não é devolvida ao navegador.</small></label>
        {!settings.vaultReady && <p className="settings-warning">O técnico precisa configurar a chave mestra do cofre no servidor antes de cadastrar credenciais pelo CMS.</p>}
        <label className="settings-check"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Habilitar classificação e geração de respostas</label>
        <div className="header-actions"><button className="primary-button" type="submit"><Save />Salvar configuração</button><button className="secondary-button" type="button" disabled={!settings.configured || !enabled || Boolean(dirty)} onClick={() => test()}><ShieldCheck />Testar conexão</button></div>
        {user.aiCoreAvailable && (user.role === "platform_admin" || user.role === "tenant_admin") &&
          <div className="header-actions">
            <button className="secondary-button" type="button" disabled={!settings.configured || !enabled || Boolean(dirty)} onClick={() => test("text")}>Testar geração de texto</button>
            <button className="secondary-button" type="button" disabled={!settings.configured || !enabled || Boolean(dirty)} onClick={() => test("embedding")}>Testar embeddings</button>
          </div>}
      </fieldset>
      <p>Em produção, o teste consulta os modelos disponíveis com a chave salva. A geração de conteúdo depende do orçamento e das permissões do serviço.</p>
    </form>}
  </div>;
}
