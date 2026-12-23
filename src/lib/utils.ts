import { slugify as dp1Slugify } from "dp1-js"
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * dp1-js `slugify` (accents folded: "Amélie" → "amelie"), with '' where it refuses a string that
 * holds nothing sluggable, so callers can fall back to their own base.
 */
export function slugify(s: string): string {
  try {
    return dp1Slugify(s)
  } catch {
    return ''
  }
}

/**
 * Generate a slug from title and UUID
 * If userSlug is provided, use it after slugification
 * Otherwise, generate from title + first 8 chars of UUID
 */
export function generateSlug(title: string, id: string, userSlug?: string): string {
  if (userSlug?.trim()) {
    const slugified = slugify(userSlug)
    if (slugified) return slugified
  }

  const base = slugify(title) || 'playlist'
  // The id suffix is what makes the auto slug collision-resistant in the feed's
  // global slug namespace. When there's no id yet (e.g. a bare fixture), fall
  // back to the base alone rather than emitting a trailing-hyphen slug.
  const shortId = id ? id.slice(0, 8) : ''
  return shortId ? `${base}-${shortId}` : base
}

/**
 * Generate slug for channels
 */
export function generateChannelSlug(title: string, id: string, userSlug?: string): string {
  if (userSlug?.trim()) {
    const slugified = slugify(userSlug)
    if (slugified) return slugified
  }
  
  const base = slugify(title) || 'channel'
  const shortId = id.slice(0, 8)
  return `${base}-${shortId}`
}


/**
 * Truncate Ethereum address for display
 */
export function truncateAddress(address: string): string {
  if (!address) return ''
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}
