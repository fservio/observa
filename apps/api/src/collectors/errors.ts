export class ProviderQuotaError extends Error {
  constructor() {
    super('Cota de créditos Scrapfly esgotada. Renove a cota para retomar a leitura do Instagram.');
    this.name = 'ProviderQuotaError';
  }
}
