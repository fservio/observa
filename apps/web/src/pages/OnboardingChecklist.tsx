import {useEffect,useState} from "react";
import {ApiError,request} from "../api";
import {ErrorState,LoadingState,StatusChip} from "../design-system";

type RecordState="submitted"|"accepted"|"returned";
type Result={
  checkpoints:Record<string,string>;
  records:{checkpoint:string;state:RecordState;reference:string;revision:number;independent:number}[];
  canSubmit:boolean;
  releaseAuthorized:false;
};
const status:Record<RecordState,string>={submitted:"Aguardando revisão",accepted:"Evidência revisada",returned:"Devolvida"};
const endpoint="/api/customer-success/onboarding";
const errorText=(cause:unknown)=>cause instanceof ApiError?cause.message:"Não foi possível consultar ou registrar a evidência.";

export function OnboardingChecklist(){
  const [data,setData]=useState<Result|null>(null),[error,setError]=useState("");
  const [retry,setRetry]=useState(0),[selection,setSelection]=useState(""),[reference,setReference]=useState("");
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    void request<Result>(endpoint,{signal:controller.signal}).then(report=>{
      if(!controller.signal.aborted){setData(report);setError("");}
    }).catch(cause=>{if(!controller.signal.aborted)setError(errorText(cause));});
    return ()=>controller.abort();
  },[retry]);
  async function update(checkpoint:string,action:"submit"|"accept"|"return"){
    if(!data||busy)return;
    const revision=data.records.find(row=>row.checkpoint===checkpoint)?.revision??0;
    setBusy(true);setError("");setNotice("");
    try{
      await request(endpoint+"/"+checkpoint,{method:"POST",body:JSON.stringify({action,revision,
        ...(action==="submit"?{reference}:null)})});
      if(action==="submit")setReference("");
      setNotice("Alteração registrada.");setRetry(n=>n+1);
    }catch(cause){setError(errorText(cause));}
    finally{setBusy(false);}
  }
  return <section aria-labelledby="onboarding-heading" className="obs-card pilot-card">
    <h2 id="onboarding-heading">Preparação da implantação</h2>
    <p>Registre referências de escopo, treinamento e homologação da sua organização. O início do piloto depende de RC2 e de ordem formal.</p>
    {error&&<ErrorState description={error} onRetry={()=>setRetry(n=>n+1)}/>}
    {notice&&<p role="status">{notice}</p>}
    {!data&&!error&&<LoadingState label="Consultando as etapas de implantação…"/>}
    {data&&<>
      <p>{data.records.filter(row=>row.state==="accepted").length} de {Object.keys(data.checkpoints).length} referências revisadas.</p>
      {data.canSubmit&&<form className="pilot-controls" onSubmit={event=>{event.preventDefault();void update(selection,"submit");}}>
        <label>Etapa<select required value={selection} onChange={event=>setSelection(event.target.value)}>
          <option value="">Selecione uma etapa</option>
          {Object.entries(data.checkpoints).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>Código da evidência<input required value={reference} maxLength={150} pattern={"[A-Za-z0-9][A-Za-z0-9_.\\-]{0,149}"}
          onChange={event=>setReference(event.target.value)} autoComplete="off"/></label>
        <button className="secondary-button" type="submit" disabled={busy||!selection||!reference}>Registrar para revisão</button>
      </form>}
      <ul>{Object.entries(data.checkpoints).map(([id,label])=>{
        const row=data.records.find(item=>item.checkpoint===id);
        return <li className="pilot-row" key={id}>
          <strong>{label}</strong>{" "}<StatusChip label={row?status[row.state]:"Pendente"} tone={row?.state==="accepted"?"success":"neutral"}/>
          {row&&<p>Referência {row.reference} · revisão {row.revision}</p>}
          {row?.state==="submitted"&&!!row.independent&&<div>
            <button className="secondary-button" type="button" disabled={busy} onClick={()=>void update(id,"accept")}>Registrar revisão aceita</button>{" "}
            <button className="secondary-button" type="button" disabled={busy} onClick={()=>void update(id,"return")}>Devolver para ajuste</button>
          </div>}
        </li>;
      })}</ul>
    </>}
  </section>;
}
