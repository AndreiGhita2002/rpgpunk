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
  combat: CombatRules
}

/** a weapon type by the book (combat.py WEAPON_TYPES) */
export interface WeaponType {
  name: string
  kind: 'ranged' | 'melee' | 'thrown'
  skill: string
  dmg: string
  mag: number
  rof: number
  /** row of the range table (null: melee) */
  row: string | null
  /** autofire multiplier cap (0: no autofire) */
  autofire: number
  explosive: boolean
  effect: Record<string, unknown> | null
}

export interface CombatRules {
  /** upper bound of each range band, in m */
  bands: number[]
  band_labels: string[]
  single_shot: Record<string, (number | null)[]>
  autofire: Record<string, (number | null)[]>
  row_names: Record<string, string>
  weapon_types: Record<string, WeaponType>
  aimed_penalty: number
  throw_max_m: number
  melee_reach: number
  blast_radius: number
  metres_per_square: number
}

/** an attack waiting for its shooter to confirm, shown to everyone */
export interface AttackPreview {
  id: string
  user_id: string
  user_name: string
  user_color: string
  character_id: string
  handle: string
  weapon_index: number
  weapon: string
  type: string
  type_name: string
  kind: WeaponType['kind']
  from_element: string
  from_cell: [number, number]
  target: { element_id: string | null; cell: [number, number]; name: string }
  squares: number
  metres: number
  /** the shot goes through cover: cover_penalty is already in base */
  cover: boolean
  cover_penalty: number
  dv: number | null
  defence: string
  skill: string
  base: number
  modifier: number
  seriously_wounded: boolean
  aimed: boolean
  autofire: boolean
  allowed: { aimed: boolean; autofire: boolean }
  chance: number
  damage: { expr: string; min: number; max: number } | null
  notes: string[]
  area: { c0: number; r0: number; c1: number; r1: number } | null
  ammo: { left: number | null; cost: number }
  can_fire: boolean
  reason: string
  dm_only: boolean
}

export interface CheckRoll { total: number; d10: number; crit: 'success' | 'failure' | null; crit_roll: number | null; base: number }

export interface AttackHit { loc: string; sp: number; effective_sp: number; through: number; hp_loss: number; ablate: number; crit: boolean; doubled: boolean }

export interface AttackResult {
  preview: AttackPreview
  attack: CheckRoll
  dodge?: CheckRoll | null
  defence: number | null
  hit: boolean
  damage: { expr: string; rolls: number[]; total: number; crit: boolean; multiplier?: number } | null
  targets: {
    name: string
    character_id: string | null
    hit?: AttackHit
    dodge?: CheckRoll
    escaped?: boolean
    resist?: { roll: CheckRoll; dv: number; passed: boolean; fail: string; damage?: { total: number } }
    hp_after?: number
  }[]
  notes: string[]
  ammo_left?: number
  cancelled: boolean
  cancelled_by?: string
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
  /** each weapon row's type by the book (a CombatRules.weapon_types key), or null */
  weapon_types: (string | null)[]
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
  /** NPCs: what its card shows at a glance */
  npc?: Pick<NpcInfo, 'type' | 'threat' | 'active' | 'initiative'> | null
}

/** The book's threat levels (Mook < Lieutenant < Mini-Boss < Boss). */
export type Threat = 'mook' | 'lieutenant' | 'miniboss' | 'boss'

/** An NPC sheet's ``npc`` block (backend npcs.py). */
export interface NpcInfo {
  /** what it is ("Bodyguard"), shown under its name */
  type: string
  threat: Threat
  template_id: string | null
  /** false once the DM retires it: off the NPC list, nothing deleted */
  active: boolean
  initiative: number | null
  /** its HP as the stat block gives it; null = the PC formula */
  hp_max: number | null
  /** the skills on its card, in order; everything else is "Other" */
  skills: string[]
  other: number
}

/** A template in the NPC Box: from the book, or saved by the DM. */
export interface NpcTemplate {
  id: string
  name: string
  source: 'book' | 'dm'
  page: number | null
  threat: Threat
  type: string
  hp: number
  sp: { head: number; body: number }
  armor: string
  weapons: string[]
  image: string | null
  last_used: number | null
  uses: number
  created_at: number | null
}

export interface NpcBox {
  threats: { key: Threat; name: string }[]
  templates: NpcTemplate[]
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
  /** grid maps: the door edges ("h:c:r" / "v:c:r") the DM has opened; the rest are closed */
  open_doors?: string[]
}

/** The DM's table rules; they apply to everyone. */
export interface BoardSettings {
  /** tokens dropped on a grid map snap to the centre of a cell */
  snap_tokens: boolean
  /** a diagonal step costs √2 squares (moving and measuring range), not 1 */
  diagonal_sqrt2: boolean
  /** taken off a shot through cover (0-10) */
  cover_penalty: number
  /** who sees tokens' health bars besides the DM: every player, or only the token's own player */
  hp_bars: 'everyone' | 'owners'
  /** attacks make sound on everyone's board (the DM's too); off: the shots are still drawn */
  weapon_sounds: boolean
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
  /** system: a line from the table itself, e.g. "log cleared by DM" after /clear */
  type: 'chat' | 'roll' | 'attack' | 'system'
  user_id: string
  user_name: string
  user_color: string
  text: string
  roll: RollResult | null
  /** type attack: the whole resolution (shooter, odds, dice, what it did) */
  attack?: AttackResult
  hidden: boolean
}

/** A game log the DM cleared with /clear: what POST /api/log/clear returns (without the messages). */
export interface LogArchive {
  id: string
  cleared_at: number
  cleared_by: string
  cleared_by_name: string
  count: number
  first_ts: number
  last_ts: number
}

export interface SheetEdit {
  id: string
  ts: number
  user_id: string
  user_name: string
  source: 'edit' | 'pdf' | 'undo' | 'attack'
  changes: { path: string; old: unknown; new: unknown }[]
  undone: boolean
  undo_of: string | null
}
