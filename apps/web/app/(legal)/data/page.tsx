import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';

import { canonical } from '@/lib/metadata';
import { DATA_LICENSE_URL, SOURCE_URL, SUPPORT_EMAIL } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Data & Sources',
  description:
    'Where Capbase data comes from — public records (SEC EDGAR, SBIR.gov, Wikidata, CORDIS, GLEIF and the French and Norwegian company registers), data provided by partners, and community contributions — the terms each source carries, the CC BY-NC 4.0 data licence, and how to cite Capbase.',
  ...canonical('/data'),
};

const LAST_UPDATED = '1 December 2026';

// One entry per ingested source. Keep in step with apps/jobs/src/sources/ —
// a new source is not live until it is listed here with its terms.
const SOURCES: { name: string; tag: string; covers: string; terms: ReactNode }[] = [
  {
    name: 'SEC EDGAR — Form D',
    tag: 'SEC',
    covers:
      'Private placements: issuers, offering sizes, amounts sold, executives and directors, and pooled-fund vintages and sizes.',
    terms: <SecTerms />,
  },
  {
    name: 'SEC EDGAR — Form C (Regulation Crowdfunding)',
    tag: 'SEC',
    covers:
      'Crowdfunding issuers, their offerings, signing officers, and amounts raised read from progress updates.',
    terms: <SecTerms />,
  },
  {
    name: 'SEC EDGAR — Form S-1',
    tag: 'SEC',
    covers: 'Principal-stockholder tables naming the firms that own a company about to go public.',
    terms: <SecTerms />,
  },
  {
    name: 'SEC — Form ADV and Schedule D',
    tag: 'SEC',
    covers:
      'Registered investment advisers (the investor directory) and the private funds they manage, with strategy and gross asset value.',
    terms: <SecTerms />,
  },
  {
    name: 'SBIR.gov',
    tag: 'GOV',
    covers: 'Federal SBIR/STTR research awards and the companies that won them.',
    terms: (
      <>
        Published by the US Small Business Administration. A work of the US federal government,
        in the public domain in the United States.
      </>
    ),
  },
  {
    name: 'Wikidata',
    tag: 'WD',
    covers:
      'Websites, headquarters, sectors, investors, founders, chief executives, acquisitions and exits for notable companies and investment firms.',
    terms: (
      <>
        Structured data in Wikidata is dedicated to the public domain under{' '}
        <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>.
      </>
    ),
  },
  {
    name: 'CORDIS — EU research and innovation projects',
    tag: 'GOV',
    covers:
      'EU research and innovation grants to companies under FP7, Horizon 2020 and Horizon Europe (the EIC Accelerator included), in euros, with each participant’s identification code.',
    terms: (
      <>
        © European Union, CORDIS,{' '}
        <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> (see the{' '}
        <a href="https://cordis.europa.eu/about/legal/en">CORDIS legal notice</a>).
      </>
    ),
  },
  {
    name: 'GLEIF — Legal Entity Identifiers',
    tag: 'LEI',
    covers:
      'Legal Entity Identifiers and the company-register numbers they record, used only to join records we already hold.',
    terms: (
      <>
        GLEIF LEI data,{' '}
        <a href="https://www.gleif.org/en/meta/lei-data-terms-of-use">CC0</a>. GLEIF does not
        endorse Capbase.
      </>
    ),
  },
  {
    name: 'Brønnøysund Register Centre — Central Coordinating Register',
    tag: 'REG',
    covers:
      'Norwegian limited companies above a size threshold, and every Norwegian company already on Capbase: name, town, founding date, employees and industry.',
    terms: (
      <>
        Contains data under the{' '}
        <a href="https://data.norge.no/nlod/en/2.0">
          Norwegian Licence for Open Government Data (NLOD)
        </a>{' '}
        distributed by Brønnøysundregistrene.
      </>
    ),
  },
  {
    name: 'INSEE — base Sirene',
    tag: 'REG',
    covers:
      'French companies above a size threshold, and every French company already on Capbase: name, head-office town, creation date and activity. Sole traders are never read.',
    terms: (
      <>
        Source: INSEE, base Sirene,{' '}
        <a href="https://www.etalab.gouv.fr/licence-ouverte-open-licence/">Licence Ouverte 2.0</a>,
        updated monthly. Each monthly update honours the latest diffusion status of every unit.
      </>
    ),
  },
];

function SecTerms() {
  return (
    <>
      Filed with the US Securities and Exchange Commission. Works of the US federal government
      and the filings it publishes are not subject to copyright restriction; we fetch them under
      the SEC&apos;s{' '}
      <a href="https://www.sec.gov/os/accessing-edgar-data">fair-access policy</a> (a declared
      user agent, at most 10 requests a second).
    </>
  );
}

export default function DataPage() {
  return (
    <>
      <h1>Data &amp; sources</h1>
      <div className="mt-2 font-mono text-xs text-graphite-500">Last updated: {LAST_UPDATED}</div>

      <p>
        Capbase combines public records, data provided by partners, and moderated community
        contributions. Every public-record fact carries a bracketed marker naming its source —{' '}
        <code>[SEC]</code>, <code>[GOV]</code>, <code>[WD]</code> and so on — that links to the
        primary document. A fact with no public source — partner data, or an unsourced
        contribution — shows a muted em dash instead, so it never looks like a filing.
      </p>

      <h2>Ingested sources</h2>
      <p>
        These are loaded automatically from official or open sources and published without manual
        review. We do not independently verify them; corrections go through the same report link.
      </p>
      {SOURCES.map((source) => (
        <section key={source.name} className="mt-6 border-t border-line pt-4">
          <h3 className="flex items-baseline justify-between gap-4 font-display text-base font-semibold tracking-tight text-ink">
            {source.name}
            <span className="shrink-0 font-mono text-[11px] font-normal tracking-[0.08em] text-graphite-500">
              [{source.tag}]
            </span>
          </h3>
          <p>{source.covers}</p>
          <p>
            <span className="font-mono text-[11px] tracking-[0.08em] text-graphite-500 uppercase">
              Terms{' '}
            </span>
            {source.terms}
          </p>
        </section>
      ))}

      <h2 id="website-technologies">Website technologies and mobile apps</h2>
      <p>
        Where available, Capbase inspects the public company homepage using an original, versioned
        set of technology signatures: explicit generator metadata, known script locations and
        framework artifacts. We respect robots policies, limit requests and do not run scripts or
        download third-party assets. Evidence links lead to the company website; the observation
        date belongs to each detected technology, not to a shared source record.
      </p>
      <p>
        These signals describe a public website. They do not establish a company&apos;s internal
        software purchases, backend systems or complete product infrastructure. A missing section
        means we have no current eligible observations; it does not mean the company uses no
        technology. Website observations expire after 60 days, even if collection stops. A failed
        fetch does not refresh the observation date or establish that a technology disappeared.
      </p>
      <p>
        Mobile apps appear only when a store link is present on the company website and its
        association has been verified with supporting evidence. App Store and Google Play links
        identify products, not company identities. Links expire after 60 days without website
        revalidation. We publish outgoing store links only: no download, revenue, audience or
        rating estimates. Website content and store brands retain their owners&apos; rights;
        Capbase stores short factual evidence descriptors rather than complete pages.
      </p>
      <p>
        Incorrect detections and app associations can be reported through the profile&apos;s
        report-issue link. Suppressed observations stay hidden until explicitly reviewed.
      </p>

      <h2>Partner data</h2>
      <p>
        Some company, deal, fund, fund-term, limited-partner and investor-firm data is provided by
        partners. It is published without a source marker (the muted em
        dash) and is not reviewed by a moderator.
      </p>
      <p>
        Capbase does not independently verify partner data before publishing it, and it is
        provided as is (see section 7 of the <Link href="/terms">Terms of Service</Link>).
        If something is wrong, use the &ldquo;Report an issue&rdquo; link on the profile and we
        will correct or remove it.
      </p>
      <p>
        Company and investor-firm descriptions are shown to everyone. The rest of partner data
        is shown only to signed-in visitors — a free account shows the first rows of each
        section, and an approved contribution opens every profile in full.
      </p>
      <p>
        Partner data is <strong>not</strong> covered by the CC BY-NC licence below — including
        descriptions, even where they are shown to signed-out visitors. You may read it on
        Capbase, but you may not copy, export or reuse it from Capbase.
      </p>
      <p>
        For people at investment firms, partners also provide professional contact details. We
        store them and never publish them; see the <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <h2>Community contributions</h2>
      <p>
        Companies, funding rounds, people, investors, acquisitions, exits and corrections submitted
        by Capbase users. Every submission is reviewed by a moderator before it appears.
        Contributors grant Capbase a broad licence to what they submit and confirm they are not
        copying from a database whose terms forbid it — see section 4 of the{' '}
        <Link href="/terms">Terms of Service</Link>.
      </p>

      <h2>Licence</h2>
      <p>
        The Capbase database — the compilation, and the community-contributed records in it — is
        licensed under{' '}
        <a href={DATA_LICENSE_URL} rel="license">
          Creative Commons Attribution-NonCommercial 4.0
        </a>{' '}
        (CC BY-NC 4.0). You may copy, share and adapt it for non-commercial purposes with
        attribution. Data provided by partners is excluded: it is not covered by this licence and
        may not be reused from Capbase.
      </p>
      <p>
        That licence cannot take away rights you already have. Facts from SEC filings and SBIR.gov
        are public-domain government records, and Wikidata and GLEIF are CC0: taken from the
        original source, they are yours to use however you like. CORDIS (CC BY 4.0), Sirene
        (Licence Ouverte 2.0) and the Brønnøysund registers (NLOD 2.0) are open too, under the
        attribution their own terms ask for. For commercial use of the Capbase database itself,
        write to <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
      </p>
      <p>
        The software that runs Capbase is open source under the{' '}
        <a href={SOURCE_URL}>GNU Affero General Public License v3.0</a>.
      </p>

      <h2>Company logos</h2>
      <p>
        Logos are fetched from each company&apos;s website through DuckDuckGo&apos;s public icon
        service and are not part of the Capbase database or its licence. Company names and logos
        are trademarks of their respective owners, shown only to identify the company; their use
        implies no affiliation or endorsement. To have a logo removed, write to{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
      </p>

      <h2>How to cite Capbase</h2>
      <p>Credit Capbase, link to the licence, and say if you changed the data. For example:</p>
      <div className="mt-3 rounded-md border border-line bg-surface px-4 py-3 font-mono text-xs leading-[1.7] text-graphite-900">
        Data: Capbase (capbase.fyi), licensed under CC BY-NC 4.0.
      </div>
      <p>
        Where you can, link to the profile the data came from — for example{' '}
        <code>https://capbase.fyi/companies/&lt;slug&gt;</code> — and to the primary source its
        marker cites.
      </p>
    </>
  );
}
