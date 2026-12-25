// The Connectors catalog (#188, slice 2): MCP servers a factory can read in
// a Conversation, each pinned to a version. Tool names come from the pinned
// package (or the vendor's docs, where `checked` is false); the gate offers
// only those the server itself marks read-only, so a name the server does
// not mark is withheld whatever this list says.

export interface CatalogSecret {
  name: string;
  /** Where the Operator gets the value. */
  where: string;
}

export interface CatalogEntry {
  id: string;
  title: string;
  /** What a Conversation reads through it. */
  reads: string;
  server:
    | { command: string; args: string[]; env: Record<string, string> }
    | { url: string; headers: Record<string, string> };
  secrets: CatalogSecret[];
  /** Hosts the Connector reaches; the Operator adds their own (a database, a Grafana). */
  hosts: string[];
  /** Read tools to tick by default. */
  tools: string[];
  /** Whether the tool names and read-only marks were read from the pinned release. */
  checked: boolean;
  /** What the Foreman's runner image needs, or a caveat. */
  note?: string;
  docs: string;
  /**
   * The vendor's hosted MCP server that signs in with OAuth (#243, slice 3),
   * offered beside the token; its tools as that server names them.
   */
  oauth?: CatalogOAuth;
}

export interface CatalogOAuth {
  url: string;
  /** What to ask for; the server's default when absent. */
  scope?: string;
  tools: string[];
  /** Whether the tool names were read from the hosted server. */
  checked: boolean;
}

const NPM = "registry.npmjs.org";

export const CONNECTOR_CATALOG: readonly CatalogEntry[] = [
  {
    id: "github",
    title: "GitHub",
    reads:
      "Issues, pull requests, code and commits of the repositories the token can read.",
    server: {
      command: "github-mcp-server",
      args: [
        "stdio",
        "--read-only",
        "--lockdown-mode",
        "--toolsets",
        "repos,issues,pull_requests",
      ],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: "{{GITHUB_READ_TOKEN}}" },
    },
    secrets: [
      {
        name: "GITHUB_READ_TOKEN",
        where:
          "A fine-grained token with read-only access to the repositories (github.com/settings/personal-access-tokens).",
      },
    ],
    hosts: ["api.github.com"],
    tools: [
      "get_me",
      "issue_read",
      "list_issues",
      "search_issues",
      "pull_request_read",
      "list_pull_requests",
      "search_pull_requests",
      "get_file_contents",
      "search_code",
      "list_commits",
      "get_commit",
    ],
    checked: false,
    note: "The stdio server, never its HTTP transport (#188). The runner image needs the github-mcp-server binary of a pinned release; deploy/agent.Dockerfile installs it.",
    docs: "https://github.com/github/github-mcp-server",
  },
  {
    id: "sentry",
    title: "Sentry",
    reads: "Issues, events, traces, releases and dashboards.",
    server: {
      command: "npx",
      args: ["-y", "@sentry/mcp-server@4.9.0"],
      env: { SENTRY_AUTH_TOKEN: "{{SENTRY_AUTH_TOKEN}}" },
    },
    secrets: [
      {
        name: "SENTRY_AUTH_TOKEN",
        where:
          "A personal token with read scopes (sentry.io → Settings → Personal Tokens).",
      },
    ],
    hosts: ["sentry.io", "*.sentry.io", NPM],
    tools: [
      "whoami",
      "find_organizations",
      "find_projects",
      "search_issues",
      "get_issue_details",
      "search_issue_events",
      "get_event_stacktrace",
      "get_trace_details",
      "find_releases",
      "get_release_details",
    ],
    checked: true,
    note: "Needs node in the runner image.",
    docs: "https://www.npmjs.com/package/@sentry/mcp-server",
    oauth: {
      url: "https://mcp.sentry.dev/mcp",
      tools: [
        "whoami",
        "find_organizations",
        "find_projects",
        "find_releases",
        "search_issues",
        "search_events",
        "get_issue_details",
        "get_trace_details",
      ],
      checked: false,
    },
  },
  {
    id: "linear",
    title: "Linear",
    reads: "Issues, projects, teams and comments.",
    server: {
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer {{LINEAR_API_KEY}}" },
    },
    secrets: [
      {
        name: "LINEAR_API_KEY",
        where:
          "A personal API key (linear.app → Settings → Security & access).",
      },
    ],
    hosts: ["mcp.linear.app"],
    tools: [
      "list_issues",
      "get_issue",
      "list_comments",
      "list_projects",
      "get_project",
      "list_teams",
      "list_issue_labels",
    ],
    checked: false,
    note: "Linear's hosted server; its tools and read-only marks are Linear's to change.",
    docs: "https://linear.app/docs/mcp",
    oauth: {
      url: "https://mcp.linear.app/mcp",
      scope: "read",
      tools: [
        "list_issues",
        "get_issue",
        "list_comments",
        "list_projects",
        "get_project",
        "list_teams",
        "list_issue_labels",
      ],
      checked: false,
    },
  },
  {
    id: "notion",
    title: "Notion",
    reads: "Pages, blocks and databases shared with the integration.",
    server: {
      command: "npx",
      args: ["-y", "@notionhq/notion-mcp-server@2.7.0"],
      env: { NOTION_TOKEN: "{{NOTION_TOKEN}}" },
    },
    secrets: [
      {
        name: "NOTION_TOKEN",
        where:
          "An internal integration's secret, shared only with the pages to read (notion.so/profile/integrations).",
      },
    ],
    hosts: ["api.notion.com", NPM],
    tools: [
      "API-get-self",
      "API-get-users",
      "API-retrieve-a-page",
      "API-retrieve-page-markdown",
      "API-get-block-children",
      "API-retrieve-a-block",
      "API-retrieve-a-database",
      "API-retrieve-a-data-source",
    ],
    checked: true,
    note: "Its search and database queries are POST calls the server does not mark read-only, so they are withheld. Needs node in the runner image.",
    docs: "https://www.npmjs.com/package/@notionhq/notion-mcp-server",
    oauth: {
      url: "https://mcp.notion.com/mcp",
      tools: [
        "notion-search",
        "notion-fetch",
        "notion-get-comments",
        "notion-get-teams",
        "notion-get-users",
      ],
      checked: false,
    },
  },
  {
    id: "postgres",
    title: "Postgres (read replica)",
    reads: "Schemas, tables and read-only SQL in a read-only transaction.",
    server: {
      command: "npx",
      args: ["-y", "mcp-postgres-server@0.3.1"],
      env: { DATABASE_URL: "{{POSTGRES_READ_URL}}", PG_ALLOW_WRITE: "false" },
    },
    secrets: [
      {
        name: "POSTGRES_READ_URL",
        where:
          "postgres://user:password@host:5432/db of a read replica, with a read-only role.",
      },
    ],
    hosts: [NPM],
    tools: ["query", "list_schemas", "list_tables", "describe_table"],
    checked: true,
    note: "Add the database's host. Needs node in the runner image.",
    docs: "https://www.npmjs.com/package/mcp-postgres-server",
  },
  {
    id: "grafana",
    title: "Grafana",
    reads: "Dashboards, data sources, Prometheus and Loki queries.",
    server: {
      command: "mcp-grafana",
      args: ["--disable-write"],
      env: {
        GRAFANA_URL: "{{GRAFANA_URL}}",
        GRAFANA_SERVICE_ACCOUNT_TOKEN: "{{GRAFANA_TOKEN}}",
      },
    },
    secrets: [
      {
        name: "GRAFANA_URL",
        where: "Your Grafana's address, such as https://grafana.example.com.",
      },
      {
        name: "GRAFANA_TOKEN",
        where:
          "A service account token with the Viewer role (Grafana → Administration → Service accounts).",
      },
    ],
    hosts: [],
    tools: [
      "search_dashboards",
      "get_dashboard_by_uid",
      "list_datasources",
      "query_prometheus",
      "query_loki_logs",
      "list_alert_rules",
    ],
    checked: false,
    note: "Add your Grafana's host. The runner image needs the mcp-grafana binary of a pinned release.",
    docs: "https://github.com/grafana/mcp-grafana",
  },
  {
    id: "web-search",
    title: "Web search (Brave)",
    reads: "Web, news and local results from Brave Search.",
    server: {
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server@2.2.0"],
      env: { BRAVE_API_KEY: "{{BRAVE_API_KEY}}" },
    },
    secrets: [
      {
        name: "BRAVE_API_KEY",
        where: "An API key from api-dashboard.search.brave.com.",
      },
    ],
    hosts: ["api.search.brave.com", NPM],
    tools: [
      "brave_web_search",
      "brave_news_search",
      "brave_local_search",
      "brave_summarizer",
    ],
    checked: true,
    note: "Search results are the open web: untrusted content. Needs node in the runner image.",
    docs: "https://www.npmjs.com/package/@brave/brave-search-mcp-server",
  },
  {
    id: "docs",
    title: "Library docs (Context7)",
    reads: "Current documentation of libraries and frameworks.",
    server: {
      command: "npx",
      args: ["-y", "@upstash/context7-mcp@4.9.15"],
      env: { CONTEXT7_API_KEY: "{{CONTEXT7_API_KEY}}" },
    },
    secrets: [
      {
        name: "CONTEXT7_API_KEY",
        where: "An API key from context7.com/dashboard.",
      },
    ],
    hosts: ["context7.com", "*.context7.com", NPM],
    tools: ["resolve-library-id", "query-docs"],
    checked: true,
    note: "Needs node in the runner image.",
    docs: "https://www.npmjs.com/package/@upstash/context7-mcp",
  },
];

export const catalogEntry = (id: string) =>
  CONNECTOR_CATALOG.find((e) => e.id === id);
