import { useState } from "react";
import { Eye, EyeOff, LockKeyhole, Mail, ShieldCheck } from "lucide-react";
import { branding } from "../branding";
import { api } from "../api";
import type { User } from "../types";

export function LoginPage({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [email, setEmail] = useState(api.demoMode ? "demo@example.test" : "");
  const [password, setPassword] = useState(api.demoMode ? "demonstracao" : "");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      onAuthenticated(await api.login(email, password));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível entrar.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-visual">
        <div className="login-brand"><div className="login-ae">{branding.logoUrl ? <img src={branding.logoUrl} alt="" /> : branding.symbol}</div><div><small>{branding.subtitle}</small><strong>{branding.name}</strong></div></div>
        <div className="login-message">
          <span className="eyebrow">Inteligência de reputação</span>
          <h1>Escutar para compreender.<br />Responder com confiança.</h1>
          <p>Monitoramento de demandas, análise de criticidade e comunicação assistida por inteligência artificial.</p>
        </div>
        <div className="login-trust"><ShieldCheck /><span>Ambiente seguro, auditável e preparado para sua organização.</span></div>
      </section>
      <section className="login-form-panel">
        <form className="login-form" onSubmit={submit}>
          <div><span className="eyebrow">Acesso ao sistema</span><h2>Bem-vindo</h2><p>Entre com seu e-mail corporativo.</p></div>
          {api.demoMode && <div className="demo-callout">Demonstração ativa — use os dados preenchidos para acessar.</div>}
          <label><span>E-mail</span><div className="input-with-icon"><Mail /><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></div></label>
          <label><span>Senha</span><div className="input-with-icon"><LockKeyhole /><input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} required /><button type="button" aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff /> : <Eye />}</button></div></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button login-submit" disabled={submitting}>{submitting ? "Entrando…" : "Entrar no sistema"}</button>
          <p className="login-help">Problemas com o acesso? Procure o administrador da sua organização.</p>
        </form>
      </section>
    </main>
  );
}
