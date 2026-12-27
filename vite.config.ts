import { defineConfig } from 'vite'
export default defineConfig({
  server: { proxy: { '/api': 'http://127.0.0.1:3981' } },
  build: {
    target: 'es2022',
    sourcemap: false,
    reportCompressedSize: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'runtime', test: /node_modules\/(react|react-dom|scheduler)\//, priority: 20 },
            { name: 'icons', test: /node_modules\/lucide-react\//, priority: 15 },
            {
              name: 'markdown',
              test: /node_modules\/(react-markdown|remark-|rehype-|unified|mdast-|hast-|micromark|unist-|katex)/,
              priority: 10,
            },
            { name: 'formats', test: /node_modules\/(zod|fflate)\// },
          ],
        },
      },
    },
  },
})
