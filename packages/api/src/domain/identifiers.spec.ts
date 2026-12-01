import {
  IDENTIFIABLE_TYPES,
  IDENTIFIER_SCHEMES,
  REGISTER_SCHEMES,
  identifierUrl,
  linkedIdentifierUrl,
  normalizeIdentifier,
  registerNumberFromVat,
  type IdentifierScheme,
} from './identifiers';

// A real, checksum-valid LEI (Apple Inc). Used rather than a made-up string so
// the mod-97-10 assertion is testing the actual standard.
const APPLE_LEI = 'HWUPKR0MPOU8FGXBT394';

describe('normalizeIdentifier', () => {
  describe('CIK', () => {
    it('zero-pads to the canonical 10-digit width', () => {
      expect(normalizeIdentifier('CIK', '320193')).toBe('0000320193');
      expect(normalizeIdentifier('CIK', '0000320193')).toBe('0000320193');
      expect(normalizeIdentifier('CIK', ' 320193 ')).toBe('0000320193');
    });

    it('rejects anything that is not a CIK', () => {
      expect(normalizeIdentifier('CIK', '')).toBeNull();
      expect(normalizeIdentifier('CIK', 'uei:ABC')).toBeNull();
      expect(normalizeIdentifier('CIK', '320-193')).toBeNull();
      expect(normalizeIdentifier('CIK', '12345678901')).toBeNull();
      // All zeros is EDGAR's "no filer", not a filer numbered zero.
      expect(normalizeIdentifier('CIK', '0')).toBeNull();
      expect(normalizeIdentifier('CIK', '0000000000')).toBeNull();
    });
  });

  describe('CRD', () => {
    it('strips leading zeros', () => {
      expect(normalizeIdentifier('CRD', '0000107488')).toBe('107488');
      expect(normalizeIdentifier('CRD', '107488')).toBe('107488');
    });

    it('rejects non-digits and zero', () => {
      expect(normalizeIdentifier('CRD', 'CRD-107488')).toBeNull();
      expect(normalizeIdentifier('CRD', '')).toBeNull();
      expect(normalizeIdentifier('CRD', '000')).toBeNull();
    });
  });

  describe('LEI', () => {
    it('accepts a checksum-valid LEI, uppercased', () => {
      expect(normalizeIdentifier('LEI', APPLE_LEI)).toBe(APPLE_LEI);
      expect(normalizeIdentifier('LEI', APPLE_LEI.toLowerCase())).toBe(APPLE_LEI);
    });

    it('rejects a well-shaped LEI whose check digits are wrong', () => {
      // Same string, one character changed: the shape still passes, so only the
      // mod-97-10 check catches it. This is why the checksum is verified —
      // LEIs reach us through Wikidata, where anyone can type one.
      const tampered = `${APPLE_LEI.slice(0, 5)}X${APPLE_LEI.slice(6)}`;
      expect(tampered).toHaveLength(20);
      expect(normalizeIdentifier('LEI', tampered)).toBeNull();
    });

    it('rejects the wrong length or shape', () => {
      expect(normalizeIdentifier('LEI', APPLE_LEI.slice(0, 19))).toBeNull();
      expect(normalizeIdentifier('LEI', `${APPLE_LEI}0`)).toBeNull();
      // The last two characters must be digits.
      expect(normalizeIdentifier('LEI', `${APPLE_LEI.slice(0, 18)}AB`)).toBeNull();
      expect(normalizeIdentifier('LEI', '')).toBeNull();
    });
  });

  describe('WIKIDATA', () => {
    it('accepts a QID', () => {
      expect(normalizeIdentifier('WIKIDATA', 'Q312')).toBe('Q312');
      expect(normalizeIdentifier('WIKIDATA', 'q312')).toBe('Q312');
    });

    it('rejects other entity namespaces and malformed ids', () => {
      expect(normalizeIdentifier('WIKIDATA', 'P1278')).toBeNull();
      expect(normalizeIdentifier('WIKIDATA', 'L1234')).toBeNull();
      expect(normalizeIdentifier('WIKIDATA', 'Q0')).toBeNull();
      expect(normalizeIdentifier('WIKIDATA', 'Q')).toBeNull();
      expect(normalizeIdentifier('WIKIDATA', '312')).toBeNull();
    });
  });

  describe('OPENCORPORATES', () => {
    it('lowercases jurisdiction and number', () => {
      expect(normalizeIdentifier('OPENCORPORATES', 'us_de/1234567')).toBe('us_de/1234567');
      expect(normalizeIdentifier('OPENCORPORATES', 'US_DE/1234567')).toBe('us_de/1234567');
      expect(normalizeIdentifier('OPENCORPORATES', 'gb/00445790')).toBe('gb/00445790');
      expect(normalizeIdentifier('OPENCORPORATES', '/us_de/1234567/')).toBe('us_de/1234567');
    });

    it('rejects a value with no jurisdiction', () => {
      expect(normalizeIdentifier('OPENCORPORATES', '1234567')).toBeNull();
      expect(normalizeIdentifier('OPENCORPORATES', 'us_de/')).toBeNull();
    });
  });

  describe('TICKER', () => {
    it('requires an exchange qualifier', () => {
      expect(normalizeIdentifier('TICKER', 'nasdaq:abnb')).toBe('NASDAQ:ABNB');
      expect(normalizeIdentifier('TICKER', 'NYSE:BRK.A')).toBe('NYSE:BRK.A');
    });

    it('rejects a bare symbol', () => {
      // AAPL on two exchanges is two instruments, so an unqualified symbol
      // identifies nothing.
      expect(normalizeIdentifier('TICKER', 'AAPL')).toBeNull();
      expect(normalizeIdentifier('TICKER', ':AAPL')).toBeNull();
      expect(normalizeIdentifier('TICKER', 'NASDAQ:')).toBeNull();
    });
  });

  describe('UEI', () => {
    it('accepts 12 characters from SAM alphabet, uppercased', () => {
      expect(normalizeIdentifier('UEI', 'zqggha8hkdm7')).toBe('ZQGGHA8HKDM7');
    });

    it('rejects the wrong length or the excluded letters', () => {
      expect(normalizeIdentifier('UEI', 'ZQGGHA8HKDM')).toBeNull();
      expect(normalizeIdentifier('UEI', 'ZQGGHA8HKDM77')).toBeNull();
      // SAM excludes I and O so they cannot be read as 1 and 0.
      expect(normalizeIdentifier('UEI', 'ZQGGHA8HKDI7')).toBeNull();
      expect(normalizeIdentifier('UEI', 'ZQGGHA8HKDO7')).toBeNull();
    });
  });

  describe('DUNS', () => {
    it('zero-pads to nine digits', () => {
      expect(normalizeIdentifier('DUNS', '80736155')).toBe('080736155');
      expect(normalizeIdentifier('DUNS', '080736155')).toBe('080736155');
    });

    it('rejects non-digits, overlong values and zero', () => {
      expect(normalizeIdentifier('DUNS', '08-073-6155')).toBeNull();
      expect(normalizeIdentifier('DUNS', '1234567890')).toBeNull();
      expect(normalizeIdentifier('DUNS', '000000000')).toBeNull();
    });
  });

  describe('COMPANIES_HOUSE', () => {
    it('zero-pads an all-digit number to eight characters', () => {
      expect(normalizeIdentifier('COMPANIES_HOUSE', '5002194')).toBe('05002194');
      expect(normalizeIdentifier('COMPANIES_HOUSE', '05002194')).toBe('05002194');
      expect(normalizeIdentifier('COMPANIES_HOUSE', '123')).toBe('00000123');
    });

    it('upper-cases and closes up a register prefix', () => {
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'sc123456')).toBe('SC123456');
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'SC 123456')).toBe('SC123456');
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'OC301234')).toBe('OC301234');
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'R0000123')).toBe('R0000123');
    });

    it('rejects anything that is not a company number', () => {
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'ABC')).toBeNull();
      expect(normalizeIdentifier('COMPANIES_HOUSE', '00000000')).toBeNull();
      expect(normalizeIdentifier('COMPANIES_HOUSE', '0')).toBeNull();
      expect(normalizeIdentifier('COMPANIES_HOUSE', '123456789')).toBeNull();
      expect(normalizeIdentifier('COMPANIES_HOUSE', 'SC12345')).toBeNull();
    });
  });

  describe('PIC', () => {
    it('keeps nine digits, whitespace stripped', () => {
      expect(normalizeIdentifier('PIC', '999999999')).toBe('999999999');
      expect(normalizeIdentifier('PIC', '999 999 999')).toBe('999999999');
    });

    it('rejects the wrong length and zero', () => {
      expect(normalizeIdentifier('PIC', '99999999')).toBeNull();
      expect(normalizeIdentifier('PIC', '9999999999')).toBeNull();
      expect(normalizeIdentifier('PIC', '000000000')).toBeNull();
      expect(normalizeIdentifier('PIC', 'PIC999999')).toBeNull();
    });

    it('has no public page', () => {
      expect(identifierUrl('PIC', '999999999')).toBeNull();
    });
  });

  describe('SIREN', () => {
    it('accepts Luhn-valid SIRENs', () => {
      expect(normalizeIdentifier('SIREN', '552081317')).toBe('552081317'); // EDF
      expect(normalizeIdentifier('SIREN', '542051180')).toBe('542051180'); // TotalEnergies
      expect(normalizeIdentifier('SIREN', '552120222')).toBe('552120222'); // Société Générale
      expect(normalizeIdentifier('SIREN', '356000000')).toBe('356000000'); // La Poste
      expect(normalizeIdentifier('SIREN', '552 081 317')).toBe('552081317');
    });

    it('rejects a failed checksum, the wrong length and zero', () => {
      expect(normalizeIdentifier('SIREN', '552081318')).toBeNull();
      expect(normalizeIdentifier('SIREN', '55208131')).toBeNull();
      expect(normalizeIdentifier('SIREN', '000000000')).toBeNull();
    });
  });

  describe('BRREG', () => {
    it('accepts mod-11-valid organisation numbers', () => {
      expect(normalizeIdentifier('BRREG', '923609016')).toBe('923609016'); // Equinor
      expect(normalizeIdentifier('BRREG', '810034882')).toBe('810034882');
      expect(normalizeIdentifier('BRREG', '923 609 016')).toBe('923609016');
    });

    it('rejects a failed checksum, the wrong length and zero', () => {
      expect(normalizeIdentifier('BRREG', '923609017')).toBeNull();
      expect(normalizeIdentifier('BRREG', '92360901')).toBeNull();
      expect(normalizeIdentifier('BRREG', '000000000')).toBeNull();
    });
  });

  describe('PARTNER', () => {
    it('keeps an opaque id as published, trimmed', () => {
      expect(normalizeIdentifier('PARTNER', ' 12345 ')).toBe('12345');
      expect(normalizeIdentifier('PARTNER', 'fm-overdrive-12')).toBe('fm-overdrive-12');
    });

    it('rejects anything outside the bounded id alphabet', () => {
      expect(normalizeIdentifier('PARTNER', '')).toBeNull();
      expect(normalizeIdentifier('PARTNER', 'a b')).toBeNull();
      expect(normalizeIdentifier('PARTNER', 'x/../y')).toBeNull();
      expect(normalizeIdentifier('PARTNER', 'a'.repeat(65))).toBeNull();
    });

    it('has no public page', () => {
      expect(identifierUrl('PARTNER', '12345')).toBeNull();
    });
  });

  describe('DOMAIN', () => {
    it('lowercases, strips scheme, path and www.', () => {
      expect(normalizeIdentifier('DOMAIN', 'Acme.com')).toBe('acme.com');
      expect(normalizeIdentifier('DOMAIN', 'www.acme.com')).toBe('acme.com');
      expect(normalizeIdentifier('DOMAIN', 'https://www.acme.com/about')).toBe('acme.com');
      expect(normalizeIdentifier('DOMAIN', 'sub.acme.co.uk')).toBe('sub.acme.co.uk');
    });

    it('rejects anything without a dot', () => {
      expect(normalizeIdentifier('DOMAIN', 'localhost')).toBeNull();
      expect(normalizeIdentifier('DOMAIN', 'acme')).toBeNull();
      expect(normalizeIdentifier('DOMAIN', '')).toBeNull();
      expect(normalizeIdentifier('DOMAIN', '.com')).toBeNull();
    });
  });

  it('is idempotent for every scheme', () => {
    const samples: Record<IdentifierScheme, string> = {
      LEI: APPLE_LEI,
      CIK: '320193',
      CRD: '0000107488',
      WIKIDATA: 'q312',
      OPENCORPORATES: 'US_DE/1234567',
      TICKER: 'nasdaq:abnb',
      UEI: 'zqggha8hkdm7',
      DUNS: '80736155',
      COMPANIES_HOUSE: 'sc 123456',
      PIC: '999 999 999',
      SIREN: '552 081 317',
      BRREG: '923 609 016',
      DOMAIN: 'https://www.acme.com/about',
      PARTNER: ' fm-overdrive-12 ',
    };

    for (const scheme of IDENTIFIER_SCHEMES) {
      const once = normalizeIdentifier(scheme, samples[scheme]);
      expect(once).not.toBeNull();
      expect(normalizeIdentifier(scheme, once as string)).toBe(once);
    }
  });

  it('rejects whitespace-only input for every scheme', () => {
    for (const scheme of IDENTIFIER_SCHEMES) {
      expect(normalizeIdentifier(scheme, '   ')).toBeNull();
    }
  });
});

describe('identifierUrl', () => {
  it('builds the issuer page for the linkable schemes', () => {
    expect(identifierUrl('CIK', '0000320193')).toBe(
      'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000320193',
    );
    expect(identifierUrl('CRD', '107488')).toBe('https://adviserinfo.sec.gov/firm/summary/107488');
    expect(identifierUrl('LEI', APPLE_LEI)).toBe(`https://search.gleif.org/#/record/${APPLE_LEI}`);
    expect(identifierUrl('WIKIDATA', 'Q312')).toBe('https://www.wikidata.org/wiki/Q312');
    expect(identifierUrl('OPENCORPORATES', 'us_de/1234567')).toBe(
      'https://opencorporates.com/companies/us_de/1234567',
    );
    expect(identifierUrl('UEI', 'ZQGGHA8HKDM7')).toBe('https://sam.gov/entity/ZQGGHA8HKDM7');
    expect(identifierUrl('COMPANIES_HOUSE', '05002194')).toBe(
      'https://find-and-update.company-information.service.gov.uk/company/05002194',
    );
    expect(identifierUrl('SIREN', '552081317')).toBe(
      'https://annuaire-entreprises.data.gouv.fr/entreprise/552081317',
    );
    expect(identifierUrl('BRREG', '923609016')).toBe(
      'https://virksomhet.brreg.no/nb/oppslag/enheter/923609016',
    );
    expect(identifierUrl('DOMAIN', 'acme.com')).toBe('https://acme.com');
  });

  it('returns null where the issuer publishes no page', () => {
    // DUNS is paywalled; a ticker has no neutral canonical page.
    expect(identifierUrl('TICKER', 'NASDAQ:ABNB')).toBeNull();
    expect(identifierUrl('DUNS', '080736155')).toBeNull();
  });

  it('agrees with linkedIdentifierUrl on every linkable scheme', () => {
    expect(linkedIdentifierUrl('CRD', '107488')).toBe(identifierUrl('CRD', '107488'));
    expect(linkedIdentifierUrl('WIKIDATA', 'Q312')).toBe(identifierUrl('WIKIDATA', 'Q312'));
  });
});

describe('registerNumberFromVat', () => {
  it('reads the SIREN out of a French VAT number whose key checks', () => {
    expect(registerNumberFromVat('FR', 'FR32319632790')).toEqual({
      scheme: 'SIREN',
      value: '319632790',
    });
    expect(registerNumberFromVat('fr', 'FR 32 319 632 790')).toEqual({
      scheme: 'SIREN',
      value: '319632790',
    });
  });

  it('refuses a French VAT number with a wrong key or an invalid SIREN', () => {
    expect(registerNumberFromVat('FR', 'FR33319632790')).toBeNull();
    // Luhn-invalid SIREN with a key computed for it anyway.
    const bad = '552081318';
    const key = String((12 + 3 * (Number(bad) % 97)) % 97).padStart(2, '0');
    expect(registerNumberFromVat('FR', `FR${key}${bad}`)).toBeNull();
    // Letter keys (the newer FR format for some entities) are not read.
    expect(registerNumberFromVat('FR', 'FRAB319632790')).toBeNull();
  });

  it('reads the organisation number out of a Norwegian VAT number', () => {
    expect(registerNumberFromVat('NO', 'NO925971154MVA')).toEqual({
      scheme: 'BRREG',
      value: '925971154',
    });
    expect(registerNumberFromVat('NO', 'NO923609016')).toEqual({
      scheme: 'BRREG',
      value: '923609016',
    });
    expect(registerNumberFromVat('NO', 'NO923609017MVA')).toBeNull();
  });

  it('is null for any other country or a prefix that disagrees', () => {
    expect(registerNumberFromVat('DE', 'DE123456789')).toBeNull();
    expect(registerNumberFromVat('FR', 'NO925971154MVA')).toBeNull();
    expect(registerNumberFromVat('NO', 'FR32319632790')).toBeNull();
    expect(registerNumberFromVat('FR', '')).toBeNull();
  });
});

describe('vocabularies', () => {
  it('lists the register schemes, each a known identifier scheme', () => {
    expect(REGISTER_SCHEMES).toEqual(['COMPANIES_HOUSE', 'SIREN', 'BRREG']);
    for (const s of REGISTER_SCHEMES) expect(IDENTIFIER_SCHEMES).toContain(s);
  });

  it('lists every scheme exactly once', () => {
    expect(new Set(IDENTIFIER_SCHEMES).size).toBe(IDENTIFIER_SCHEMES.length);
  });

  it('admits people but still excludes funds from the identifiable types', () => {
    // Funds are ingest-only, have no page, and their names collide degenerately.
    // People are in because Wikidata publishes a QID for a human exactly as it
    // does for a company — and that QID points at the deduplicated Person row,
    // not at the PersonRole edge a citation anchors to.
    expect(IDENTIFIABLE_TYPES).toEqual(['company', 'investor', 'person']);
  });
});
