import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS } from '../../types'
import { createDefaultOpenAIProfile } from '../../providers/profileConfig'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../../store/settingsSchema'
import {
  getImageEditSupport, getImageOutputOptions, getInputImageProfile, normalizeParamsForSettings, prepareAgentImageRequest,
  prepareImageRequest, resolveCliParams, resolveImageSpec,
} from './index'

describe('parameter compatibility', () => {
  it.each([
    ['google', 'gemini-3-pro-image', '8K', 'thinking_level'],
  ] as const)('保留 %s/%s 未启用的参数和分辨率候选项', (provider, model, resolution, key) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    const controls = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).controls
    expect(controls[key].visible).toBe(true)
    expect(controls[key].disabledReason).toBeTruthy()
    expect(controls.resolution.options).toContainEqual(expect.objectContaining({ value: resolution, disabledReason: '当前模型不支持此分辨率' }))
    expect(controls.watermark.visible).toBe(false)
  })

  it.each([
    ['bytedance', 'seedream-5.5', false, ['png', 'jpeg']],
    ['google', 'gemini-image', false, ['png']],
    ['xai', 'grok-imagine-image', false, ['jpeg']],
    ['sb2api-async', 'grok-imagine-image', false, ['jpeg']],
    ['custom-example', 'grok-imagine-image', false, ['png']],
    ['openai', 'grok-imagine-image', true, ['png']],
  ] as const)('按模型和透明背景列出输出格式：%s/%s，透明 %s', (provider, model, transparent_output, formats) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    const params = { ...DEFAULT_PARAMS, transparent_output }
    const options = getImageOutputOptions(DEFAULT_SETTINGS, profile, params).formatOptions
    expect(options.map((option) => option.value)).toEqual(formats)
    expect(options.every((option) => !option.disabledReason)).toBe(true)
  })

  it.each(['grok-imagine-image', 'gemini-example-image'])('画廊保留 %s 被规则禁用的透明开关，Agent 隐藏开关', (model) => {
    const profile = createDefaultOpenAIProfile({ provider: 'custom-example', model })
    const settings = normalizeSettings({ profiles: [profile], customProviders: [{
      id: profile.provider, name: 'Example', submit: { path: 'image' },
      capabilityRules: [{ params: { transparent_output: { allowed: [false] } }, reason: '当前接口仅支持不透明图片' }],
    }] })
    const gallery = resolveImageSpec(settings, profile, DEFAULT_PARAMS).controls
    const agent = resolveImageSpec(settings, profile, DEFAULT_PARAMS, { agent: true }).controls
    expect(gallery.transparent_output).toMatchObject({ visible: true, disabledReason: '当前接口仅支持不透明图片' })
    expect(agent.transparent_output.visible).toBe(false)
  })

  it.each([false, true])('复用旧任务时保留背景开关的含义：%s', (transparent_output) => {
    const params = { ...DEFAULT_PARAMS, background: undefined, transparent_output }
    expect(normalizeParamsForSettings(params, DEFAULT_SETTINGS).background).toBe(transparent_output ? 'transparent' : 'auto')
  })

  it.each(['gpt-image-2', 'seedream-5.5'])('仅在本地模式下提示背景设置入口：%s', (model) => {
    for (const method of ['api', 'local'] as const) {
      const profile = createDefaultOpenAIProfile({ model, transparentBackgroundMethod: method })
      const control = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).controls.background
      expect(control.hint).toBe(method === 'local' ? '当前基于本地后处理，可在「设置 → API 配置」中更改' : undefined)
    }
  })

  it.each(['images', 'responses'] as const)('normalizes stale Codex CLI parameters and disables their controls on %s', (apiMode) => {
    const profile = createDefaultOpenAIProfile({ codexCli: true, apiMode, imageGenerationModel: 'gpt-image-2.6-sunburst' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    const params = { ...DEFAULT_PARAMS, output_format: 'webp' as const, output_compression: 10, moderation: 'low' as const, complexity: 'high' as const, background: 'transparent' as const, transparent_output: true }
    expect(normalizeParamsForSettings(params, settings)).toMatchObject({ output_format: 'png', output_compression: null, moderation: 'auto', complexity: 'auto', transparent_output: true })
    const controls = resolveImageSpec(settings, profile, params).controls
    for (const key of ['output_format', 'output_compression', 'moderation', 'complexity'] as const) {
      expect(controls[key].disabledReason).toContain('Codex CLI')
    }
    expect(getImageOutputOptions(settings, profile, params).paramSupport.complexity).toBe(false)
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'png' }, DEFAULT_SETTINGS).maskDisabledReason).toBe('Codex CLI 不支持遮罩编辑')
    expect(getImageEditSupport({ ...profile, codexCli: false }, { ...DEFAULT_PARAMS, output_format: 'png' }, DEFAULT_SETTINGS).maskDisabledReason).toBeUndefined()
    expect(resolveImageSpec(settings, { ...profile, codexCli: false }, DEFAULT_PARAMS).controls.complexity.disabledReason).toBeUndefined()
  })

  it.each([0, 2])('sub2api 的 Grok 面板和 CLI 共用比例、分辨率与质量选项，参考图 %i 张', (inputImageCount) => {
    const profile = createDefaultOpenAIProfile({ provider: 'sb2api-async', model: 'xai/grok-imagine-image-2.0' })
    const args = { aspect_ratio: '16:9', resolution: '2K', quality: 'medium' }
    const { spec, error } = resolveCliParams(args, DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { inputImageCount })
    expect(error).toBeNull()
    expect(spec.params).toMatchObject({ ...args, output_format: 'jpeg' })
    expect(spec.controls.size.visible).toBe(false)
    expect(spec.controls.resolution.options?.map((item) => item.value)).toEqual(['1K', '2K'])
    expect(spec.controls.quality.options?.map((item) => item.value)).toEqual(['auto', 'low', 'medium'])
    expect(spec.output.inputImageLimit).toBe(5)
  })

  it('自定义编辑接口清除未映射的质量、比例和档位', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'grok-imagine-image-2.0-example' })
    const settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: profile.provider, name: 'Example', imageSize: { mode: 'aspect-ratio', ratios: ['auto', '16:9'], resolutions: ['2K'] },
        submit: { path: 'generate', body: { ratio: '$params.aspect_ratio', resolution: '$resolution.lower', quality: '$params.quality' } },
        editSubmit: { path: 'edit', body: { images: '$inputImages.dataUrls' } },
      }],
    })
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K', quality: 'medium' as const }
    expect(normalizeParamsForSettings(params, settings)).toMatchObject({ aspect_ratio: '16:9', resolution: '2K', quality: 'medium' })
    expect(normalizeParamsForSettings(params, settings, { hasInputImages: true })).toMatchObject({ aspect_ratio: undefined, resolution: undefined, quality: 'auto' })
  })

  it('Seedream 自动比例排除 4K，草稿回退到默认档位', () => {
    const profile = createDefaultOpenAIProfile({ provider: 'bytedance', model: 'seedream-5.5' })
    const params = { ...DEFAULT_PARAMS, resolution: '4K', aspect_ratio: 'auto' }
    const auto = resolveImageSpec(DEFAULT_SETTINGS, profile, params)
    expect(auto.params).toMatchObject({ size: '2K', resolution: '2K', aspect_ratio: 'auto' })
    expect(auto.controls.resolution.options?.find((item) => item.value === '4K')?.disabledReason).toBe('自动比例不支持 4K 分辨率')
    const fixed = resolveImageSpec(DEFAULT_SETTINGS, profile, { ...params, aspect_ratio: '16:9' })
    expect(fixed.error).toBeNull()
    expect(fixed.params).toMatchObject({ size: '3840x2160', resolution: '4K' })
    expect(fixed.controls.size.options?.[0]).toMatchObject({ value: 'auto', disabledReason: undefined })
    expect(fixed.controls.resolution.options?.find((item) => item.value === '4K')?.disabledReason).toBeUndefined()
  })

  it('Seedream 自动比例的默认档位受限时选择首个可用档位', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'seedream-5.5' })
    const settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{
        id: profile.provider, name: 'Example', submit: { path: 'example', body: { size: '$params.size' } },
        capabilityRules: [{ when: { aspect_ratio: 'auto' }, params: { resolution: { excluded: ['2K'] } } }],
      }],
    })
    const spec = resolveImageSpec(settings, profile, { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '4K' })
    expect(spec.controls.size.options?.[0]?.disabledReason).toBeUndefined()
    expect(spec.resolveSizeSelection({ aspect_ratio: 'auto' }, 'ratio').params).toMatchObject({ size: '1K', resolution: '1K' })
  })

  it('Seedream 仅映射比例和档位时使用原生档位，显式 imageSize 优先', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'seedream-5.5' })
    const provider = { id: profile.provider, name: 'Example', submit: { path: 'example', body: { ratio: '$params.aspect_ratio', resolution: '$params.resolution' } } }
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [provider] })
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '4K' }
    const spec = resolveImageSpec(settings, profile, params)
    expect(spec.sizePolicy.mode).toBe('aspect-ratio')
    expect(spec.controls.resolution.options?.map((item) => item.value)).toEqual(['1K', '1.5K', '2K'])
    expect(spec.params.resolution).toBe('2K')
    settings.customProviders[0].imageSize = { mode: 'aspect-ratio', ratios: ['16:9'], resolutions: ['4K'] }
    expect(resolveImageSpec(settings, profile, params).params.resolution).toBe('4K')
  })

  it('参考图规则命中时使用服务商上限，其余情况沿用模型默认上限', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'seedream-5.5-example' })
    const settings = normalizeSettings({
      activeProfileId: profile.id, profiles: [profile],
      customProviders: [{
        id: profile.provider, name: 'Example',
        submit: { path: 'example', body: { format: '$params.output_format', images: '$inputImages.dataUrls' } },
        capabilityRules: [{ when: { output_format: 'png' }, params: { input_image_count: { max: 12 } } }],
      }],
    })
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).inputImageLimit).toBe(12)
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'jpeg' }, settings).inputImageLimit).toBe(10)
  })

  it('Agent 按编辑接口实际输出的格式检查参考图数量', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example' })
    const settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: profile.provider, name: 'Example', capabilityRules: [
        { when: { output_format: ['jpeg', 'webp', 'gif', 'svg'] }, params: { input_image_count: { max: 1 } } },
        { when: { output_format: 'png' }, params: { input_image_count: { max: 3 } } },
      ],
        submit: { path: 'generate' }, editSubmit: { path: 'edit', disabledParameterValues: { output_format: ['jpeg', 'webp', 'gif', 'svg'] } },
      }],
    })
    const params = { ...DEFAULT_PARAMS, output_format: 'jpeg' as const }
    const result = prepareAgentImageRequest(settings, profile, params, 2, false)
    expect(result.params.output_format).toBe('png')
    expect(result.error).toBeNull()
    expect(prepareAgentImageRequest(settings, profile, params, 4, false).error).toContain('最多支持 3 张')
  })
  it.each([
    ['gemini-nano-banana-2.1', true],
    ['gemini-3-pro-image', false],
    ['gemini-2.5-flash-image', false],
  ])('captures supported Google controls for %s', (model, thinking) => {
    const profile = createDefaultOpenAIProfile({ provider: 'google', model })
    expect(getImageOutputOptions(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).paramSupport).toMatchObject({ thinking, complexity: false })
  })

  it.each(['gpt-image-2.5', 'gpt-image-2.6'])('uses the Responses image tool model for complexity: %s', (imageGenerationModel) => {
    const profile = createDefaultOpenAIProfile({ apiMode: 'responses', model: 'example-text-model', imageGenerationModel })
    expect(getImageOutputOptions(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).paramSupport).toMatchObject({ thinking: false, complexity: imageGenerationModel === 'gpt-image-2.6' })
  })

  it('limits OpenAI output count to 10', () => {
    const openAIProfile = createDefaultOpenAIProfile({ apiKey: 'test-key', streamImages: false })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [openAIProfile],
      activeProfileId: openAIProfile.id,
    })

    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), DEFAULT_PARAMS).limit).toBe(10)
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 12 }, settings).n).toBe(10)
  })

  it('keeps OpenAI streaming output count so the request can disable streaming', () => {
    const openAIProfile = createDefaultOpenAIProfile({ apiKey: 'test-key', streamImages: true })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [openAIProfile],
      activeProfileId: openAIProfile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 4 }, settings).n).toBe(4)
  })

  it('limits Codex CLI custom sizes to 1K while preserving auto', () => {
    const profile = createDefaultOpenAIProfile({ apiKey: 'test-key', codexCli: true })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [profile],
      activeProfileId: profile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: '2048x2048' }, settings).size).toBe('1024x1024')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: 'auto' }, settings).size).toBe('auto')
  })

  it('Codex CLI 面板与请求使用相同的像素尺寸', () => {
    const profile = createDefaultOpenAIProfile({ codexCli: true })
    const params = { ...DEFAULT_PARAMS, size: '2048x2048' }
    const spec = resolveImageSpec(DEFAULT_SETTINGS, profile, params)
    expect(spec.sizePolicy.resolutions).toEqual(['1K'])
    expect(spec.resolveSizeSelection(params).params.size).toBe(spec.params.size)
    expect(spec.sizeError(params)).toBeUndefined()
    expect(spec.controls.size.options).toContainEqual({ label: '1K 1:1', value: spec.params.size, disabledReason: undefined })
    expect(spec.output.promptSize).toBe(spec.params.size)
    expect(spec.output.requestData).not.toHaveProperty('size')
  })

  it.each(['xai', 'sb2api-async'])('%s 的 Grok 本地透明请求使用 PNG，Agent 预览沿用 JPEG', (provider) => {
    const profile = createDefaultOpenAIProfile({ provider, model: 'grok-imagine-image' })
    const spec = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { transparent: true })
    expect(spec.params).toMatchObject({ output_format: 'png', transparent_output: true })
    expect(spec.controls.output_format.options?.map((option) => option.value)).toEqual(['png'])
    const agent = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { transparent: true, agent: true })
    expect(agent.params).toMatchObject({ output_format: 'jpeg', transparent_output: false })
  })

  it('applies Codex CLI parameter limits to custom providers', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{
        id: 'custom-provider',
        name: 'Custom Provider',
        submit: { path: 'images/generations' },
      }],
      profiles: [{
        ...createDefaultOpenAIProfile(),
        provider: 'custom-provider',
        codexCli: true,
      }],
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: '2048x2048', quality: 'high', output_format: 'gif', complexity: 'high', moderation: 'low' }, settings)).toMatchObject({
      size: '1024x1024',
      quality: DEFAULT_PARAMS.quality,
      output_format: 'png',
      complexity: 'auto',
      moderation: 'auto',
    })
  })

  it.each(['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'] as const)('keeps 2.5 quality levels for %s', (model) => {
    const profile = createDefaultOpenAIProfile({ model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile] })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'xhigh' }, settings).quality).toBe('xhigh')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('max')
  })

  it.each(['vendor/gpt-image-2.5-custom', 'my-gpt-image-2.5-proxy'])('keeps 2.5 quality levels for a custom provider model %s', (model) => {
    const profile = { ...createDefaultOpenAIProfile({ model }), provider: 'custom-provider' }
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{ id: 'custom-provider', name: 'Custom Provider', submit: { path: 'images/generations' } }],
      profiles: [profile],
      activeProfileId: profile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'xhigh' }, settings).quality).toBe('xhigh')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('max')
  })

  it('falls back to high when an older image model receives a 2.5 quality level', () => {
    const profile = createDefaultOpenAIProfile({ model: 'gpt-image-2' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile] })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('high')
  })
})

describe('参考图数量限制', () => {
  it('使用选中模型、临时复用模型和 Agent 图像配置', () => {
    const main = createDefaultOpenAIProfile({ id: 'main', model: 'gpt-image-2.6-sunburst' })
    const image = createDefaultOpenAIProfile({ id: 'image', provider: 'new-api', model: 'gemini-nano-banana-3, grok-imagine-image-2.0', selectedModel: 'grok-imagine-image-2.0' })
    const settings = { ...DEFAULT_SETTINGS, profiles: [main, image], activeProfileId: main.id, reuseTaskApiProfileTemporarily: true }
    const state = { settings, appMode: 'gallery' as const, reusedTaskApiProfileId: image.id, reusedTaskApiModel: null }
    expect(getImageEditSupport(getInputImageProfile(state), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(5)
    expect(getImageEditSupport(getInputImageProfile({ ...state, reusedTaskApiModel: 'gemini-nano-banana-3' }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(14)
    expect(getImageEditSupport(getInputImageProfile({ ...state, settings: { ...settings, reuseTaskApiProfileTemporarily: false } }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(16)
    expect(getImageEditSupport(getInputImageProfile({ ...state, appMode: 'agent', settings: { ...settings, agentApiConfigMode: 'hybrid', agentTextProfileId: main.id, agentImageProfileId: image.id } }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(5)
  })

  it.each([
    ['openai', 'gpt-image-2.6-sunburst', 16],
    ['google', 'gemini-3-pro-image-preview', 14],
    ['openai', 'gemini-3.1-flash-image', 14],
    ['google', 'gemini-nano-banana-2.1', 14],
    ['google', 'gemini-nano-banana-3', 14],
    ['xai', 'grok-imagine-image-2.0', 5],
    ['openai', 'grok-imagine-2.0-example', 5],
    ['custom-example', 'grok-imagine-image-2.0', 5],
    ['bytedance', 'doubao-seedream-5-5-261028', 10],
    ['openai', 'unrecognized-model', 16],
  ])('%s / %s：上限 %i', (provider, model, limit) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    expect(getImageEditSupport(profile, DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(limit)
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, limit).error).toBeNull()
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, limit + 1).error).toContain(`最多支持 ${limit} 张`)
  })

  it('Responses 的文本模型名称不决定图像输入限制', () => {
    expect(getImageEditSupport(createDefaultOpenAIProfile({ apiMode: 'responses', model: 'gemini-3-pro-image' }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(16)
  })
})

describe('Nano Banana 3 原生能力与不支持模型拦截', () => {
  it.each(['google', 'new-api'] as const)('%s 下的 Nano Banana 3 支持原生透明背景、硬遮罩编辑与原生分层 SVG，并在 SVG 下禁用搜索、遮罩与背景', (provider) => {
    const profile = createDefaultOpenAIProfile({ provider, model: 'gemini-nano-banana-3', transparentBackgroundMethod: 'api' })
    const pngGallery = resolveImageSpec(DEFAULT_SETTINGS, profile, { ...DEFAULT_PARAMS, background: 'transparent', output_format: 'png', resolution: '8K' })
    expect(pngGallery.error).toBeNull()
    expect(pngGallery.params).toMatchObject({ background: 'transparent', transparent_output: true, output_format: 'png', resolution: '8K' })
    expect(pngGallery.output.requestBackground).toBe('transparent')
    expect(pngGallery.controls.background.visible).toBe(true)
    expect(pngGallery.controls.output_format.options?.map((option) => [option.value, option.disabledReason])).toEqual([
      ['png', undefined],
      ['svg', undefined],
    ])
    expect(getImageEditSupport(profile, DEFAULT_PARAMS, DEFAULT_SETTINGS).maskDisabledReason).toBeUndefined()
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, 1, false, undefined, true).error).toBeNull()

    const svgGallery = resolveImageSpec(DEFAULT_SETTINGS, profile, { ...DEFAULT_PARAMS, background: 'transparent', output_format: 'svg', resolution: '8K', google_search: true, image_search: true })
    expect(svgGallery.error).toBeNull()
    expect(svgGallery.params).toMatchObject({ output_format: 'svg', resolution: '8K', google_search: undefined, image_search: undefined, transparent_output: false })
    expect(svgGallery.controls.google_search.disabledReason).toBe('SVG 输出不支持搜索工具')
    expect(svgGallery.controls.image_search.disabledReason).toBe('SVG 输出不支持搜索工具')
    expect(svgGallery.controls.background.disabledReason).toBe('SVG 输出不支持背景选项')
    expect(svgGallery.controls.background.options?.map((option) => [option.value, option.label])).toEqual([
      ['auto', '自动'],
      ['transparent', '透明'],
      ['opaque', '不透明'],
    ])
    expect(svgGallery.output.maskDisabledReason).toBe('SVG 输出不支持遮罩编辑')
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, { ...DEFAULT_PARAMS, output_format: 'svg' }, 1, false, undefined, true).error).toContain('SVG 输出不支持遮罩编辑')

    const localProfile = { ...profile, transparentBackgroundMethod: 'local' as const }
    const localPng = resolveImageSpec(DEFAULT_SETTINGS, localProfile, { ...DEFAULT_PARAMS, background: 'transparent', output_format: 'png' })
    expect(localPng.output.requestBackground).toBe('opaque')
    expect(localPng.params.transparent_output).toBe(true)

    const agent = resolveImageSpec(DEFAULT_SETTINGS, profile, { ...DEFAULT_PARAMS, background: 'transparent', output_format: 'svg' }, { agent: true })
    expect(agent.params).toMatchObject({ output_format: 'png', transparent_output: false })
    expect(agent.controls.background.visible).toBe(false)
    expect(agent.controls.output_format.options?.find((option) => option.value === 'svg')?.disabledReason).toBe('Agent 模式只能输出位图格式')

    expect(resolveImageSpec(DEFAULT_SETTINGS, profile, { ...DEFAULT_PARAMS, output_format: 'gif' }, { formatPolicy: 'requested' }).error).toContain('GIF')
  })

  it('在 resolveImageSpec 入口直接拦截不受支持的旧模型与 Gemini 文本模型，同时放行 OpenAI Responses 代理文本模型', () => {
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ model: 'gpt-image-1' }), DEFAULT_PARAMS).error).toBe('仅支持 GPT Image 2 及以上图像模型')
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ provider: 'google', model: 'imagen-3.0-generate-002' }), DEFAULT_PARAMS).error).toBe('Google 已下线 Imagen 系列，请改用 Nano Banana')
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ apiMode: 'responses', model: 'gpt-6.2-sol', imageGenerationModel: 'gpt-image-1' }), DEFAULT_PARAMS).error).toBe('仅支持 GPT Image 2 及以上图像模型')
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ provider: 'google', model: 'gemini-4-hydrogen' }), DEFAULT_PARAMS).error).toBe('此模型为文本模型，不支持直接生成图像')
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ provider: 'new-api', apiMode: 'responses', model: 'gemini-4-hydrogen' }), DEFAULT_PARAMS).error).toBe('此模型为文本模型，不支持直接生成图像')
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ provider: 'openai', apiMode: 'responses', model: 'gemini-3.1-pro-preview' }), DEFAULT_PARAMS).error).toBeNull()
  })

  it('自定义服务商映射 $params.background 时，Nano Banana 3 支持背景参数与原生透明背景', () => {
    const customProvider = {
      id: 'custom-nb3',
      name: 'Custom NB3',
      submit: {
        path: 'generate',
        body: { model: '$profile.model', prompt: '$prompt', background: '$params.background' },
      },
    }
    const profile = createDefaultOpenAIProfile({ provider: 'custom-nb3', model: 'gemini-nano-banana-3', transparentBackgroundMethod: 'api' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, customProviders: [customProvider], profiles: [profile], activeProfileId: profile.id })
    const resolved = resolveImageSpec(settings, profile, { ...DEFAULT_PARAMS, background: 'transparent' })
    expect(resolved.error).toBeNull()
    expect(resolved.controls.background.visible).toBe(true)
    expect(resolved.controls.background.disabledReason).toBeUndefined()
    expect(resolved.output.requestBackground).toBe('transparent')
  })

  it('OpenAI 兼容接口的 Nano Banana 3 不开放遮罩与 SVG，旧版 Seedream 仍识别为 seedream 家族并拦截提交', () => {
    const compatNb3 = createDefaultOpenAIProfile({ model: 'gemini-nano-banana-3' })
    const compatSpec = resolveImageSpec(DEFAULT_SETTINGS, compatNb3, { ...DEFAULT_PARAMS, output_format: 'svg' }, { formatPolicy: 'requested' })
    expect(compatSpec.output.maskDisabledReason).toBe('当前模型不支持遮罩编辑')
    expect(compatSpec.output.formatOptions.map((option) => option.value)).toEqual(['png'])
    expect(compatSpec.error).toContain('SVG')

    const legacySeedream = createDefaultOpenAIProfile({ model: 'doubao-seedream-4-0' })
    const legacySpec = resolveImageSpec(DEFAULT_SETTINGS, legacySeedream, DEFAULT_PARAMS)
    expect(legacySpec.output.family).toBe('seedream')
    expect(legacySpec.output.sizeMode).toBe('seedream')
    expect(legacySpec.error).toBe('仅支持 Seedream 5.5 及以上模型')
  })

})
