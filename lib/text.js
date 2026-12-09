/**
 * Small, dependency-free text helpers used by the clarification gate.
 *
 * The store never needs semantic embeddings: a bounded token-set overlap is
 * enough to answer "have I seen a question like this before?" without adding a
 * model call to the hot path.
 */

/** Tokens that carry no task identity in either English or Chinese prompts. */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'so', 'to', 'of',
  'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'is', 'are', 'was',
  'be', 'been', 'it', 'its', 'this', 'that', 'these', 'those', 'i', 'we',
  'you', 'me', 'my', 'our', 'your', 'please', 'can', 'could', 'would',
  'should', 'will', 'do', 'does', 'did', 'have', 'has', 'had', 'just', 'not',
  'no', 'yes', 'help', 'let', 'lets', 'want', 'need', 'make', 'get', 'use',
  // Chinese function words and filler that appear in almost every prompt.
  '请', '帮我', '帮忙', '一下', '这个', '那个', '这些', '那些', '我们', '你们',
  '他们', '它', '的', '了', '着', '过', '吧', '呢', '吗', '啊', '和', '与',
  '及', '或', '是', '在', '把', '给', '对', '做', '弄', '搞', '搞一下', '麻烦',
])

/**
 * Normalize one phrase into a comparable token set.
 *
 * Latin text becomes lowercase word tokens; CJK text becomes overlapping
 * bigrams, which survives word segmentation differences. Tokens longer than
 * two code units are also represented by their prefix so `optimise` and
 * `optimization` still overlap.
 *
 * @param {string} value - free-form text from a user prompt, goal, or question.
 * @returns {Set<string>} normalized tokens (possibly empty).
 */
export function tokenize(value) {
  const tokens = new Set()
  if (typeof value !== 'string' || value.length === 0) return tokens
  const text = value.toLowerCase().normalize('NFKC')
  for (const run of text.matchAll(/[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g)) {
    const chunk = run[0]
    if (/^[a-z0-9]+$/.test(chunk)) {
      if (chunk.length < 2 || STOPWORDS.has(chunk)) continue
      tokens.add(chunk)
      if (chunk.length > 5) tokens.add(chunk.slice(0, 5))
      continue
    }
    // A single CJK character is too coarse; bigrams carry the phrase.
    if (chunk.length === 1) {
      if (!STOPWORDS.has(chunk)) tokens.add(chunk)
      continue
    }
    for (let index = 0; index + 1 < chunk.length; index += 1) {
      const bigram = chunk.slice(index, index + 2)
      if (STOPWORDS.has(bigram)) continue
      tokens.add(bigram)
    }
  }
  return tokens
}

/**
 * Jaccard similarity over normalized token sets, in `[0, 1]`.
 *
 * @param {string} a - first phrase.
 * @param {string} b - second phrase.
 * @returns {number} overlap of the token sets; `0` when either side is empty.
 */
export function similarity(a, b) {
  const left = tokenize(a)
  const right = tokenize(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const token of left) {
    if (right.has(token)) shared += 1
  }
  return shared / (left.size + right.size - shared)
}

/**
 * Split one JSON-encoded tool argument payload into searchable text.
 *
 * Arguments are structured; the operation is usually recognizable from the
 * command string or file path, so each string value is collected verbatim and
 * the whole payload is also available for patterns that span fields.
 *
 * @param {unknown} args - parsed tool arguments.
 * @returns {string} newline-joined string values, bounded for regex safety.
 */
export function argumentsText(args) {
  const pieces = []
  const visit = (value, depth) => {
    if (depth > 6 || pieces.length > 100) return
    if (typeof value === 'string') {
      pieces.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (value !== null && typeof value === 'object') {
      for (const item of Object.values(value)) visit(item, depth + 1)
    }
  }
  visit(args, 0)
  return pieces.join('\n').slice(0, 16_384)
}

/** One-line preview of a possibly long user-facing string. */
export function clip(value, max = 140) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** @returns {value is string} whether the value is a non-empty trimmed string. */
export function isText(value) {
  return typeof value === 'string' && value.trim().length > 0
}
