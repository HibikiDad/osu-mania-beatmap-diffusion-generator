// 打包 APK：網頁 → Android 專案 → apk/ai-mania.apk
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = join(dirname(fileURLToPath(import.meta.url)), '..')
const tools = join(process.env.LOCALAPPDATA ?? '', 'Android')
const env = {
  ...process.env,
  JAVA_HOME: process.env.JAVA_HOME ?? join(tools, 'jdk-21'),
  ANDROID_HOME: process.env.ANDROID_HOME ?? join(tools, 'Sdk'),
}
for (const name of ['JAVA_HOME', 'ANDROID_HOME']) {
  if (!existsSync(env[name])) throw new Error(`找不到 ${name}：${env[name]}`)
}
const run = (command, cwd = app) => execSync(command, { cwd, env, stdio: 'inherit' })

run('npm run build')
run('npx cap sync android')
run(process.platform === 'win32' ? '.\\gradlew.bat assembleDebug' : './gradlew assembleDebug', join(app, 'android'))

const output = join(app, 'apk', 'ai-mania.apk')
mkdirSync(dirname(output), { recursive: true })
copyFileSync(join(app, 'android/app/build/outputs/apk/debug/app-debug.apk'), output)
console.log(`${output}（${(statSync(output).size / 2 ** 20).toFixed(1)} MB）`)
