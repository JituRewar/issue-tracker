const ORG = 'CircuitVerse';
const CORE_REPOS = ['CircuitVerse/CircuitVerse', 'CircuitVerse/cv-frontend-vue'];
const CORE_SCOPE = `core:${ORG}`;
const DEFAULT_SCOPE = CORE_SCOPE;

export const DEFAULT_RANKING_WEIGHTS = Object.freeze({
  titleSimilarity: 0.40,
  descriptionSimilarity: 0.25,
  technicalKeywordOverlap: 0.20,
  labelContext: 0.10,
  repositoryContext: 0.05
});

const STOPWORDS = new Set([
  'a', 'about', 'after', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'during',
  'each', 'either', 'else', 'even', 'every',
  'for', 'from', 'further',
  'get', 'gets', 'getting', 'got',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'just', 'like', 'make', 'makes', 'making', 'many', 'may', 'me', 'might', 'more', 'most', 'must', 'my', 'myself',
  'need', 'needs', 'neither', 'no', 'nor', 'now',
  'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'ourselves', 'out', 'over', 'own',
  'please', 'same', 'she', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'use', 'used', 'using',
  'very', 'want', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would',
  'you', 'your', 'yours', 'yourself', 'yourselves',
  'issue', 'bug', 'error', 'problem', 'question', 'feature', 'request', 'expected', 'actual', 'behavior', 'behaviour',
  'describe', 'existing', 'searched', 'steps', 'reproduce', 'screenshots'
]);

// Generic domain words that appear in many unrelated issues; down-weighted in ranking
const GENERIC_DOMAIN_WORDS = new Set([
  'circuit', 'circuitverse', 'simulator', 'component', 'element', 'project', 'user',
  'page', 'button', 'click', 'open', 'close', 'work', 'working', 'fail', 'fails',
  'failing', 'failed', 'fix', 'fixes', 'fixed', 'add', 'added', 'update', 'updated',
  'remove', 'change', 'wrong', 'broken', 'unable', 'cannot', 'show', 'shows', 'display',
  'duplicate', 'duplicates'
]);

// Canonical synonym mapping for CircuitVerse & digital logic terminology
export const TECH_SYNONYMS = new Map([
  ['cv-frontend', 'cv-frontend-vue'],
  ['mux', 'multiplexer'],
  ['demux', 'demultiplexer'],
  ['ff', 'flipflop'],
  ['flip-flop', 'flipflop'],
  ['d-flipflop', 'flipflop'],
  ['t-flipflop', 'flipflop'],
  ['jk-flipflop', 'flipflop'],
  ['sr-flipflop', 'flipflop'],
  ['sub-circuit', 'subcircuit'],
  ['nested-circuit', 'subcircuit'],
  ['seven-segment', 'sevensegment'],
  ['7-segment', 'sevensegment'],
  ['hdl', 'verilog'],
  ['vcd', 'waveform'],
  ['slow', 'performance'],
  ['lag', 'performance'],
  ['laggy', 'performance'],
  ['speed', 'performance'],
  ['optimize', 'performance'],
  ['optimise', 'performance'],
  ['render', 'rendering'],
  ['draw', 'rendering'],
  ['drawing', 'rendering']
]);

// Domain-specific query expansions used to bridge different phrasing in GitHub search
export const CONCEPT_EXPANSIONS = new Map([
  ['multiplexer', ['mux', 'plexer']],
  ['demultiplexer', ['demux', 'plexer']],
  ['flipflop', ['flip-flop', 'clock']],
  ['subcircuit', ['nested', 'circuit']],
  ['verilog', ['hdl', 'export']],
  ['performance', ['slow', 'optimize', 'rendering']],
  ['rendering', ['canvas', 'svg', 'performance']],
  ['canvas', ['rendering', 'svg']],
  ['svg', ['rendering', 'themer']],
  ['bitwidth', ['width', 'overflow', 'bits']],
  ['counter', ['clock', 'edge']],
  ['themer', ['theme', 'css']],
  ['rails', ['bundler', 'gem', 'ruby']]
]);

const PRESERVED_SHORT_TOKENS = new Set([
  'id', 'ci', 'cd', 'pr', 'ui', 'ux', '404', '500', '403', '401', '429', '200',
  'cv', 'ic', 'io', 'vue', 'ts', 'js', 'api', 'url', 'uri', 'svg', 'css', 'dom',
  'xor', 'mux', 'rom', 'ram', 'alu', 'led', 'rgb', 'vcc', 'gnd', 'lsb', 'msb',
  'tty', 'rtl', 'hdl', 'vcd', 'cli', 'ff'
]);

const SINGULAR_EXCEPTIONS = new Set([
  'css', 'js', 'ts', 'less', 'sass', 'canvas', 'status', 'bus', 'rails', 'props',
  'settings', 'details', 'options', 'tools', 'series', 'process', 'address', 'access'
]);

const GITHUB_QUALIFIER_PREFIX = /^(repo|org|user|owner|author|assignee|mentions|commenter|involves|is|state|type|in|label|no|language|created|updated|closed|merged|sort|archived|draft|reason|linked|milestone|project):/i;

export function parseExactReference(rawInput, scope = DEFAULT_SCOPE) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { kind: 'empty' };
  }

  // 1. Bare number: #2774 or 2774
  const bareMatch = /^#?(\d{1,7})$/.exec(trimmed);
  if (bareMatch) {
    const number = Number(bareMatch[1]);
    if (number <= 0) {
      return { kind: 'invalid_reference', message: 'Issue or pull request numbers must be positive.' };
    }
    if (scope === CORE_SCOPE) {
      return { kind: 'exact_multi', repos: [...CORE_REPOS], number, hintType: null };
    }
    if (scope === `org:${ORG}`) {
      return {
        kind: 'ambiguous_number',
        number,
        message: `#${number} is ambiguous across all ${ORG} repositories. Select a specific repository or enter owner/repo#${number}.`
      };
    }
    if (scope.startsWith(`repo:${ORG}/`)) {
      const repo = scope.slice('repo:'.length);
      return { kind: 'exact', repo, number, hintType: null };
    }
    return { kind: 'invalid_reference', message: 'Selected scope is not valid for number lookup.' };
  }

  // 2. Qualified reference: owner/repo#2774
  const qualifiedMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d{1,7})$/.exec(trimmed);
  if (qualifiedMatch) {
    const [, owner, repoName, numStr] = qualifiedMatch;
    const number = Number(numStr);
    if (owner.toLowerCase() !== ORG.toLowerCase()) {
      return {
        kind: 'invalid_reference',
        message: `Only repositories in ${ORG} are supported (got ${owner}/${repoName}).`
      };
    }
    if (number <= 0) {
      return { kind: 'invalid_reference', message: 'Issue or pull request numbers must be positive.' };
    }
    return { kind: 'exact', repo: `${ORG}/${repoName}`, number, hintType: null };
  }

  // 3. GitHub URL: https://github.com/CircuitVerse/<repo>/issues/<n> or /pull/<n>
  if (/^https?:\/\//i.test(trimmed)) {
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      return { kind: 'invalid_reference', message: 'That URL could not be parsed.' };
    }

    const hostname = url.hostname.toLowerCase();
    if (hostname !== 'github.com' && hostname !== 'www.github.com') {
      return {
        kind: 'invalid_reference',
        message: 'Only github.com issue or pull request URLs are supported.'
      };
    }

    const cleanPath = url.pathname.replace(/\/+$/, '');
    const pathMatch = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(issues|pull)\/(\d{1,7})$/.exec(cleanPath);
    if (!pathMatch) {
      return {
        kind: 'invalid_reference',
        message: 'Supported URLs must point to a GitHub issue or pull request (e.g. /CircuitVerse/CircuitVerse/issues/123).'
      };
    }

    const [, owner, repoName, kindSegment, numStr] = pathMatch;
    const number = Number(numStr);
    if (owner.toLowerCase() !== ORG.toLowerCase()) {
      return {
        kind: 'invalid_reference',
        message: `Only ${ORG} URLs are supported (got ${owner}/${repoName}).`
      };
    }
    if (number <= 0) {
      return { kind: 'invalid_reference', message: 'Issue or pull request numbers must be positive.' };
    }

    return {
      kind: 'exact',
      repo: `${ORG}/${repoName}`,
      number,
      hintType: kindSegment === 'pull' ? 'pr' : 'issue'
    };
  }

  return { kind: 'text' };
}

function singularizeToken(word) {
  if (word.length <= 3 || SINGULAR_EXCEPTIONS.has(word) || /^\d+$/.test(word)) {
    return word;
  }
  if (word.endsWith('ies') && word.length > 4) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.endsWith('es') && /(ches|shes|sses|xes|zes)$/.test(word)) {
    return word.slice(0, -2);
  }
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
    return word.slice(0, -1);
  }
  return word;
}

export function normalizeToken(raw) {
  const lower = String(raw || '').toLowerCase();
  if (TECH_SYNONYMS.has(lower)) {
    return TECH_SYNONYMS.get(lower);
  }
  const singular = singularizeToken(lower);
  return TECH_SYNONYMS.get(singular) || singular;
}

export function tokenize(text) {
  const input = String(text || '');
  if (!input.trim()) return [];

  const tokens = [];
  // Match $keywords, hyphenated terms, route paths /foo/bar, #anchors, and alphanumeric words
  const pattern = /\$[A-Za-z][A-Za-z0-9_-]*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|\/[A-Za-z0-9._~/-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_]+/g;
  const matches = input.match(pattern) || [];

  for (const raw of matches) {
    // Route paths like /simulator/edit -> add segments
    if (raw.startsWith('/')) {
      const segments = raw
        .split('/')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length >= 2 && !STOPWORDS.has(s));
      for (const seg of segments) {
        tokens.push(normalizeToken(seg));
      }
      continue;
    }

    // Anchor names like #rom-ram -> strip # and keep
    if (raw.startsWith('#')) {
      const cleaned = raw.slice(1).toLowerCase();
      if (cleaned.length >= 2 && !STOPWORDS.has(cleaned) && !/^\d+$/.test(cleaned)) {
        tokens.push(normalizeToken(cleaned));
      }
      continue;
    }

    const norm = normalizeToken(raw);
    if (norm.startsWith('$')) {
      tokens.push(norm);
      const bare = norm.slice(1);
      if (bare.length >= 2) tokens.push(bare);
      continue;
    }

    if (STOPWORDS.has(norm)) continue;
    if (norm.length < 3 && !PRESERVED_SHORT_TOKENS.has(norm) && !/^\d+$/.test(norm)) {
      continue;
    }
    tokens.push(norm);
  }

  return tokens;
}

export function sanitizeSearchTerm(token) {
  let clean = String(token || '').replace(/[\r\n\t"]/g, ' ').trim();
  if (!clean) return '';
  if (GITHUB_QUALIFIER_PREFIX.test(clean)) {
    clean = clean.replace(/:/g, ' ');
  }
  clean = clean.replace(/[()[\]{}]/g, '').trim();
  if (!clean) return '';
  if (clean.includes('$') || clean.includes('/') || clean.includes(':')) {
    return `"${clean}"`;
  }
  return clean;
}

function uniqueOrdered(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function expandTechnicalTerms(tokens, maxExpansions = 4) {
  const expanded = [];
  for (const token of tokens) {
    const synonyms = CONCEPT_EXPANSIONS.get(token);
    if (!synonyms) continue;
    for (const syn of synonyms) {
      if (!tokens.includes(syn) && !expanded.includes(syn)) {
        expanded.push(syn);
        if (expanded.length >= maxExpansions) return expanded;
      }
    }
  }
  return expanded;
}

export function isTechnicalToken(token) {
  if (!token) return false;
  if (GENERIC_DOMAIN_WORDS.has(token)) return false;
  return (
    token.startsWith('$') ||
    token.includes('-') ||
    /^\d+$/.test(token) ||
    CONCEPT_EXPANSIONS.has(token) ||
    PRESERVED_SHORT_TOKENS.has(token) ||
    token.length >= 5
  );
}

export function buildSearchQueries({
  title = '',
  description = '',
  scope = DEFAULT_SCOPE,
  type = 'all',
  state = 'all',
  maxQueries = 3
}) {
  const titleTokens = uniqueOrdered(tokenize(title));
  const descTokens = uniqueOrdered(tokenize(description));
  const combinedTokens = uniqueOrdered([...titleTokens, ...descTokens]);

  if (combinedTokens.length === 0) {
    return { queries: [], qualifiers: [], githubSearchUrl: null, tokens: [], expandedTokens: [] };
  }

  const qualifiers = [];
  if (scope === CORE_SCOPE) {
    for (const repo of CORE_REPOS) {
      qualifiers.push(`repo:${repo}`);
    }
  } else if (scope === `org:${ORG}`) {
    qualifiers.push(`org:${ORG}`);
  } else if (scope.startsWith(`repo:${ORG}/`)) {
    qualifiers.push(scope);
  } else {
    for (const repo of CORE_REPOS) {
      qualifiers.push(`repo:${repo}`);
    }
  }

  if (type === 'issues') qualifiers.push('is:issue');
  if (type === 'prs') qualifiers.push('is:pr');
  if (state === 'open') qualifiers.push('is:open');
  if (state === 'closed') qualifiers.push('is:closed');

  const qualifierStr = qualifiers.join(' ');
  const candidateTermSets = [];

  const technicalTokens = combinedTokens.filter(isTechnicalToken);
  const specificTokens = combinedTokens.filter((t) => !GENERIC_DOMAIN_WORDS.has(t));
  const primarySource = titleTokens.length > 0 ? titleTokens : descTokens;
  const expandedTokens = expandTechnicalTerms(combinedTokens, 4);

  // Query 1: Focused primary terms (preferring non-generic terms if enough exist)
  const q1Pool = primarySource.filter((t) => !GENERIC_DOMAIN_WORDS.has(t));
  const q1Terms = (q1Pool.length >= 2 ? q1Pool : primarySource).slice(0, 5);
  candidateTermSets.push(q1Terms);

  // Query 2: Synonym-expanded & technical terms to bridge different phrasing
  if (expandedTokens.length > 0 || technicalTokens.length > 0) {
    const q2 = uniqueOrdered([
      ...technicalTokens.slice(0, 2),
      ...expandedTokens.slice(0, 3),
      ...specificTokens.slice(0, 2)
    ]).slice(0, 4);
    if (q2.length > 0) {
      candidateTermSets.push(q2);
    }
  }

  // Query 3: Shorter high-signal subset (2-3 distinctive terms) to avoid over-constraining
  const fallbackPool = specificTokens.length >= 2 ? specificTokens : combinedTokens;
  if (fallbackPool.length > 2) {
    candidateTermSets.push(fallbackPool.slice(0, 3));
  }

  const queries = [];
  const seenQueries = new Set();

  for (const termSet of candidateTermSets) {
    const safeTerms = termSet.map(sanitizeSearchTerm).filter(Boolean);
    if (safeTerms.length === 0) continue;
    const termPart = safeTerms.join(' ');
    const fullQuery = `${qualifierStr} ${termPart}`.trim();
    if (!seenQueries.has(fullQuery)) {
      seenQueries.add(fullQuery);
      queries.push({
        q: fullQuery,
        terms: safeTerms,
        label: termPart
      });
    }
    if (queries.length >= maxQueries) break;
  }

  const githubSearchUrl = queries.length > 0
    ? `https://github.com/search?q=${encodeURIComponent(queries[0].q)}&type=issues`
    : null;

  return {
    queries,
    qualifiers,
    githubSearchUrl,
    tokens: combinedTokens,
    expandedTokens
  };
}

function buildWeightedTermVector(tokens, baseWeight = 1, target = new Map()) {
  for (const token of tokens) {
    // Dampen generic domain words so they don't dominate cosine similarity
    const factor = GENERIC_DOMAIN_WORDS.has(token) ? 0.35 : 1.0;
    const w = baseWeight * factor;
    target.set(token, (target.get(token) || 0) + w);
  }
  return target;
}

function cosineSimilarity(vecA, vecB) {
  let dot = 0;
  let magA = 0;
  let magB = 0;

  for (const [, v] of vecA) magA += v * v;
  for (const [, v] of vecB) magB += v * v;
  if (magA === 0 || magB === 0) return 0;

  const [smaller, larger] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  for (const [term, valA] of smaller) {
    const valB = larger.get(term);
    if (valB !== undefined) {
      dot += valA * valB;
    }
  }
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function computeTechnicalOverlap(queryTechSet, itemTokenSet, expandedSet) {
  if (queryTechSet.size === 0 && expandedSet.size === 0) return 0;
  let hits = 0;
  for (const term of queryTechSet) {
    if (itemTokenSet.has(term)) hits += 1;
  }
  for (const syn of expandedSet) {
    if (itemTokenSet.has(syn)) hits += 0.65;
  }
  const denom = Math.max(1, queryTechSet.size + expandedSet.size * 0.5);
  return Math.min(1, hits / denom);
}

function computeLabelScore(item, queryAllSet) {
  const labels = Array.isArray(item.labels) ? item.labels : [];
  if (labels.length === 0) return 0;
  const labelTokens = tokenize(labels.map((l) => l.name || '').join(' '));
  if (labelTokens.length === 0) return 0;
  let matches = 0;
  for (const lt of labelTokens) {
    if (queryAllSet.has(lt)) matches += 1;
  }
  if (matches > 0) return Math.min(1, 0.5 + matches * 0.25);
  // Slight positive signal for triaged bug/feature labels vs unlabeled noise
  const hasTypeLabel = labels.some((l) => /bug|feature|enhancement|simulator|frontend|verilog/i.test(l.name || ''));
  return hasTypeLabel ? 0.25 : 0;
}

function computeRepoContextScore(item, queryAllSet) {
  const repo = String(item.repository || '');
  if (!repo) return 0;
  const frontendSignals = new Set(['vue', 'cv-frontend-vue', 'themer', 'theme', 'canvas', 'svg', 'verilog', 'subcircuit', 'mux', 'demux', 'flipflop', 'decoder', 'counter', 'clock', 'simulator', 'rendering']);
  const backendSignals = new Set(['rails', 'bundler', 'gem', 'ruby', 'activerecord', 'csrf', 'sentry', 'seeds', 'docker', 'database', 'migration']);

  let frontendHits = 0;
  let backendHits = 0;
  for (const t of queryAllSet) {
    if (frontendSignals.has(t)) frontendHits += 1;
    if (backendSignals.has(t)) backendHits += 1;
  }

  if (repo === 'CircuitVerse/cv-frontend-vue' && frontendHits > backendHits) return 1;
  if (repo === 'CircuitVerse/CircuitVerse' && backendHits > frontendHits) return 1;
  if (CORE_REPOS.includes(repo)) return 0.5;
  return 0.2;
}

export function classifyMatchLabel(score) {
  if (score >= 0.42) return 'Strong textual similarity';
  if (score >= 0.20) return 'Related wording';
  if (score > 0) return 'Weak textual overlap';
  return 'Keyword match';
}

export function rankCandidates(items, { title = '', description = '', weights = DEFAULT_RANKING_WEIGHTS } = {}) {
  const w = { ...DEFAULT_RANKING_WEIGHTS, ...weights };
  const queryTitleTokens = tokenize(title);
  const queryDescTokens = tokenize(description);
  const queryAllTokens = uniqueOrdered([...queryTitleTokens, ...queryDescTokens]);
  const expandedTokens = expandTechnicalTerms(queryAllTokens, 4);

  const queryTitleVec = buildWeightedTermVector(queryTitleTokens, 2);
  const queryDescVec = buildWeightedTermVector(queryDescTokens.length > 0 ? queryDescTokens : queryTitleTokens, 1);
  // Add expanded synonyms with moderate weight so cross-terminology matches score well
  buildWeightedTermVector(expandedTokens, 0.7, queryTitleVec);

  const queryAllSet = new Set(queryAllTokens);
  const queryTechSet = new Set(queryAllTokens.filter(isTechnicalToken));
  const expandedSet = new Set(expandedTokens);

  const scored = items.map((item) => {
    const itemTitleTokens = tokenize(item.title || '');
    const itemBodyTokens = tokenize((item.body || '').slice(0, 3000));

    const itemTitleVec = buildWeightedTermVector(itemTitleTokens, 2);
    const itemFullVec = buildWeightedTermVector(itemTitleTokens, 1.5);
    buildWeightedTermVector(itemBodyTokens, 1, itemFullVec);

    const titleSim = cosineSimilarity(queryTitleVec, itemTitleVec);
    const descSim = cosineSimilarity(queryDescVec, itemFullVec);
    const itemTermSet = new Set([...itemTitleTokens, ...itemBodyTokens]);
    const techOverlap = computeTechnicalOverlap(queryTechSet, itemTermSet, expandedSet);
    const labelScore = computeLabelScore(item, queryAllSet);
    const repoScore = computeRepoContextScore(item, queryAllSet);

    const rawScore =
      w.titleSimilarity * titleSim +
      w.descriptionSimilarity * descSim +
      w.technicalKeywordOverlap * techOverlap +
      w.labelContext * labelScore +
      w.repositoryContext * repoScore;

    const score = Number(rawScore.toFixed(4));

    const matchedTerms = [];
    for (const term of queryAllSet) {
      if (itemTermSet.has(term) && !matchedTerms.includes(term)) {
        matchedTerms.push(term);
      }
      if (matchedTerms.length >= 6) break;
    }

    const matchedSynonyms = [];
    for (const syn of expandedSet) {
      if (itemTermSet.has(syn) && !matchedTerms.includes(syn) && !matchedSynonyms.includes(syn)) {
        matchedSynonyms.push(syn);
      }
      if (matchedSynonyms.length >= 4) break;
    }

    return {
      ...item,
      score,
      scoreBreakdown: {
        titleSim: Number(titleSim.toFixed(3)),
        descSim: Number(descSim.toFixed(3)),
        techOverlap: Number(techOverlap.toFixed(3)),
        labelScore: Number(labelScore.toFixed(3)),
        repoScore: Number(repoScore.toFixed(3))
      },
      matchLabel: classifyMatchLabel(score),
      matchedTerms,
      matchedSynonyms
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const dateA = a.updated_at || '';
    const dateB = b.updated_at || '';
    if (dateB !== dateA) return dateB.localeCompare(dateA);
    const repoCmp = (a.repository || '').localeCompare(b.repository || '');
    if (repoCmp !== 0) return repoCmp;
    return (a.number || 0) - (b.number || 0);
  });

  return scored;
}
