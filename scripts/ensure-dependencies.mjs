import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const resolveModule = createRequire(import.meta.url).resolve
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const manifest = readJson(join(root, 'package.json'))
const lock = readJson(join(root, 'package-lock.json'))
const packages = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })

function installed(name) {
  const path = join(root, 'node_modules', name)
  try {
    const info = readJson(join(path, 'package.json'))
    if (info.version !== lock.packages['node_modules/' + name]?.version) return false
    if (info.main) resolveModule(join(path, info.main))
    return true
  } catch {
    return false
  }
}

const outdated = packages.filter(name => !installed(name))
if (outdated.length) {
  const npm = process.env.npm_execpath
  if (!npm) {
    console.error('请在项目目录运行 npm ci，再启动应用。')
    process.exit(1)
  }
  console.log('正在按 package-lock.json 安装依赖（缺少或版本不匹配：' + outdated.join('、') + '）。')
  const result = spawnSync(process.execPath, [npm, 'ci', '--include=dev'], { cwd: root, stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    if (result.error) console.error(result.error.message)
    console.error('依赖安装失败。请检查上面的 npm 错误，修复后在项目目录重新运行 npm ci。')
    process.exit(result.status || 1)
  }
}
