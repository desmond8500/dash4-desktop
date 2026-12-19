// Construit dash4-web pour Dash4 Desktop (API sur la même origine : VITE_API_URL=/api) dans build/web.
// DASH4_WEB_REF : branche ou tag de dash4-web (main par défaut).
import { execSync } from 'node:child_process'
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ref = process.env.DASH4_WEB_REF || 'main'
const repo = process.env.DASH4_WEB_REPO || 'https://github.com/desmond8500/dash4-web.git'
const work = join('.cache', 'dash4-web')
const out = join('build', 'web')
const sh = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, VITE_API_URL: '/api' } })

rmSync(work, { recursive: true, force: true })
sh(`git clone --depth 1 --branch ${ref} ${repo} ${work}`)
sh('npm install --no-audit --no-fund', work)
// Comme sur Netlify : toujours la dernière version de @dash4/shared
sh('npm install --no-save --no-audit --no-fund github:desmond8500/dash4-shared#main', work)
sh('npm run build', work)
if (!existsSync(join(work, 'dist', 'index.html'))) throw new Error('Build de dash4-web sans index.html')
rmSync(out, { recursive: true, force: true })
cpSync(join(work, 'dist'), out, { recursive: true })
const commit = execSync('git rev-parse --short HEAD', { cwd: work }).toString().trim()
writeFileSync(join(out, '.dash4-build'), `dash4-web ${ref} ${commit}\n`)
console.log(`dash4-web ${commit} → ${out}`)
