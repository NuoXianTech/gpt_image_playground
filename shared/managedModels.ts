import type { ManagedModel, ManagedModelDefault, ManagedModelGroup } from '../server/types.ts'

export function groupManagedModels(models: ManagedModel[], defaults: Record<string, ManagedModelDefault>) {
  const groups = new Map<string, ManagedModelGroup>()
  for (const model of models) {
    const saved = Object.prototype.hasOwnProperty.call(defaults, model.modelId) ? defaults[model.modelId] : undefined
    const group: ManagedModelGroup = groups.get(model.modelId) ?? {
      modelId: model.modelId, name: saved?.name ?? model.name,
      creditsPerImage: saved?.creditsPerImage ?? model.creditsPerImage,
      channelCredits: {}, models: [],
    }
    group.models.push(model)
    if (model.creditsPerImage !== group.creditsPerImage || saved?.channelCredits[model.channelId] === model.creditsPerImage) {
      group.channelCredits[model.channelId] = model.creditsPerImage
    }
    groups.set(model.modelId, group)
  }
  return [...groups.values()]
}
