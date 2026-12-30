/**
 * MOCK GitHub API: preloaded into the server with --import, it answers api.github.com in process so
 * nothing leaves the machine, and logs which login each request carried. Requests to
 * https://tools.lab.invalid:<port> go to that port here, as a hosted MCP server would answer them.
 */
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

const { request: httpsRequest } = NodeHttps;
NodeHttps.default.request = (url, options, ...rest) =>
  url instanceof URL && url.hostname === "tools.lab.invalid"
    ? NodeHttp.request(`http://127.0.0.1:${url.port}${url.pathname}`, {
        ...options,
        agent: undefined,
      })
    : httpsRequest(url, options, ...rest);

const { LAB_GITHUB_LOG: file } = process.env;
const { fetch: realFetch } = globalThis;
const pulls = [];
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

function answer(method, path, search, login, body) {
  const repository = {
    id: 1,
    name: "sample",
    full_name: "z3-lab/sample",
    default_branch: "main",
    owner: { login: "z3-lab" },
    html_url: "https://github.com/z3-lab/sample",
    fork: false,
    permissions: { push: true },
  };
  if (path === "/user") return json({ login });
  if (path === "/repos/z3-lab/sample") return json(repository);
  if (path === "/repos/z3-lab/sample/pulls") {
    if (method === "GET") {
      const head = search.get("head")?.split(":").at(-1);
      return json(pulls.filter((pull) => head === undefined || pull.head.ref === head));
    }
    const pull = {
      id: pulls.length + 1,
      number: pulls.length + 1,
      title: body.title,
      body: body.body,
      state: "open",
      draft: false,
      html_url: `https://github.com/z3-lab/sample/pull/${pulls.length + 1}`,
      user: { login },
      base: { ref: body.base, repo: repository },
      head: { ref: body.head.split(":").at(-1), sha: "0".repeat(40), repo: repository },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      merged_at: null,
    };
    pulls.push(pull);
    return json(pull, 201);
  }
  if (path === "/graphql") {
    if (body.operationName !== "PullRequestsByHead") {
      return json({ data: { viewer: { login }, repository: null } });
    }
    const nodes = pulls
      .filter((pull) => pull.head.ref === body.variables._0_head)
      .map((pull) => ({
        number: pull.number,
        title: pull.title,
        url: pull.html_url,
        baseRefName: pull.base.ref,
        headRefName: pull.head.ref,
        headRefOid: pull.head.sha,
        state: "OPEN",
        isDraft: false,
        mergedAt: null,
        closedAt: null,
        updatedAt: pull.updated_at,
        isCrossRepository: false,
        headRepository: { name: "sample", nameWithOwner: "z3-lab/sample" },
        headRepositoryOwner: { __typename: "Organization", login: "z3-lab" },
      }));
    return json({
      data: { rateLimit: { cost: 1 }, _0_repository: { pullRequests: { nodes } } },
    });
  }
  return json({ message: "Not Found" }, 404);
}

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  // The last is the lab's own address on this machine, see links.ts.
  if (["127.0.0.1", "localhost", "[fd7a:115c:a1e0::7a33]"].includes(url.hostname)) {
    return realFetch(input, init);
  }
  if (url.hostname !== "api.github.com") {
    throw new TypeError(`The lab has no network: ${url.hostname}`);
  }
  const token = request.headers.get("authorization")?.replace(/^\w+ /, "") ?? null;
  const login = token?.replace(/^token-of-/, "") ?? null;
  const text = await request.text();
  const body = text === "" ? undefined : JSON.parse(text);
  const response =
    token === null
      ? json({ message: "Requires authentication" }, 401)
      : answer(request.method, url.pathname, url.searchParams, login, body);
  NodeFS.appendFileSync(
    file,
    `${JSON.stringify({ method: request.method, path: url.pathname, login, status: response.status, body })}\n`,
  );
  return response;
};
