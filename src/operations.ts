import { samples, showcase } from './library'
import { createDemo } from './demo'

// The public build resolves operations in memory. Its CSP also forbids network connections.
export const simulation = showcase ? createDemo(samples) : undefined
if (simulation) simulation.folders[0].mode = 'rw'

export async function operation(path: string, init?: RequestInit): Promise<Response> {
  if (showcase) {
    init?.signal?.throwIfAborted()
    const data = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    const result = simulation!.run(path, data, init?.method)
    return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } })
  }
  return fetch('/api/v1/' + path, init)
}
