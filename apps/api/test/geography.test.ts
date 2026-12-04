import { describe, expect, it } from "vitest";
import { corroboratedMunicipality, corroboratedPiauiScope } from "../src/geography";

const catalog = ["Amarante", "Cocal", "Cocal de Telha", "Parnaíba", "Picos", "São Miguel do Tapuio", "Teresina"].map(name => ({
  name, ibgeCode: name, territory: null, activeConnections: null,
}));

describe("corroboração geográfica", () => {
  it("reconhece município no título, contexto do corpo ou trecho literal", () => {
    expect(corroboratedMunicipality(catalog, "Parnaíba - PI", "Escolas sem água em Parnaíba", "", [])?.name).toBe("Parnaíba");
    expect(corroboratedMunicipality(catalog, "São Miguel do Tapuio", "Câmara de SMT aprova obras",
      "A Câmara Municipal de São Miguel do Tapuio analisou pedidos de melhorias no abastecimento.", [])?.name).toBe("São Miguel do Tapuio");
    expect(corroboratedMunicipality(catalog, "Teresina", "Caminhão-pipa", "",
      ["Moradores ficaram sem água na zona Leste de Teresina."])?.name).toBe("Teresina");
  });

  it("recusa homônimos fora do estado, nomes incompletos e localidades incidentais", () => {
    expect(corroboratedMunicipality(catalog, "Amarante", "Investigação em Amarante do Maranhão", "", [])).toBeUndefined();
    expect(corroboratedMunicipality(catalog, "Cocal", "Interrupção em Cocal de Telha", "", [])).toBeUndefined();
    expect(corroboratedMunicipality(catalog, "Picos", "Eleição para a APPM", "O prefeito de Picos foi eleito nesta terça.", [])).toBeUndefined();
    expect(corroboratedMunicipality(catalog, "Picos", "Interrupções em Picos e Teresina", "", [])).toBeUndefined();
  });

  it("reserva o alcance estadual para conteúdo com evidência da abrangência", () => {
    expect(corroboratedPiauiScope("Piauí", "Tarifa de água terá redução", "A medida vale para os municípios atendidos pela Águas do Piauí.")).toBe(true);
    expect(corroboratedPiauiScope("Piauí", "Oficina em Brasília", "A Secretaria de Recursos Hídricos do Piauí participa do evento.")).toBe(false);
  });
});
