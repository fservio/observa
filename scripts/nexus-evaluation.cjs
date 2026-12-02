// Compile apps/api/src/nexus/engine.ts to CommonJS in a temp directory, then
// run: node --expose-gc scripts/nexus-evaluation.cjs <engine.js> <output-dir>
// This set is synthetic. Labels are built from scenario provenance, not model scores.
const { mkdirSync, writeFileSync } = require("node:fs");
const { resolve, join } = require("node:path");
const { correlate } = require(resolve(process.argv[2]));
const out = resolve(process.argv[3]);
mkdirSync(out, { recursive: true });

const events = [
  ["2026-02-06", "2211001", "abastecimento", "bomba reserva falhou manutenção paralisou rede distribuição água moradores bairro centro aguardam equipe técnica vistoria reservatório", "rede abastecimento distribuição bairro centro água moradores equipes manutenção inspeção reservatório aguardam reparo", "Torneiras amanheceram secas após equipamento deixar de funcionar durante madrugada"],
  ["2026-02-11", "2207702", "vazamento", "rompimento tubulação praça mercado água escorre pista moradores sinalizam vazamento equipes isolam trecho fiscalização abastecimento escolas", "vazamento água praça mercado tubulação moradores sinalizam trecho equipes cercam pista fiscalização urgente", "No mercado houve perdas após cano quebrar e agentes chegaram para proteger pedestres"],
  ["2026-02-16", "2208007", "esgoto", "extravasamento esgoto córrego avenida motor elevatória falhou equipes vistoria recolhem resíduos moradores reclamam odor risco contaminação", "esgoto córrego avenida motor elevatória falhou equipes recolhem resíduos moradores odor limpeza", "Um refluxo da instalação deixou dejetos na passagem usada pelos vizinhos"],
  ["2026-02-21", "2211001", "vazamento", "vazamento jardim avenida rompe tubulação madrugada chão cede equipe desvia trânsito moradores acompanham inspeção pressão água", "vazamento rompe tubulação jardim avenida madrugada equipe desvia trânsito moradores inspeção interdição", "O piso desabou durante a noite por rompimento da conduta e bloquearam a passagem"],
  ["2026-02-26", "2207702", "esgoto", "retorno esgoto bueiro alameda chuva afeta lojas prefeitura vistoria equipes desentopem tubulação odor moradores pedem providências", "retorno esgoto bueiro alameda chuva lojas prefeitura equipes desentopem tubulação comerciantes pedem", "Água contaminada voltou pelos ralos dos comércios na mesma via alagada"],
  ["2026-03-03", "2208007", "abastecimento", "poço bombeamento bairro alto parada elétrica reduz pressão água distribuição equipes visitam moradores reservatório abastecimento parcial", "poço bombeamento bairro alto pressão água equipes moradores distribuição reservatório cai energia", "Uma falha na energia deixou imóveis da parte elevada com torneiras fracas"],
  ["2026-09-02", "2211001", "esgoto", "elevatória esgoto pane bomba submersível extravasa rua escola direção aciona vigilância equipe isola calçada vistoria odor", "elevatória esgoto pane bomba extravasa rua escola direção vigilância equipe vistoria calçada isolamento", "A escola chamou os fiscais quando os dejetos chegaram à calçada após falha elétrica"],
  ["2026-09-08", "2207702", "abastecimento", "adutora interdição obra emergencial bairro litoral abastecimento suspenso moradores aguardam normalização equipe vistoria registro válvula distribuição", "adutora obra emergencial bairro litoral abastecimento moradores equipe registro válvula distribuição bloqueada", "Uma intervenção urgente na conduta interrompeu a chegada do serviço às casas da praia"],
  ["2026-09-14", "2208007", "vazamento", "cano rompe feira centro água desperdiçada fluxo atravessa avenida pedestres sinalizam equipe reparo abre vala abastecimento", "cano rompe feira centro água fluxo avenida pedestres equipe reparo abre vala ruas", "Uma ruptura na feira espalhou líquido pela via e os técnicos iniciaram escavação"],
  ["2026-09-19", "2211001", "abastecimento", "falha pressurização loteamento sul caixa reservatório baixo setor distribuição moradores relatam falta água equipe verifica hidrômetros", "falha pressurização loteamento sul caixa reservatório setor distribuição moradores água equipe verifica", "O conjunto residencial ficou com vazão reduzida depois que o tanque esvaziou"],
  ["2026-09-23", "2207702", "vazamento", "água jorra hidrante cruzamento avenida industrial rompimento veículo atinge equipamento equipe interdita calçada reparo inspeção trânsito", "água hidrante cruzamento avenida industrial veículo atinge equipamento equipe interdita reparo pista", "Uma colisão danificou a válvula no entroncamento e isolou o passeio"],
  ["2026-09-29", "2208007", "esgoto", "coletor esgoto entupimento praça hospital saída ambulância afetada equipe remove sólidos vigilância vistoria resíduos calçada risco", "coletor esgoto entupimento praça hospital saída ambulância equipe remove sólidos vigilância vistoria", "A passagem de veículos de emergência ficou bloqueada por refluxo da rede sanitária"],
];
const labels = ["same_document", "possible_republication", "possible_related", "unrelated"];
const pairs = events.flatMap(([date, city, category, report, followup, paraphrase], index) => {
  const event = "scenario-" + (index + 1);
  const plain = { tenantId: "synthetic", title: "", text: report, publishedAt: date + "T10:00:00Z",
    municipalityCode: city, categoryCode: category, sourceId: "portal-a", url: "https://portal-a.example.test/" + event };
  return Array.from({ length: 5 }, (_, repetition) => {
    const draft = { ...plain, id: event + "-" + repetition + "-a", text: report + ["", " apuração", " comunicado", " imagens", " atualizado"][repetition] };
    const base = { ...plain, id: event + "-" + repetition + "-b", publishedAt: date + "T15:00:00Z", sourceId: "portal-b",
      url: "https://portal-b.example.test/" + event };
    const reasoned = [
      ["same_document", "URL original e a cópia com rastreamento mostram a mesma edição.", { ...draft, id: base.id, url: plain.url + "?utm_source=feed" }],
      ["possible_republication", "Outro portal republicou o mesmo texto, com nota editorial curta.", { ...base, text: report + " divulgação" }],
      ["possible_related", "O segundo portal acompanhou o mesmo evento com redação própria.", { ...base, text: followup }],
      ["possible_related", "O contexto do cenário confirma a mesma ocorrência, descrita com vocabulário diferente.", { ...base, text: paraphrase }],
      ["unrelated", "Outra cidade, registro independente, mesma redação de boletim.", { ...base, municipalityCode: "2200400" }],
      ["unrelated", "Novo episódio em outro bairro do mesmo município, com redação padronizada reutilizada.", { ...base, text: report + " bairro distinto ocorrência separada" }],
    ];
    return reasoned.map(([gold, rationale, second], kind) => ({
      id: event + "-" + repetition + "-" + kind, event, set: index < 6 ? "calibracao" : "avaliacao", gold, rationale, first: draft, second,
    }));
  }).flat();
});
assertCorpus();
function assertCorpus() {
  const cal = new Set(pairs.filter(pair => pair.set === "calibracao").map(pair => pair.event));
  if (pairs.length < 300 || pairs.some(pair => pair.set === "avaliacao" && cal.has(pair.event))) {
    throw new Error("Amostra insuficiente ou eventos compartilhados");
  }
}
const raw = pairs.map(pair => ({
  ...pair, actual: correlate("synthetic", [pair.first, pair.second]).edges[0]?.kind ?? "unrelated",
}));
function metrics(data) {
  return Object.fromEntries(labels.map(label => {
    const tp = data.filter(row => row.actual === label && row.gold === label).length;
    const fp = data.filter(row => row.actual === label && row.gold !== label).length;
    const fn = data.filter(row => row.actual !== label && row.gold === label).length;
    return [label, { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn ? tp / (tp + fn) : null }];
  }));
}
const holdout = raw.filter(row => row.set === "avaliacao");
const by = property => Object.fromEntries([...new Set(holdout.map(row => row.first[property]))]
  .map(value => [value, metrics(holdout.filter(row => row.first[property] === value))]));
writeFileSync(join(out, "pairs.jsonl"), raw.map(pair => JSON.stringify(pair)).join("\n") + "\n");
writeFileSync(join(out, "metrics.json"), JSON.stringify({
  corpus: "synthetic_single_review_repeated_variations", calibrationPairs: raw.filter(row => row.set === "calibracao").length,
  evaluationPairs: holdout.length, calibration: metrics(raw.filter(row => row.set === "calibracao")),
  evaluation: metrics(holdout), byMunicipality: by("municipalityCode"), byCategory: by("categoryCode"),
}, null, 2) + "\n");

const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
const bench = [];
for (const size of [30, 60, 120]) {
  const signals = Array.from({ length: size }, (_, index) => ({
    ...pairs[0].first, id: String(index), url: null, text: Array.from({ length: 285 }, (_, word) =>
      "token" + ((word + 17 * index) % 450)).join(" ").slice(0, 2500),
  }));
  const wall = [], cpu = [];
  correlate("synthetic", signals, { maxEdges: 200 });
  global.gc?.();
  const heapBefore = process.memoryUsage().heapUsed;
  let heapDuring = heapBefore;
  for (let i = 0; i < 15; i++) {
    const time = performance.now(), usage = process.cpuUsage();
    correlate("synthetic", signals, { maxEdges: 200 });
    wall.push(performance.now() - time);
    const { user, system } = process.cpuUsage(usage);
    cpu.push((user + system) / 1000);
    heapDuring = Math.max(heapDuring, process.memoryUsage().heapUsed);
  }
  bench.push({
    size, pairs: size * (size - 1) / 2, wallP50Ms: +percentile(wall, .50).toFixed(2),
    wallP95Ms: +percentile(wall, .95).toFixed(2), cpuP95Ms: +percentile(cpu, .95).toFixed(2),
    sampledPeakHeapDeltaMiB: +((heapDuring - heapBefore) / (1024 * 1024)).toFixed(2),
  });
}
writeFileSync(join(out, "benchmark.json"), JSON.stringify({ node: process.version, bench }, null, 2) + "\n");
console.log(JSON.stringify({ evaluation: metrics(holdout), bench }, null, 2));
