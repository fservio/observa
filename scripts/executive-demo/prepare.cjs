const {mkdtempSync,writeFileSync}=require("node:fs");
const {tmpdir}=require("node:os");
const {join,resolve}=require("node:path");
const {randomBytes,pbkdf2Sync}=require("node:crypto");

const root=resolve(__dirname,"../..");
const port=Number(process.argv[2]??8822);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("Use uma porta local de 1024 a 65535.");
const target=mkdtempSync(join(tmpdir(),"observa-demo-"));
const origin="http://127.0.0.1:"+port;
const password=randomBytes(18).toString("base64url");
const salt=randomBytes(16);
const hash="pbkdf2_sha256$210000$"+salt.toString("base64url")+"$"+pbkdf2Sync(password,salt,210000,32,"sha256").toString("base64url");
const accounts=[
  ["a","observa","apresentacao","platform_admin"],
  ["a","observa","administracao","tenant_admin"],
  ["a","observa","tecnica","technician"],
  ["a","observa","diretoria","director"],
  ["a","observa","operacao","operator"],
  ["b","outra","isolamento","platform_admin"],
];
const rows=accounts.map(([tenant,,id,role])=>"('"+[id,tenant,"Conta sintética "+id,id+"@example.invalid",hash,role].join("','")+"')");
const sql=[
 "INSERT INTO tenants(id,slug,name) VALUES ('a','observa','Demonstração Observa · dados sintéticos'),('b','outra','Segundo tenant sintético');",
 "INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES "+rows.join(",")+";",
 "INSERT INTO sources(id,tenant_id,type,name,status) VALUES ('obs022-portal','a','rss','Portal demonstrativo A','active'),"+
 "('obs022-radio','a','manual','Rádio demonstrativa B · transcrição de roteiro','active'),('obs022-other','b','manual','Outra organização sintética','active');",
 "INSERT INTO cases(id,tenant_id,title,category,severity,municipality,municipality_code) VALUES "+
 "('obs022-case','a','DEMO-C01 · Verificar relatos de abastecimento','Falta de água','P2','Teresina','2211001'),"+
 "('obs022-other-case','b','Registro exclusivo do segundo tenant','Falta de água','P2','Teresina','2211001');",
 "INSERT INTO mentions(id,tenant_id,title,content,content_hash,source_id,channel,classification_status,published_at,captured_at,municipality,municipality_code) VALUES "+
 "('obs022-e01','a','DEMO-E01 · Relato de portal','Há relatos de dificuldade de abastecimento no setor A.','obs022-hash1','obs022-portal','rss','pending',datetime('now','-10 minutes'),datetime('now','-10 minutes'),'Teresina','2211001'),"+
 "('obs022-e02','a','DEMO-E02 · Relato em rádio fictícia','Um ouvinte relata falta de água no setor A.','obs022-hash2','obs022-radio','manual','pending',datetime('now','-4 minutes'),datetime('now','-4 minutes'),'Teresina','2211001'),"+
 "('obs022-other-mention','b','Relato exclusivo do segundo tenant','Registro sintético segregado.','obs022-hash3','obs022-other','manual','pending',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'Teresina','2211001');",
 "INSERT INTO case_mentions(case_id,mention_id) VALUES ('obs022-case','obs022-e01'),('obs022-case','obs022-e02'),('obs022-other-case','obs022-other-mention');",
].join("\n")+"\n";
const wrangler={
 name:"observa-executive-demo-local",main:join(root,"apps/api/src/index.ts"),compatibility_date:"2026-09-01",
 workers_dev:false,preview_urls:false,
 assets:{directory:join(root,"apps/web/dist"),not_found_handling:"single-page-application",run_worker_first:["/api","/api/*"]},
 vars:{APP_ENV:"staging",WEB_ORIGIN:origin,ENTERPRISE_DEMO:"true",SHIELD_CLOUDFLARE_INGRESS:"true",COLLECTION_ENABLED:"false"},
 d1_databases:[{binding:"DB",database_name:"observa-executive-demo-local",database_id:"00000000-0000-4000-8000-000000000022",
   migrations_dir:join(root,"apps/api/migrations")}],
};
writeFileSync(join(target,"wrangler.json"),JSON.stringify(wrangler,null,2));
writeFileSync(join(target,"fixture.sql"),sql,{mode:0o600});
writeFileSync(join(target,"local.env"),"SHIELD_RATE_SECRET="+randomBytes(32).toString("base64url")+"\n",{mode:0o600});
writeFileSync(join(target,"accounts.json"),JSON.stringify({origin,password,accounts:accounts.map(([tenant,slug,id,role])=>
 ({tenant,slug,id,role,email:id+"@example.invalid"}))},null,2),{mode:0o600});
console.log(target);
