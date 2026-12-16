/** Bump when the rules change: stored keys must then be rebuilt. */
export const TERM_POLICY = 'term-v1'

const APOSTROPHES = /(?<=\p{L})['’](?=\p{L})/gu
const DROPPED = /["'`“”‘’«»()[\]{},;:!?]/gu
/** Only between words, so `C--` is not folded into `C`. */
const JOINERS = /(?<=[\p{L}\p{N}])[-‐‑‒–—_]+(?=[\p{L}\p{N}])/gu

/**
 * Lookup key for a label. Folds case, spacing and punctuation but keeps operators, so `C`, `C++` and `C#`
 * stay distinct. A lone letter keeps its case because it is usually a symbol, as in `C` or `R`.
 */
export function normalizeTerm(label: string): string {
  const words = label
    .normalize('NFKC')
    .replaceAll('♯', '#')
    .replace(APOSTROPHES, '')
    .replace(DROPPED, ' ')
    .replace(JOINERS, ' ')
    .split(/\s+/u)
    // A final dot ends a sentence. A leading or inner one is part of a name, as in `.NET` or `Node.js`.
    .map((word) => word.replace(/\.+$/u, ''))
    .filter((word) => word !== '' && !/^[-‐‑‒–—_]+$/u.test(word))
  return words
    .map((word) => {
      const isSymbol = /^\p{L}$/u.test(word) && !(words.length > 1 && /^[AI]$/u.test(word))
      return isSymbol ? word : word.toLowerCase()
    })
    .join(' ')
}

export function slugify(label: string): string {
  const slug = normalizeTerm(label)
    .toLowerCase()
    .replaceAll('+', ' plus ')
    .replaceAll('#', ' sharp ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
  return slug || 'concept'
}
