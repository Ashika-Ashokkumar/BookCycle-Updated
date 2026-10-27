/**
 * BookCycle KNN (K-Nearest Neighbors) Material Classifier
 *
 * Classifies educational materials into:
 * - Donate
 * - Reuse
 * - Recycle
 *
 * Implemented from scratch in pure JavaScript without external ML libraries.
 */

export const FEATURE_NAMES = [
  'category_books',
  'category_study_notes',
  'category_notebooks',
  'category_loose_papers',
  'category_xerox',
  'condition_good',
  'condition_used',
  'condition_partially_used',
  'condition_damaged',
  'condition_score',
  'quantity_normalized',
  'has_complete_content',
  'has_partial_content',
  'has_writing',
  'has_damaged_pages',
  'has_missing_pages',
  'has_clean_pages',
  'has_highlighted_content',
  'has_xerox_content',
  'text_donate_score',
  'text_reuse_score',
  'text_recycle_score'
];

const CATEGORY_MAP = {
  'books': 'category_books',
  'study notes': 'category_study_notes',
  'notebooks': 'category_notebooks',
  'loose papers': 'category_loose_papers',
  'xerox / printouts': 'category_xerox',
  'xerox': 'category_xerox',
  'printouts': 'category_xerox'
};

const CONDITION_ORDINAL = {
  'good': 1.0,
  'used': 0.67,
  'partially used': 0.33,
  'damaged': 0.0
};

const DONATE_KEYWORDS = [
  'complete', 'unused', 'fresh', 'pristine', 'sealed', 'unopened',
  'clean', 'textbook', 'guide', 'reference', 'comprehensive', 'reading',
  'standard', 'official', 'intact', 'preserves', 'unmarked'
];

const REUSE_KEYWORDS = [
  'partially', 'usable', 'annotated', 'handwritten', 'spiral', 'blank',
  'remaining', 'remainder', 'rough', 'practice', 'margin', 'half',
  'solved', 'notes', 'binder', 'diary', 'drafting', 'summary'
];

const RECYCLE_KEYWORDS = [
  'damaged', 'torn', 'soiled', 'water', 'stained', 'waste', 'crumpled',
  'shredded', 'spilled', 'jammed', 'mildew', 'faded', 'creased', 'scrap',
  'scraps', 'obsolete', 'exhausted', 'broken', 'spill', 'mold', 'crinkled',
  'dump', 'trimmings', 'pest', 'termite'
];

/**
 * Normalizes a quantity value into the range [0, 1].
 *
 * @param {number|string} quantity - Input quantity.
 * @param {number} [min=1] - Minimum expected quantity.
 * @param {number} [max=10] - Maximum expected quantity for scaling.
 * @returns {number} Normalized quantity between 0 and 1.
 */
export function normalizeQuantity(quantity, min = 1, max = 10) {
  const parsed = parseInt(quantity, 10);
  if (isNaN(parsed) || parsed < min) return 0;
  if (parsed >= max) return 1;
  return Number(((parsed - min) / (max - min)).toFixed(4));
}

/**
 * Converts text into an array of clean lowercase alphanumeric tokens.
 *
 * @param {string} text - Input text.
 * @returns {string[]} Array of lowercase word tokens.
 */
export function tokenizeText(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(token => token.length > 1);
}

/**
 * Extracts deterministic text indicator scores from title and description.
 *
 * @param {string} [title=''] - Material title.
 * @param {string} [description=''] - Material description.
 * @returns {{ text_donate_score: number, text_reuse_score: number, text_recycle_score: number }}
 */
export function extractTextFeatures(title = '', description = '') {
  const combined = `${title || ''} ${description || ''}`;
  const tokens = tokenizeText(combined);

  if (tokens.length === 0) {
    return {
      text_donate_score: 0,
      text_reuse_score: 0,
      text_recycle_score: 0
    };
  }

  const tokenSet = new Set(tokens);

  let donateMatches = 0;
  DONATE_KEYWORDS.forEach(kw => {
    if (tokenSet.has(kw)) donateMatches++;
  });

  let reuseMatches = 0;
  REUSE_KEYWORDS.forEach(kw => {
    if (tokenSet.has(kw)) reuseMatches++;
  });

  let recycleMatches = 0;
  RECYCLE_KEYWORDS.forEach(kw => {
    if (tokenSet.has(kw)) recycleMatches++;
  });

  return {
    text_donate_score: Number((Math.min(donateMatches, 3) / 3).toFixed(4)),
    text_reuse_score: Number((Math.min(reuseMatches, 3) / 3).toFixed(4)),
    text_recycle_score: Number((Math.min(recycleMatches, 3) / 3).toFixed(4))
  };
}

/**
 * Encodes a material object into a normalized numerical feature vector.
 *
 * @param {Object} material - The material record.
 * @returns {number[]} 22-dimensional numerical feature vector.
 */
export function encodeMaterial(material) {
  const safeMat = material && typeof material === 'object' ? material : {};

  // 1. Category (One-Hot)
  const rawCat = (safeMat.category || '').toLowerCase().trim();
  const catKey = CATEGORY_MAP[rawCat] || null;

  const category_books = catKey === 'category_books' ? 1 : 0;
  const category_study_notes = catKey === 'category_study_notes' ? 1 : 0;
  const category_notebooks = catKey === 'category_notebooks' ? 1 : 0;
  const category_loose_papers = catKey === 'category_loose_papers' ? 1 : 0;
  const category_xerox = catKey === 'category_xerox' ? 1 : 0;

  // 2. Condition (One-Hot & Ordinal Score)
  const rawCond = (safeMat.condition || '').toLowerCase().trim();
  const condition_good = rawCond === 'good' ? 1 : 0;
  const condition_used = rawCond === 'used' ? 1 : 0;
  const condition_partially_used = rawCond === 'partially used' ? 1 : 0;
  const condition_damaged = rawCond === 'damaged' ? 1 : 0;
  const condition_score = rawCond in CONDITION_ORDINAL ? CONDITION_ORDINAL[rawCond] : 0.5;

  // 3. Quantity (Normalized)
  const quantity_normalized = normalizeQuantity(safeMat.quantity);

  // 4. Content / State Flags
  // Use explicit boolean if present; otherwise infer from text indicators or default to 0
  const combinedText = `${safeMat.title || ''} ${safeMat.description || ''}`.toLowerCase();

  const resolveBool = (explicitVal, keywords) => {
    if (typeof explicitVal === 'boolean') return explicitVal ? 1 : 0;
    if (explicitVal === 1 || explicitVal === '1') return 1;
    if (explicitVal === 0 || explicitVal === '0') return 0;
    if (keywords && keywords.some(kw => combinedText.includes(kw))) return 1;
    return 0;
  };

  const has_complete_content = resolveBool(safeMat.has_complete_content, ['complete', 'all chapters', 'full set', 'unopened', 'sealed']);
  const has_partial_content = resolveBool(safeMat.has_partial_content, ['partial', 'partially', 'half', 'remainder', 'chits']);
  const has_writing = resolveBool(safeMat.has_writing, ['writing', 'written', 'handwritten', 'annotated', 'notes', 'pencil', 'ink', 'scribbl']);
  const has_damaged_pages = resolveBool(safeMat.has_damaged_pages, ['damaged', 'torn', 'water', 'spill', 'stained', 'broken', 'mold']);
  const has_missing_pages = resolveBool(safeMat.has_missing_pages, ['missing', 'ripped out', 'torn out', 'cut out']);
  const has_clean_pages = resolveBool(safeMat.has_clean_pages, ['clean', 'blank', 'fresh', 'untouched', 'unused']);
  const has_highlighted_content = resolveBool(safeMat.has_highlighted_content, ['highlight', 'marker', 'color-coded']);
  const has_xerox_content = resolveBool(
    safeMat.has_xerox_content,
    catKey === 'category_xerox' ? ['xerox', 'print', 'copier'] : ['xerox', 'photocopy', 'printout']
  );

  // 5. Text Features
  const textFeatures = extractTextFeatures(safeMat.title, safeMat.description);

  return [
    category_books,
    category_study_notes,
    category_notebooks,
    category_loose_papers,
    category_xerox,
    condition_good,
    condition_used,
    condition_partially_used,
    condition_damaged,
    condition_score,
    quantity_normalized,
    has_complete_content,
    has_partial_content,
    has_writing,
    has_damaged_pages,
    has_missing_pages,
    has_clean_pages,
    has_highlighted_content,
    has_xerox_content,
    textFeatures.text_donate_score,
    textFeatures.text_reuse_score,
    textFeatures.text_recycle_score
  ];
}

/**
 * Computes Euclidean distance between two numerical vectors.
 *
 * Distance metric: d(u, v) = sqrt( sum( (u_i - v_i)^2 ) )
 *
 * @param {number[]} vecA - First numerical vector.
 * @param {number[]} vecB - Second numerical vector.
 * @returns {number} Euclidean distance.
 */
export function calculateDistance(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length) {
    throw new Error('Vectors must be arrays of identical length for distance calculation');
  }
  let sumSq = 0;
  for (let i = 0; i < vecA.length; i++) {
    const diff = (vecA[i] || 0) - (vecB[i] || 0);
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq);
}

/**
 * Finds the K nearest neighbors of a target vector within a dataset.
 *
 * @param {number[]} targetVector - The encoded feature vector of the target material.
 * @param {Array<Object>} trainingDataset - Array of training records (or pre-encoded items).
 * @param {number} [k=5] - Number of neighbors to return.
 * @returns {Array<Object>} Sorted array of nearest neighbors.
 */
export function getNearestNeighbors(targetVector, trainingDataset, k = 5) {
  if (!Array.isArray(trainingDataset) || trainingDataset.length === 0) {
    return [];
  }

  const effectiveK = Math.max(1, Math.min(parseInt(k, 10) || 5, trainingDataset.length));

  const scored = trainingDataset.map((item, index) => {
    const itemVector = Array.isArray(item.vector) ? item.vector : encodeMaterial(item);
    const dist = calculateDistance(targetVector, itemVector);
    const rec = item.record || item;
    return {
      id: rec.id !== undefined ? rec.id : index + 1,
      title: rec.title || '',
      category: rec.category || '',
      condition: rec.condition || '',
      label: rec.label || '',
      distance: Number(dist.toFixed(4)),
      rawDistance: dist
    };
  });

  // Sort ascending by distance, breaking distance ties by record id
  scored.sort((a, b) => {
    if (Math.abs(a.rawDistance - b.rawDistance) > 1e-9) {
      return a.rawDistance - b.rawDistance;
    }
    return (a.id || 0) - (b.id || 0);
  });

  return scored.slice(0, effectiveK).map(item => ({
    id: item.id,
    title: item.title,
    category: item.category,
    condition: item.condition,
    label: item.label,
    distance: item.distance
  }));
}

/**
 * Classifies a material into Donate, Reuse, or Recycle using K-Nearest Neighbors.
 *
 * @param {Object} material - The material to classify.
 * @param {Array<Object>} trainingDataset - The labeled training records.
 * @param {number} [k=5] - Number of neighbors for voting.
 * @returns {{
 *   predictedLabel: 'Donate'|'Reuse'|'Recycle',
 *   confidence: number,
 *   k: number,
 *   nearestNeighbors: Array<Object>,
 *   voteCounts: { Donate: number, Reuse: number, Recycle: number },
 *   error?: string
 * }} Classification result.
 */
export function classifyWithKNN(material, trainingDataset, k = 5) {
  if (!Array.isArray(trainingDataset) || trainingDataset.length === 0) {
    return {
      predictedLabel: 'Reuse',
      confidence: 0,
      k: 0,
      nearestNeighbors: [],
      voteCounts: { Donate: 0, Reuse: 0, Recycle: 0 },
      error: 'Training dataset is empty or invalid'
    };
  }

  const targetVector = encodeMaterial(material);
  const effectiveK = Math.max(1, Math.min(parseInt(k, 10) || 5, trainingDataset.length));
  const nearestNeighbors = getNearestNeighbors(targetVector, trainingDataset, effectiveK);

  const voteCounts = { Donate: 0, Reuse: 0, Recycle: 0 };
  nearestNeighbors.forEach(n => {
    if (Object.prototype.hasOwnProperty.call(voteCounts, n.label)) {
      voteCounts[n.label]++;
    }
  });

  const maxVotes = Math.max(voteCounts.Donate, voteCounts.Reuse, voteCounts.Recycle);
  const candidates = Object.keys(voteCounts).filter(lbl => voteCounts[lbl] === maxVotes);

  let predictedLabel = candidates[0];

  // Deterministic tie-breaking:
  // 1. Compare average distance of the voting neighbors for each tied class
  // 2. If still tied, use predetermined deterministic priority: Donate > Reuse > Recycle
  if (candidates.length > 1) {
    let lowestAvgDist = Infinity;
    const priority = { Donate: 1, Reuse: 2, Recycle: 3 };

    candidates.forEach(cand => {
      const candNeighbors = nearestNeighbors.filter(n => n.label === cand);
      const avgDist = candNeighbors.length > 0
        ? candNeighbors.reduce((acc, curr) => acc + curr.distance, 0) / candNeighbors.length
        : Infinity;

      if (avgDist < lowestAvgDist - 1e-9) {
        lowestAvgDist = avgDist;
        predictedLabel = cand;
      } else if (Math.abs(avgDist - lowestAvgDist) <= 1e-9) {
        if (priority[cand] < priority[predictedLabel]) {
          predictedLabel = cand;
        }
      }
    });
  }

  const winningVotes = voteCounts[predictedLabel] || 0;
  const confidence = Number((winningVotes / effectiveK).toFixed(2));

  return {
    predictedLabel,
    confidence,
    k: effectiveK,
    nearestNeighbors,
    voteCounts
  };
}

/**
 * Loads the KNN training dataset JSON from a URL or file path.
 *
 * @param {string} [urlOrPath='/data/knn-training-data.json'] - Path to dataset.
 * @returns {Promise<Array<Object>>} Resolves with array of training records.
 */
export async function loadTrainingData(urlOrPath = '/data/knn-training-data.json') {
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    const res = await window.fetch(urlOrPath);
    if (!res.ok) {
      throw new Error(`HTTP error ${res.status} while loading ${urlOrPath}`);
    }
    return await res.json();
  }

  // Node.js runtime support
  if (typeof globalThis.process !== 'undefined') {
    try {
      const fsModuleName = 'fs';
      const pathModuleName = 'path';
      const fs = await import(/* @vite-ignore */ fsModuleName);
      const path = await import(/* @vite-ignore */ pathModuleName);
      let targetPath = urlOrPath;
      if (urlOrPath.startsWith('/')) {
        targetPath = path.resolve(globalThis.process.cwd(), 'public', urlOrPath.replace(/^\//, ''));
      } else {
        targetPath = path.resolve(globalThis.process.cwd(), urlOrPath);
      }
      const data = fs.readFileSync(targetPath, 'utf8');
      return JSON.parse(data);
    } catch {
      if (typeof globalThis.fetch === 'function') {
        const res = await globalThis.fetch(urlOrPath);
        return await res.json();
      }
    }
  }

  throw new Error('Unsupported runtime environment for loadTrainingData');
}
