const {mkdtempSync,writeFileSync}=require("node:fs");
const {tmpdir}=require("node:os");
const {join,resolve}=require("node:path");
const {randomBytes,pbkdf2Sync}=require("node:crypto");

const root=resolve(__dirname,"../..");
const port=Number(process.argv[2]??8825);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("Use uma porta local entre 1024 e 65535.");
const origin="http://127.0.0.1:"+port;
const target=mkdtempSync(join(tmpdir(),"observa-pilot-local-"));
const password=randomBytes(18).toString("base64url");
const salt=randomBytes(16);
const hash="pbkdf2_sha256$210000$"+salt.toString("base64url")+"$"+pbkdf2Sync(password,salt,210000,32,"sha256").toString("base64url");
const accounts=[
  ["a","observa","gestao","platform_admin"],["a","observa","admin","tenant_admin"],["a","observa","tecnica","technician"],
  ["a","observa","revisao","director"],["a","observa","operacao","operator"],["b","outra","segregacao","platform_admin"],
];
const encode=value=>"'"+value.replaceAll("'","''")+"'";
const tuple=(...values)=>"("+values.map(x=>typeof x==="number"?x:encode(x)).join(",")+")";
const day=86400000,now=Date.now(),start=now-8*day,end=start+30*day;
const plan="QA-30-dias",city="2211001",picos="2208007",parnaiba="2207702";
const statements=[
  "INSERT INTO tenants(id,slug,name) VALUES ('a','observa','Exercício sintético ADT'),('b','outra','Exercício sintético ADP');",
  "INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES "+accounts.map(([tenant,,id,role])=>tuple(id,tenant,"Conta sintética "+id,id+"@example.invalid",hash,role)).join(",")+";",
  "INSERT INTO pilot_plans VALUES "+tuple(plan,start,1,30,3,40000,150000,"QA-EXTRATO-6M","QA-ORCAMENTO")+";",
  "INSERT INTO pilot_tenants VALUES "+[tuple(plan,"a","ADT",20000),tuple(plan,"b","ADP",20000)].join(",")+";",
  "INSERT INTO pilot_areas VALUES "+[tuple(plan,"a","ADT",city,"QA-PERIMETRO-URBANO"),tuple(plan,"b","ADP",picos,"QA-ESCOPO-PICOS"),tuple(plan,"b","ADP",parnaiba,"QA-ESCOPO-PARNAIBA")].join(",")+";",
  "INSERT INTO atlas_service_grants VALUES "+accounts.flatMap(([tenant,,id])=>(tenant==="a"?[city]:[picos,parnaiba]).map(c=>tuple(tenant,id,c,start,end,0,"QA-ESC-"+c))).join(",")+";",
  "INSERT INTO sources(id,tenant_id,type,name,status) VALUES ('digital-a','a','rss','Portal sintético da capital','active'),('digital-b','b','rss','Portal sintético de Picos','active');",
  "INSERT INTO pilot_sources VALUES "+[tuple(plan,"a",city,"digital-a","digital","QA-AUT-DIGITAL-A",start,end),
    tuple(plan,"b",picos,"digital-b","digital","QA-AUT-DIGITAL-B",start,end),tuple(plan,"a",city,"radio-a","radio","QA-AUT-RADIO-A",start,end)].join(",")+";",
  "INSERT INTO voice_sources(tenant_id,id,owner_id,reviewer_id,station,program,provenance,municipality,rights_ref,expires_ms,retention_days,created_ms) VALUES "+
    tuple("a","radio-a","gestao","revisao","Emissora sintética","Exercício","dados de QA",city,"QA-DIREITOS",end,7,start)+";",
  "INSERT INTO radio_workers(tenant_id,id,token_hash,expires_ms,owner_id,updated_ms) VALUES "+tuple("a","worker-a","0".repeat(64),end,"gestao",start)+";",
  "INSERT INTO radio_directory(tenant_id,source_id,worker_id,stream_url,format,authorization_id,transfer_ref,policy_version,windows_json,expires_ms,max_bytes,created_ms) VALUES "+
    tuple("a","radio-a","worker-a","https://stream.example.invalid/radio","mp3","QA-RADIO","QA-AUT-RADIO-A","qa-v1","[]",end,4000000,start)+";",
  "INSERT INTO pilot_radio_windows VALUES "+[1,2,3,4,5].map(d=>tuple(plan,"a","radio-a",d,60)).join(",")+";",
  "INSERT INTO cases(id,tenant_id,title,category,severity,municipality_code,created_at) VALUES "+
    "('qa-urbano','a','Caso urbano sintético','Falta de água','P2','2211001',datetime('now','-5 days')),"+
    "('qa-incerto','a','Escopo sintético incerto','Falta de água','P2','2211001',datetime('now','-5 days')),"+
    "('qa-sem-vinculo','a','Caso sintético sem validação','Falta de água','P2','2211001',datetime('now','-5 days'));",
  "INSERT INTO pilot_case_scope VALUES "+tuple(plan,"a","qa-urbano",city,"verified","QA-VERIFICACAO")+",("+[plan,"a","qa-incerto",city,"quarantine"].map(encode).join(",")+",NULL);",
  "INSERT INTO pilot_costs VALUES "+[
    tuple(plan,"a","qa-1","realized",6500,"QA-CONCILIADO"),tuple(plan,"a","qa-2","committed",3800,"QA-RESERVA"),
    tuple(plan,"a","qa-3","unknown",1200,"QA-PROVISAO"),tuple(plan,"b","qa-4","realized",2300,"QA-CONCILIADO-B")].join(",")+";",
];
const sample=(metric,numbers,station="")=>tuple(plan,"a",city,1,metric,station,1,"QA-M1","QA-EVID-"+metric,"tecnica","revisao",now-1000,
  JSON.stringify({sampleRef:"QA-AMOSTRA-S1",exclusions:[],...numbers}));
statements.push("INSERT INTO pilot_measurements VALUES "+[
  sample("coverage",{numerator:28,denominator:30,
    baseline:{method:"QA-M1",period:"Referência sintética anterior",ref:"QA-BASE-1",numerator:26,denominator:30}}),
  sample("precision",{numerator:32,denominator:36}),sample("recall",{numerator:32,denominator:40}),
  sample("digital_detection",{eligible:20,values:Array.from({length:20},(_,i)=>8+i)}),
  sample("radio_coverage",{numerator:4,denominator:5},"radio-a"),
].join(",")+";");

const wrangler={
  name:"observa-pilot-local",main:join(root,"apps/api/src/index.ts"),compatibility_date:"2026-09-01",
  workers_dev:false,preview_urls:false,
  assets:{directory:join(root,"apps/web/dist"),not_found_handling:"single-page-application",run_worker_first:["/api","/api/*"]},
  vars:{APP_ENV:"staging",WEB_ORIGIN:origin,PILOT_PREVIEW_ENABLED:"true",SHIELD_CLOUDFLARE_INGRESS:"true",COLLECTION_ENABLED:"false"},
  d1_databases:[{binding:"DB",database_name:"observa-pilot-local",database_id:"00000000-0000-4000-8000-000000000023",
    migrations_dir:join(root,"apps/api/migrations")}],
};
writeFileSync(join(target,"wrangler.json"),JSON.stringify(wrangler,null,2));
writeFileSync(join(target,"fixture.sql"),statements.join("\n")+"\n",{mode:0o600});
writeFileSync(join(target,"local.env"),"SHIELD_RATE_SECRET="+randomBytes(32).toString("base64url")+"\n",{mode:0o600});
writeFileSync(join(target,"accounts.json"),JSON.stringify({origin,password,accounts:accounts.map(([tenant,slug,id,role])=>
  ({tenant,slug,id,role,email:id+"@example.invalid"}))},null,2),{mode:0o600});
console.log(target);
