import { describe, expect, it } from 'vitest';
import { contracts, openTenders, openTendersFilter, organisations, quote, type FetchJson } from '../src/procurement.js';

const reply = (handler: (url: URL) => unknown): FetchJson => async <T>(url: string) => handler(new URL(url)) as T;
const now = new Date('2026-12-25T10:00:00Z');

describe('open tenders', () => {
  it('escapes apostrophes with a backslash', () => {
    expect(quote("l'eau")).toBe("'l\\'eau'");
    expect(quote("a\\' or 1=1")).toBe("'a\\\\\\' or 1=1'");
  });

  it('only keeps notices that are still open', () => {
    const filter = openTendersFilter({ query: 'audit réseau', department: '2a', type: 'services', closing_within_days: 10, limit: 5 }, now);
    expect(filter).toContain("datelimitereponse > date'2026-12-25T10:00:00.000Z'");
    expect(filter).toContain("datelimitereponse <= date'2027-01-04T10:00:00.000Z'");
    expect(filter).toContain("code_departement='2A'");
    expect(filter).toContain("(objet like 'audit' or descripteur_libelle like 'audit') and (objet like 'réseau'");
  });

  it('flags a tender cancelled by a later notice', async () => {
    const fetchJson = reply((url) => url.searchParams.get('where')?.includes('annonce_lie in')
      ? { results: [{ idweb: '2', etat: 'ANNULATION', annonce_lie: ['1'] }] }
      : { total_count: 2, results: [{ idweb: '1' }, { idweb: '3' }] });
    const { tenders } = await openTenders({ limit: 2 }, fetchJson, now);
    expect(tenders[0]).toMatchObject({ id: '1', cancelled: true });
    expect(tenders[1]).not.toHaveProperty('cancelled');
  });
});

describe('contracts', () => {
  it('turns a town name into the town hall, not a company with a similar name', async () => {
    const fetchJson = reply((url) => {
      expect(url.searchParams.get('q')).toBe('commune de Lyon');
      return { results: [
        { siren: '216901231', nom_complet: 'COMMUNE DE LYON', nature_juridique: '7210' },
        { siren: '216902023', nom_complet: 'COMMUNE DE SAINTE FOY LES LYON', nature_juridique: '7210' },
        { siren: '981888217', nom_complet: 'LA FERME DE LYON', nature_juridique: '5560' },
      ] };
    });
    expect(await organisations('Ville de Lyon', 'buyer', fetchJson)).toEqual([{ number: '216901231', name: 'COMMUNE DE LYON' }]);
  });

  it('uses the former file up to 2023 and the current one after, and hides filler values', async () => {
    const seen: string[] = [];
    const fetchJson = reply((url) => { seen.push(url.pathname); return { total_count: 1, results: [{ titulaire_id_1: '1', titulaire_id_2: 'CDL', montant: 'CDL' }] }; });
    await contracts({ year: 2023, limit: 1 }, fetchJson);
    const current = await contracts({ year: 2024, limit: 1 }, fetchJson);
    expect(seen[0]).toContain('decp-v3-marches-valides');
    expect(seen[1]).toContain('decp-2022-marches-valides');
    expect(current.contracts[0]).toMatchObject({ amount_eur: null, suppliers: [{ id: '1', name: null }] });
  });
});
