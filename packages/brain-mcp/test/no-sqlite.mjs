// Loaded with --import before the shim. Any path to the database, direct or through a package, stops the process.
import { registerHooks } from 'node:module'

const FORBIDDEN = /sqlite|@agora\/(brain-core|tutor-engine|provider-runtime|daemon)|better-sqlite|\/db\//i

registerHooks({
  resolve(specifier, context, next) {
    if (FORBIDDEN.test(specifier)) {
      process.stderr.write(`no-sqlite: refused ${specifier}\n`)
      process.exit(97)
    }
    return next(specifier, context)
  },
})
