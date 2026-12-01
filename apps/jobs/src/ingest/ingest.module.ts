import { Module } from '@nestjs/common';

import { BrregClient } from '../sources/brreg/brreg.client';
import { BrregSource } from '../sources/brreg/brreg.source';
import { CompaniesHouseClient } from '../sources/companies-house/companies-house.client';
import { CompaniesHouseSource } from '../sources/companies-house/companies-house.source';
import { CordisClient } from '../sources/cordis/cordis.client';
import { CordisSource } from '../sources/cordis/cordis.source';
import { GleifClient } from '../sources/gleif/gleif.client';
import { GleifSource } from '../sources/gleif/gleif.source';
import { InnovateUkClient } from '../sources/innovate-uk/innovate-uk.client';
import { InnovateUkSource } from '../sources/innovate-uk/innovate-uk.source';
import { INGESTION_SOURCES } from '../sources/ingestion-source';
import { PartnerClient } from '../sources/partner/partner.client';
import { PartnerSource } from '../sources/partner/partner.source';
import { SbirClient } from '../sources/sbir/sbir.client';
import { SbirSource } from '../sources/sbir/sbir.source';
import { AdvArchiveClient } from '../sources/sec-adv/adv-archive.client';
import { AdvClient } from '../sources/sec-adv/adv.client';
import { SecAdvFundsSource } from '../sources/sec-adv/sec-adv-funds.source';
import { SecAdvSource } from '../sources/sec-adv/sec-adv.source';
import { EdgarClient } from '../sources/sec-edgar/edgar.client';
import { SecEdgarSource } from '../sources/sec-edgar/sec-edgar.source';
import { FormCClient } from '../sources/sec-form-c/form-c.client';
import { SecFormCSource } from '../sources/sec-form-c/sec-form-c.source';
import { S1Client } from '../sources/sec-s1/s1.client';
import { SecS1Source } from '../sources/sec-s1/sec-s1.source';
import { SireneClient } from '../sources/sirene/sirene.client';
import { SireneSource } from '../sources/sirene/sirene.source';
import { WikidataClient } from '../sources/wikidata/wikidata.client';
import { WikidataSource } from '../sources/wikidata/wikidata.source';
import { IngestLock } from './ingest-lock';
import { IngestScheduler } from './ingest.scheduler';
import { IngestService } from './ingest.service';

@Module({
  providers: [
    EdgarClient,
    SecEdgarSource,
    WikidataClient,
    WikidataSource,
    AdvClient,
    SecAdvSource,
    AdvArchiveClient,
    SecAdvFundsSource,
    FormCClient,
    SecFormCSource,
    SbirClient,
    SbirSource,
    InnovateUkClient,
    InnovateUkSource,
    CordisClient,
    CordisSource,
    GleifClient,
    GleifSource,
    CompaniesHouseClient,
    CompaniesHouseSource,
    BrregClient,
    BrregSource,
    SireneClient,
    SireneSource,
    PartnerClient,
    PartnerSource,
    S1Client,
    SecS1Source,
    IngestService,
    IngestLock,
    IngestScheduler,
    // Pluggable list of sources — add OpenCorporates etc. here later.
    // ORDER IS RUN ORDER: IngestService.run filters this list by membership,
    // so a multi-source run follows registration, not INGEST_SOURCES. Innovate
    // UK must precede any UK register source, so the grantees' Companies House
    // numbers are known before the register is swept. CORDIS precedes the
    // registers too: the SIRENs / organisation numbers its VAT numbers embed
    // make the French and Norwegian sweeps keep (and enrich) those grantees.
    // GLEIF (match-only) sits between them: it sees CORDIS's numbers, and the
    // registers see the LEI-stated numbers it attaches.
    // The PARTNER
    // snapshot precedes SEC_S1, so S-1 ownership edges (onlyIfKnown) resolve
    // against the partner's firms too.
    {
      provide: INGESTION_SOURCES,
      useFactory: (
        sec: SecEdgarSource,
        wikidata: WikidataSource,
        adv: SecAdvSource,
        advFunds: SecAdvFundsSource,
        formC: SecFormCSource,
        sbir: SbirSource,
        innovateUk: InnovateUkSource,
        cordis: CordisSource,
        gleif: GleifSource,
        companiesHouse: CompaniesHouseSource,
        brreg: BrregSource,
        sirene: SireneSource,
        partner: PartnerSource,
        s1: SecS1Source,
      ) => [
        sec,
        wikidata,
        adv,
        advFunds,
        formC,
        sbir,
        innovateUk,
        cordis,
        gleif,
        companiesHouse,
        brreg,
        sirene,
        partner,
        s1,
      ],
      inject: [
        SecEdgarSource,
        WikidataSource,
        SecAdvSource,
        SecAdvFundsSource,
        SecFormCSource,
        SbirSource,
        InnovateUkSource,
        CordisSource,
        GleifSource,
        CompaniesHouseSource,
        BrregSource,
        SireneSource,
        PartnerSource,
        SecS1Source,
      ],
    },
  ],
  exports: [IngestService, IngestLock],
})
export class IngestModule {}
