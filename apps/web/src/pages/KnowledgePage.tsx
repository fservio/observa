import { EmptyState, EvidenceCard, MetricCard, PageHeader } from "../design-system";

export function KnowledgePage() {
  return (
    <div className="obs-knowledge">
      <PageHeader eyebrow="Base institucional" title="Conhecimento" />
      <div className="obs-metric-grid">
        <MetricCard label="Documentos aprovados" value="—" detail="Indisponível" />
        <MetricCard label="Aguardando revisão" value="—" detail="Indisponível" />
        <MetricCard label="Última indexação" value="—" detail="Indisponível" />
      </div>
      <EmptyState
        title="Base documental em preparação"
        description="O cadastro e a indexação de documentos ainda não estão disponíveis."
      />
      <EvidenceCard
        title="Evidência documental"
        status="unavailable"
        source="Indisponível"
      >
        <p>A integração documental é necessária para consultar fontes e datas de referência neste módulo.</p>
      </EvidenceCard>
    </div>
  );
}
