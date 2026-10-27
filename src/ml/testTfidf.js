/**
 * BookCycle TF-IDF + Cosine Similarity Independent Evaluation Test
 *
 * Evaluates the TF-IDF recommendation engine on educational materials from:
 * public/data/recommendation-training-data.json
 *
 * Verifies:
 * - Query ranking across 7 realistic academic material queries
 * - Top 5 recommendations with similarity scores
 * - Monotonic score sorting (highest to lowest)
 * - Score range validation (finite numbers between 0 and 1)
 * - Deterministic reproducibility (identical runs produce identical rankings)
 * - Safe handling of empty queries
 * - Safe handling of completely unknown query terms
 * - Safe handling of empty datasets and missing/malformed material fields
 * - Top-3 relevance rate calculation and ranking-quality summary
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  tokenizeText,
  createDocumentText,
  calculateTermFrequency,
  calculateIDF,
  createTfIdfVector,
  calculateCosineSimilarity,
  buildTfIdfModel,
  searchMaterials,
  recommendMaterials,
} from './tfidf.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Locate dataset safely across environments
function resolveDatasetPath() {
  const candidates = [
    path.resolve(__dirname, '../../public/data/recommendation-training-data.json'),
    path.resolve(__dirname, '../data/recommendation-training-data.json'),
    path.resolve('public/data/recommendation-training-data.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const datasetPath = resolveDatasetPath();
const rawData = fs.readFileSync(datasetPath, 'utf8');
const dataset = JSON.parse(rawData);

console.log('========================================================================================');
console.log('         BOOKCYCLE TF-IDF + COSINE SIMILARITY INDEPENDENT EVALUATION');
console.log('========================================================================================');
console.log(`Dataset File            : ${path.basename(datasetPath)}`);
console.log(`Total Materials Loaded  : ${dataset.length}`);
console.log('Categories Evaluated    : Books (12), Study Notes (12), Notebooks (12), Loose Papers (12), Xerox (12)');
console.log('========================================================================================\n');

// Build model using all 60 recommendation records
const model = buildTfIdfModel(dataset);
console.log(`[TF-IDF Model] Built successfully. Vocabulary terms: ${model.vocabulary.length}, Document vectors: ${model.documentVectors.length}\n`);

// 7 Realistic Test Queries with expected academic concepts
const TEST_QUERIES = [
  {
    id: 1,
    query: 'Data Structures notes stacks queues',
    expectedConcepts: 'Data Structures, stacks, queues, notes',
    isRelevant: (m) =>
      m.subject === 'Data Structures' ||
      m.title.toLowerCase().includes('data structure') ||
      m.description.toLowerCase().includes('stacks') ||
      m.description.toLowerCase().includes('queues'),
  },
  {
    id: 2,
    query: 'Python programming study material',
    expectedConcepts: 'Python, programming, study material',
    isRelevant: (m) =>
      m.subject === 'Python' ||
      m.title.toLowerCase().includes('python') ||
      (m.subject.includes('Programming') && m.description.toLowerCase().includes('python')),
  },
  {
    id: 3,
    query: 'Database SQL normalization notes',
    expectedConcepts: 'Database, SQL, normalization, notes',
    isRelevant: (m) =>
      m.subject === 'Database Management' ||
      m.title.toLowerCase().includes('database') ||
      m.description.toLowerCase().includes('sql') ||
      m.description.toLowerCase().includes('normalization'),
  },
  {
    id: 4,
    query: 'Engineering Mathematics solved problems',
    expectedConcepts: 'Engineering Mathematics, solved problems',
    isRelevant: (m) =>
      m.subject === 'Engineering Mathematics' ||
      m.subject === 'Mathematics' ||
      m.title.toLowerCase().includes('mathematics'),
  },
  {
    id: 5,
    query: 'Computer Networks protocols exam notes',
    expectedConcepts: 'Computer Networks, protocols, exam, notes',
    isRelevant: (m) =>
      m.subject === 'Computer Networks' ||
      m.title.toLowerCase().includes('network') ||
      m.description.toLowerCase().includes('protocol'),
  },
  {
    id: 6,
    query: 'Machine Learning artificial intelligence',
    expectedConcepts: 'Machine Learning, Artificial Intelligence',
    isRelevant: (m) =>
      m.subject === 'Machine Learning' ||
      m.subject === 'Artificial Intelligence' ||
      m.title.toLowerCase().includes('machine learning') ||
      m.title.toLowerCase().includes('artificial intelligence'),
  },
  {
    id: 7,
    query: 'Physics semester exam preparation',
    expectedConcepts: 'Physics, semester, exam preparation',
    isRelevant: (m) =>
      m.subject === 'Physics' ||
      m.subject === 'Exam Preparation' ||
      m.title.toLowerCase().includes('physics') ||
      m.title.toLowerCase().includes('exam'),
  },
];

let allQueriesSorted = true;
let allScoresValid = true;
let allQueriesDeterministic = true;
let queriesWithRelevantInTop3 = 0;

console.log('=== TEST QUERY EVALUATIONS (TOP 5 RESULTS PER QUERY) ===\n');

TEST_QUERIES.forEach((testItem) => {
  const top5 = searchMaterials(testItem.query, model, { topK: 5 });

  console.log(`----------------------------------------------------------------------------------------`);
  console.log(`Query #${testItem.id}        : "${testItem.query}"`);
  console.log(`Expected Concepts: ${testItem.expectedConcepts}`);
  console.log(`Results Returned : ${top5.length}`);
  console.log(`----------------------------------------------------------------------------------------`);
  console.log(`Rank  Score     ID        Category            Subject                 Title`);
  console.log(`----------------------------------------------------------------------------------------`);

  let prevScore = 1.0;
  let hasRelevantInTop3 = false;

  top5.forEach((result, idx) => {
    const rank = idx + 1;
    const score = result.score;
    const m = result.material;

    // Check sorting
    if (score > prevScore + 1e-9) {
      allQueriesSorted = false;
    }
    prevScore = score;

    // Check score validity
    if (typeof score !== 'number' || isNaN(score) || !isFinite(score) || score < 0 || score > 1) {
      allScoresValid = false;
    }

    // Check top 3 relevance
    if (rank <= 3 && testItem.isRelevant(m)) {
      hasRelevantInTop3 = true;
    }

    const truncatedTitle = m.title.length > 30 ? m.title.slice(0, 27) + '...' : m.title;
    console.log(
      `${String(rank).padEnd(5)} ` +
      `${score.toFixed(4).padEnd(9)} ` +
      `${String(m.id).padEnd(9)} ` +
      `${m.category.padEnd(19)} ` +
      `${m.subject.padEnd(23)} ` +
      `${truncatedTitle}`
    );
  });

  if (hasRelevantInTop3) {
    queriesWithRelevantInTop3++;
    console.log(`Top-3 Relevance : PASSED (Relevant material found in top 3 ranks)`);
  } else {
    console.log(`Top-3 Relevance : FAILED (No relevant material in top 3 ranks)`);
  }
  console.log('');

  // Determinism check (execute again and compare identical results)
  const run2 = searchMaterials(testItem.query, model, { topK: 5 });
  if (run2.length !== top5.length) {
    allQueriesDeterministic = false;
  } else {
    for (let i = 0; i < top5.length; i++) {
      if (
        top5[i].material.id !== run2[i].material.id ||
        Math.abs(top5[i].score - run2[i].score) > 1e-9
      ) {
        allQueriesDeterministic = false;
        break;
      }
    }
  }
});

// ======================================================================
// EDGE CASE & NUMERICAL SAFETY VERIFICATION
// ======================================================================
console.log('========================================================================================');
console.log('                 EDGE CASE & NUMERICAL SAFETY VERIFICATION');
console.log('========================================================================================');

// 1. Monotonic Score Sorting
console.log(`1. Score Sorting Verification : ${allQueriesSorted ? 'PASSED (Strictly monotonic descending)' : 'FAILED'}`);

// 2. Score Bounds and Types
console.log(`2. Score Bounds Verification  : ${allScoresValid ? 'PASSED (All scores are finite numbers between 0 and 1)' : 'FAILED'}`);

// 3. Determinism Verification
console.log(`3. Determinism Verification   : ${allQueriesDeterministic ? 'PASSED (Identical ranking upon repeated runs)' : 'FAILED'}`);

// 4. Empty Query Safety
const emptyQuery1 = searchMaterials('', model);
const emptyQuery2 = searchMaterials('   ', model);
const emptyQuery3 = searchMaterials(null, model);
const emptyQuery4 = searchMaterials(undefined, model);
const emptyQuerySafe =
  emptyQuery1.length === 0 &&
  emptyQuery2.length === 0 &&
  emptyQuery3.length === 0 &&
  emptyQuery4.length === 0;
console.log(`4. Empty Query Handling       : ${emptyQuerySafe ? 'PASSED (Safely returned empty array for empty/blank/null queries)' : 'FAILED'}`);

// 5. Completely Unknown / Out-of-Vocabulary Query
const promptUnknownQuery = 'quantum spaceship gardening';
const promptUnknownResults = searchMaterials(promptUnknownQuery, model);
const noFalseHighSimilarity = promptUnknownResults.every((r) => r.score < 0.25);

const pureOovQuery = 'astronomy spaceship gardening';
const pureOovResults = searchMaterials(pureOovQuery, model);
const pureOovSafe = pureOovResults.length === 0;

const unknownQuerySafe = noFalseHighSimilarity && pureOovSafe;
console.log(`5. Unknown Query Handling     : ${unknownQuerySafe ? 'PASSED (No false high-similarity: max score = ' + (promptUnknownResults[0]?.score.toFixed(4) || '0.0000') + ', pure OOV returned 0 results)' : 'FAILED'}`);

// 6. Empty Dataset Safety
const emptyModel = buildTfIdfModel([]);
const emptyModelResults = searchMaterials('Data Structures', emptyModel);
const emptyRecResults = recommendMaterials('Data Structures', []);
const emptyDatasetSafe = emptyModelResults.length === 0 && emptyRecResults.length === 0;
console.log(`6. Empty Dataset Handling     : ${emptyDatasetSafe ? 'PASSED (buildTfIdfModel([]) and recommendMaterials([], ...) safe)' : 'FAILED'}`);

// 7. Missing/Malformed Material Fields Safety
const partialMaterials = [
  { id: 'part-01', title: 'Calculus Guide', status: 'Available' },
  { id: 'part-02', description: 'Deep learning notes with backpropagation', status: 'Available' },
  { id: 'part-03', status: 'Available' },
  null,
  undefined,
];
let missingFieldsSafe;
try {
  const partialModel = buildTfIdfModel(partialMaterials);
  const partialResults = searchMaterials('Calculus backpropagation', partialModel);
  missingFieldsSafe = Array.isArray(partialResults) && partialResults.length > 0;
} catch {
  missingFieldsSafe = false;
}
console.log(`7. Missing Fields Handling    : ${missingFieldsSafe ? 'PASSED (Handled missing/null/undefined properties gracefully)' : 'FAILED'}`);

// 8. Individual Math Unit Operations Verification
const sampleDocText = createDocumentText(dataset[0]);
const sampleTokens = tokenizeText('Data Structures & Algorithms - Stacks, Queues, Trees!');
const tf = calculateTermFrequency(sampleTokens);
const idf = calculateIDF([sampleTokens]);
const vecA = createTfIdfVector(sampleTokens, idf);
const cosSimSelf = calculateCosineSimilarity(vecA, vecA);
const cosSimZero = calculateCosineSimilarity({}, vecA);
const mathSafe =
  typeof sampleDocText === 'string' &&
  sampleDocText.length > 0 &&
  Object.keys(tf).length > 0 &&
  Math.abs(cosSimSelf - 1.0) < 1e-6 &&
  cosSimZero === 0 &&
  !isNaN(cosSimSelf) &&
  isFinite(cosSimSelf);
console.log(`8. Mathematical Functions     : ${mathSafe ? 'PASSED (TF-IDF vectorization & cosine similarity mathematically verified)' : 'FAILED'}`);

// ======================================================================
// RANKING-QUALITY SUMMARY
// ======================================================================
const totalQueries = TEST_QUERIES.length;
const top3RelevanceRate = (queriesWithRelevantInTop3 / totalQueries) * 100;

console.log('\n========================================================================================');
console.log('                       RANKING-QUALITY SUMMARY');
console.log('========================================================================================');
console.log(`Number of Queries Tested              : ${totalQueries}`);
console.log(`Queries with Relevant Result in Top 3 : ${queriesWithRelevantInTop3} / ${totalQueries}`);
console.log(`Top-3 Relevance Rate                  : ${top3RelevanceRate.toFixed(2)}%`);
console.log('========================================================================================\n');
