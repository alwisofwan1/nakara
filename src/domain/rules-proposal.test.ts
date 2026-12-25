import assert from "node:assert/strict";
import { test } from "node:test";

import { matchesFormat } from "./branch-name.ts";
import {
  foremanRule,
  type RuleValue,
  type RuleField,
  ruleText,
  hasQuote,
  readSuggestions,
  weigh,
} from "./rules-proposal.ts";

const prs = (n: number, head: string, base = "develop") =>
  Array.from({ length: n }, (_, i) => ({ number: i + 1, head, base }));

test("only merged pull requests make a rule strong; a quote documents it, and nothing is a guess", () => {
  const rule = { field: "baseBranch", value: "develop" } as const;
  const quote = { file: "r/README.md", quote: "always target develop" };
  const strength = (found: (typeof quote)[], merged: ReturnType<typeof prs>) =>
    weigh(rule, found, merged).strength;
  assert.equal(strength([], prs(5, "x")), "strong");
  assert.equal(strength([], prs(4, "x")), "guess");
  assert.equal(strength([quote], prs(4, "x")), "documented");
  assert.equal(
    strength([], [...prs(8, "x"), ...prs(2, "x", "main")]),
    "strong",
  );
  assert.equal(strength([], [...prs(7, "x"), ...prs(3, "x", "main")]), "guess");
  // Setup runs programs: no pull request makes it strong.
  assert.equal(
    weigh({ field: "setup", value: ["uv sync"] }, [quote], prs(30, "x"))
      .strength,
    "documented",
  );
  const named = weigh(
    { field: "branchName", value: "{type:feat|fix}/{ticket}-{title}" },
    [],
    [...prs(9, "feat/ABC-1-login"), ...prs(1, "wip")],
  );
  assert.equal(named.strength, "strong");
  assert.deepEqual(named.evidence, [
    { note: "9 of the last 10 merged pull requests follow it" },
  ]);
});

test("a branch matches a format whole, and a format too free to check matches nothing", () => {
  assert.ok(matchesFormat("nakara/{id}-{title}", "nakara/12-fix-login"));
  assert.ok(!matchesFormat("nakara/{id}-{title}", "nakara/x-fix"));
  assert.ok(!matchesFormat("{type:feat|fix}/{title}", "docs/readme"));
  assert.ok(!matchesFormat("fix.{title}", "fixx-a"));
  assert.ok(!matchesFormat("{a}-{b}-{c}-{title}", "1-2-3-d"));
});

test("a ticket in a branch name is a number, not any word", () => {
  const follows = (branch: string) => matchesFormat("{ticket}-{title}", branch);
  assert.ok(["12-fix-login", "ABC-12-fix", "abc12-fix"].every(follows));
  assert.ok(!["fix-login", "add-2fa-login", "x/12-fix"].some(follows));
});

test("an answer keeps only rules Nakara can use, for repositories it asked about", () => {
  const read = (repositories: unknown[], meta: unknown = null) =>
    readSuggestions({ meta, repositories }, ["o/main", "o/api"]);
  assert.equal(readSuggestions("no", ["o/main"]), null);
  assert.deepEqual(
    read(
      [
        {
          repo: "O/API",
          baseBranch: { value: "develop", evidence: [{ pr: 3 }, { bad: 1 }] },
          branchName: { value: "no placeholder" },
          setup: { value: ["uv sync"], evidence: [] },
          needs: ["uv"],
        },
        { repo: "evil/other", setup: { value: ["x"], evidence: [] } },
        { repo: "o/main", setup: { value: ["a\nb"], evidence: [] } },
        { repo: "o/api", baseBranch: { value: "again", evidence: [] } },
      ],
      { repo: "o/main", evidence: [] },
    ),
    {
      rules: [
        { repo: "o/main", field: "meta", value: true, evidence: [] },
        { repo: "o/api", field: "baseBranch", value: "develop", evidence: [] },
        { repo: "o/api", field: "setup", value: ["uv sync"], evidence: [] },
      ],
      needs: [{ repo: "o/api", what: "uv" }],
    },
  );
});

test("a quote counts however its lines wrap, but not a word or two", () => {
  assert.ok(hasQuote("Always  target\n  develop, please", "target develop"));
  assert.ok(!hasQuote("Always target main", "target develop"));
  assert.ok(!hasQuote("a b c", "a b"));
});

test("a Foreman's rule is checked: its value, what is set, what waits and what was refused", () => {
  const state = {
    repositories: [
      { slug: "o/main", meta: true as const },
      { slug: "o/api", baseBranch: "develop", setup: ["npm ci"] },
    ],
    known: [
      {
        repo: "o/api",
        field: "baseBranch" as const,
        value: "main",
        declined: true,
      },
      {
        repo: "o/api",
        field: "setup" as const,
        value: ["uv sync"],
        declined: false,
      },
    ],
  };
  const propose = (
    field: RuleField,
    value: unknown,
    repository = "O/api",
    over = state,
  ) => foremanRule(over, { repository, field, value: value as RuleValue });
  assert.deepEqual(propose("baseBranch", "release"), {
    repo: "o/api",
    field: "baseBranch",
    value: "release",
  });
  assert.equal(
    ruleText({ repo: "o/api", field: "setup", value: ["a", "b"] }),
    "the setup of o/api is `a`, then `b`",
  );
  for (const [answer, reason] of [
    [propose("baseBranch", "x", "evil/repo"), /not a repository/],
    [propose("baseBranch", "develop"), /has this rule already/],
    [propose("baseBranch", "main"), /refused this rule/],
    [propose("baseBranch", "--force"), /not a valid git branch/],
    [propose("branchName", "same-for-all"), /needs \{id\} or \{title\}/],
    [propose("setup", ["uv sync"]), /waits for the Operator/],
    [propose("setup", []), /1 to 20 commands/],
    [propose("setup", ["a\nb"]), /each on one line/],
    [propose("setup", "npm ci"), /1 to 20 commands/],
    [propose("meta", false), /only be true/],
    [propose("meta", true, "o/main"), /has this rule already/],
    [
      propose("meta", true, "o/main", {
        ...state,
        repositories: [{ slug: "o/main" }] as never,
      }),
      /only one/,
    ],
  ] as const)
    assert.match(String(answer), reason);
});
