import type { ApiProfile, ManagedChannel, ManagedModel } from '../types'
import { normalizeApiProfile } from '../providers/profileConfig'

export function createChannelProfile(channel?: ManagedChannel | null, models: ManagedModel[] = []) {
  const modelIds = models.filter((model) => model.channelId === channel?.id).map((model) => model.modelId).join(', ')
  const profile = normalizeApiProfile({
    id: channel?.id ?? 'channel-draft', name: channel?.name ?? '', provider: channel?.provider ?? 'openai',
    baseUrl: channel?.baseUrl ?? 'https://api.openai.com/v1', apiKey: '',
    model: modelIds,
    ...channel?.settings, apiProxy: false,
  })
  return { ...profile, name: channel?.name ?? '', model: modelIds }
}

export function channelRequestBody(profile: ApiProfile, enabled: boolean) {
  return {
    name: profile.name, provider: profile.provider, baseUrl: profile.baseUrl, apiKey: profile.apiKey, enabled,
    settings: {
      hideProvider: profile.hideProvider !== false, timeout: profile.timeout, apiMode: profile.apiMode, codexCli: profile.codexCli,
      streamImages: profile.streamImages, streamPartialImages: profile.streamPartialImages, responseFormatB64Json: profile.responseFormatB64Json,
      imageGenerationModel: profile.imageGenerationModel, reasoningEffort: profile.reasoningEffort,
      svgModel: profile.svgModel, svgReasoningEffort: profile.svgReasoningEffort, transparentBackgroundMethod: profile.transparentBackgroundMethod,
    },
  }
}
