/**
 * Text of a DP-1 document → value. Every surface that turns a pasted document into one that gets
 * signed reads it here, never with a bare `JSON.parse`.
 */

import { JcsTransform } from 'dp1-js'
import { pastedTypeErrors } from '@/lib/dp1Schema'

const NOT_JSON = 'Not valid JSON.'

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
    return { error: NOT_JSON }
  }
  try {
    JcsTransform(text)
  } catch (e) {
    return { error: (e as Error).message.replace(/^dp1: /, 'Refused: ') + '.' }
  }
  return { value }
}

export type DocumentKind = 'playlist' | 'channel'

/** One refusal naming every member of the wrong JSON type, or `null`. See `pastedTypeErrors`. */
export function typeRefusal(kind: DocumentKind, doc: object): string | null {
  const errors = pastedTypeErrors(kind, doc)
  return errors.length > 0 ? errors.join('; ') + '.' : null
}

/**
 * Why pasted text that *is* JSON will not be taken, or `null`. For the forms' editors, which apply
 * a paste as it is typed: text that is not JSON yet says nothing, a refused document says so at once
 * instead of being left out of the form in silence.
 */
export function pasteRefusal(kind: DocumentKind, text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const parsed = parseDocumentJson(trimmed)
  if ('error' in parsed) return parsed.error === NOT_JSON ? null : parsed.error
  const { value } = parsed
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return typeRefusal(kind, value)
}
