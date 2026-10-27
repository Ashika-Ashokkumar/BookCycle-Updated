/**
 * BookCycle Recommendation Engine
 * Term Frequency - Inverse Document Frequency (TF-IDF) + Cosine Similarity
 *
 * Implements a standalone, plain JavaScript content-based recommendation
 * system for matching student material search queries with available
 * educational listings in BookCycle.
 */

/**
 * Standard set of common English stop words.
 * Filtering these out improves search relevance by focusing on domain-specific
 * academic and material keywords.
 */
export const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during',
  'each', 'few', 'for', 'from', 'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'just', 'me', 'more', 'most', 'my', 'myself',
  'no', 'nor', 'not', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'ourselves', 'out', 'over', 'own',
  's', 'same', 'she', 'should', 'so', 'some', 'such',
  't', 'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'very',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would',
  'you', 'your', 'yours', 'yourself', 'yourselves',
]);

/**
 * Tokenizes arbitrary input text into clean lowercase word tokens.
 *
 * Steps:
 * 1. Convert to lowercase.
 * 2. Replace punctuation with spaces to avoid concatenating words.
 * 3. Split by whitespace.
 * 4. Filter out empty tokens and English stop words.
 *
 * @param {string} text - Raw input text.
 * @returns {string[]} Array of normalized tokens.
 */
export function tokenizeText(text) {
  if (!text || typeof text !== 'string') {
    return [];
  }

  // Replace punctuation and special characters with whitespace
  const cleaned = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');

  // Split on whitespace into individual tokens
  const rawTokens = cleaned.trim().split(/\s+/);

  // Remove empty strings and stop words
  return rawTokens.filter((token) => token.length > 0 && !STOP_WORDS.has(token));
}

/**
 * Combines relevant semantic fields from a material object into a single searchable string.
 *
 * Included fields:
 * - title
 * - category
 * - subject
 * - condition
 * - description
 * - purpose
 *
 * Excluded fields: id, city, area, status, quantity (location/status are handled separately).
 *
 * @param {Object} material - BookCycle material item.
 * @returns {string} Combined text representation.
 */
export function createDocumentText(material) {
  if (!material || typeof material !== 'object') {
    return '';
  }

  const fields = [
    material.title,
    material.category,
    material.subject,
    material.condition,
    material.description,
    material.purpose,
  ];

  return fields
    .filter((field) => field !== null && field !== undefined && String(field).trim().length > 0)
    .map((field) => String(field).trim())
    .join(' ');
}

/**
 * Calculates normalized Term Frequency (TF) for a token list.
 *
 * Formula:
 * TF(t) = count(t) / totalTokens
 *
 * @param {string[]} tokens - Array of tokenized words.
 * @returns {Object.<string, number>} Map of term to normalized TF score.
 */
export function calculateTermFrequency(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return {};
  }

  const counts = {};
  for (const token of tokens) {
    counts[token] = (counts[token] || 0) + 1;
  }

  const totalTokens = tokens.length;
  const tf = {};
  for (const [term, count] of Object.entries(counts)) {
    tf[term] = count / totalTokens;
  }

  return tf;
}

/**
 * Computes Inverse Document Frequency (IDF) across a collection of documents.
 *
 * Smooth formulation:
 * IDF(t) = ln((N + 1) / (documentFrequency(t) + 1)) + 1
 *
 * where:
 * - N = total number of documents in collection
 * - documentFrequency(t) = number of documents containing term t
 *
 * This formulation ensures:
 * - Numerical stability with no division by zero.
 * - Non-zero IDF values even for terms present across all documents.
 *
 * @param {Array<Object|string[]|string>} documents - Array of material objects, token arrays, or text strings.
 * @returns {Object.<string, number>} Map of term to IDF score.
 */
export function calculateIDF(documents) {
  if (!Array.isArray(documents) || documents.length === 0) {
    return {};
  }

  const N = documents.length;
  const docFrequencies = {};

  for (const doc of documents) {
    let tokens = [];
    if (Array.isArray(doc)) {
      tokens = doc;
    } else if (typeof doc === 'string') {
      tokens = tokenizeText(doc);
    } else if (doc && typeof doc === 'object') {
      tokens = tokenizeText(createDocumentText(doc));
    }

    const uniqueTerms = new Set(tokens);
    for (const term of uniqueTerms) {
      if (term) {
        docFrequencies[term] = (docFrequencies[term] || 0) + 1;
      }
    }
  }

  const idf = {};
  // Sort terms alphabetically for deterministic output
  const sortedTerms = Object.keys(docFrequencies).sort();
  for (const term of sortedTerms) {
    const df = docFrequencies[term];
    idf[term] = Math.log((N + 1) / (df + 1)) + 1;
  }

  return idf;
}

/**
 * Creates a TF-IDF weight vector for a given document or query.
 *
 * Formula:
 * TF-IDF(t) = TF(t) × IDF(t)
 *
 * Unknown query terms not found in the model IDF are safely omitted (weight = 0).
 *
 * @param {string[]|string} tokens - Array of tokens or raw text.
 * @param {Object.<string, number>} idf - Precomputed IDF values from corpus.
 * @returns {Object.<string, number>} Sparse vector mapping term to TF-IDF weight.
 */
export function createTfIdfVector(tokens, idf) {
  if (!tokens || !idf || typeof idf !== 'object') {
    return {};
  }

  const tokenList = Array.isArray(tokens)
    ? tokens
    : typeof tokens === 'string'
      ? tokenizeText(tokens)
      : [];

  if (tokenList.length === 0) {
    return {};
  }

  const tf = calculateTermFrequency(tokenList);
  const vector = {};

  for (const [term, tfVal] of Object.entries(tf)) {
    const idfVal = idf[term];
    if (typeof idfVal === 'number' && idfVal > 0) {
      vector[term] = tfVal * idfVal;
    }
  }

  return vector;
}

/**
 * Calculates Cosine Similarity between two non-negative vectors.
 *
 * Formula:
 * cosine similarity = (A · B) / (||A|| × ||B||)
 *
 * Supports both sparse object vectors ({ [term]: number }) and dense arrays.
 *
 * @param {Object|number[]} vectorA - First vector.
 * @param {Object|number[]} vectorB - Second vector.
 * @returns {number} Cosine similarity score bounded between 0 and 1.
 */
export function calculateCosineSimilarity(vectorA, vectorB) {
  if (!vectorA || !vectorB) {
    return 0;
  }

  // Unwrap vector property if wrapped in an object
  const vecA = vectorA.vector ? vectorA.vector : vectorA;
  const vecB = vectorB.vector ? vectorB.vector : vectorB;

  // Handle dense Array representation
  if (Array.isArray(vecA) && Array.isArray(vecB)) {
    if (vecA.length === 0 || vecB.length === 0) {
      return 0;
    }
    const len = Math.min(vecA.length, vecB.length);
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < len; i++) {
      const valA = Number(vecA[i]) || 0;
      const valB = Number(vecB[i]) || 0;
      dotProduct += valA * valB;
      normA += valA * valA;
      normB += valB * valB;
    }
    for (let i = len; i < vecA.length; i++) {
      const valA = Number(vecA[i]) || 0;
      normA += valA * valA;
    }
    for (let i = len; i < vecB.length; i++) {
      const valB = Number(vecB[i]) || 0;
      normB += valB * valB;
    }

    const magA = Math.sqrt(normA);
    const magB = Math.sqrt(normB);
    if (magA === 0 || magB === 0 || isNaN(magA) || isNaN(magB)) {
      return 0;
    }
    const similarity = dotProduct / (magA * magB);
    if (isNaN(similarity) || !isFinite(similarity)) {
      return 0;
    }
    return Math.max(0, Math.min(1, similarity));
  }

  // Handle sparse Object representation
  if (typeof vecA === 'object' && typeof vecB === 'object') {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (const val of Object.values(vecA)) {
      const num = Number(val) || 0;
      normA += num * num;
    }

    for (const val of Object.values(vecB)) {
      const num = Number(val) || 0;
      normB += num * num;
    }

    const magA = Math.sqrt(normA);
    const magB = Math.sqrt(normB);
    if (magA === 0 || magB === 0 || isNaN(magA) || isNaN(magB)) {
      return 0;
    }

    // Compute dot product iterating through the smaller key set for efficiency
    const keysA = Object.keys(vecA);
    const keysB = Object.keys(vecB);
    const [iterateKeys, lookupObj, otherObj] =
      keysA.length <= keysB.length
        ? [keysA, vecB, vecA]
        : [keysB, vecA, vecB];

    for (const key of iterateKeys) {
      if (lookupObj[key] !== undefined) {
        dotProduct += (Number(otherObj[key]) || 0) * (Number(lookupObj[key]) || 0);
      }
    }

    const similarity = dotProduct / (magA * magB);
    if (isNaN(similarity) || !isFinite(similarity)) {
      return 0;
    }
    return Math.max(0, Math.min(1, similarity));
  }

  return 0;
}

/**
 * Builds a reusable, deterministic TF-IDF model from an array of material records.
 *
 * @param {Array<Object>} materials - Array of educational material objects.
 * @returns {Object} Reusable TF-IDF model containing vocabulary, IDF values, document vectors, and materials.
 */
export function buildTfIdfModel(materials) {
  if (!Array.isArray(materials) || materials.length === 0) {
    return {
      vocabulary: [],
      idf: {},
      idfValues: {},
      documentVectors: [],
      materials: [],
      originalMaterials: [],
    };
  }

  // Tokenize each material deterministically
  const tokenizedDocs = materials.map((material) => {
    const text = createDocumentText(material);
    return tokenizeText(text);
  });

  // Calculate global corpus IDF
  const idf = calculateIDF(tokenizedDocs);
  const vocabulary = Object.keys(idf).sort();

  // Pre-calculate TF-IDF vectors for each material
  const documentVectors = tokenizedDocs.map((tokens) => createTfIdfVector(tokens, idf));

  return {
    vocabulary,
    idf,
    idfValues: idf,
    documentVectors,
    materials: [...materials],
    originalMaterials: [...materials],
  };
}

/**
 * Searches and ranks materials in the model against a user query string.
 *
 * @param {string} query - User search query.
 * @param {Object} model - Precomputed model from buildTfIdfModel.
 * @param {Object} [options={}] - Search configuration.
 * @param {number} [options.topK] - Maximum number of results to return.
 * @param {boolean} [options.includeZero=false] - If true, returns all items including 0 similarity.
 * @returns {Array<{material: Object, score: number}>} Ranked recommendation list.
 */
export function searchMaterials(query, model, options = {}) {
  if (!model || !Array.isArray(model.materials) || model.materials.length === 0) {
    return [];
  }

  if (!query || typeof query !== 'string' || query.trim().length === 0) {
    return [];
  }

  const queryTokens = tokenizeText(query);
  if (queryTokens.length === 0) {
    return [];
  }

  const idf = model.idf || model.idfValues || {};
  const queryVector = createTfIdfVector(queryTokens, idf);

  const materials = model.materials || model.originalMaterials || [];
  const docVectors = model.documentVectors || [];

  const results = [];
  const includeZero = Boolean(options.includeZero || options.all || options.includeAll);

  for (let i = 0; i < materials.length; i++) {
    const material = materials[i];
    const docVector = docVectors[i] || {};
    const score = calculateCosineSimilarity(queryVector, docVector);

    if (score > 0 || includeZero) {
      results.push({
        material,
        score,
      });
    }
  }

  // Sort results:
  // 1. Highest similarity score first.
  // 2. Deterministic tie-break by material title alphabetically.
  // 3. Deterministic tie-break by material ID alphabetically.
  results.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-9) {
      return b.score - a.score;
    }
    const titleA = a.material && a.material.title ? String(a.material.title) : '';
    const titleB = b.material && b.material.title ? String(b.material.title) : '';
    const titleCompare = titleA.localeCompare(titleB);
    if (titleCompare !== 0) {
      return titleCompare;
    }
    const idA = a.material && a.material.id ? String(a.material.id) : '';
    const idB = b.material && b.material.id ? String(b.material.id) : '';
    return idA.localeCompare(idB);
  });

  if (typeof options.topK === 'number' && options.topK > 0) {
    return results.slice(0, options.topK);
  }

  return results;
}

/**
 * Convenience function to recommend materials directly from a collection or prebuilt model.
 *
 * @param {string} query - User search query.
 * @param {Array<Object>|Object} materialsOrModel - Materials array or pre-built model.
 * @param {Object} [options={}] - Search options (e.g. topK).
 * @returns {Array<{material: Object, score: number}>} Ranked recommendations.
 */
export function recommendMaterials(query, materialsOrModel, options = {}) {
  if (!materialsOrModel) {
    return [];
  }

  // If already a prebuilt TF-IDF model
  if (materialsOrModel.documentVectors && materialsOrModel.materials) {
    return searchMaterials(query, materialsOrModel, options);
  }

  if (!Array.isArray(materialsOrModel) || materialsOrModel.length === 0) {
    return [];
  }

  const model = buildTfIdfModel(materialsOrModel);
  return searchMaterials(query, model, options);
}
