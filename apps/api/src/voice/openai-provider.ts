import {inspectWav,RATE} from "./wav";
// Fixed endpoint; no arbitrary network targets, no retry, no speaker identification.
export function openAITranscriber(apiKey:string, model:string, transport:typeof fetch=fetch){
 if(!apiKey.trim()||!model.trim()) throw Error("missing_provider_config");
 return async (audio:Uint8Array,requestedModel:string):Promise<string>=>{
  if(requestedModel!==model||inspectWav(audio)>RATE*120) throw Error("invalid_provider_input");
  const data=new FormData();
  data.append("file",new Blob([new Uint8Array(audio)],{type:"audio/wav"}),"clip.wav");
  data.append("model",model);
  const response=await transport("https://api.openai.com/v1/audio/transcriptions",{
   method:"POST",headers:{Authorization:`Bearer ${apiKey}`},body:data,redirect:"error",signal:AbortSignal.timeout(30000)
  });
  if(!response.ok||!response.body) throw Error("transcription_provider_error");
  const reader=response.body.getReader();let total=0;const parts:Uint8Array[]=[];
  try{
   while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
    if(total>128000){await reader.cancel();throw Error("provider_response_too_large");}parts.push(value);}
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
  const result:unknown=JSON.parse(new TextDecoder().decode(bytes));
  if(!result||typeof result!=="object"||!("text" in result)||typeof result.text!=="string") throw Error("invalid_provider_response");
  return result.text;
 };
}
