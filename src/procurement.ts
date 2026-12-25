export type FetchJson = <T>(url: string, timeoutMs?: number) => Promise<T>;
export type Row = Record<string, unknown>;

/** Quotes a text for an Opendatasoft query. A doubled quote is refused by the API: it needs a backslash. */
export function quote(value: string): string {
  return `'${value.replace(/[\\']/g, '\\$&')}'`;
}

export function records(portal: string, dataset: string, params: Record<string, string | number | undefined>): string {
  const url = new URL(`${portal}/api/explore/v2.1/catalog/datasets/${dataset}/records`);
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  return url.toString();
}

const BOAMP = 'https://boamp-datadila.opendatasoft.com';
const ECONOMIE = 'https://data.economie.gouv.fr';
const COMPANIES = 'https://recherche-entreprises.api.gouv.fr/search';
/** Every word must be in the title or the topics. A full-text search would also match boilerplate deep in the notice. */
function about(query: string): string {
  return query.trim().split(/\s+/).map((word) => `(objet like ${quote(word)} or descripteur_libelle like ${quote(word)})`).join(' and ');
}

const TYPES = { works: 'TRAVAUX', supplies: 'FOURNITURES', services: 'SERVICES' } as const;
export type ContractType = keyof typeof TYPES;

const NOTICE = 'idweb,objet,nomacheteur,dateparution,datelimitereponse,code_departement,type_marche,procedure_libelle,descripteur_libelle,titulaire,annonce_lie,url_avis';

function notice(row: Row) {
  return {
    id: row.idweb, object: row.objet, buyer: row.nomacheteur, published: row.dateparution, deadline: row.datelimitereponse,
    departments: row.code_departement, types: row.type_marche, procedure: row.procedure_libelle, topics: row.descripteur_libelle, url: row.url_avis,
  };
}

export interface TenderSearch { query?: string; department?: string; type?: ContractType; closing_within_days?: number; limit: number }

export function openTendersFilter(search: TenderSearch, now: Date): string {
  const conditions = [`nature='APPEL_OFFRE'`, `etat!='ANNULATION'`, `datelimitereponse > date'${now.toISOString()}'`];
  if (search.closing_within_days !== undefined) {
    conditions.push(`datelimitereponse <= date'${new Date(now.getTime() + search.closing_within_days * 86_400_000).toISOString()}'`);
  }
  if (search.query?.trim()) conditions.push(about(search.query));
  if (search.department) conditions.push(`code_departement=${quote(search.department.toUpperCase())}`);
  if (search.type) conditions.push(`type_marche='${TYPES[search.type]}'`);
  return conditions.join(' and ');
}

export async function openTenders(search: TenderSearch, fetchJson: FetchJson, now = new Date()) {
  const { total_count, results } = await fetchJson<{ total_count: number; results: Row[] }>(
    records(BOAMP, 'boamp', { select: NOTICE, where: openTendersFilter(search, now), order_by: 'datelimitereponse', limit: search.limit })
  );
  // A correction or a cancellation is a separate notice that points to the first one.
  const ids = results.map((r) => quote(String(r.idweb)));
  const later = ids.length
    ? (await fetchJson<{ results: Row[] }>(records(BOAMP, 'boamp', {
      select: 'idweb,etat,datelimitereponse,annonce_lie,url_avis', limit: 100,
      where: `annonce_lie in (${ids.join(',')}) and etat in ('RECTIFICATIF','MODIFICATION','ANNULATION')`,
    }))).results
    : [];
  return {
    total_count,
    tenders: results.map((r) => {
      const changes = later.filter((l) => Array.isArray(l.annonce_lie) && l.annonce_lie.includes(r.idweb));
      return {
        ...notice(r),
        ...(changes.some((c) => c.etat === 'ANNULATION') && { cancelled: true }),
        ...(changes.length && { later_notices: changes.map((c) => ({ id: c.idweb, kind: c.etat, deadline: c.datelimitereponse, url: c.url_avis })) }),
      };
    }),
    note: 'Notices published in BOAMP, soonest deadline first (times in UTC). Smaller contracts may only be on the buyer\'s own site. Read the notice before bidding.',
    source: 'https://www.boamp.fr/',
  };
}

export async function awards(search: { query?: string; supplier?: string; buyer?: string; department?: string; limit: number }, fetchJson: FetchJson) {
  const where = [
    `nature='ATTRIBUTION'`, 'titulaire is not null',
    search.query?.trim() && about(search.query),
    search.supplier && `titulaire like ${quote(search.supplier)}`,
    search.buyer && `nomacheteur like ${quote(search.buyer)}`,
    search.department && `code_departement=${quote(search.department.toUpperCase())}`,
  ].filter(Boolean).join(' and ');
  const { total_count, results } = await fetchJson<{ total_count: number; results: Row[] }>(
    records(BOAMP, 'boamp', { select: NOTICE, where, order_by: 'dateparution desc', limit: search.limit })
  );
  return {
    total_count,
    awards: results.map((r) => ({ ...notice(r), deadline: undefined, suppliers: r.titulaire, tender_ids: r.annonce_lie })),
    source: 'https://www.boamp.fr/',
  };
}

/** The current file only holds company numbers, so a name has to be turned into SIREN numbers first. */
export async function organisations(nameOrNumber: string, role: 'buyer' | 'supplier', fetchJson: FetchJson): Promise<Array<{ number: string; name?: string }>> {
  const digits = nameOrNumber.replace(/\s/g, '');
  if (/^\d{9}(\d{5})?$/.test(digits)) return [{ number: digits }];
  const url = new URL(COMPANIES);
  // Town halls are registered as "COMMUNE DE ...".
  const name = role === 'buyer' ? nameOrNumber.replace(/^\s*(ville|mairie)\s+(?=d)/i, 'commune ') : nameOrNumber;
  url.searchParams.set('q', name);
  url.searchParams.set('per_page', '10');
  const { results } = await fetchJson<{ results: Array<{ siren: string; nom_complet: string; nature_juridique?: string }> }>(url.toString());
  if (!results.length) throw new Error(`No organisation found for "${nameOrNumber}"`);
  // Legal categories 4 and 7 are public bodies: prefer them for a public buyer.
  const publicBodies = results.filter((r) => /^[47]/.test(r.nature_juridique ?? ''));
  const kept = role === 'buyer' && publicBodies.length ? publicBodies : results;
  const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const exact = kept.filter((r) => plain(r.nom_complet).replace(/ [a-z]+$/, '') === plain(name) || plain(r.nom_complet) === plain(name));
  return (role === 'buyer' && exact.length ? exact : kept).map((r) => ({ number: r.siren, name: r.nom_complet }));
}

/** Buyers fill missing values with codes such as "CDL" or "MQ NC". */
const clean = (value: unknown) => (typeof value === 'string' && /^(CDL|NC|MQ|MQ NC|)$/.test(value.trim()) ? null : value ?? null);

/** Contracts notified up to 2023 are in the former file, which stopped in early 2024. */
export async function contracts(search: { query?: string; buyer?: string; supplier?: string; year?: number; limit: number }, fetchJson: FetchJson) {
  const former = search.year !== undefined && search.year <= 2023;
  const dataset = former ? 'decp-v3-marches-valides' : 'decp-2022-marches-valides';
  const where = [
    search.query?.trim() && search.query.trim().split(/\s+/).map((word) => `objet like ${quote(word)}`).join(' and '),
    search.year !== undefined
      ? `datenotification >= date'${search.year}-01-01' and datenotification < date'${search.year + 1}-01-01'`
      // Some buyers type impossible dates in the future.
      : `datenotification <= date'${new Date().toISOString().slice(0, 10)}'`,
  ];
  const matched: Row = {};
  for (const role of ['buyer', 'supplier'] as const) {
    const name = search[role];
    if (!name) continue;
    if (former) { where.push(`search(${quote(name)})`); continue; }
    const found = await organisations(name, role, fetchJson);
    matched[role] = found;
    const numbers = found.map((o) => o.number);
    const fields = role === 'buyer' ? ['acheteur_id'] : ['titulaire_id_1', 'titulaire_id_2', 'titulaire_id_3'];
    where.push(`(${numbers.flatMap((n) => fields.map((f) => `startswith(${f},'${n}')`)).join(' or ')})`);
  }
  const { total_count, results } = await fetchJson<{ total_count: number; results: Row[] }>(
    records(ECONOMIE, dataset, { where: where.filter(Boolean).join(' and '), order_by: 'datenotification desc', limit: search.limit })
  );
  return {
    dataset,
    total_count,
    ...(Object.keys(matched).length && { matched_organisations: matched }),
    contracts: results.map((r) => ({
      id: r.id, object: r.objet, amount_eur: clean(r.montant), notification_date: r.datenotification, duration_months: clean(r.dureemois),
      procedure: clean(r.procedure), cpv: clean(r.codecpv), offers_received: clean(r.offresrecues),
      place: clean(r.lieuexecution_nom) ?? clean(r.lieuexecution_code),
      buyer_name: clean(r.acheteur_nom), buyer_id: clean(r.acheteur_id),
      suppliers: [1, 2, 3].map((i) => ({ id: clean(r[`titulaire_id_${i}`]), name: clean(r[`titulaire_denominationsociale_${i}`]) })).filter((s) => s.id !== null),
    })),
    note: former
      ? 'Former file, which stopped in early 2024.'
      : 'Current file: contracts published since 2024. It holds SIRET numbers, not names. Check matched_organisations: a name can match other companies, and a large group has many.',
    source: `${ECONOMIE}/explore/dataset/${dataset}/`,
  };
}
