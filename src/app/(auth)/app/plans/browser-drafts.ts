import { wizardStateSchema } from '../training/plan/new/wizard-state'
export const browserDraftChanged = 'running-coach:browser-drafts-changed'
export const deletedDraftKey = (owner: string, draft: string) =>
  `running-coach:deleted-draft:${owner}:${draft}`
export type BrowserDraft = {
  key: string
  raw: string
  draftId?: string
  version?: number
  name: string
  goalId?: string
}
export function browserDrafts(storage: Storage, owner: string): BrowserDraft[] {
  const prefix = `running-coach:plan-wizard:v1:${owner}`
  const entries: BrowserDraft[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (
      !key ||
      !(
        key === prefix ||
        key.startsWith(`${prefix}:goal:`) ||
        key.startsWith(`${prefix}:refresh:`) ||
        key.startsWith(`${prefix}:draft:`)
      )
    )
      continue
    const raw = storage.getItem(key)
    if (!raw) continue
    try {
      const parsed = wizardStateSchema.safeParse(JSON.parse(raw))
      if (parsed.success && !parsed.data.goalId && !parsed.data.setup && !parsed.data.text) continue
      entries.push({
        key,
        raw,
        draftId: parsed.success ? parsed.data.setup?.draftId : undefined,
        version: parsed.success ? parsed.data.setup?.version : undefined,
        goalId: parsed.success ? parsed.data.goalId : undefined,
        name: parsed.success
          ? (parsed.data.setup?.goalName ?? 'Browser draft')
          : 'Recoverable browser draft',
      })
    } catch {
      entries.push({ key, raw, name: 'Recoverable browser draft' })
    }
  }
  return entries.sort((a, b) => (b.version ?? -1) - (a.version ?? -1) || a.key.localeCompare(b.key))
}
export function removeBrowserDrafts(
  storage: Storage,
  owner: string,
  expected: BrowserDraft[],
  draftId?: string,
) {
  if (draftId) storage.setItem(deletedDraftKey(owner, draftId), 'deleted')
  for (const entry of expected)
    if (storage.getItem(entry.key) === entry.raw) storage.removeItem(entry.key)
  window.dispatchEvent(new Event(browserDraftChanged))
}
