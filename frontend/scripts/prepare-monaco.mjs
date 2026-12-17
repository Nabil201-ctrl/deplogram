import { cpSync, copyFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

// The loader requests additional language modules and workers relative to /vs.
const require = createRequire(import.meta.url)
const source = dirname(require.resolve("monaco-editor/package.json"))
const output = join(process.cwd(), "public/vendor/monaco")
cpSync(join(source, "min/vs"), join(output, "vs"), { recursive: true })
copyFileSync(join(source, "LICENSE"), join(output, "LICENSE"))
