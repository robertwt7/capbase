import { linkedIdentifierUrl } from '@repo/api';

/** The public directory page for a SIREN (annuaire-entreprises). */
export function uniteUrl(siren: string): string {
  return linkedIdentifierUrl('SIREN', siren);
}

export const SIRENE_PUBLISHER = 'INSEE (Sirene)';
