import { t } from './i18n'

const END = 0x06054b50
const ENTRY = 0x02014b50

/** 解開 zip（.osz 就是 zip）。回傳 路徑 → 讀取函式，用到的檔案才解壓縮。 */
export function openZip(data: ArrayBuffer): Map<string, () => Promise<Uint8Array<ArrayBuffer>>> {
  const view = new DataView(data)
  let end = data.byteLength - 22
  while (end >= 0 && view.getUint32(end, true) !== END) end--
  if (end < 0) throw new Error(t.file.notOsz)

  const files = new Map<string, () => Promise<Uint8Array<ArrayBuffer>>>()
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.byteLength || view.getUint32(at, true) !== ENTRY) throw new Error(t.file.broken)
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(new Uint8Array(data, at + 46, nameLength)).replaceAll('\\', '/')
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    if (name.endsWith('/')) continue
    files.set(name, async () => {
      const begin = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const bytes = new Uint8Array(data, begin, size)
      if (method === 0) return bytes
      if (method !== 8) throw new Error(t.file.compression(method))
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    })
  }
  return files
}
