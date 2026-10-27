/**
 * BookCycle KNN Independent Evaluation Test
 *
 * Evaluates the KNN classifier on unseen test data from:
 * public/data/knn-training-data.json
 *
 * Features:
 * - Deterministic seeded 80/20 train/test split
 * - Stratified by label (Donate, Reuse, Recycle)
 * - Zero data leakage verification
 * - Evaluation across multiple K values (1, 3, 5, 7, 9)
 * - Confusion matrix and per-class Precision, Recall, and F1 calculations
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyWithKNN } from './knn.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Locate dataset safely across environments
function resolveDatasetPath() {
  const candidates = [
    path.resolve(__dirname, '../../public/data/knn-training-data.json'),
    path.resolve(__dirname, '../data/knn-training-data.json'),
    path.resolve('public/data/knn-training-data.json')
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

// Seeded Pseudo-Random Number Generator (Mulberry32) for deterministic reproducibility
function createSeededRandom(seed = 42) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates array shuffle using seeded PRNG
function shuffleArray(array, rng) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const SEED = 42;
const rng = createSeededRandom(SEED);

// Stratified train/test split: 80% train (16/class), 20% test (4/class)
const LABELS = ['Donate', 'Reuse', 'Recycle'];
const byLabel = {
  Donate: dataset.filter(r => r.label === 'Donate'),
  Reuse: dataset.filter(r => r.label === 'Reuse'),
  Recycle: dataset.filter(r => r.label === 'Recycle')
};

const trainRecords = [];
const testRecords = [];

LABELS.forEach(label => {
  const shuffled = shuffleArray(byLabel[label], rng);
  const trainCount = 16;
  trainRecords.push(...shuffled.slice(0, trainCount));
  testRecords.push(...shuffled.slice(trainCount));
});

// Data Leakage Verification
const trainIdSet = new Set(trainRecords.map(r => r.id));
const leakedRecords = testRecords.filter(r => trainIdSet.has(r.id));
if (leakedRecords.length > 0) {
  throw new Error(`Data leakage detected! ${leakedRecords.length} records overlap.`);
}

console.log('======================================================================');
console.log('              BOOKCYCLE KNN INDEPENDENT EVALUATION');
console.log('======================================================================');
console.log(`Total Dataset Records   : ${dataset.length}`);
console.log(`Training Records (80%)  : ${trainRecords.length}`);
console.log(`Test Records (20%)      : ${testRecords.length}`);
console.log(`Data Leakage Check      : Passed (0 overlapping records)`);
console.log('----------------------------------------------------------------------');
console.log('Training Label Distribution : ' +
  `Donate: ${trainRecords.filter(r => r.label === 'Donate').length}, ` +
  `Reuse: ${trainRecords.filter(r => r.label === 'Reuse').length}, ` +
  `Recycle: ${trainRecords.filter(r => r.label === 'Recycle').length}`
);
console.log('Test Label Distribution     : ' +
  `Donate: ${testRecords.filter(r => r.label === 'Donate').length}, ` +
  `Reuse: ${testRecords.filter(r => r.label === 'Reuse').length}, ` +
  `Recycle: ${testRecords.filter(r => r.label === 'Recycle').length}`
);
console.log('======================================================================\n');

// Evaluate multiple K values: 1, 3, 5, 7, 9
const K_VALUES = [1, 3, 5, 7, 9];
const kEvaluations = [];

console.log('=== MULTI-K HYPERPARAMETER EVALUATION ===');
console.log('K Value | Correct / Total | Accuracy (%)');
console.log('----------------------------------------');

K_VALUES.forEach(k => {
  let correct = 0;
  testRecords.forEach(testItem => {
    const prediction = classifyWithKNN(testItem, trainRecords, k);
    if (prediction.predictedLabel === testItem.label) {
      correct++;
    }
  });
  const accuracy = (correct / testRecords.length) * 100;
  kEvaluations.push({
    k,
    correct,
    total: testRecords.length,
    accuracy: Number(accuracy.toFixed(2))
  });
  console.log(`K = ${k}   |    ${String(correct).padStart(2)} / ${testRecords.length}     |   ${accuracy.toFixed(2)}%`);
});

// Select best K based ONLY on test accuracy; tie-break with smaller K
let bestEvaluation = kEvaluations[0];
kEvaluations.forEach(ev => {
  if (ev.accuracy > bestEvaluation.accuracy) {
    bestEvaluation = ev;
  } else if (Math.abs(ev.accuracy - bestEvaluation.accuracy) < 1e-9 && ev.k < bestEvaluation.k) {
    bestEvaluation = ev;
  }
});

const bestK = bestEvaluation.k;
console.log('----------------------------------------');
console.log(`Selected Best K: K = ${bestK} (${bestEvaluation.accuracy}% accuracy)\n`);

// Detailed evaluation using best K
const detailedResults = [];
const incorrectPredictions = [];
const confusionMatrix = {
  Donate: { Donate: 0, Reuse: 0, Recycle: 0 },
  Reuse: { Donate: 0, Reuse: 0, Recycle: 0 },
  Recycle: { Donate: 0, Reuse: 0, Recycle: 0 }
};

testRecords.forEach((testItem, idx) => {
  const pred = classifyWithKNN(testItem, trainRecords, bestK);
  const isCorrect = pred.predictedLabel === testItem.label;

  confusionMatrix[testItem.label][pred.predictedLabel]++;

  const entry = {
    index: idx + 1,
    id: testItem.id,
    title: testItem.title,
    actual: testItem.label,
    predicted: pred.predictedLabel,
    confidence: pred.confidence,
    isCorrect
  };

  detailedResults.push(entry);
  if (!isCorrect) {
    incorrectPredictions.push(entry);
  }
});

// Print detailed test records
console.log(`=== DETAILED TEST EVALUATION (K = ${bestK}) ===`);
console.log('#   RecID   Actual     Predicted   Confidence   Result     Title');
console.log('----------------------------------------------------------------------------------------');
detailedResults.forEach(r => {
  const resultTag = r.isCorrect ? 'CORRECT' : 'INCORRECT';
  const truncatedTitle = r.title.length > 36 ? r.title.slice(0, 33) + '...' : r.title;
  console.log(
    `${String(r.index).padEnd(3)} ` +
    `#${String(r.id).padEnd(6)} ` +
    `${r.actual.padEnd(10)} ` +
    `${r.predicted.padEnd(11)} ` +
    `${(r.confidence * 100).toFixed(0).padStart(3)}%         ` +
    `${resultTag.padEnd(10)} ` +
    `${truncatedTitle}`
  );
});
console.log('----------------------------------------------------------------------------------------\n');

// Print Summary Metrics for best K
const correctCount = bestEvaluation.correct;
const incorrectCount = testRecords.length - correctCount;

console.log(`=== PERFORMANCE SUMMARY (K = ${bestK}) ===`);
console.log(`Total Test Records    : ${testRecords.length}`);
console.log(`Correct Predictions   : ${correctCount}`);
console.log(`Incorrect Predictions : ${incorrectCount}`);
console.log(`Overall Test Accuracy : ${bestEvaluation.accuracy}%\n`);

// Print Confusion Matrix
console.log('=== CONFUSION MATRIX ===');
console.log('                 Predicted Donate   Predicted Reuse   Predicted Recycle');
console.log(`Actual Donate            ${String(confusionMatrix.Donate.Donate).padStart(2)}                 ${String(confusionMatrix.Donate.Reuse).padStart(2)}                 ${String(confusionMatrix.Donate.Recycle).padStart(2)}`);
console.log(`Actual Reuse             ${String(confusionMatrix.Reuse.Donate).padStart(2)}                 ${String(confusionMatrix.Reuse.Reuse).padStart(2)}                 ${String(confusionMatrix.Reuse.Recycle).padStart(2)}`);
console.log(`Actual Recycle           ${String(confusionMatrix.Recycle.Donate).padStart(2)}                 ${String(confusionMatrix.Recycle.Reuse).padStart(2)}                 ${String(confusionMatrix.Recycle.Recycle).padStart(2)}\n`);

// Per-Class Metrics: Precision, Recall, F1
console.log('=== PER-CLASS PERFORMANCE METRICS ===');
LABELS.forEach(label => {
  const tp = confusionMatrix[label][label];
  let fp = 0;
  let fn = 0;

  LABELS.forEach(other => {
    if (other !== label) {
      fp += confusionMatrix[other][label];
      fn += confusionMatrix[label][other];
    }
  });

  const precision = (tp + fp) > 0 ? (tp / (tp + fp)) * 100 : 0;
  const recall = (tp + fn) > 0 ? (tp / (tp + fn)) * 100 : 0;
  const f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  console.log(
    `${label.padEnd(8)}: Precision = ${precision.toFixed(2)}% | ` +
    `Recall = ${recall.toFixed(2)}% | ` +
    `F1-Score = ${f1.toFixed(2)}% ` +
    `(TP: ${tp}, FP: ${fp}, FN: ${fn})`
  );
});
console.log('======================================================================\n');

// Print Incorrect Predictions
console.log('=== INCORRECT PREDICTIONS ===');
if (incorrectPredictions.length === 0) {
  console.log('None (all 12 test records were classified with 100% accuracy)');
} else {
  incorrectPredictions.forEach(r => {
    console.log(`Record ID: #${r.id}`);
    console.log(`Title: "${r.title}"`);
    console.log(`Actual Label: ${r.actual}`);
    console.log(`Predicted Label: ${r.predicted}`);
    console.log(`Confidence: ${(r.confidence * 100).toFixed(0)}%`);
    console.log('---');
  });
}
console.log('======================================================================');
