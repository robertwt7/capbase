// What makes a profile worth a search engine's time. Below the bar a page stays
// public and crawlable (noindex, follow) and leaves the sitemap; it crosses the
// bar on its own as data arrives. The API applies this; the web only reads
// `indexable` off the detail response.
//
// No partner-only entity is ever indexable: signed out it is a stub (a name,
// partner prose and a sign-in prompt), and ~250k of those once made up most of
// the sitemap. A public-record company is indexable unless it is a thin
// register-only profile (`Company.registryOnly`, @repo/db `refreshRegistryOnly`)
// or a thin listing (`Company.thinProfile`, @repo/db `refreshThinProfile`: no
// approved non-grant round, holding, acquisition, exit or edit, no Wikidata or
// ticker identifier, not contributed by a person). A public-record investor
// needs a non-empty description, or at least one portfolio holding, named fund,
// officer or commitment. People and funds use the rules below.

/** A person needs this many public roles — or a Wikidata identifier. */
export const PERSON_INDEX_MIN_ROLES = 2;

/** The facts `fundIndexable` reads. */
export interface FundIndexFacts {
  commitmentCount: number;
  closedUsd?: number | null;
  targetUsd?: number | null;
  finalCloseDate?: string | null;
  managementFeePct?: number | null;
}

/**
 * A fund page is worth indexing when it says something beyond a name: a public
 * commitment, a size, a target, a final close or a fee. The Form ADV SPV long
 * tail (a name and a NAV) stays `noindex, follow`. The API restates this in SQL
 * for `GET /funds/slugs` — keep the two in step.
 */
export function fundIndexable(f: FundIndexFacts): boolean {
  return (
    f.commitmentCount > 0 ||
    f.closedUsd != null ||
    f.targetUsd != null ||
    f.finalCloseDate != null ||
    f.managementFeePct != null
  );
}
