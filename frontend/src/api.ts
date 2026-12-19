import type { AttackPreview, BoardElement, BoardSettings, CharacterSummary, ImportResult, LogArchive, LogMessage, Me, NpcBox, NpcTemplate, Resource, Rules, Sheet, SheetEdit, Stroke, TokenPreset, User } from './types'
import type { GridMap, LibraryKind, MapKind } from './map/grid'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} }
  if (body instanceof FormData) {
    init.body = body
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
  }
  const r = await fetch(url, init)
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null
  if (!r.ok) throw new ApiError(r.status, data?.error ?? r.statusText)
  return data as T
}

const get = <T,>(url: string) => request<T>('GET', url)
const post = <T,>(url: string, body?: unknown) => request<T>('POST', url, body ?? {})
const patch = <T,>(url: string, body: unknown) => request<T>('PATCH', url, body)
const put = <T,>(url: string, body: unknown) => request<T>('PUT', url, body)
const del = <T,>(url: string) => request<T>('DELETE', url)

function form(file: File, extra: Record<string, string> = {}) {
  const fd = new FormData()
  fd.append('file', file)
  for (const [k, v] of Object.entries(extra)) fd.append(k, v)
  return fd
}

export interface Change { path: string; value?: unknown; delete?: boolean }

export const api = {
  // auth / users
  login: (token: string) => post<Me>('/api/auth/login', { token }),
  logout: () => post('/api/auth/logout'),
  me: () => get<Me>('/api/me'),
  updateMe: (fields: { name?: string; color?: string }) => patch<Me>('/api/me', fields),
  finishCharacter: (skip = false) => post<Me>('/api/me/finish-character', { skip }),
  users: () => get<User[]>('/api/users'),
  createUser: (fields: { name?: string; is_dm?: boolean }) =>
    post<{ user: User; token: string }>('/api/users', fields),
  editUser: (id: string, fields: Partial<User>) => patch<User>(`/api/users/${id}`, fields),
  reissueToken: (id: string) => post<{ token: string }>(`/api/users/${id}/reissue`),
  deleteUser: (id: string) => del(`/api/users/${id}`),

  // rules + characters
  rules: () => get<Rules>('/api/rules'),
  characters: () => get<CharacterSummary[]>('/api/characters'),
  character: (id: string) => get<Sheet>(`/api/characters/${id}`),
  createCharacter: (fields: { kind?: 'pc' | 'npc'; owner_id?: string; handle?: string } = {}) =>
    post<Sheet>('/api/characters', fields),
  editCharacter: (id: string, changes: Change[]) => patch<Sheet>(`/api/characters/${id}`, { changes }),

  // NPCs: the DM's (and hirelings' owners') compact sheets, and the NPC Box of templates
  npcs: () => get<Sheet[]>('/api/npcs'),
  spawnNpc: (templateId?: string) => post<Sheet>('/api/npcs', templateId ? { template_id: templateId } : {}),
  setNpcOwner: (id: string, ownerId: string | null) => patch<Sheet>(`/api/npcs/${id}/owner`, { owner_id: ownerId }),
  npcTemplates: () => get<NpcBox>('/api/npc-templates'),
  saveNpcTemplate: (characterId: string, name?: string) => post<NpcTemplate>('/api/npc-templates', { character_id: characterId, name }),
  renameNpcTemplate: (id: string, name: string) => patch<NpcTemplate>(`/api/npc-templates/${encodeURIComponent(id)}`, { name }),
  deleteNpcTemplate: (id: string) => del(`/api/npc-templates/${encodeURIComponent(id)}`),
  importPdf: (id: string, file: File) => request<ImportResult>('POST', `/api/characters/${id}/import-pdf`, form(file)),
  /** a sheet document (or {sheet}); only the top-level keys given are replaced */
  importJson: (id: string, doc: unknown) => post<Sheet>(`/api/characters/${id}/import-json`, doc),
  /** DM: a new PC from sheet JSON, optionally handed straight to a player (they skip character creation) */
  importNewPc: (doc: unknown, userId?: string | null) =>
    post<Sheet>('/api/characters/import-json', { sheet: doc, user_id: userId || null }),
  clearReview: (id: string) => del<Sheet>(`/api/characters/${id}/review`),
  history: (id: string) => get<SheetEdit[]>(`/api/characters/${id}/history`),
  undo: (id: string, editId?: string) => post<Sheet>(`/api/characters/${id}/undo`, editId ? { edit_id: editId } : {}),
  deleteCharacter: (id: string) => del(`/api/characters/${id}`),

  // resources
  resources: () => get<Resource[]>('/api/resources'),
  upload: (file: File, opts: { name?: string; map?: boolean } = {}) =>
    request<Resource>('POST', '/api/resources', form(file, {
      ...(opts.name ? { name: opts.name } : {}), ...(opts.map ? { map: 'true' } : {}),
    })),
  renameResource: (id: string, name: string) => patch<Resource>(`/api/resources/${id}`, { name }),
  setResourceMap: (id: string, map: boolean) => patch<Resource>(`/api/resources/${id}`, { map }),
  deleteResource: (id: string) => del(`/api/resources/${id}`),

  // grid maps (map maker, DM only)
  map: (id: string) => get<Resource>(`/api/maps/${id}`),
  createMap: (name: string, grid: GridMap) => post<Resource>('/api/maps', { name, grid }),
  saveMap: (id: string, name: string, grid: GridMap) => put<Resource>(`/api/maps/${id}`, { name, grid }),
  /** the shared library of floor / prop types */
  mapKinds: () => get<LibraryKind[]>('/api/maps/kinds'),
  createMapKind: (kind: MapKind) => post<LibraryKind>('/api/maps/kinds', kind),
  saveMapKind: (id: string, kind: MapKind) => put<LibraryKind>(`/api/maps/kinds/${id}`, kind),
  /** clears its cells on every map; ``maps``: how many */
  deleteMapKind: (id: string) => del<{ maps: number }>(`/api/maps/kinds/${id}`),

  // board
  /** ``token_presets`` comes for the DM only */
  board: () => get<{ elements: BoardElement[]; strokes: Stroke[]; settings: BoardSettings; token_presets?: TokenPreset[] }>('/api/board'),
  boardSettings: (fields: Partial<BoardSettings>) => patch<BoardSettings>('/api/board/settings', fields),
  placeElement: (resource_id: string, x: number, y: number) =>
    post<BoardElement>('/api/board/elements', { resource_id, x, y }),
  placeToken: (token: { kind: 'pc' | 'enemy'; user_id?: string; label?: string; icon?: string; color?: string }, x: number, y: number) =>
    post<BoardElement>('/api/board/elements', { token, x, y }),
  createTokenPreset: (fields: Omit<TokenPreset, 'id'>) => post<TokenPreset>('/api/board/token-presets', fields),
  editTokenPreset: (id: string, fields: Partial<Omit<TokenPreset, 'id'>>) => patch<TokenPreset>(`/api/board/token-presets/${id}`, fields),
  deleteTokenPreset: (id: string) => del(`/api/board/token-presets/${id}`),
  /** open / close a grid map's door (the DM any; a player one next to their token) */
  door: (mapElementId: string, key: string, open: boolean) => post<BoardElement>(`/api/board/elements/${mapElementId}/doors`, { key, open }),
  updateElement: (id: string, fields: Partial<Pick<BoardElement, 'x' | 'y' | 'w' | 'h' | 'rotation' | 'page' | 'hidden' | 'open_doors'>> & { z?: number | 'top' | 'bottom' | 'up' | 'down' }) =>
    patch<BoardElement>(`/api/board/elements/${id}`, fields),
  deleteElement: (id: string) => del(`/api/board/elements/${id}`),
  addStroke: (points: [number, number][], width: number, color?: string) =>
    post<Stroke>('/api/board/strokes', { points, width, color }),
  deleteStroke: (id: string) => del(`/api/board/strokes/${id}`),
  /** the eraser: replace a stroke with what's left of it */
  rubOut: (id: string, pieces: [number, number][][]) => post<Stroke[]>(`/api/board/strokes/${id}/pieces`, { pieces }),
  clearStrokes: () => del('/api/board/strokes'),
  clearMyStrokes: () => del('/api/board/strokes?mine=1'),

  // log
  log: (before?: number) => get<LogMessage[]>(`/api/log${before ? `?before=${before}` : ''}`),
  chat: (text: string) => post<LogMessage>('/api/log/chat', { text }),
  /** DM: move the whole log into an archive (null when it was already empty) */
  clearLog: () => post<LogArchive | null>('/api/log/clear'),
  roll: (expr: string, opts: { hidden?: boolean; label?: string; character_id?: string; crits?: boolean } = {}) =>
    post<LogMessage>('/api/log/roll', { expr, ...opts }),
  check: (body: {
    character_id: string
    skill?: string
    multi_skill?: { key: string; index: number }
    stat?: string
    modifier?: number
    hidden?: boolean
  }) => post<LogMessage>('/api/log/check', body),

  // combat: aim (shown to everyone), then confirm or cancel; the DM can undo an attack from the log
  aim: (body: AimRequest) => post<AttackPreview>('/api/combat/aim', body),
  cancelAim: () => del('/api/combat/aim'),
  confirmAttack: () => post<LogMessage>('/api/combat/confirm'),
  pendingAttacks: () => get<AttackPreview[]>('/api/combat/pending'),
  undoAttack: (logId: string) => post<LogMessage>(`/api/combat/${logId}/undo`),
}

export interface AimRequest {
  character_id: string
  weapon: number
  from_element: string
  target: { element_id: string } | { cell: [number, number] }
  aimed?: boolean
  autofire?: boolean
  modifier?: number
}
