import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib'

import ui from '@nuxt/ui/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'

import { icons } from './src/icons.ts'
import { theme } from './src/theme.ts'

// 仅对文本型构建产物预生成 .br 与 .gz（兼容非 HTTPS 局域网直连的 gzip 协商），跳过已压缩图片并仅在体积确实变小时落盘
const PRECOMPRESS_EXTENSIONS = new Set(['.js', '.css', '.html', '.svg'])

function precompressDirectory(dir: string): void {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      precompressDirectory(fullPath)
      continue
    }
    if (!entry.isFile() || !PRECOMPRESS_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
    const raw = readFileSync(fullPath)
    if (raw.length === 0) continue
    const brotli = brotliCompressSync(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    })
    if (brotli.length < raw.length) {
      writeFileSync(`${fullPath}.br`, brotli)
    }
    const gzip = gzipSync(raw, { level: 9 })
    if (gzip.length < raw.length) {
      writeFileSync(`${fullPath}.gz`, gzip)
    }
  }
}

function staticPrecompressPlugin(): Plugin {
  let outDir = ''
  return {
    name: 'kioku-static-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      if (outDir) precompressDirectory(outDir)
    },
  }
}

// 开发时把 /v1 转给本机后端；生产环境由后端直接托管构建产物，同源访问
export default defineConfig(({ command, mode }) => ({
  plugins: [
    vue(),
    ui({
      ui: theme,
      // 界面用到的图标全部打进产物，运行时不向 Iconify 公共接口请求
      icon: { clientBundle: { icons: Object.values(icons) } },
    }),
    ...(command === 'build' && mode !== 'typecheck' ? [staticPrecompressPlugin()] : []),
  ],
  resolve: {
    // 所有 import 'zod'（包括 contracts 里的）都换成 src/zod.ts：它先关掉 zod 的 eval 试探再交出 zod。
    // 只在入口最先导入它不够：打包后 zod 与 contracts 落在入口要先加载的共享分块里，会比入口里的设置先执行
    alias: [
      { find: /^zod$/, replacement: fileURLToPath(new URL('./src/zod.ts', import.meta.url)) },
    ],
  },
  server: {
    proxy: {
      '/v1': 'http://localhost:18920',
    },
  },
}))
