import { readWorkbook } from './xlsx.reader'

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await readWorkbook(data))
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  }
}
