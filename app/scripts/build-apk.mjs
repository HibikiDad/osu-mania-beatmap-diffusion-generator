// 打包 APK：網頁 → Android 專案 → apk/OSU-Mania-PLAYER-with-songs.apk
// 加上 --public 時不放進內建歌曲（有版權），輸出 apk/OSU-Mania-PLAYER.apk，給公開下載用。
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const isPublic = process.argv.includes('--public')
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
if (isPublic) rmSync(join(app, 'dist', 'songs'), { recursive: true, force: true })
run('npx cap sync android')
// Gradle 會沿用上一個 APK 再修改，移除的歌曲會留在檔案的空隙裡，所以每次都重新產生
for (const old of ['outputs/apk', 'intermediates/apk', 'intermediates/incremental/packageDebug']) {
  rmSync(join(app, 'android/app/build', old), { recursive: true, force: true })
}
// 不留背景程式：它會一直監看專案資料夾，讓資料夾無法改名或搬移
const gradle = process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew'
run(`${gradle} --no-daemon assembleDebug`, join(app, 'android'))

const output = join(app, 'apk', isPublic ? 'OSU-Mania-PLAYER.apk' : 'OSU-Mania-PLAYER-with-songs.apk')
mkdirSync(dirname(output), { recursive: true })
copyFileSync(join(app, 'android/app/build/outputs/apk/debug/app-debug.apk'), output)
console.log(`${output}（${(statSync(output).size / 2 ** 20).toFixed(1)} MB）`)
