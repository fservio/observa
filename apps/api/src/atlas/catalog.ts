import {validateCatalog,type Catalog,type Municipality,type Territory} from "./engine";
import official from "./official-data.json";

export const officialMunicipalRows = new Map(Object.entries(official.rows));
const developmentTerritoryNames = new Map(official.territories.map(({id,name})=>[id,name]));

export function officialDevelopmentTerritory(code: string | null): string | null {
  const entry = code ? officialMunicipalRows.get(code) : undefined;
  return entry ? developmentTerritoryNames.get(String(entry[0])) ?? null : null;
}

/** Offline import from the existing official IBGE catalog and verified SEPLAN crosswalk.
 * Inputs must already have been obtained and authenticated by an operator.
 * No network fetch, no inference of membership or service area.
 */
export function buildCatalog(ibge:unknown,crosswalk:readonly {code:string;territoryId:string}[],territories:readonly Territory[],edition:string,requireFull=true):Catalog{
  if(!Array.isArray(ibge)||ibge.length>224||crosswalk.length>224)throw Error("invalid import size");
  const map=new Map<string,string>();
  for(const x of crosswalk){
    if(!/^22\d{5}$/.test(x.code)||map.has(x.code))throw Error("invalid crosswalk");
    map.set(x.code,x.territoryId);
  }
  const municipalities:Municipality[]=ibge.map((row:unknown)=>{
    if(!row||typeof row!=="object")throw Error("invalid IBGE row");
    const v=row as {id?:unknown;nome?:unknown};
    if(!(typeof v.id==="number"&&Number.isSafeInteger(v.id)||typeof v.id==="string")||typeof v.nome!=="string")throw Error("invalid IBGE row");
    const code=String(v.id);
    return {code,name:v.nome,territoryId:map.get(code)??null};
  });
  const known=new Set(municipalities.map(m=>m.code));
  if([...map.keys()].some(k=>!known.has(k)))throw Error("crosswalk code not in catalog");
  const c={edition,territories:[...territories],municipalities};
  validateCatalog(c,requireFull);
  return c;
}
