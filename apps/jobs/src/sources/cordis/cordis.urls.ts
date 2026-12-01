/**
 * CORDIS publishes a page per project but none per participating organisation,
 * so a company is cited to the dataset that was read and a grant to its
 * project's page (the reference is the project id).
 */
export const CORDIS_DATASET_URL =
  'https://data.europa.eu/data/datasets/cordis-eu-research-projects-under-horizon-europe-2021-2027';

export const CORDIS_PUBLISHER = 'European Commission (CORDIS)';
export const CORDIS_DATASET_TITLE = 'CORDIS — EU research and innovation projects (European Commission)';

export function projectUrl(projectId: string): string {
  return `https://cordis.europa.eu/project/id/${projectId}`;
}

/** The project id at the front of a round's externalId (`101069359:912743326`),
 *  or null when the id has no numeric project part. */
export function projectReference(externalId: string): string | null {
  const at = externalId.indexOf(':');
  if (at <= 0) return null;
  const id = externalId.slice(0, at).trim();
  return /^\d+$/.test(id) ? id : null;
}
