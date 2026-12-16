import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RANKING_WEIGHTS,
  buildSearchQueries,
  classifyMatchLabel,
  expandTechnicalTerms,
  parseExactReference,
  rankCandidates,
  sanitizeSearchTerm,
  tokenize
} from '../src/search.js';
import {
  buildRelationships,
  describeImplementationStatus,
  extractIssueReferences,
  parseTimelineCrossReferences
} from '../src/relationships.js';
import { runEvaluation } from './eval.mjs';
import {
  AuthError,
  GitHubApiError,
  NotFoundError,
  RateLimitError,
  ValidationError,
  discoverRepositories,
  fetchExactItem,
  isSafeGitHubHtmlUrl,
  searchGitHub
} from '../src/github.js';
import { MemoryCache, buildCacheKey, isValidScope } from '../src/storage.js';

function makeJsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

test('parseExactReference handles bare numbers, qualified refs, and GitHub URLs', () => {
  assert.deepEqual(parseExactReference('#2774', 'core:CircuitVerse'), {
    kind: 'exact_multi',
    repos: ['CircuitVerse/CircuitVerse', 'CircuitVerse/cv-frontend-vue'],
    number: 2774,
    hintType: null
  });

  assert.deepEqual(parseExactReference('#2774', 'repo:CircuitVerse/CircuitVerse'), {
    kind: 'exact',
    repo: 'CircuitVerse/CircuitVerse',
    number: 2774,
    hintType: null
  });

  assert.deepEqual(parseExactReference('2774', 'repo:CircuitVerse/cv-frontend-vue'), {
    kind: 'exact',
    repo: 'CircuitVerse/cv-frontend-vue',
    number: 2774,
    hintType: null
  });

  const ambiguous = parseExactReference('#2774', 'org:CircuitVerse');
  assert.equal(ambiguous.kind, 'ambiguous_number');
  assert.equal(ambiguous.number, 2774);

  assert.deepEqual(parseExactReference('CircuitVerse/cv-frontend-vue#2774', 'org:CircuitVerse'), {
    kind: 'exact',
    repo: 'CircuitVerse/cv-frontend-vue',
    number: 2774,
    hintType: null
  });

  const outOfOrgRef = parseExactReference('other-org/repo#12', 'repo:CircuitVerse/CircuitVerse');
  assert.equal(outOfOrgRef.kind, 'invalid_reference');

  const validUrl = parseExactReference(
    'https://github.com/CircuitVerse/cv-frontend-vue/pull/999/?tab=files#discussion_r1',
    'org:CircuitVerse'
  );
  assert.deepEqual(validUrl, {
    kind: 'exact',
    repo: 'CircuitVerse/cv-frontend-vue',
    number: 999,
    hintType: 'pr'
  });

  assert.equal(
    parseExactReference('https://github.com/facebook/react/issues/1', 'repo:CircuitVerse/CircuitVerse').kind,
    'invalid_reference'
  );
  assert.equal(
    parseExactReference('https://example.com/CircuitVerse/CircuitVerse/issues/1', 'repo:CircuitVerse/CircuitVerse').kind,
    'invalid_reference'
  );
  assert.equal(
    parseExactReference('https://github.com/CircuitVerse/CircuitVerse/blob/main/README.md', 'repo:CircuitVerse/CircuitVerse').kind,
    'invalid_reference'
  );
});

test('tokenize preserves CircuitVerse terms, short tokens, numeric codes, and routes', () => {
  const tokens = tokenize(
    'Bug in sub-circuit and flip-flop with verilog export under cv-frontend: mux xor returns 404 on /simulator/edit#rom-ram'
  );
  for (const expected of [
    'subcircuit',
    'flipflop',
    'verilog',
    'cv-frontend-vue',
    'multiplexer',
    'xor',
    '404',
    'simulator',
    'edit',
    'rom-ram'
  ]) {
    assert.ok(tokens.includes(expected), `Expected token ${expected} in ${JSON.stringify(tokens)}`);
  }

  assert.deepEqual(tokenize('... !!! ??? ---'), []);
  assert.deepEqual(tokenize('the and for with this is a bug error'), []);
});

test('buildSearchQueries isolates qualifiers and respects request budget and filters', () => {
  const bothRes = buildSearchQueries({
    title: 'subcircuit verilog export',
    description: 'fails in cv-frontend-vue',
    scope: 'core:CircuitVerse',
    type: 'all',
    state: 'all',
    maxQueries: 3
  });
  assert.ok(bothRes.queries.length >= 1 && bothRes.queries.length <= 3);
  assert.ok(bothRes.queries[0].q.startsWith('repo:CircuitVerse/CircuitVerse repo:CircuitVerse/cv-frontend-vue '));

  const res = buildSearchQueries({
    title: 'org:evil repo:other/repo is:closed verilog 404',
    description: 'Broken link on /simulator/edit with subcircuit',
    scope: 'repo:CircuitVerse/CircuitVerse',
    type: 'all',
    state: 'all',
    maxQueries: 3
  });

  assert.ok(res.queries.length >= 1 && res.queries.length <= 3);
  for (const qObj of res.queries) {
    assert.ok(qObj.q.startsWith('repo:CircuitVerse/CircuitVerse '));
    assert.ok(!qObj.q.includes('is:issue'));
    assert.ok(!qObj.q.includes('is:pr'));
    assert.ok(!qObj.q.includes('org:evil'));
    assert.ok(!qObj.q.includes('repo:other/repo'));
  }

  const prOpen = buildSearchQueries({
    title: 'Update verilog guide',
    scope: 'org:CircuitVerse',
    type: 'prs',
    state: 'open'
  });
  assert.ok(prOpen.queries[0].q.startsWith('org:CircuitVerse is:pr is:open '));

  assert.equal(sanitizeSearchTerm('author:someone'), 'author someone');
});

test('rankCandidates weights title above body, differentiates topics, and breaks ties deterministically', () => {
  const candidates = [
    {
      id: 1,
      number: 101,
      repository: 'json-schema-org/website',
      title: 'Update footer styling',
      body: 'Mentions $ref and 2020-12 in passing.',
      updated_at: '2026-01-01T00:00:00Z'
    },
    {
      id: 2,
      number: 102,
      repository: 'json-schema-org/website',
      title: '$ref resolution fails with 2020-12 unevaluatedProperties',
      body: 'Detailed reproduction for $ref and unevaluatedProperties.',
      updated_at: '2026-01-02T00:00:00Z'
    },
    {
      id: 3,
      number: 103,
      repository: 'json-schema-org/json-schema-spec',
      title: 'Clarify $ref and 2020-12',
      body: 'Specification wording.',
      updated_at: '2026-01-03T00:00:00Z'
    }
  ];

  const ranked = rankCandidates(candidates, {
    title: '$ref resolution with 2020-12 unevaluatedProperties',
    description: ''
  });

  assert.equal(ranked[0].number, 102);
  assert.equal(ranked[ranked.length - 1].number, 101);
  assert.ok(ranked[0].matchedTerms.includes('$ref'));
  assert.ok(!/duplicate confidence|probability/i.test(classifyMatchLabel(ranked[0].score)));

  // Deterministic tie-breaking
  const tied = rankCandidates(
    [
      { id: 10, number: 5, repository: 'json-schema-org/website', title: '$ref bug', body: '', updated_at: '2026-01-01T00:00:00Z' },
      { id: 11, number: 2, repository: 'json-schema-org/website', title: '$ref bug', body: '', updated_at: '2026-01-05T00:00:00Z' }
    ],
    { title: '$ref bug', description: '' }
  );
  assert.equal(tied[0].number, 2);
});

test('discoverRepositories paginates, preserves archived and issue-disabled repos, and puts CircuitVerse and cv-frontend-vue first', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    full_name: `CircuitVerse/repo-${i}`,
    name: `repo-${i}`,
    archived: i === 0,
    has_issues: i !== 1,
    stargazers_count: 100 - i
  }));
  const page2 = [
    {
      full_name: 'CircuitVerse/cv-frontend-vue',
      name: 'cv-frontend-vue',
      archived: false,
      has_issues: true,
      stargazers_count: 77
    },
    {
      full_name: 'CircuitVerse/CircuitVerse',
      name: 'CircuitVerse',
      archived: false,
      has_issues: true,
      stargazers_count: 1302
    }
  ];

  let calls = 0;
  const mockFetch = async (url) => {
    calls += 1;
    const pageParam = new URL(url).searchParams.get('page');
    if (pageParam === '1') {
      return makeJsonResponse(page1, {
        headers: { Link: '<https://api.github.com/orgs/CircuitVerse/repos?page=2>; rel="next"' }
      });
    }
    return makeJsonResponse(page2);
  };

  const repos = await discoverRepositories({ fetchImpl: mockFetch });
  assert.equal(calls, 2);
  assert.equal(repos.length, 102);
  assert.equal(repos[0].full_name, 'CircuitVerse/CircuitVerse');
  assert.equal(repos[1].full_name, 'CircuitVerse/cv-frontend-vue');
  assert.ok(repos.some((r) => r.archived === true));
  assert.ok(repos.some((r) => r.has_issues === false));
});

test('searchGitHub deduplicates across repositories and surfaces incomplete_results', async () => {
  const mockFetch = async (url) => {
    if (url.includes('q1')) {
      return makeJsonResponse({
        total_count: 2,
        incomplete_results: false,
        items: [
          {
            id: 1,
            number: 10,
            repository_url: 'https://api.github.com/repos/CircuitVerse/CircuitVerse',
            html_url: 'https://github.com/CircuitVerse/CircuitVerse/issues/10',
            title: 'Issue 10 in CircuitVerse',
            state: 'open',
            user: { login: 'alice' },
            labels: []
          },
          {
            id: 2,
            number: 10,
            repository_url: 'https://api.github.com/repos/CircuitVerse/cv-frontend-vue',
            html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/issues/10',
            title: 'Issue 10 in cv-frontend-vue',
            state: 'open',
            user: { login: 'bob' },
            labels: []
          }
        ]
      });
    }
    return makeJsonResponse({
      total_count: 1,
      incomplete_results: true,
      items: [
        {
          id: 1,
          number: 10,
          repository_url: 'https://api.github.com/repos/CircuitVerse/CircuitVerse',
          html_url: 'https://github.com/CircuitVerse/CircuitVerse/issues/10',
          title: 'Issue 10 in CircuitVerse',
          state: 'open',
          user: { login: 'alice' },
          labels: []
        }
      ]
    });
  };

  const result = await searchGitHub({
    queries: [{ q: 'q1' }, { q: 'q2' }],
    fetchImpl: mockFetch
  });

  assert.equal(result.items.length, 2);
  assert.equal(result.incompleteResults, true);
  assert.deepEqual(
    result.items.map((i) => `${i.repository}#${i.number}`).sort(),
    ['CircuitVerse/CircuitVerse#10', 'CircuitVerse/cv-frontend-vue#10']
  );
});

test('fetchExactItem uses authoritative PR metadata for merged vs closed PRs', async () => {
  const mockFetch = async (url) => {
    if (url.endsWith('/issues/42')) {
      return makeJsonResponse({
        id: 42,
        number: 42,
        html_url: 'https://github.com/CircuitVerse/CircuitVerse/pull/42',
        title: 'Fix broken anchor',
        state: 'closed',
        pull_request: { url: 'https://api.github.com/repos/CircuitVerse/CircuitVerse/pulls/42' },
        user: { login: 'alice' },
        labels: []
      });
    }
    if (url.endsWith('/pulls/42')) {
      return makeJsonResponse({
        id: 42,
        number: 42,
        state: 'closed',
        merged: false,
        merged_at: null,
        draft: false
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const item = await fetchExactItem({
    repo: 'CircuitVerse/CircuitVerse',
    number: 42,
    fetchImpl: mockFetch
  });

  assert.equal(item.isPullRequest, true);
  assert.equal(item.state, 'closed');
  assert.equal(item.merged, false);
});

test('error handling covers 401, 403, 429, 404, 422, non-JSON, and network failures', async () => {
  await assert.rejects(
    () => fetchExactItem({
      repo: 'CircuitVerse/CircuitVerse',
      number: 1,
      fetchImpl: async () => makeJsonResponse({ message: 'Bad credentials' }, { status: 401 })
    }),
    AuthError
  );

  await assert.rejects(
    () => searchGitHub({
      queries: [{ q: 'repo:CircuitVerse/CircuitVerse test' }],
      fetchImpl: async () => makeJsonResponse(
        { message: 'API rate limit exceeded' },
        { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' } }
      )
    }),
    (err) => err instanceof RateLimitError && err.resetAtMs === 1900000000 * 1000
  );

  await assert.rejects(
    () => searchGitHub({
      queries: [{ q: 'repo:CircuitVerse/CircuitVerse test' }],
      fetchImpl: async () => makeJsonResponse(
        { message: 'secondary rate limit' },
        { status: 429, headers: { 'retry-after': '45' } }
      )
    }),
    (err) => err instanceof RateLimitError && err.retryAfterSeconds === 45 && err.isSecondary === true
  );

  await assert.rejects(
    () => fetchExactItem({
      repo: 'CircuitVerse/CircuitVerse',
      number: 999999,
      fetchImpl: async () => makeJsonResponse({ message: 'Not Found' }, { status: 404 })
    }),
    NotFoundError
  );

  await assert.rejects(
    () => searchGitHub({
      queries: [{ q: 'repo:CircuitVerse/CircuitVerse bad' }],
      fetchImpl: async () => makeJsonResponse({ message: 'Validation Failed' }, { status: 422 })
    }),
    ValidationError
  );

  await assert.rejects(
    () => searchGitHub({
      queries: [{ q: 'repo:CircuitVerse/CircuitVerse test' }],
      fetchImpl: async () => new Response('<html>bad gateway</html>', { status: 200 })
    }),
    (err) => err instanceof GitHubApiError && err.code === 'invalid_json'
  );

  await assert.rejects(
    () => searchGitHub({
      queries: [{ q: 'repo:CircuitVerse/CircuitVerse test' }],
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
    }),
    (err) => err instanceof GitHubApiError && err.code === 'network_error'
  );
});

test('MemoryCache enforces TTL and bounded eviction and buildCacheKey excludes tokens', () => {
  const cache = new MemoryCache({ maxEntries: 2, ttlMs: 1000 });
  cache.set('a', 1, 100);
  cache.set('b', 2, 100);
  cache.set('c', 3, 100);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('a', 200), null);
  assert.equal(cache.get('b', 200), 2);
  assert.equal(cache.get('b', 1500), null);

  const key = buildCacheKey({
    kind: 'search',
    scope: 'core:CircuitVerse',
    query: 'subcircuit',
    type: 'all',
    state: 'all',
    authMode: 'token'
  });
  assert.ok(!key.includes('ghp_'));
  assert.ok(isValidScope('core:CircuitVerse', []));
  assert.ok(isValidScope('repo:CircuitVerse/CircuitVerse', []));
  assert.ok(isValidScope('repo:CircuitVerse/cv-frontend-vue', []));
  assert.ok(!isValidScope('repo:other/repo', []));
  assert.ok(isSafeGitHubHtmlUrl('https://github.com/CircuitVerse/CircuitVerse/issues/1'));
  assert.ok(isSafeGitHubHtmlUrl('https://github.com/CircuitVerse/cv-frontend-vue/pull/10'));
  assert.ok(!isSafeGitHubHtmlUrl('javascript:alert(1)'));
  assert.ok(!isSafeGitHubHtmlUrl('https://github.com/other/repo/issues/1'));
});

test('synonym expansion, singular/plural normalization, and configurable ranking weights', () => {
  const tokens = tokenize('Slow MUX gates and subcircuits with CSS and HDL exports');
  assert.ok(tokens.includes('performance'));
  assert.ok(tokens.includes('multiplexer'));
  assert.ok(tokens.includes('gate'));
  assert.ok(tokens.includes('subcircuit'));
  assert.ok(tokens.includes('css'));
  assert.ok(tokens.includes('verilog'));
  assert.ok(tokens.includes('export'));

  const expanded = expandTechnicalTerms(['multiplexer', 'verilog'], 4);
  assert.ok(expanded.includes('mux'));
  assert.ok(expanded.includes('hdl'));

  const plan = buildSearchQueries({
    title: 'HDL export wrong bit positions',
    description: 'Leaves valid output undriven',
    scope: 'core:CircuitVerse'
  });
  assert.ok(plan.queries.length >= 2 && plan.queries.length <= 3);
  assert.ok(plan.expandedTokens.includes('hdl'));

  const ranked = rankCandidates(
    [
      {
        id: 1,
        number: 1538,
        repository: 'CircuitVerse/cv-frontend-vue',
        title: 'LSB/MSB Verilog export returns incorrect bit positions',
        body: 'Verilog export bug.',
        labels: [{ name: 'bug' }],
        updated_at: '2026-12-01T00:00:00Z'
      }
    ],
    { title: 'HDL export bit positions', description: '' }
  );
  assert.equal(ranked[0].number, 1538);
  assert.ok(ranked[0].scoreBreakdown);
  assert.equal(
    Number(
      (
        DEFAULT_RANKING_WEIGHTS.titleSimilarity +
        DEFAULT_RANKING_WEIGHTS.descriptionSimilarity +
        DEFAULT_RANKING_WEIGHTS.technicalKeywordOverlap +
        DEFAULT_RANKING_WEIGHTS.labelContext +
        DEFAULT_RANKING_WEIGHTS.repositoryContext
      ).toFixed(2)
    ),
    1.0
  );
});

test('extractIssueReferences, timeline cross-references, and buildRelationships', () => {
  const refs = extractIssueReferences(
    'Fixes #1634 and closes CircuitVerse/CircuitVerse#8194. Related to #1232.',
    'CircuitVerse/cv-frontend-vue'
  );
  assert.deepEqual(
    refs.closing.map((r) => r.key),
    ['CircuitVerse/cv-frontend-vue#1634', 'CircuitVerse/CircuitVerse#8194']
  );
  assert.deepEqual(
    refs.mentions.map((r) => r.key),
    ['CircuitVerse/cv-frontend-vue#1232']
  );

  const timelineLinked = parseTimelineCrossReferences(
    [
      {
        event: 'cross-referenced',
        source: {
          issue: {
            id: 1639,
            number: 1639,
            html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/pull/1639',
            title: 'fix: cap decoder and plexer widths at 10',
            state: 'closed',
            pull_request: { merged_at: '2026-12-11T11:23:55Z' },
            user: { login: 'dev' },
            labels: []
          }
        }
      }
    ],
    'CircuitVerse/cv-frontend-vue'
  );
  assert.equal(timelineLinked.length, 1);
  assert.equal(timelineLinked[0].merged, true);
  assert.equal(timelineLinked[0].linkKind, 'explicit_github');

  const items = [
    {
      id: 1634,
      number: 1634,
      repository: 'CircuitVerse/cv-frontend-vue',
      title: 'Decoder BitWidth 32 crashes',
      body: '',
      state: 'closed',
      isPullRequest: false,
      merged: null,
      draft: null,
      html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/issues/1634'
    },
    {
      id: 1639,
      number: 1639,
      repository: 'CircuitVerse/cv-frontend-vue',
      title: 'fix: cap decoder widths',
      body: 'Fixes #1634',
      state: 'closed',
      isPullRequest: true,
      merged: true,
      draft: false,
      html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/pull/1639'
    },
    {
      id: 900,
      number: 900,
      repository: 'CircuitVerse/cv-frontend-vue',
      title: 'Subcircuit export crashes',
      body: '',
      state: 'open',
      isPullRequest: false,
      merged: null,
      draft: null,
      html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/issues/900'
    },
    {
      id: 901,
      number: 901,
      repository: 'CircuitVerse/cv-frontend-vue',
      title: 'Fix subcircuit export crash',
      body: 'Attempted fix',
      state: 'closed',
      isPullRequest: true,
      merged: false,
      draft: false,
      html_url: 'https://github.com/CircuitVerse/cv-frontend-vue/pull/901'
    }
  ];

  const withRels = buildRelationships(items);
  assert.equal(withRels[0].relatedItems[0].number, 1639);
  assert.equal(withRels[0].relatedItems[0].linkKind, 'explicit_closing');
  assert.equal(withRels[2].relatedItems[0].number, 901);
  assert.equal(withRels[2].relatedItems[0].linkKind, 'inferred');
  assert.ok(describeImplementationStatus(withRels[1]).includes('Merged PR'));
  assert.ok(describeImplementationStatus(withRels[3]).includes('Closed unmerged PR'));
});

test('historical evaluation achieves strong MRR/Recall and suppresses false positives', async () => {
  const { improved, retrieval } = await runEvaluation();
  assert.equal(retrieval.covered, retrieval.total);
  assert.ok(improved.mrr >= 0.9, `Expected MRR >= 0.9, got ${improved.mrr}`);
  assert.ok(improved.recallAtK >= 0.9, `Expected Recall@3 >= 0.9, got ${improved.recallAtK}`);

  const fpScore = rankCandidates(
    [
      {
        id: 1357,
        number: 1357,
        repository: 'CircuitVerse/cv-frontend-vue',
        title: '🐞 Bug: Duplicate Hex-Bin-Dec Converter dialog rendered with duplicate DOM IDs',
        body: 'Opening Tools -> Hex-Bin-Dec Converter mounts two duplicate v-dialog elements.',
        labels: [],
        updated_at: '2026-11-20T10:00:00Z'
      }
    ],
    {
      title: 'PostgreSQL duplicate key unique constraint violation on project slug',
      description: 'ActiveRecord::RecordNotUnique when saving project.'
    }
  )[0].score;
  assert.ok(fpScore < 0.2, `Expected false-positive score < 0.20, got ${fpScore}`);
});
