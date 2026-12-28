import type { ManagedAnnouncement } from './types.ts'

export const DEFAULT_ANNOUNCEMENTS: ManagedAnnouncement[] = [{
  id: '2026-11-seedream',
  title: '支持 Gemini、Grok 和 Seedream 图像模型',
  content: '新增 Google、xAI 和字节跳动供应商，可使用 Gemini（Nano Banana）、Grok Imagine 和 Seedream 5.5 生成和编辑图片。',
  note: '在「设置 → API 配置 → 供应商类型」中选择 Google、xAI 或字节跳动\nOpenAI 兼容接口填写对应模型 ID 也可使用',
  enabled: true,
  media: { type: 'html', src: 'announcements/models-intro-3.html', aspectRatio: '2/1' },
  locales: {
    en: {
      title: 'Gemini, Grok, and Seedream image models',
      content: 'Added Google, xAI, and ByteDance providers for generating and editing images with Gemini (Nano Banana), Grok Imagine, and Seedream 5.5.',
      note: 'Choose Google, xAI, or ByteDance under “Settings → API configuration → Provider type”\nYou can also enter their model IDs with an OpenAI-compatible API',
    },
  },
}]
