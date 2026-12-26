// `fc1200-wasm/pkg` は git に入れていない (WASM のソースを秘匿している) ので、clone・worktree・CI には無い。
// 無いときだけ、型と空の本体のスタブを作る。本物の WASM が置いてあれば触らない。
// `npm ci` / `npm install` の postinstall と、CI の install 前から呼ぶ
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const path = rel => fileURLToPath(new URL(rel, import.meta.url))
const pkg = path('../../fc1200-wasm/pkg/')

if (!existsSync(`${pkg}package.json`)) {
  mkdirSync(pkg, { recursive: true })
  copyFileSync(path('../app/types/fc1200-wasm.d.ts'), `${pkg}index.d.ts`)
  writeFileSync(`${pkg}index.js`, 'module.exports = {}\n')
  writeFileSync(`${pkg}package.json`, `${JSON.stringify({ name: 'fc1200-wasm', version: '0.0.0', main: 'index.js', types: 'index.d.ts' })}\n`)
}
