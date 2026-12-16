import { isSafeGitHubHtmlUrl, normalizeItem } from './github.js';
import { tokenize } from './search.js';

const CLOSING_RE = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?)\s*:?\s*(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,7})|#(\d{1,7})|https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d{1,7}))/gi;
const QUALIFIED_REF_RE = /\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,7})\b/g;
const BARE_REF_RE = /(?:^|[\s(\[])#(\d{1,7})\b/g;
const URL_REF_RE = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d{1,7})/gi;

export function extractIssueReferences(text, defaultRepo = '') {
  const input = String(text || '');
  if (!input.trim()) return { closing: [], mentions: [] };

  const closingMap = new Map();
  const mentionMap = new Map();

  const addRef = (targetMap, repo, numStr) => {
    const number = Number(numStr);
    const cleanRepo = String(repo || defaultRepo || '').trim();
    if (!cleanRepo || !Number.isFinite(number) || number <= 0) return;
    const key = `${cleanRepo}#${number}`;
    if (!targetMap.has(key)) {
      targetMap.set(key, { key, repository: cleanRepo, number });
    }
  };

  for (const m of input.matchAll(CLOSING_RE)) {
    const repo = m[1] || m[4] || defaultRepo;
    const num = m[2] || m[3] || m[5];
    addRef(closingMap, repo, num);
  }

  for (const m of input.matchAll(QUALIFIED_REF_RE)) {
    addRef(mentionMap, m[1], m[2]);
  }

  for (const m of input.matchAll(URL_REF_RE)) {
    addRef(mentionMap, m[1], m[2]);
  }

  if (defaultRepo) {
    for (const m of input.matchAll(BARE_REF_RE)) {
      addRef(mentionMap, defaultRepo, m[1]);
    }
  }

  for (const key of closingMap.keys()) {
    mentionMap.delete(key);
  }

  return {
    closing: Array.from(closingMap.values()),
    mentions: Array.from(mentionMap.values())
  };
}

export function parseTimelineCrossReferences(timelineEvents, fallbackRepo = '') {
  if (!Array.isArray(timelineEvents)) return [];
  const linked = [];
  const seen = new Set();

  for (const ev of timelineEvents) {
    if (ev?.event !== 'cross-referenced') continue;
    const src = ev?.source?.issue;
    if (!src || !src.number) continue;
    const normalized = normalizeItem(src, fallbackRepo);
    if (!normalized.isPullRequest) continue;
    const key = `${normalized.repository || fallbackRepo}#${normalized.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    linked.push({
      ...normalized,
      repository: normalized.repository || fallbackRepo,
      linkKind: 'explicit_github',
      relationshipLabel: 'Explicitly linked (GitHub cross-reference)'
    });
  }

  return linked;
}

export function describeImplementationStatus(item) {
  if (!item) return '';
  if (item.isPullRequest) {
    if (item.merged === true) {
      return 'Merged PR — changes have been merged (verify whether it covers your exact case).';
    }
    if (item.state === 'closed') {
      return 'Closed unmerged PR — implementation was attempted but closed without merging.';
    }
    if (item.draft === true) {
      return 'Draft PR — work-in-progress implementation exists.';
    }
    return 'Open PR — implementation may be in progress.';
  }
  if (item.state === 'closed') {
    return 'Closed issue — investigate whether it was resolved, fixed, or superseded.';
  }
  return 'Open issue — discussion is ongoing.';
}

export function formatRelatedBadge(item) {
  if (item.isPullRequest) {
    if (item.merged === true) return 'Merged PR';
    if (item.state === 'closed') return 'Closed PR';
    if (item.draft === true) return 'Draft PR';
    return 'Open PR';
  }
  return item.state === 'closed' ? 'Closed Issue' : 'Open Issue';
}

function titleJaccard(titleA, titleB) {
  const setA = new Set(tokenize(titleA));
  const setB = new Set(tokenize(titleB));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const LINK_PRIORITY = {
  explicit_github: 4,
  explicit_closing: 3,
  mentioned: 2,
  inferred: 1
};

function mergeRelated(list, entry) {
  const key = `${entry.repository}#${entry.number}`;
  const existing = list.find((r) => `${r.repository}#${r.number}` === key);
  if (!existing) {
    list.push(entry);
    return;
  }
  if ((LINK_PRIORITY[entry.linkKind] || 0) > (LINK_PRIORITY[existing.linkKind] || 0)) {
    Object.assign(existing, entry);
  }
}

export function buildRelationships(items, timelineByKey = new Map()) {
  const byKey = new Map();
  const relatedMap = new Map();

  for (const item of items) {
    const key = `${item.repository}#${item.number}`;
    byKey.set(key, item);
    relatedMap.set(key, []);
  }

  // 1. In-batch PR -> Issue references
  for (const item of items) {
    if (!item.isPullRequest) continue;
    const prKey = `${item.repository}#${item.number}`;
    const refs = extractIssueReferences(`${item.title || ''}\n${item.body || ''}`, item.repository);

    for (const ref of refs.closing) {
      if (ref.key === prKey) continue;
      const target = byKey.get(ref.key);
      const safePrUrl = isSafeGitHubHtmlUrl(item.html_url) ? item.html_url : '';
      if (target && !target.isPullRequest) {
        mergeRelated(relatedMap.get(ref.key), {
          repository: item.repository,
          number: item.number,
          title: item.title,
          state: item.state,
          isPullRequest: true,
          merged: item.merged,
          draft: item.draft,
          html_url: safePrUrl,
          linkKind: 'explicit_closing',
          relationshipLabel: 'Explicitly linked (Fixes/Closes/Resolves)'
        });
      }
      mergeRelated(relatedMap.get(prKey), {
        repository: ref.repository,
        number: ref.number,
        title: target ? target.title : `Issue #${ref.number}`,
        state: target ? target.state : 'unknown',
        isPullRequest: target ? target.isPullRequest : false,
        merged: target ? target.merged : null,
        draft: target ? target.draft : null,
        html_url: target && isSafeGitHubHtmlUrl(target.html_url)
          ? target.html_url
          : `https://github.com/${ref.repository}/issues/${ref.number}`,
        linkKind: 'explicit_closing',
        relationshipLabel: 'Explicitly linked (Fixes/Closes/Resolves)'
      });
    }

    for (const ref of refs.mentions) {
      if (ref.key === prKey) continue;
      const target = byKey.get(ref.key);
      if (target && !target.isPullRequest) {
        mergeRelated(relatedMap.get(ref.key), {
          repository: item.repository,
          number: item.number,
          title: item.title,
          state: item.state,
          isPullRequest: true,
          merged: item.merged,
          draft: item.draft,
          html_url: isSafeGitHubHtmlUrl(item.html_url) ? item.html_url : '',
          linkKind: 'mentioned',
          relationshipLabel: 'Mentioned in PR (verify if it implements this issue)'
        });
      }
    }
  }

  // 2. GitHub Timeline API cross-referenced PRs
  for (const item of items) {
    if (item.isPullRequest) continue;
    const issueKey = `${item.repository}#${item.number}`;
    const timelineEvents = timelineByKey.get(issueKey);
    if (!timelineEvents) continue;
    const linkedPrs = parseTimelineCrossReferences(timelineEvents, item.repository);
    for (const pr of linkedPrs) {
      mergeRelated(relatedMap.get(issueKey), pr);
    }
  }

  // 3. Inferred issue-to-PR similarity within the same repository when no explicit link exists
  const issues = items.filter((i) => !i.isPullRequest);
  const prs = items.filter((i) => i.isPullRequest);
  for (const issue of issues) {
    const issueKey = `${issue.repository}#${issue.number}`;
    const list = relatedMap.get(issueKey);
    if (list.some((r) => r.linkKind === 'explicit_github' || r.linkKind === 'explicit_closing')) {
      continue;
    }
    for (const pr of prs) {
      if (pr.repository !== issue.repository) continue;
      const sim = titleJaccard(issue.title, pr.title);
      if (sim >= 0.4) {
        mergeRelated(list, {
          repository: pr.repository,
          number: pr.number,
          title: pr.title,
          state: pr.state,
          isPullRequest: true,
          merged: pr.merged,
          draft: pr.draft,
          html_url: isSafeGitHubHtmlUrl(pr.html_url) ? pr.html_url : '',
          linkKind: 'inferred',
          relationshipLabel: 'Possibly related PR (inferred from title similarity)'
        });
      }
    }
  }

  return items.map((item) => {
    const key = `${item.repository}#${item.number}`;
    const related = (relatedMap.get(key) || [])
      .sort((a, b) => (LINK_PRIORITY[b.linkKind] || 0) - (LINK_PRIORITY[a.linkKind] || 0))
      .slice(0, 3);
    return {
      ...item,
      implementationStatus: describeImplementationStatus(item),
      relatedItems: related
    };
  });
}

