import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import JSZip from 'jszip'
import saveAs from 'file-saver'
import {
  formatBytes,
  formatSaved,
  isAcceptedImage,
  makeId,
  toWebpName,
  uniqueZipName,
} from './utils'
import './App.css'

const MAX_SIZE_OPTIONS = [
  { value: 0, label: 'Original' },
  { value: 2560, label: '2560px' },
  { value: 1920, label: '1920px' },
  { value: 1280, label: '1280px' },
  { value: 1080, label: '1080px' },
  { value: 800, label: '800px' },
]

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      const error = new Error('Unsupported or corrupt image')
      error.code = 'LOAD_FAILED'
      reject(error)
    }
    img.src = url
  })
}

function getTargetSize(img, maxWidth, maxHeight) {
  const srcW = img.naturalWidth || img.width
  const srcH = img.naturalHeight || img.height
  let scale = 1

  if (maxWidth && srcW > maxWidth) {
    scale = Math.min(scale, maxWidth / srcW)
  }
  if (maxHeight && srcH > maxHeight) {
    scale = Math.min(scale, maxHeight / srcH)
  }

  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  }
}

async function convertToWebp(file, quality, maxWidth, maxHeight) {
  const img = await loadImage(file)
  const { width, height } = getTargetSize(img, maxWidth, maxHeight)

  if (!width || !height) {
    throw new Error('Invalid image size')
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas not supported')
  ctx.drawImage(img, 0, 0, width, height)

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (!result) {
          reject(
            new Error('Conversion failed — image may be too large, try a smaller max size'),
          )
        } else resolve(result)
      },
      'image/webp',
      quality,
    )
  })

  // Browsers without a WebP encoder (e.g. older Safari) silently return PNG.
  if (blob.type !== 'image/webp') {
    throw new Error('This browser cannot create WebP. Use Chrome, Edge or Firefox.')
  }

  return {
    blob,
    url: URL.createObjectURL(blob),
    size: blob.size,
    width,
    height,
  }
}

export default function App() {
  const [items, setItems] = useState([])
  const [quality, setQuality] = useState(0.7)
  const [maxWidth, setMaxWidth] = useState(1920)
  const [maxHeight, setMaxHeight] = useState(1080)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const qualityRef = useRef(quality)
  const maxWidthRef = useRef(maxWidth)
  const maxHeightRef = useRef(maxHeight)
  const itemsRef = useRef(items)
  const busyRef = useRef(false)
  const queueRef = useRef([])
  const fileInputRef = useRef(null)
  const [zipping, setZipping] = useState(false)

  qualityRef.current = quality
  maxWidthRef.current = maxWidth
  maxHeightRef.current = maxHeight
  itemsRef.current = items

  const readyCount = useMemo(
    () => items.filter((item) => item.status === 'ready').length,
    [items],
  )

  // Revoke every object URL when the app unmounts
  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
        if (item.webpUrl) URL.revokeObjectURL(item.webpUrl)
      })
    },
    [],
  )

  // Adds entries to the queue; files added mid-run are picked up by the running loop
  const convertEntries = useCallback(async (entries) => {
    const queued = new Set(queueRef.current.map((entry) => entry.id))
    entries.forEach((entry) => {
      if (!queued.has(entry.id)) queueRef.current.push(entry)
    })
    if (busyRef.current || !queueRef.current.length) return
    busyRef.current = true
    setBusy(true)
    setMessage('Converting images…')

    let ok = 0
    let fail = 0

    while (queueRef.current.length) {
      const { id, file } = queueRef.current.shift()
      if (!file) {
        fail += 1
        continue
      }

      setItems((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, status: 'working', error: null } : item,
        ),
      )

      try {
        const result = await convertToWebp(
          file,
          qualityRef.current,
          maxWidthRef.current,
          maxHeightRef.current,
        )
        ok += 1
        const oldUrl = itemsRef.current.find((row) => row.id === id)?.webpUrl
        if (oldUrl) URL.revokeObjectURL(oldUrl)
        setItems((prev) =>
          prev.map((row) => {
            if (row.id !== id) return row
            return {
              ...row,
              status: 'ready',
              webpUrl: result.url,
              webpSize: result.size,
              webpBlob: result.blob,
              outputWidth: result.width,
              outputHeight: result.height,
              downloaded: false,
              error: null,
            }
          }),
        )
      } catch (error) {
        fail += 1
        const staleUrl = itemsRef.current.find((row) => row.id === id)?.webpUrl
        if (staleUrl) URL.revokeObjectURL(staleUrl)
        setItems((prev) =>
          prev.map((row) =>
            row.id === id
              ? {
                  ...row,
                  status: 'error',
                  error: error?.message || 'Conversion failed',
                  previewBroken: error?.code === 'LOAD_FAILED',
                  // drop stale output so it can't end up in the ZIP
                  webpUrl: null,
                  webpBlob: null,
                  webpSize: null,
                  outputWidth: null,
                  outputHeight: null,
                }
              : row,
          ),
        )
      }
    }

    busyRef.current = false
    setBusy(false)
    if (fail && !ok) {
      setMessage(`Conversion failed for ${fail} image(s).`)
    } else if (fail) {
      setMessage(`Done: ${ok} converted, ${fail} failed.`)
    } else {
      setMessage(`Conversion complete (${ok}). Download individual files or ZIP.`)
    }
  }, [])

  const addFiles = useCallback(
    async (fileList) => {
      const incoming = Array.from(fileList || [])
      const files = incoming.filter(isAcceptedImage)

      if (!files.length) {
        setMessage(
          incoming.length
            ? 'No valid image found. Please use JPG, PNG, GIF, BMP, or WebP.'
            : 'No file selected.',
        )
        return
      }

      const next = files.map((file) => ({
        id: makeId(file),
        file,
        name: file.name,
        originalSize: file.size,
        previewUrl: URL.createObjectURL(file),
        status: 'queued',
        webpUrl: null,
        webpSize: null,
        webpBlob: null,
        downloaded: false,
        error: null,
      }))

      const skipped = incoming.length - files.length
      setItems((prev) => [...next, ...prev])
      setMessage(
        `${next.length} image(s) added${skipped ? `, ${skipped} unsupported file(s) skipped` : ''}. Converting…`,
      )
      await convertEntries(next.map(({ id, file }) => ({ id, file })))
    },
    [convertEntries],
  )

  const onDrop = useCallback(
    (event) => {
      event.preventDefault()
      setDragging(false)
      addFiles(event.dataTransfer.files)
    },
    [addFiles],
  )

  const convertAll = useCallback(async () => {
    const current = itemsRef.current
    if (!current.length || busyRef.current) return
    await convertEntries(current.map(({ id, file }) => ({ id, file })))
  }, [convertEntries])

  const downloadOne = useCallback((item) => {
    if (!item.webpBlob) return
    saveAs(item.webpBlob, toWebpName(item.name))
    setItems((prev) =>
      prev.map((row) =>
        row.id === item.id ? { ...row, downloaded: true } : row,
      ),
    )
  }, [])

  const downloadZip = useCallback(async () => {
    const ready = items.filter((item) => item.status === 'ready' && item.webpBlob)
    if (!ready.length) return

    setZipping(true)
    try {
      const zip = new JSZip()
      const used = new Set()
      ready.forEach((item) => {
        // WebP is already compressed, so STORE is much faster with the same size
        zip.file(uniqueZipName(item.name, used), item.webpBlob, {
          compression: 'STORE',
        })
      })

      const content = await zip.generateAsync({ type: 'blob' })
      saveAs(content, `webp-images-${Date.now()}.zip`)
      const readyIds = new Set(ready.map((item) => item.id))
      setItems((prev) =>
        prev.map((row) =>
          readyIds.has(row.id) ? { ...row, downloaded: true } : row,
        ),
      )
    } catch (error) {
      setMessage(`ZIP failed: ${error?.message || 'unknown error'}`)
    } finally {
      setZipping(false)
    }
  }, [items])

  const clearAll = useCallback(() => {
    if (busyRef.current) return
    itemsRef.current.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      if (item.webpUrl) URL.revokeObjectURL(item.webpUrl)
    })
    setItems([])
    setMessage('')
  }, [])

  const removeOne = useCallback((id) => {
    if (busyRef.current) return
    const target = itemsRef.current.find((item) => item.id === id)
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
    if (target?.webpUrl) URL.revokeObjectURL(target.webpUrl)
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  return (
    <main className="app">
      <header className="brand">
        <h1>
          Pix<span>Webp</span>
        </h1>
        <p>
          Upload multiple images — JPG, PNG, GIF, BMP — and convert them all to
          WebP right in your browser. No server required.
        </p>
      </header>

      <section className="toolbar">
        <div className="controls">
          <div className="quality">
            <label htmlFor="quality">
              <span>WebP quality</span>
              <span>{Math.round(quality * 100)}%</span>
            </label>
            <input
              id="quality"
              type="range"
              min="0.1"
              max="1"
              step="0.05"
              value={quality}
              onChange={(event) => setQuality(Number(event.target.value))}
              disabled={busy}
            />
          </div>
          <div className="quality">
            <label htmlFor="max-width">
              <span>Max width</span>
              <span>{maxWidth === 0 ? 'Original' : `${maxWidth}px`}</span>
            </label>
            <select
              id="max-width"
              value={maxWidth}
              onChange={(event) => setMaxWidth(Number(event.target.value))}
              disabled={busy}
            >
              {MAX_SIZE_OPTIONS.map((option) => (
                <option key={`w-${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="quality">
            <label htmlFor="max-height">
              <span>Max height</span>
              <span>{maxHeight === 0 ? 'Original' : `${maxHeight}px`}</span>
            </label>
            <select
              id="max-height"
              value={maxHeight}
              onChange={(event) => setMaxHeight(Number(event.target.value))}
              disabled={busy}
            >
              {MAX_SIZE_OPTIONS.map((option) => (
                <option key={`h-${option.value}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">
            Aspect ratio is preserved. To reduce file size, use quality 50–70%
            and set max width/height, then Re-convert. Original on both =
            full size. Animated GIFs keep only the first frame.
          </p>
        </div>

        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={convertAll}
            disabled={!items.length || busy}
          >
            {busy ? 'Converting…' : 'Re-convert'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={downloadZip}
            disabled={!readyCount || busy || zipping}
            data-testid="download-zip"
          >
            {zipping ? 'Creating ZIP…' : `Download ZIP (${readyCount})`}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={clearAll}
            disabled={!items.length || busy}
          >
            Clear
          </button>
        </div>
      </section>

      <div
        className={`dropzone${dragging ? ' active' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          // ignore leave events fired when moving over child elements
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setDragging(false)
          }
        }}
        onDrop={onDrop}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        data-testid="dropzone"
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            fileInputRef.current?.click()
          }
        }}
      >
        <div>
          <h2>Drop images here</h2>
          <p>Or click to select multiple files</p>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/bmp,image/webp,.jpg,.jpeg,.png,.gif,.bmp,.webp"
          multiple
          data-testid="file-input"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            addFiles(event.target.files)
            event.target.value = ''
          }}
        />
      </div>

      {(message || items.length > 0) && (
        <p className="status" data-testid="status">
          {items.length > 0 && (
            <>
              {items.length} image{items.length > 1 ? 's' : ''} selected
              {readyCount > 0 && (
                <>
                  {' '}
                  · <strong data-testid="ready-count">{readyCount} converted</strong>
                </>
              )}
              {message ? ' · ' : ''}
            </>
          )}
          {message}
        </p>
      )}

      <section className="grid" data-testid="grid">
        {items.map((item, index) => (
          <article
            className="item"
            key={item.id}
            data-testid="image-card"
            data-status={item.status}
            style={{ animationDelay: `${Math.min(index, 12) * 0.04}s` }}
          >
            <div className="preview">
              {item.previewBroken ? (
                <span className="preview-empty">Preview unavailable</span>
              ) : (
                <img src={item.webpUrl || item.previewUrl} alt={item.name} />
              )}
            </div>
            <div className="meta">
              <h3 title={item.name}>{item.name}</h3>
              <span
                className={`badge ${
                  item.status === 'ready'
                    ? 'ready'
                    : item.status === 'error'
                      ? 'error'
                      : 'working'
                }`}
                data-testid="badge"
              >
                {item.status === 'ready'
                  ? 'WebP ready'
                  : item.status === 'working'
                    ? 'Converting…'
                    : item.status === 'error'
                      ? item.error || 'Error'
                      : 'Queued'}
              </span>
              <div className="sizes">
                <span>Original: {formatBytes(item.originalSize)}</span>
                <span data-testid="webp-size">
                  WebP: {formatBytes(item.webpSize)}
                </span>
              </div>
              {item.status === 'ready' && (
                <div className="saved-row">
                  <span
                    className={`saved ${
                      item.webpSize < item.originalSize
                        ? 'down'
                        : item.webpSize > item.originalSize
                          ? 'up'
                          : ''
                    }`}
                  >
                    {formatSaved(item.originalSize, item.webpSize)}
                  </span>
                  {item.outputWidth ? (
                    <span className="dims">
                      {item.outputWidth}×{item.outputHeight}
                    </span>
                  ) : null}
                </div>
              )}
              <div className="row">
                <button
                  type="button"
                  className={`btn ${item.downloaded ? 'btn-downloaded' : 'btn-secondary'}`}
                  onClick={() => downloadOne(item)}
                  disabled={item.status !== 'ready'}
                  data-testid="download-one"
                  aria-label={
                    item.downloaded
                      ? `${item.name} already downloaded`
                      : `Download ${item.name}`
                  }
                >
                  {item.downloaded ? 'Downloaded' : 'Download'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => removeOne(item.id)}
                  disabled={busy}
                >
                  Remove
                </button>
              </div>
            </div>
          </article>
        ))}
      </section>
    </main>
  )
}
