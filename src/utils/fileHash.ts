export async function fileHash(text: string): Promise<string> {
  const data = new TextEncoder().encode(text.replace(/^\uFEFF/, '').replace(/\r/g, ''))
  const buf = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(buf), byte => byte.toString(16).padStart(2, '0')).join('')
}
