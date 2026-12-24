// A fake hosted MCP server's authorization server (#243, slice 3), for tests:
// protected-resource and authorization-server metadata, dynamic registration,
// a token endpoint that checks PKCE, rotating refresh tokens, and revocation.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeOAuth {
  /** The MCP server's URL: `<origin>/mcp`. */
  mcpUrl: string;
  origin: string;
  /** Plays the Operator consenting: the code the redirect would bring. */
  approve(authorizeUrl: string): { code: string; state: string };
  /** Every form or JSON body posted, by path. */
  posts: { path: string; body: Record<string, string> }[];
  /** Access tokens it issued and has not revoked. */
  live: Set<string>;
  options: { expiresIn: number; failRefresh: boolean; register: boolean };
  close(): Promise<void>;
}

const body = async (req: IncomingMessage): Promise<Record<string, string>> => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if ((req.headers["content-type"] ?? "").includes("json"))
    return JSON.parse(raw || "{}");
  return Object.fromEntries(new URLSearchParams(raw));
};

export async function fakeOAuth(): Promise<FakeOAuth> {
  const codes = new Map<
    string,
    { challenge: string; redirect: string; client: string; resource: string }
  >();
  const refreshes = new Set<string>();
  const live = new Set<string>();
  const posts: FakeOAuth["posts"] = [];
  const options = { expiresIn: 3600, failRefresh: false, register: true };
  let n = 0;
  let origin = "";
  const issue = () => {
    n++;
    const access = `access-${n}`;
    const refresh = `refresh-${n}`;
    live.add(access);
    refreshes.add(refresh);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer",
      expires_in: options.expiresIn,
    };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", origin);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (
      req.method === "GET" &&
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    )
      return json(200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ["read", "write"],
      });
    if (
      req.method === "GET" &&
      url.pathname === "/.well-known/oauth-authorization-server"
    )
      return json(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(options.register && {
          registration_endpoint: `${origin}/register`,
        }),
        revocation_endpoint: `${origin}/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    if (req.method !== "POST") return json(404, {});
    const form = await body(req);
    posts.push({ path: url.pathname, body: form });
    if (url.pathname === "/register")
      return json(201, { client_id: "client-1" });
    if (url.pathname === "/revoke") {
      live.delete(form.token ?? "");
      refreshes.delete(form.token ?? "");
      return json(200, {});
    }
    if (url.pathname !== "/token") return json(404, {});
    if (form.grant_type === "authorization_code") {
      const grant = codes.get(form.code ?? "");
      codes.delete(form.code ?? "");
      const verified =
        grant &&
        createHash("sha256")
          .update(form.code_verifier ?? "")
          .digest("base64url") === grant.challenge;
      if (
        !grant ||
        !verified ||
        grant.redirect !== form.redirect_uri ||
        grant.client !== form.client_id ||
        grant.resource !== form.resource
      )
        return json(400, {
          error: "invalid_grant",
          error_description: "The code or its verifier is wrong.",
        });
      return json(200, issue());
    }
    if (form.grant_type === "refresh_token") {
      if (options.failRefresh || !refreshes.has(form.refresh_token ?? ""))
        return json(400, {
          error: "invalid_grant",
          error_description: "The refresh token was revoked.",
        });
      refreshes.delete(form.refresh_token ?? "");
      return json(200, issue());
    }
    return json(400, { error: "unsupported_grant_type" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    mcpUrl: `${origin}/mcp`,
    origin,
    posts,
    live,
    options,
    approve(authorizeUrl) {
      const url = new URL(authorizeUrl);
      const p = (k: string) => url.searchParams.get(k) ?? "";
      if (p("code_challenge_method") !== "S256")
        throw new Error("no S256 challenge");
      const code = `code-${codes.size + 1}-${Date.now()}`;
      codes.set(code, {
        challenge: p("code_challenge"),
        redirect: p("redirect_uri"),
        client: p("client_id"),
        resource: p("resource"),
      });
      return { code, state: p("state") };
    },
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
