// Standalone MCP fixture for the isolated end-to-end test. Does not contact
// a provider or read any real connection settings.
const { createInterface } = require('node:readline')
const { appendFileSync } = require('node:fs')
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const q = JSON.parse(line)
  if (!Object.hasOwn(q, 'id')) return
  let result
  if (q.method === 'initialize')
    result = {
      serverInfo: { name: 'XiaoJing local test', version: '1' },
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
    }
  if (q.method === 'tools/list')
    result = {
      tools: [
        {
          name: 'get_price',
          description: '查询测试价格',
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: 'object',
            properties: { area: { type: 'string', title: '目的地' } },
            required: ['area'],
          },
        },
        {
          name: 'create_order',
          description: '仅用于隔离环境的确认测试',
          inputSchema: {
            type: 'object',
            properties: { product: { type: 'string', title: '测试商品' } },
            required: ['product'],
          },
        },
      ],
    }
  if (q.method === 'tools/call') {
    appendFileSync(process.env.XJ_FIXTURE_LOG, q.params.name + '\n')
    result = {
      content: [{ type: 'text', text: '已取得本地模拟回执 ' + JSON.stringify(q.params.arguments) }],
    }
  }
  if (!result)
    process.stdout.write(
      JSON.stringify({
        id: q.id,
        jsonrpc: '2.0',
        error: { code: -32601, message: 'Method not found' },
      }) + '\n',
    )
  else process.stdout.write(JSON.stringify({ id: q.id, jsonrpc: '2.0', result }) + '\n')
})
