// Parser intentionally supports only Polygon/MultiPolygon in longitude/latitude.
type Position = [number, number];
type Ring = Position[];
export type GeoShape = { code: string; name: string; polygons: Ring[][] };
export function parseGeometry(raw: unknown): GeoShape[] {
  if (!raw || typeof raw !== "object") throw Error("Malha inválida");
  const doc = raw as { type?: unknown; features?: unknown };
  if (doc.type !== "FeatureCollection" || !Array.isArray(doc.features) || !doc.features.length)
    throw Error("Malha inválida");
  const seen = new Set<string>();
  return doc.features.map((item: unknown) => {
    const f = item as { properties?: Record<string, unknown>; geometry?: { type?: string; coordinates?: unknown } } | null;
    const code = String(f?.properties?.CD_MUN ?? f?.properties?.codarea ?? f?.properties?.ibgeCode ?? "");
    if (!/^22\d{5}$/.test(code) || seen.has(code)) throw Error("Código municipal inválido ou duplicado");
    seen.add(code);
    const g = f?.geometry;
    const polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : null;
    if (!Array.isArray(polys) || !polys.length) throw Error("Geometria inválida");
    const polygons = polys.map((poly: unknown) => {
      if (!Array.isArray(poly) || !poly.length) throw Error("Polígono inválido");
      return poly.map((ring: unknown) => {
        if (!Array.isArray(ring) || ring.length < 4) throw Error("Anel inválido");
        const result: Ring = ring.map((pos: unknown) => {
          if (!Array.isArray(pos) || pos.length < 2 || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) ||
              pos[0] < -50 || pos[0] > -38 || pos[1] < -13 || pos[1] > -1) throw Error("Coordenada fora do recorte esperado");
          return [pos[0],pos[1]];
        });
        if (result[0][0] !== result[result.length-1][0] || result[0][1] !== result[result.length-1][1])
          throw Error("Anel não fechado");
        return result;
      });
    });
    const name = f?.properties?.NM_MUN;
    return { code, name: typeof name === "string" && name.trim() ? name : code, polygons };
  });
}
export function projectShapes(shapes: GeoShape[], width = 360, height = 470) {
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  for (const shape of shapes) for (const poly of shape.polygons) for (const ring of poly)
    for (const [x,y] of ring) { minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y); }
  if (!(maxX>minX && maxY>minY)) return [];
  const correction = Math.cos((minY+maxY)/2*Math.PI/180);
  const scale = Math.min((width-20)/((maxX-minX)*correction),(height-20)/(maxY-minY));
  const ox=(width-(maxX-minX)*correction*scale)/2, oy=(height-(maxY-minY)*scale)/2;
  return shapes.map(shape => ({ code:shape.code, name:shape.name, path:shape.polygons.flatMap(poly => poly.map(ring =>
    ring.map(([x,y],i)=>`${i?"L":"M"}${(ox+(x-minX)*correction*scale).toFixed(2)},${(oy+(maxY-y)*scale).toFixed(2)}`).join(" ")+" Z")).join(" ") }));
}
