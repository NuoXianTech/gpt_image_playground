
export function readLocal(key: string) {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeLocal(key: string, value: string) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch (err) {
    console.warn(`保存本地记录失败（${key}）：`, err)
  }
}
