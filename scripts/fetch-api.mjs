// Prépare l'API Laravel (dash4-api) pour le serveur local dans build/api : code, dépendances sans les outils
// de développement, sans tests ni .env. DASH4_API_REF : branche ou tag (main par défaut). Demande PHP 8.4 et Composer.
import { execSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ref = process.env.DASH4_API_REF || 'main'
const repo = process.env.DASH4_API_REPO || 'https://github.com/desmond8500/dash4-api.git'
const work = join('.cache', 'dash4-api')
const out = join('build', 'api')
const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' })

rmSync(work, { recursive: true, force: true })
sh(`git clone --depth 1 --branch ${ref} ${repo} ${work}`)
sh('composer install --no-dev --optimize-autoloader --no-interaction --no-progress --no-scripts', work)
const commit = execSync('git rev-parse --short HEAD', { cwd: work }).toString().trim()

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const skip = new Set(['.git', '.github', 'tests', 'node_modules', '.env', 'storage', 'docker-compose.yml', 'phpunit.xml'])
for (const entry of execSync('ls -A', { cwd: work }).toString().split('\n').filter(Boolean)) {
  if (!skip.has(entry)) cpSync(join(work, entry), join(out, entry), { recursive: true })
}
for (const d of ['app/private', 'app/public', 'framework/cache/data', 'framework/sessions', 'framework/views', 'logs']) {
  mkdirSync(join(out, 'storage', d), { recursive: true })
}
rmSync(join(out, 'bootstrap', 'cache'), { recursive: true, force: true })
mkdirSync(join(out, 'bootstrap', 'cache'), { recursive: true })
if (!existsSync(join(out, 'vendor', 'autoload.php'))) throw new Error('vendor/ absent : composer install a échoué')
writeFileSync(join(out, '.dash4-build'), `dash4-api ${ref} ${commit}\n`)
console.log(`dash4-api ${commit} → ${out}`)
