// Strict canonical PCM WAV input. Transcoding/inspection happens in a trusted isolated service.
export const RATE=16000, MAX_SECONDS=600, MAX_BYTES=44+RATE*2*MAX_SECONDS;
const tag=(b:Uint8Array,o:number)=>String.fromCharCode(...b.subarray(o,o+4));
export function inspectWav(b:Uint8Array):number {
  if(b.length<46||b.length>MAX_BYTES) throw Error("invalid_audio_size");
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  if(tag(b,0)!=="RIFF"||tag(b,8)!=="WAVE"||tag(b,12)!=="fmt "||tag(b,36)!=="data"||
    v.getUint32(4,true)!==b.length-8||v.getUint32(16,true)!==16||v.getUint16(20,true)!==1||
    v.getUint16(22,true)!==1||v.getUint32(24,true)!==RATE||v.getUint32(28,true)!==RATE*2||
    v.getUint16(32,true)!==2||v.getUint16(34,true)!==16||v.getUint32(40,true)!==b.length-44||
    (b.length-44)%2!==0) throw Error("invalid_pcm_wav");
  return (b.length-44)/2;
}
export interface Clip {startSample:number;endSample:number;audio:Uint8Array}
export function splitWav(b:Uint8Array,seconds=60):Clip[] {
  const n=inspectWav(b);
  if(!Number.isInteger(seconds)||seconds<15||seconds>120) throw Error("invalid_segment_length");
  const chunks:Clip[]=[];
  for(let start=0;start<n;start+=seconds*RATE){
    const end=Math.min(n,start+seconds*RATE), audio=new Uint8Array(44+(end-start)*2);
    audio.set(b.subarray(0,44));audio.set(b.subarray(44+start*2,44+end*2),44);
    const v=new DataView(audio.buffer);v.setUint32(4,audio.length-8,true);v.setUint32(40,audio.length-44,true);
    chunks.push({startSample:start,endSample:end,audio});
  }
  return chunks;
}
export async function sha256(b:Uint8Array):Promise<string>{
  const bytes=b.buffer instanceof ArrayBuffer?new Uint8Array(b.buffer,b.byteOffset,b.byteLength):new Uint8Array(b);
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}

// Search backwards near each boundary for a 200 ms quiet interval. Time remains relative to the original file.
export function* segmentWav(b:Uint8Array):Generator<Clip> {
  const samples=inspectWav(b);
  const source=new DataView(b.buffer,b.byteOffset,b.byteLength);
  for(let start=0;start<samples;){
    let end=Math.min(samples,start+60*RATE);
    if(end<samples){
      const step=RATE/5;
      for(let candidate=end;candidate>=end-6*RATE;candidate-=step){
        let energy=0;
        for(let i=candidate-step;i<candidate;i+=8){const sample=source.getInt16(44+i*2,true);energy+=sample*sample;}
        if(energy/(step/8)<500**2){end=candidate-step/2;break;}
      }
    }
    const audio=new Uint8Array(44+(end-start)*2);
    audio.set(b.subarray(0,44));
    audio.set(b.subarray(44+start*2,44+end*2),44);
    const header=new DataView(audio.buffer);
    header.setUint32(4,audio.length-8,true);
    header.setUint32(40,audio.length-44,true);
    yield {startSample:start,endSample:end,audio};
    start=end;
  }
}
