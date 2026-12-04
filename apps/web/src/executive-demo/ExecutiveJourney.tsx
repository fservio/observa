import {useEffect,useRef,useState,type ReactNode} from "react";
import {request} from "../api";
import {Button,ErrorState,EvidenceCard,LoadingState,PageHeader,StatusChip} from "../design-system";
import "./journey.css";

type Evidence={id:string;title:string;content:string;source:string};
const steps=["Visão executiva","Radar e Voice","Copilot","Response","Editor","Institutional","Valor e piloto"];
const tasks=["Conferir a origem e a independência dos relatos","Pedir verificação operacional pelos canais autorizados",
  "Registrar responsável e prazo de retorno","Revisar as lacunas antes de preparar a comunicação"];
const checks=["Identifiquei a origem dos relatos","Conferi as referências declaradas","Conferi as lacunas operacionais",
  "Revisei privacidade e canal pretendido","Identifiquei a necessidade de revisão independente"];
const ids:Record<string,string>={"obs022-e01":"DEMO-E01","obs022-e02":"DEMO-E02"};
const pilot=[["Latência de detecção","Publicação autorizada até a disponibilização do sinal."],
  ["Tempo de reconhecimento","Sinal qualificado até o reconhecimento humano."],
  ["Tempo de atribuição","Reconhecimento até o registro de responsável e prazo."],
  ["Precisão do sinal","Proporção de sinais relevantes na amostra revisada."],
  ["Rastreabilidade","Proporção de afirmações factuais com fontes verificáveis."],
  ["Tempo de revisão","Minuta registrada até a decisão humana."],
  ["Custo por hora útil de rádio","Custos reconciliados por hora de áudio útil, se houver autorização."]];

function Card({title,children}:{title:string;children:ReactNode}){
  return <section className="obs-card journey-card"><h3>{title}</h3>{children}</section>;
}

function Checklist({legend,items,values,toggle}:{legend:string;items:string[];values:string[];toggle:(item:string)=>void}){
  return <fieldset className="journey-check">
    <legend>{legend}</legend>
    {items.map(item=><label key={item}><input type="checkbox" checked={values.includes(item)} onChange={()=>toggle(item)} />{item}</label>)}
  </fieldset>;
}

export function ExecutiveJourney(){
  const [step,setStep]=useState(0),[analysis,setAnalysis]=useState(false);
  const [completed,setCompleted]=useState<string[]>([]),[reviewed,setReviewed]=useState<string[]>([]);
  const [evidence,setEvidence]=useState<Evidence[]|null>(null),[failure,setFailure]=useState(false),[revision,setRevision]=useState(0);
  const heading=useRef<HTMLHeadingElement>(null),analysisHeading=useRef<HTMLHeadingElement>(null),focusNext=useRef(false);
  useEffect(()=>{
    const abort=new AbortController();
    setEvidence(null);setFailure(false);
    void request<{evidence:Evidence[]}>("/api/executive-demo/evidence",{signal:abort.signal}).then(data=>{
      if(!abort.signal.aborted)setEvidence(data.evidence);
    }).catch(()=>{if(!abort.signal.aborted)setFailure(true);});
    return ()=>abort.abort();
  },[revision]);
  useEffect(()=>{if(focusNext.current){heading.current?.focus();focusNext.current=false;}},[step]);
  useEffect(()=>{if(analysis&&step===2)analysisHeading.current?.focus();},[analysis]);
  const pair=evidence?.length===2;
  const references=pair?"DEMO-E01 · v1 e DEMO-E02 · v1":"Referências do exercício indisponíveis";
  const go=(value:number)=>{
    if(value===step){heading.current?.focus();return;}
    focusNext.current=true;setStep(value);
  };
  const reset=()=>{
    setAnalysis(false);setCompleted([]);setReviewed([]);setRevision(n=>n+1);go(0);
  };
  const toggle=(item:string)=> (current:string[])=>current.includes(item)?current.filter(v=>v!==item):[...current,item];

  return <div className="journey">
    <PageHeader eyebrow="Demonstração executiva" title="Jornada de decisão" description="Da primeira manifestação ao acompanhamento institucional." />
    <p className="journey-notice">Cenário fictício de abastecimento. Os registros e as marcações pertencem ao exercício.</p>
    <nav className="journey-steps" aria-label="Etapas da jornada executiva">
      <ol>{steps.map((label,index)=><li key={label}>
        <Button variant={step===index?"primary":"secondary"} aria-current={step===index?"step":undefined} onClick={()=>go(index)}>{label}</Button>
      </li>)}</ol>
    </nav>
    <section className="journey-stage" aria-labelledby="journey-stage-title">
      <h2 id="journey-stage-title" ref={heading} tabIndex={-1}>{steps[step]}</h2>
      {step===0&&<div className="journey-grid">
        <Card title="Possível dificuldade de abastecimento">
          <StatusChip label="Verificação necessária" tone="warning" />
          <p>O exercício começa com relatos sobre o setor A. Causa, abrangência e prazo de normalização permanecem indeterminados.</p>
          <Button onClick={()=>go(1)}>Consultar relatos</Button>
        </Card>
        <Card title="Painel executivo">
          <p>Os gráficos e as exportações consultam o D1 local da demonstração.</p>
          <a href="#/visao-executiva">Abrir painel com dados sintéticos</a>
          <p>Forecast indisponível. A amostra não tem histórico comparável para uma projeção.</p>
        </Card>
      </div>}
      {step===1&&<>
        <p>Radar, Nexus e Voice operacionais indisponíveis neste recorte. O roteiro apresenta registros textuais de teste.</p>
        {failure&&<ErrorState description="A API local não entregou as referências." onRetry={()=>setRevision(n=>n+1)} />}
        {!failure&&evidence===null&&<LoadingState label="Carregando relatos sintéticos…" />}
        {evidence&&!pair&&<p role="status">A amostra completa de referências está indisponível neste tenant.</p>}
        {evidence?.map(item=><EvidenceCard key={item.id} title={item.title} status="reported" source={item.source}
          timestamp={ids[item.id]+" · versão 1 do exercício"}>
          <blockquote>{item.content}</blockquote>
          {item.id==="obs022-e02"&&<p>Transcrição ilustrativa. Áudio indisponível.</p>}
        </EvidenceCard>)}
        <Card title="Hipótese de agrupamento"><p>O roteiro propõe relação temática. Independência, causa e abrangência ainda precisam de verificação.</p></Card>
      </>}
      {step===2&&<>
        <p>O Copilot operacional está indisponível neste recorte.</p>
        <Card title="Pergunta executiva">
          <p>O que precisamos verificar antes de tomar uma decisão?</p>
          {!analysis&&<Button onClick={()=>setAnalysis(true)} disabled={!pair}>Exibir síntese predefinida</Button>}
          {!pair&&<p>A síntese exige as duas referências do exercício.</p>}
          {analysis&&pair&&<div className="journey-analysis">
            <h4 tabIndex={-1} ref={analysisHeading}>Síntese predefinida</h4>
            <p>Resposta preparada para o roteiro. Nenhum modelo é chamado.</p>
            <dl>
              <dt>Relatos</dt><dd>Duas fontes sintéticas mencionam dificuldade de abastecimento no setor A.</dd>
              <dt>Fatos operacionais confirmados</dt><dd>Nenhum neste exercício.</dd>
              <dt>Lacunas</dt><dd>Causa, abrangência, independência e normalização.</dd>
            </dl>
            <Button variant="secondary" onClick={()=>go(1)}>Conferir {references}</Button>
          </div>}
        </Card>
      </>}
      {step===3&&<>
        <p>Response indisponível no recorte executivo. DEMO-C01 é a referência do exercício de mesa.</p>
        <Card title="Plano de providências do exercício">
          <Checklist legend="Itens para discussão" items={tasks} values={completed} toggle={item=>setCompleted(toggle(item))} />
          <progress value={completed.length} max={tasks.length} aria-label="Progresso do checklist de providências" />
          <p role="status">{completed.length} de {tasks.length} itens discutidos. A sala real exige evidência e aprovação independente para encerrar.</p>
          {pair&&<a href="#/casos?case=obs022-case">Consultar caso sintético no Observa</a>}
        </Card>
      </>}
      {step===4&&<>
        <p>Editor indisponível neste recorte. A aprovação e a publicação ficam indisponíveis na demonstração.</p>
        <div className="journey-grid">
          <Card title="Minuta predefinida · versão 1">
            {pair?<><blockquote>No exercício, foram recebidos relatos de dificuldade de abastecimento. A causa, a abrangência e a normalização aguardam verificação técnica.</blockquote>
              <Button variant="secondary" onClick={()=>go(1)}>Conferir {references}</Button></>:<p>{references}.</p>}
          </Card>
          <Card title="Checklist de discussão editorial">
            <Checklist legend="Pontos de revisão" items={checks} values={reviewed} toggle={item=>setReviewed(toggle(item))} />
            <p role="status">{reviewed.length} de {checks.length} pontos discutidos. A revisão efetiva requer outro usuário autorizado.</p>
          </Card>
        </div>
      </>}
      {step===5&&<>
        <p>Institutional indisponível neste recorte. Os itens abaixo são exemplos escritos para o roteiro.</p>
        <div className="journey-grid">
          <Card title="Agenda fictícia">
            <p>Reunião técnica para revisar relatos e informações disponíveis. Data e órgão ficam a definir no exercício.</p>
          </Card>
          <Card title="DEMO-I01 · Encaminhar atualização técnica">
            <p>Responsável proposto: equipe institucional do exercício. Prazo interno proposto: próximo dia útil do exercício.</p>
            <p>Vínculo de roteiro com DEMO-C01 e {references.toLowerCase()}.</p>
          </Card>
        </div>
      </>}
      {step===6&&<Card title="O que medir em um piloto autorizado">
        <p>Proposta de validação. Ganhos, cobertura e custo operacional ainda precisam ser medidos.</p>
        <dl className="journey-pilot">{pilot.map(([name,definition])=><div key={name}><dt>{name}</dt><dd>{definition}</dd></div>)}</dl>
        <p>Decisão proposta: indicar patrocinador e responsáveis e autorizar o desenho de um piloto restrito.</p>
      </Card>}
    </section>
    <div className="journey-actions">
      <Button variant="secondary" onClick={()=>go(step-1)} disabled={step===0}>Anterior</Button>
      <Button onClick={()=>go(step+1)} disabled={step===steps.length-1}>Próxima etapa</Button>
      <Button variant="quiet" onClick={reset}>Reiniciar demonstração</Button>
    </div>
  </div>;
}
