# mcp-french-public-procurement

MCP server for French public procurement data: DECP, BOAMP discovery, buyers, suppliers, and SIRENE context.

## What you can ask

- "Which IT tenders are open in the Rhône, and when do they close?"
- "Who recently won road works contracts in Indre-et-Loire?"
- "What did the city of Lyon buy this year?"

## Tools

| Tool | What it does |
|---|---|
| `french_public_procurement_open_tenders` | Tenders still open, soonest deadline first, with corrections and cancellations flagged |
| `french_public_procurement_recent_awards` | Recent award notices by keyword, supplier, buyer or department |
| `french_public_procurement_search_decp` | Awarded contracts by buyer, supplier and year, with amounts |
| `french_public_procurement_search_decp_curated` | Awarded contracts by words of their description |
| `french_public_procurement_search_datasets` | Procurement datasets on data.gouv.fr |
| `french_public_procurement_build_supplier_watch` | Queries to monitor one supplier or buyer |

No API key is needed. Small contracts may only be published on the buyer's own site.

## Install

Requires Node.js 20+.

```bash
claude mcp add french-public-procurement -- npx -y mcp-french-public-procurement
```

From source:

```bash
npm install
npm run build
npm test
npm run dev
```

## Claude Desktop

```json
{
  "mcpServers": {
    "french-public-procurement": {
      "command": "npx",
      "args": ["-y", "mcp-french-public-procurement"]
    }
  }
}
```

## Sources

- DECP consolidated tabular dataset: https://www.data.gouv.fr/datasets/donnees-essentielles-de-la-commande-publique-consolidees-format-tabulaire
- data.economie.gouv.fr DECP API: https://data.economie.gouv.fr/explore/dataset/decp-v3-marches-valides/
- API DECP: https://www.data.gouv.fr/datasets/api-decp
- BOAMP: https://www.boamp.fr/
- SIRENE data on data.gouv.fr: https://www.data.gouv.fr/datasets/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret/
- data.gouv.fr API: https://doc.data.gouv.fr/api/reference/
- DECP: https://data.economie.gouv.fr/explore/dataset/decp-2022-marches-valides/
- Company search: https://recherche-entreprises.api.gouv.fr/

## Publishing

See [docs/publishing.md](docs/publishing.md).

## Glama / Docker

The repo includes `Dockerfile` and `glama.json`.

Build steps:

```json
["npm install", "npm run build"]
```

CMD arguments:

```json
["node", "dist/index.js"]
```

## Safety

This MCP helps agents discover and summarize public sources. It is not an official authority. Verify decisions against the competent public service or original data producer.

## License

MIT
