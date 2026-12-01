import { linkedIdentifierUrl } from '@repo/api';

/** The register's public page for an organisation number. */
export function enhetUrl(orgnr: string): string {
  return linkedIdentifierUrl('BRREG', orgnr);
}

export const BRREG_PUBLISHER = 'Brønnøysundregistrene';
