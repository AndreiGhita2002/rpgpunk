// Shapes returned by the Flask API. Sheets are free-form JSON documents; the parts the UI
// relies on are typed here, the rest is accessed generically by dot-path.

export interface User {
  id: string
  name: string
  color: string
  is_dm: boolean
  character_id: string | null
  online?: boolean
  /** DM only */
  last_seen_at?: number | null
  token_last4?: string | null
  onboarded?: boolean
}

export interface Me extends User {
  needs_profile: boolean
  needs_character: boolean
}

export interface Skill {
  key: string
  name: string
  stat: string
  category: string
  x2: boolean
  basic?: boolean
}

export interface Rules {
  stats: string[]
  skill_categories: string[]
  skills: Skill[]
  multi_skills: Skill[]
  roles: { name: string; ability: string }[]
  cyberware_sections: { key: string; name: string; foundational: boolean; slots: number }[]
  armor_locations: string[]
  lifepath_fields: { key: string; name: string }[]
  /** lifepath prompts printed on the official sheet */
  book_prompts: string[]
  people_tags: string[]
  rows: Record<string, number>
}

export interface Derived {
  hp_max: number
  seriously_wounded_threshold: number
  is_seriously_wounded: boolean
  is_mortally_wounded: boolean
  death_save: number
  humanity_from_emp: number
  emp_current: number
  armor_penalty: number
  skill_base: Record<string, number>
  multi_skill_base: Record<string, number[]>
  humanity_loss: number
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Sheet = Record<string, any> & {
  id: string
  kind: 'pc' | 'npc'
  owner_id: string | null
  resource_id: string
  handle: string
  role: string
  derived: Derived
  can_edit?: boolean
  /** paths a PDF import wasn't sure about; cleared by editing them or "looks right" */
  review?: string[]
}

export interface ImportResult {
  sheet: Sheet
  uncertain: string[]
  /** read from a flattened (printed) PDF's text rather than its form fields */
  flat: boolean
  values_read: number
}

export interface CharacterSummary {
  id: string
  handle: string
  role: string
  kind: 'pc' | 'npc'
  owner_id: string | null
  resource_id: string
  image: string | null
  /** a player's character still in creation (only its owner and the DM see it) */
  draft?: boolean
}

import type { GridMap } from './map/grid'

export type ResourceType = 'image' | 'gif' | 'pdf' | 'video' | 'audio' | 'text' | 'sheet' | 'gridmap'

export interface Resource {
  id: string
  type: ResourceType
  name: string
  url?: string
  mime?: string
  character_id?: string
  tray: boolean
  /** images shown in the cyan MAP frame, listed under MAPS in the tray (grid maps too) */
  map?: boolean
  /** gridmap: the map made in the map maker */
  grid?: GridMap
}

export interface BoardToken {
  /** pc: a player's (current character's) token; sheet: a token of any sheet (NPCs too); enemy: a skull */
  kind: 'pc' | 'enemy' | 'sheet'
  label: string
  user_id?: string
  /** sheet tokens: which sheet */
  character_id?: string
  /** pc / sheet tokens: the shown character's kind and owner */
  sheet_kind?: 'pc' | 'npc' | null
  owner_id?: string | null
  /** pc tokens: the player's character (empty / null until it has them) */
  handle?: string
  portrait?: string | null
  /** pc tokens: the character's HP, for the health bar (null without a finished sheet) */
  hp?: { current: number; max: number; seriously_wounded: number } | null
  /** pc / sheet tokens: MOVE minus the armour penalty, in squares per move (null without a sheet, or an NPC for players) */
  move?: number | null
  /** enemy tokens: their own glyph (any unicode, e.g. an emoji; default ☠) and #rrggbb colour */
  icon?: string
  color?: string
}

/** DM: a reusable NPC token in the NPCS tray (made with + Token) */
export interface TokenPreset {
  id: string
  label: string
  icon: string
  color: string
}

export interface BoardElement {
  id: string
  /** null for tokens */
  resource_id: string | null
  resource: Resource | null
  token?: BoardToken
  /** DM only: players never receive hidden elements */
  hidden: boolean
  x: number
  y: number
  w: number
  h: number
  z: number
  rotation: number
  /** PDFs: 1-based page shown to everyone (DM flips it) */
  page?: number
  /** tokens: the grid map cell they belong to (map_id is the map's element id); null = free */
  on_map?: { map_id: string; c: number; r: number } | null
}

export interface BoardSettings {
  /** tokens dropped on a grid map snap to the centre of a cell */
  snap_tokens: boolean
}

export interface Stroke {
  id: string
  user_id: string
  color: string
  width: number
  points: [number, number][]
}

export interface DiceTerm {
  sign: number
  count?: number
  sides?: number
  rolls?: number[]
  constant?: number
  subtotal: number
  /** typed 1d10 checks: Cyberpunk RED crit */
  crit?: 'success' | 'failure'
  crit_roll?: number
}

export interface RollResult {
  expr: string
  total: number
  label?: string
  terms?: DiceTerm[]
  check?: {
    label: string
    base: number
    d10: number
    crit: 'success' | 'failure' | null
    crit_roll: number | null
    modifier?: number
    seriously_wounded?: boolean
  }
}

export interface LogMessage {
  id: string
  ts: number
  type: 'chat' | 'roll'
  user_id: string
  user_name: string
  user_color: string
  text: string
  roll: RollResult | null
  hidden: boolean
}

export interface SheetEdit {
  id: string
  ts: number
  user_id: string
  user_name: string
  source: 'edit' | 'pdf' | 'undo'
  changes: { path: string; old: unknown; new: unknown }[]
  undone: boolean
  undo_of: string | null
}
