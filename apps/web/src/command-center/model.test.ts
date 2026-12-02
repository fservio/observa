import { describe, expect, it } from "vitest";
import type { DashboardData, PressureCluster, MunicipalityPressure } from "../types";
import { buildInsights, dateLabel, municipalityLevel, number, rankCases, rankMunicipalities, sourceRatio, timestamp } from "./model";
import { parseGeometry, projectShapes } from "./geo";

const sample: DashboardData = {
  periodDays:30,generatedAt:"2026-12-01T12:00:00Z",
  kpis:{mentions:10,relevantMentions:4,highRiskMentions:1,criticalOpen:0,averageResponseMinutes:null,slaPercentage:null,activeClusters:0,pressureAlerts:0},
  channels:[],categories:[],severities:[],territories:[],timeline:[],pressureClusters:[],municipalities:[],
  quality:{pendingClassifications:0,lastCapturedAt:null},coverage:{total:10,active:8,errors:0,lastCollection:null}
};
const c=(id:string,extra:Partial<PressureCluster>={}):PressureCluster=>({id,title:id,category:"Teste",severity:"P2",pressure_level:"alert",pressure_score:70,mention_count:1,unique_author_count:1,source_count:1,velocity_6h:0,baseline_ratio:1,status:"open",...extra});
const m=(label:string,extra:Partial<MunicipalityPressure>={}):MunicipalityPressure=>({label,mentions:0,complaints:0,highRisk:0,activeConnections:null,complaintsPer10kConnections:null,pressureScore:0,pressureLevel:"normal",...extra});
const ring=[[-43,-5],[-42,-5],[-42,-6],[-43,-5]];
const feature={type:"Feature",properties:{codarea:"2211001"},geometry:{type:"Polygon",coordinates:[ring]}};
const collection=(features:unknown[])=>({type:"FeatureCollection",features});

describe("command center",()=>{
  it("P1 outranks higher pressure P2",()=>expect(rankCases([c("b",{pressure_level:"crisis",pressure_score:99}),c("a",{severity:"P1",pressure_level:"normal",pressure_score:1})])[0].id).toBe("a"));
  it("uses pressure level before score",()=>expect(rankCases([c("b",{pressure_score:99}),c("a",{pressure_level:"crisis",pressure_score:50})])[0].id).toBe("a"));
  it("uses score for equal severity and pressure",()=>expect(rankCases([c("b"),c("a",{pressure_score:71})])[0].id).toBe("a"));
  it("uses recent time on tie",()=>expect(rankCases([c("b",{last_mention_at:"2026-12-01T12:00:00Z"}),c("a",{last_mention_at:"2026-12-01T13:00:00Z"})])[0].id).toBe("a"));
  it("does not mutate input",()=>{const rows=[c("b"),c("a")];rankCases(rows);expect(rows[0].id).toBe("b");});
  it("ranks territorial pressure",()=>expect(rankMunicipalities([m("A"),m("B",{pressureLevel:"watch"})])[0].label).toBe("B"));
  it("shows null as unavailable",()=>expect(number(null)).toBe("—"));
  it("preserves zero",()=>expect(number(0)).toBe("0"));
  it("rejects negative and NaN",()=>{expect(number(-1)).toBe("—");expect(number(NaN)).toBe("—");});
  it("parses SQL UTC date",()=>expect(timestamp("2026-12-01 12:00:00")).toBe(Date.parse("2026-12-01T12:00:00Z")));
  it("rejects ambiguous and bad dates",()=>{expect(timestamp("2026-12-01T12:00:00")).toBeNull();expect(dateLabel("bad")).toBe("Não informado");});
  it("uses explicit offset",()=>expect(timestamp("2026-12-01T09:00:00-03:00")).toBe(Date.parse("2026-12-01T12:00:00Z")));
  it("calculates source activity",()=>expect(sourceRatio(sample)).toBe(80));
  it("does not invent unavailable ratio",()=>expect(sourceRatio({...sample,coverage:undefined})).toBeNull());
  it("rejects zero denominator",()=>expect(sourceRatio({...sample,coverage:{total:0,active:0,errors:0,lastCollection:null}})).toBeNull());
  it("rejects invalid denominator",()=>expect(sourceRatio({...sample,coverage:{total:1,active:2,errors:0,lastCollection:null}})).toBeNull());
  it("flags critical cases",()=>expect(buildInsights({...sample,kpis:{...sample.kpis,criticalOpen:1}})[0].tone).toBe("urgent"));
  it("distinguishes alert from operational confirmation",()=>expect(buildInsights({...sample,pressureClusters:[c("x")]}).some(i=>i.action.includes("não confirma"))).toBe(true));
  it("warns on incomplete coverage",()=>expect(buildInsights({...sample,coverage:undefined}).some(i=>i.title==="Visibilidade parcial")).toBe(true));
  it("warns on zero mentions",()=>expect(buildInsights({...sample,kpis:{...sample.kpis,mentions:0}}).some(i=>i.action.includes("não comprova"))).toBe(true));
  it("warns on errors and pending classification",()=>expect(buildInsights({...sample,coverage:{...sample.coverage!,errors:1},quality:{pendingClassifications:2,lastCapturedAt:null}})).toHaveLength(2));
  it("no highlights does not assert safety",()=>expect(buildInsights(sample)[0].title).toBe("Nenhum destaque pelas regras atuais"));
});
describe("municipal geography",()=>{
  it("parses Polygon",()=>expect(parseGeometry(collection([feature]))[0].code).toBe("2211001"));
  it("parses MultiPolygon",()=>expect(parseGeometry(collection([{...feature,geometry:{type:"MultiPolygon",coordinates:[[ring],[ring]]}}]))[0].polygons).toHaveLength(2));
  it("rejects duplicate code",()=>expect(()=>parseGeometry(collection([feature,feature]))).toThrow());
  it("rejects other state",()=>expect(()=>parseGeometry(collection([{...feature,properties:{codarea:"3304557"}}]))).toThrow());
  it("rejects unclosed ring",()=>expect(()=>parseGeometry(collection([{...feature,geometry:{type:"Polygon",coordinates:[ring.slice(0,3).concat([[-42,-4]])]}}]))).toThrow());
  it("rejects outside coordinates",()=>expect(()=>parseGeometry(collection([{...feature,geometry:{type:"Polygon",coordinates:[[[0,0],[-42,-5],[-42,-6],[0,0]]]}}]))).toThrow());
  it("produces closed SVG path",()=>expect(projectShapes(parseGeometry(collection([feature])))[0].path.endsWith(" Z")).toBe(true));
  it("handles empty map",()=>expect(projectShapes([])).toEqual([]));
});

it("distinguishes a measured zero from a missing pressure signal", () => {
  expect(municipalityLevel(m("Teresina", { hasPressureSignal: true }))).toBe("normal");
  expect(municipalityLevel(m("Teresina", { hasPressureSignal: false }))).toBeUndefined();
  expect(municipalityLevel(m("Teresina"))).toBeUndefined();
  expect(municipalityLevel()).toBeUndefined();
});
