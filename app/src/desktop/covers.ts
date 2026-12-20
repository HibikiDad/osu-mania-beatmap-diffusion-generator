const cache = new Map<string, { version: string, url: Promise<string> }>()

/** 圖片要帶權杖才能讀取，所以先下載成 blob 網址再顯示；同一個版本只下載一次。 */
export function coverUrl(key: string, version: string, load: () => Promise<string>): Promise<string> {
  const old = cache.get(key)
  if (old?.version === version) return old.url
  void old?.url.then((url) => URL.revokeObjectURL(url), () => {})
  const url = load()
  cache.set(key, { version, url })
  url.catch(() => { if (cache.get(key)?.url === url) cache.delete(key) })
  return url
}
