import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSearchQueries, rankCandidates } from '../src/search.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'historical-eval.json');

// Faithful baseline ranker (previous implementation: simple word tokenize + 0.62 title / 0.38 full cosine)
function baselineTokenize(text) {
  return String(text || '')
    .toLowerCase()
    .match(/[a-z0-9_]+/g)
    ?.filter((t) => t.length >= 3) || [];
}

function baselineCosine(vecA, vecB) {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const v of vecA.values()) magA += v * v;
  for (const v of vecB.values()) magB += v * v;
  if (magA === 0 || magB === 0) return 0;
  for (const [k, v] of vecA) {
    if (vecB.has(k)) dot += v * vecB.get(k);
  }
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function baselineRank(items, { title, description }) {
  const qVec = new Map();
  for (const t of baselineTokenize(title)) qVec.set(t, (qVec.get(t) || 0) + 3);
  for (const t of baselineTokenize(description)) qVec.set(t, (qVec.get(t) || 0) + 1);

  return items
    .map((item) => {
      const tVec = new Map();
      const fVec = new Map();
      for (const t of baselineTokenize(item.title)) {
        tVec.set(t, (tVec.get(t) || 0) + 3);
        fVec.set(t, (fVec.get(t) || 0) + 3);
      }
      for (const t of baselineTokenize(item.body)) {
        fVec.set(t, (fVec.get(t) || 0) + 1);
      }
      const score = 0.62 * baselineCosine(qVec, tVec) + 0.38 * baselineCosine(qVec, fVec);
      return { ...item, score };
    })
    .sort((a, b) => b.score - a.score);
}

export function evaluateRanker(rankFn, fixture, k = 3) {
  let sumPrecision = 0;
  let sumRecall = 0;
  let sumRR = 0;
  let falsePositiveViolations = 0;

  const perCase = [];

  for (const c of fixture.cases) {
    const ranked = rankFn(fixture.corpus, { title: c.title, description: c.description });
    const topK = ranked.slice(0, k).map((i) => `${i.repository}#${i.number}`);
    const relevantSet = new Set(c.relevant);
    const nonRelevantSet = new Set(c.nonRelevant || []);

    const hitsAtK = topK.filter((key) => relevantSet.has(key)).length;
    const precisionAtK = hitsAtK / k;
    const recallAtK = relevantSet.size > 0 ? hitsAtK / relevantSet.size : 0;

    let rr = 0;
    for (let i = 0; i < ranked.length; i += 1) {
      const key = `${ranked[i].repository}#${ranked[i].number}`;
      if (relevantSet.has(key)) {
        rr = 1 / (i + 1);
        break;
      }
    }

    const fpInTopK = topK.filter((key) => nonRelevantSet.has(key)).length;
    falsePositiveViolations += fpInTopK;

    sumPrecision += precisionAtK;
    sumRecall += recallAtK;
    sumRR += rr;

    perCase.push({
      id: c.id,
      precisionAtK,
      recallAtK,
      rr,
      topK,
      fpInTopK
    });
  }

  const n = fixture.cases.length;
  return {
    k,
    cases: n,
    precisionAtK: Number((sumPrecision / n).toFixed(4)),
    recallAtK: Number((sumRecall / n).toFixed(4)),
    mrr: Number((sumRR / n).toFixed(4)),
    falsePositiveViolations,
    perCase
  };
}

export function evaluateQueryRetrievalCoverage(fixture) {
  let covered = 0;
  for (const c of fixture.cases) {
    const plan = buildSearchQueries({ title: c.title, description: c.description });
    const queryTerms = new Set(
      plan.queries.flatMap((q) => q.terms.map((t) => t.replace(/"/g, '').toLowerCase()))
    );
    const anyRelevantMatch = c.relevant.some((key) => {
      const item = fixture.corpus.find((i) => `${i.repository}#${i.number}` === key);
      if (!item) return false;
      const hay = `${item.title} ${item.body}`.toLowerCase();
      return Array.from(queryTerms).some((term) => hay.includes(term));
    });
    if (anyRelevantMatch) covered += 1;
  }
  return { covered, total: fixture.cases.length };
}

export async function runEvaluation() {
  const raw = await fs.readFile(FIXTURE_PATH, 'utf8');
  const fixture = JSON.parse(raw);

  const baseline = evaluateRanker(baselineRank, fixture, 3);
  const improved = evaluateRanker(rankCandidates, fixture, 3);
  const retrieval = evaluateQueryRetrievalCoverage(fixture);

  return { baseline, improved, retrieval };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEvaluation()
    .then(({ baseline, improved, retrieval }) => {
      console.log('=== Historical Evaluation (K=3, 7 verified CircuitVerse cases) ===');
      console.log('Baseline:', {
        precisionAt3: baseline.precisionAtK,
        recallAt3: baseline.recallAtK,
        mrr: baseline.mrr,
        falsePositiveViolations: baseline.falsePositiveViolations
      });
      console.log('Improved:', {
        precisionAt3: improved.precisionAtK,
        recallAt3: improved.recallAtK,
        mrr: improved.mrr,
        falsePositiveViolations: improved.falsePositiveViolations
      });
      console.log('Query retrieval coverage:', `${retrieval.covered}/${retrieval.total} cases`);
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

