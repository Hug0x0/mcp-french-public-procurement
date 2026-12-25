#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { awards, contracts, openTenders } from './procurement.js';

/** Version from package.json, which npm always ships next to dist/. */
const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const REQUEST_TIMEOUT_MS = 45_000;

const CONFIG = {
  "name": "mcp-french-public-procurement",
  "prefix": "french_public_procurement",
  "description": "MCP server for French public procurement data: DECP, BOAMP discovery, buyers, suppliers, and SIRENE context.",
  "sources": [
    {
      "title": "DECP consolidated tabular dataset",
      "url": "https://www.data.gouv.fr/datasets/donnees-essentielles-de-la-commande-publique-consolidees-format-tabulaire"
    },
    {
      "title": "data.economie.gouv.fr DECP API",
      "url": "https://data.economie.gouv.fr/explore/dataset/decp-v3-marches-valides/"
    },
    {
      "title": "API DECP",
      "url": "https://www.data.gouv.fr/datasets/api-decp"
    },
    {
      "title": "BOAMP",
      "url": "https://www.boamp.fr/"
    },
    {
      "title": "SIRENE data on data.gouv.fr",
      "url": "https://www.data.gouv.fr/datasets/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret/"
    },
    {
      "title": "data.gouv.fr API",
      "url": "https://doc.data.gouv.fr/api/reference/"
    }
  ]
} as const;

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function jsonResult(data: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function errorResult(message: string): ToolResult {
  const data = { error: message };
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: true,
  };
}

function textFromHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchJson<T>(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Accept: 'application/json,*/*',
      'User-Agent': `${CONFIG.name}/${VERSION} (+https://github.com/Hug0x0/${CONFIG.name})`,
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while fetching ${url}`);
  }
  const body = await response.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    // Some providers answer 200 with an HTML page during maintenance.
    throw new Error(`${new URL(url).hostname} did not return JSON; the service may be under maintenance. Try again later.`);
  }
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'text/html,text/plain,application/xml,*/*',
      'User-Agent': `${CONFIG.name}/${VERSION} (+https://github.com/Hug0x0/${CONFIG.name})`,
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while fetching ${url}`);
  }
  return response.text();
}

function dataGouvDatasetSummary(dataset: Record<string, unknown>) {
  return {
    id: dataset.id,
    slug: dataset.slug,
    title: dataset.title,
    page: dataset.page,
    organization: dataset.organization && typeof dataset.organization === 'object'
      ? (dataset.organization as Record<string, unknown>).name
      : undefined,
    resources_count: Array.isArray(dataset.resources) ? dataset.resources.length : undefined,
  };
}

async function searchDataGouv(query: string, pageSize: number) {
  const url = new URL('https://www.data.gouv.fr/api/1/datasets/');
  url.searchParams.set('q', query);
  url.searchParams.set('page_size', String(pageSize));
  const data = await fetchJson<{ data?: Array<Record<string, unknown>>; total?: number }>(url.toString());
  return {
    query,
    total: data.total,
    datasets: (data.data ?? []).map(dataGouvDatasetSummary),
  };
}

function normalizePortalUrl(portalUrl: string): string {
  return portalUrl.replace(/\/$/, '');
}

async function odsRecords(portalUrl: string, dataset: string, params: Record<string, string | number | undefined>) {
  const url = new URL(`${normalizePortalUrl(portalUrl)}/api/explore/v2.1/catalog/datasets/${encodeURIComponent(dataset)}/records`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  return fetchJson<Record<string, unknown>>(url.toString());
}

const server = new McpServer({ name: CONFIG.name, version: VERSION });

server.tool(
  `${CONFIG.prefix}_get_sources`,
  'List curated sources used by this MCP.',
  {},
  async () => jsonResult({ server: CONFIG.name, description: CONFIG.description, sources: CONFIG.sources })
);

server.tool(
  `${CONFIG.prefix}_fetch_source_excerpt`,
  'Fetch a short text excerpt from a curated source by index or title keyword.',
  {
    source_key: z.string().describe('Source index, title keyword, or URL fragment.'),
    max_chars: z.number().int().min(200).max(4000).default(1200),
  },
  async ({ source_key, max_chars }) => {
    const normalized = source_key.toLowerCase();
    const source = CONFIG.sources.find((item, index) =>
      String(index + 1) === normalized ||
      item.title.toLowerCase().includes(normalized) ||
      item.url.toLowerCase().includes(normalized)
    );
    if (!source) return errorResult(`Unknown source: ${source_key}`);
    try {
      const text = await fetchText(source.url);
      return jsonResult({ source, excerpt: textFromHtml(text).slice(0, max_chars) });
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : 'Failed to fetch source excerpt');
    }
  }
);


server.tool('french_public_procurement_search_decp', 'Search awarded public contracts (DECP) by buyer, supplier and year, newest first. Names are matched to company numbers.', {
  buyer: z.string().optional().describe('Public buyer: name, SIREN or SIRET.'),
  supplier: z.string().optional().describe('Supplier: name, SIREN or SIRET.'),
  year: z.number().int().min(2010).max(2100).optional().describe('Notification year.'),
  limit: z.number().int().min(1).max(100).default(20),
}, async (search) => {
  try { return jsonResult({ query: search, ...await contracts(search, fetchJson) }); }
  catch (error) { return errorResult(error instanceof Error ? error.message : 'Failed to query DECP'); }
});

server.tool('french_public_procurement_search_decp_curated', 'Search awarded public contracts (DECP) by words of their description and year, newest first.', {
  query: z.string().optional().describe('Words of the contract description.'),
  year: z.number().int().min(2010).max(2100).optional().describe('Notification year.'),
  limit: z.number().int().min(1).max(100).default(20),
}, async (search) => {
  try { return jsonResult({ query: search, ...await contracts(search, fetchJson) }); }
  catch (error) { return errorResult(error instanceof Error ? error.message : 'Failed to query DECP'); }
});

server.tool('french_public_procurement_search_datasets', 'Search data.gouv.fr for public-procurement datasets such as DECP, BOAMP, concessions, buyers, and PLACE exports.', {
  query: z.string().default('données essentielles commande publique'),
  page_size: z.number().int().min(1).max(50).default(10),
}, async ({ query, page_size }) => {
  try { return jsonResult(await searchDataGouv(query, page_size)); } catch (error) { return errorResult(error instanceof Error ? error.message : 'Failed to search procurement datasets'); }
});

server.tool('french_public_procurement_build_supplier_watch', 'Build useful source queries for monitoring one supplier or buyer across DECP, BOAMP and SIRENE context.', {
  name: z.string().describe('Supplier or buyer name.'),
  siret: z.string().optional().describe('Optional SIRET/SIREN identifier.'),
}, async ({ name, siret }) => jsonResult({
  name, siret,
  recommended_queries: [
    { source: 'DECP', query: siret ?? name },
    { source: 'BOAMP', query: name },
    { source: 'SIRENE', query: siret ?? name },
  ],
  data_gouv_queries: [`DECP ${name}`, `BOAMP ${name}`, `SIRENE ${siret ?? name}`],
}));

server.tool('french_public_procurement_open_tenders', 'Find public tenders that are still open, soonest deadline first, by keyword, department, type and closing date. Flags corrected and cancelled notices.', {
  query: z.string().optional().describe('Keywords in French, e.g. "informatique", "nettoyage".'),
  department: z.string().regex(/^(\d{2,3}|2[abAB])$/).optional().describe('Department code, e.g. 69, 2A, 974.'),
  type: z.enum(['works', 'supplies', 'services']).optional(),
  closing_within_days: z.number().int().min(1).max(365).optional(),
  limit: z.number().int().min(1).max(50).default(20),
}, async (search) => {
  try { return jsonResult({ query: search, ...await openTenders(search, fetchJson) }); }
  catch (error) { return errorResult(error instanceof Error ? error.message : 'Failed to search tenders'); }
});

server.tool('french_public_procurement_recent_awards', 'Find who recently won public contracts, from award notices published in BOAMP, by keyword, supplier, buyer or department.', {
  query: z.string().optional(),
  supplier: z.string().optional().describe('Winning company name.'),
  buyer: z.string().optional().describe('Public buyer name.'),
  department: z.string().regex(/^(\d{2,3}|2[abAB])$/).optional().describe('Department code, e.g. 69, 2A, 974.'),
  limit: z.number().int().min(1).max(50).default(20),
}, async (search) => {
  try { return jsonResult({ query: search, ...await awards(search, fetchJson) }); }
  catch (error) { return errorResult(error instanceof Error ? error.message : 'Failed to search awards'); }
});


async function main(): Promise<void> {
  await server.connect(new StdioServerTransport());
  console.error(`${CONFIG.name} running on stdio`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
