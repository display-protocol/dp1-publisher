/**
 * Text of a DP-1 document → value. Every surface that turns a pasted document into one that gets
 * signed reads it here, never with a bare `JSON.parse`.
 */

import { JcsTransform } from 'dp1-js'

export type DocumentJsonResult = { value: unknown } | { error: string }

/**
 * Refuses what `JSON.parse` would silently change: a repeated member name keeps only its last value,
 * an out-of-range number becomes `Infinity` (signed as `null`). DP-1 signs the RFC 8785 form, whose
 * input must be I-JSON, and dp1-js's canonicalizer is where that is enforced (ff-cli refuses the
 * same text).
 */
export function parseDocumentJson(text: string): DocumentJsonResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { error: 'Not valid JSON.' }
  }
  try {
    JcsTransform(text)
  } catch (e) {
    return { error: (e as Error).message.replace(/^dp1: /, 'Refused: ') + '.' }
  }
  return { value }
}
