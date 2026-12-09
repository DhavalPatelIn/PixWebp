export function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatSaved(originalSize, webpSize) {
  if (!originalSize || webpSize == null) return null
  const diff = originalSize - webpSize
  const percent = Math.round((diff / originalSize) * 100)
  if (percent > 0) return `${percent}% smaller`
  if (percent < 0) return `${Math.abs(percent)}% larger`
  return 'same size'
}

export function toWebpName(name) {
  const base = name.replace(/\.[^.]+$/, '') || 'image'
  return `${base}.webp`
}

export function uniqueZipName(name, used) {
  let candidate = toWebpName(name)
  if (!used.has(candidate)) {
    used.add(candidate)
    return candidate
  }

  const base = candidate.replace(/\.webp$/i, '')
  let i = 2
  while (used.has(`${base}-${i}.webp`)) i += 1
  candidate = `${base}-${i}.webp`
  used.add(candidate)
  return candidate
}

export function isAcceptedImage(file) {
  const accepted = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/bmp',
    'image/webp',
  ]
  if (accepted.includes(file.type)) return true
  return /\.(jpe?g|png|gif|bmp|webp)$/i.test(file.name || '')
}

export function makeId(file) {
  const random =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`
  return `${file.name}-${file.size}-${file.lastModified}-${random}`
}
