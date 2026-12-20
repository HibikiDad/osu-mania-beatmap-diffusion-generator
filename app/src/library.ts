import type { Song } from './app'
import { t } from './i18n'
import type { ImportedSong } from './osz'

/** 匯入的歌曲存在瀏覽器的 IndexedDB。不能使用時（例如直接開啟下載的 HTML）只保留到關閉頁面。 */
const memory = new Map<string, ImportedSong>()
let database: Promise<IDBDatabase | null> | null = null

const openDatabase = (): Promise<IDBDatabase | null> => database ??= new Promise((resolve) => {
  try {
    const request = indexedDB.open('mania-library', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('songs')
      request.result.createObjectStore('files')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
  } catch {
    resolve(null)
  }
})

const result = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const finished = (transaction: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  transaction.oncomplete = () => resolve()
  transaction.onerror = transaction.onabort = () => reject(transaction.error)
})

/** 只放在記憶體，同時只留一首。電腦版預覽用。 */
export function keepOnly(item: ImportedSong): void {
  memory.clear()
  memory.set(item.song.id, item)
}

/** 回傳是否真的存進手機；false 代表關閉頁面後就會消失。 */
export async function saveSong(item: ImportedSong): Promise<boolean> {
  const db = await openDatabase()
  if (db) {
    try {
      const transaction = db.transaction(['songs', 'files'], 'readwrite')
      transaction.objectStore('songs').put(item.song, item.song.id)
      transaction.objectStore('files').put(item.files, item.song.id)
      await finished(transaction)
      memory.delete(item.song.id)
      return true
    } catch (error) {
      console.warn('無法存進手機', error)
    }
  }
  memory.set(item.song.id, item)
  return false
}

export async function listSongs(): Promise<Song[]> {
  const db = await openDatabase()
  const saved: Song[] = db ? await result(db.transaction('songs').objectStore('songs').getAll()) : []
  const unsaved = [...memory.values()].map((item) => item.song)
  return [...unsaved, ...saved.filter((song) => !memory.has(song.id))]
}

export async function deleteSong(id: string): Promise<void> {
  memory.delete(id)
  const db = await openDatabase()
  if (!db) return
  const transaction = db.transaction(['songs', 'files'], 'readwrite')
  transaction.objectStore('songs').delete(id)
  transaction.objectStore('files').delete(id)
  await finished(transaction)
}

/** 讀取歌曲的音樂或譜面，不論是內建的還是匯入的。 */
export async function loadFile(song: Song, file: string): Promise<ArrayBuffer> {
  if (!song.imported) {
    const response = await fetch(`/songs/${song.id}/${encodeURIComponent(file)}`)
    if (!response.ok) throw new Error(t.file.download(file, response.status))
    return response.arrayBuffer()
  }
  const db = await openDatabase()
  const files: ImportedSong['files'] | undefined = memory.get(song.id)?.files
    ?? (db ? await result(db.transaction('files').objectStore('files').get(song.id)) : undefined)
  if (!files?.[file]) throw new Error(t.file.missing)
  return files[file].arrayBuffer()
}
