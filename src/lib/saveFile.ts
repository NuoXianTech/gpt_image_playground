import { throwIfAborted } from './serverSentEvents'

export interface SaveOptions {
  signal?: AbortSignal
}

export async function saveFile(data: Blob | Uint8Array, fileName: string, opts?: SaveOptions): Promise<string> {
  throwIfAborted(opts?.signal)
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart])
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  try {
    a.click()
  } finally {
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return fileName
}
