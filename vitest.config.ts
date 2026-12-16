import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['{apps,packages,domains}/*/test/**/*.test.ts'],
  },
})
