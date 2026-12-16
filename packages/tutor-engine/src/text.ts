/** Shortens on a word boundary. Never used on a question, a criterion or an answer that will be graded. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

export const sentencesOf = (text: string): string[] =>
  (text.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]?/gu) ?? []).map((s) => s.trim()).filter(Boolean)

export const firstSentences = (text: string, count: number): string => sentencesOf(text).slice(0, count).join(' ')

/** `████████░░ 4/5` */
export const levelBar = (level: number): string => `${bar(level * 2)} ${level}/5`
export const bar = (cells: number): string => '█'.repeat(cells) + '░'.repeat(10 - cells)

export function waitText(ms: number): string {
  const hours = Math.max(1, Math.ceil(ms / 3_600_000))
  if (hours < 48) return `about ${hours} hour${hours === 1 ? '' : 's'}`
  return `about ${Math.round(hours / 24)} days`
}
