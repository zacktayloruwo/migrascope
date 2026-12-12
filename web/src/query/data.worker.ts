// The Web Worker side of DataStore (loader.ts): runs the Engine off the
// page's thread and answers each request by id.

import { Engine, type ListsRequest, type ListsResult, type ViewRequest, type ViewResult } from './engine'

export type WorkerRequest =
  | { id: number; kind: 'fetch'; url: string }
  | { id: number; kind: 'lists'; req: ListsRequest }
  | { id: number; kind: 'view'; req: ViewRequest }

export type WorkerResponse =
  | { id: number; ok: true; result: ListsResult | ViewResult | null }
  | { id: number; ok: false; error: string }

const engine = new Engine()

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const r = e.data
  let msg: WorkerResponse
  try {
    const result = r.kind === 'fetch' ? (await engine.fetch(r.url), null)
      : r.kind === 'lists' ? await engine.lists(r.req)
      : await engine.view(r.req)
    msg = { id: r.id, ok: true, result }
  } catch (err) {
    msg = { id: r.id, ok: false, error: String((err as Error)?.message ?? err) }
  }
  ;(self as unknown as Worker).postMessage(msg)
}
