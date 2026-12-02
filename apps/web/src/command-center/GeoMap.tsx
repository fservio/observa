import { useEffect, useMemo, useState } from "react";
import type { MunicipalityPressure } from "../types";
import { parseGeometry, projectShapes } from "./geo";
import { countLabel, municipalityLevel, PRESSURE_LABEL } from "./model";

const fills = { normal: "#15806e", watch: "#ca8a04", alert: "#c05420", crisis: "#991b34", missing: "#dce5eb" };
const asset = `${import.meta.env.BASE_URL}geo/piaui-municipios.geojson`;

export default function GeoMap({ rows }: { rows: MunicipalityPressure[] }) {
  const [paths, setPaths] = useState<ReturnType<typeof projectShapes> | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(asset, { signal: controller.signal, credentials: "omit", redirect: "error" })
      .then(response => {
        if (!response.ok) throw new Error("Malha indisponível");
        return response.json() as Promise<unknown>;
      })
      .then(raw => {
        const shapes = parseGeometry(raw);
        if (shapes.length !== 224) throw new Error("Malha estadual incompleta");
        const projected = projectShapes(shapes);
        if (projected.length !== 224) throw new Error("Projeção inválida");
        if (!controller.signal.aborted) setPaths(projected);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  const byCode = useMemo(() => new Map(rows.flatMap(row => row.ibgeCode ? [[row.ibgeCode, row] as const] : [])), [rows]);
  const options = useMemo(() => [...(paths ?? [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")), [paths]);
  const selection = paths?.find(shape => shape.code === selected);
  const row = byCode.get(selected);
  const level = municipalityLevel(row);
  if (failed) return <p className="occ-muted" role="status">Malha indisponível. Consulte a matriz territorial.</p>;
  if (!paths) return <p role="status">Carregando malha municipal…</p>;

  return <div className="occ-map-panel">
    <svg className="occ-map" viewBox="0 0 360 470" role="img" aria-label="Mapa de pressão municipal do Piauí. Consulte os municípios pelo seletor ou pela matriz territorial.">
      {paths.map(shape => {
        const observed = municipalityLevel(byCode.get(shape.code));
        return <path key={shape.code} d={shape.path} fill={fills[observed ?? "missing"]} fillRule="evenodd"
          stroke={selected === shape.code ? "#0b1220" : "#607387"} strokeWidth={selected === shape.code ? 2 : .5} vectorEffect="non-scaling-stroke"
          onClick={() => setSelected(shape.code)}>
          <title>{shape.name}: {observed ? PRESSURE_LABEL[observed] : "Sem dados de pressão"}</title>
        </path>;
      })}
    </svg>
    <div className="occ-map-controls">
      <div className="occ-legend" aria-label="Legenda do mapa">
        {Object.entries(PRESSURE_LABEL).map(([key, label]) => <span key={key}><i aria-hidden="true" style={{ background: fills[key as keyof typeof PRESSURE_LABEL] }} />{label}</span>)}
        <span><i aria-hidden="true" style={{ background: fills.missing }} />Sem dados de pressão</span>
      </div>
      <label className="occ-select">Consultar município no mapa
        <select value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">Selecione um município</option>
          {options.map(shape => <option key={shape.code} value={shape.code}>{shape.name}</option>)}
        </select>
      </label>
      <p role="status">{selection ? `${selection.name} (${selection.code}) · ${level ? PRESSURE_LABEL[level] : "Sem dados de pressão"}${row ? ` · ${countLabel(row.complaints, "reclamação", "reclamações")}` : " · Sem registros no recorte"}.` : ""}</p>
      <small>Fonte: <a href="https://servicodados.ibge.gov.br/api/docs/malhas?versao=3">IBGE, API de Malhas v3</a>. Geometria simplificada para visualização.</small>
    </div>
  </div>;
}
