// The client build's copy of the command schema (contract §3, §9): writable columns per table and
// op, value rules, and the stateless validation the server applies before accepting a command. The
// optimistic apply skips a command this module rejects, because the server would reject it too.
import { generateKeyBetween } from 'fractional-indexing';
import {
  AREA_ICONS,
  AVATAR,
  COLORS,
  TABLES,
  type ApiError,
  type RejectCode,
  type TableName,
} from '../contract.ts';

export const STATUSES = ['open', 'backlog', 'done'] as const;
export const GROUP_BYS = ['none', 'status', 'area', 'date', 'assignee'] as const;
export const SORT_KEYS = [
  'position',
  'date',
  'title',
  'created_at',
  'updated_at',
  'completed_at',
  'deleted_at',
] as const;
const SCOPE_TYPES = ['all', 'inbox', 'area', 'item', 'person', 'trash'] as const;
const SCOPES_WITH_ID: Record<string, true> = { area: true, item: true, person: true };
const OPS = ['put', 'patch', 'move', 'delete', 'restore'] as const;

/** Every column of each synced table, as row images carry them. */
export const COLUMNS: { readonly [T in TableName]: readonly string[] } = {
  areas: [
    'id',
    'name',
    'body',
    'position',
    'color',
    'icon',
    'created_at',
    'updated_at',
    'deleted_at',
    'parent_id',
  ],
  items: [
    'id',
    'title',
    'body',
    'position',
    'area_id',
    'parent_id',
    'status',
    'completed_at',
    'date',
    'assignee_id',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  people: ['id', 'name', 'created_at', 'updated_at', 'deleted_at', 'avatar'],
  views: [
    'id',
    'name',
    'position',
    'scope',
    'filter',
    'group_by',
    'sort',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  conflicts: [
    'id',
    'seq',
    'client_id',
    'client_seq',
    'op',
    'row_table',
    'row_id',
    'rule',
    'command',
    'detail',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
};

interface TableRules {
  /** put columns; `true` marks a required one. Absent = put not allowed. */
  put?: Readonly<Record<string, boolean>>;
  patch?: readonly string[];
  move?: readonly string[];
  softDelete: boolean;
}

const RULES: { readonly [T in TableName]: TableRules } = {
  areas: {
    put: { name: true, body: false, color: false, icon: false, position: false, parent_id: false },
    patch: ['name', 'body', 'color', 'icon'],
    move: ['parent_id', 'position'],
    softDelete: true,
  },
  items: {
    put: {
      title: true,
      body: false,
      status: false,
      date: false,
      assignee_id: false,
      parent_id: false,
      area_id: false,
      position: false,
    },
    patch: ['title', 'body', 'status', 'date', 'assignee_id'],
    move: ['parent_id', 'area_id', 'position'],
    softDelete: true,
  },
  people: { put: { name: true, avatar: false }, patch: ['name', 'avatar'], softDelete: true },
  views: {
    put: { name: true, scope: true, filter: false, group_by: false, sort: false, position: false },
    patch: ['name', 'scope', 'filter', 'group_by', 'sort'],
    move: ['position'],
    softDelete: true,
  },
  conflicts: { softDelete: true },
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_EXPR_RE = /^(today([+-]\d+)?|week_start|week_end)$/;
const COLOR_IDS = new Set<string>(COLORS.map((c) => c.id));
const ICON_IDS = new Set<string>(AREA_ICONS.map((i) => i.id));

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/** A calendar day `YYYY-MM-DD` that exists. */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d;
}

/** A fractional-index key the rocicorp algorithm accepts as a bound (§1), at most 256 chars. */
export function isValidPosition(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  try {
    generateKeyBetween(value, null);
    return true;
  } catch {
    try {
      generateKeyBetween(null, value);
      return true;
    } catch {
      return false;
    }
  }
}

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** A person's photo as §3 allows it: a base64 data URL of a contract media type, not too long. */
export function isValidAvatar(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > AVATAR.max_length) return false;
  const m = /^data:([^;,]+);base64,(.+)$/.exec(value);
  return m !== null && AVATAR.media_types.includes(m[1]!) && BASE64_RE.test(m[2]!);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnum(values: readonly string[], value: unknown): boolean {
  return typeof value === 'string' && values.includes(value);
}

function isSort(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return isEnum(SORT_KEYS, value.startsWith('-') ? value.slice(1) : value);
}

function isScope(value: unknown): boolean {
  if (!isPlainObject(value) || !isEnum(SCOPE_TYPES, value.type)) return false;
  const needsId = SCOPES_WITH_ID[value.type as string] === true;
  for (const key of Object.keys(value)) {
    if (key !== 'type' && !(key === 'id' && needsId)) return false;
  }
  return needsId ? isValidId(value.id) : true;
}

function isDateExpr(value: unknown): boolean {
  return typeof value === 'string' && (isValidDate(value) || DATE_EXPR_RE.test(value));
}

function isFilter(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const [key, v] of Object.entries(value)) {
    switch (key) {
      case 'status':
        if (!Array.isArray(v) || !v.every((s) => isEnum(STATUSES, s))) return false;
        break;
      case 'date':
        if (v === 'none' || v === 'any') break;
        if (!isPlainObject(v)) return false;
        for (const [bound, d] of Object.entries(v)) {
          if ((bound !== 'from' && bound !== 'to') || !isDateExpr(d)) return false;
        }
        break;
      case 'assignee':
        if (v === 'none' || v === 'any') break;
        if (!Array.isArray(v) || !v.every(isValidId)) return false;
        break;
      case 'text':
        if (typeof v !== 'string') return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

const nullable =
  (check: (v: unknown) => boolean) =>
  (v: unknown): boolean =>
    v === null || check(v);

/** Value rules per writable column (§3 "Value rules"). */
const VALUE_RULES: Record<string, (v: unknown) => boolean> = {
  name: (v) => typeof v === 'string',
  title: (v) => typeof v === 'string',
  body: (v) => typeof v === 'string',
  status: (v) => isEnum(STATUSES, v),
  color: nullable((v) => typeof v === 'string' && COLOR_IDS.has(v)),
  icon: nullable((v) => typeof v === 'string' && ICON_IDS.has(v)),
  avatar: nullable(isValidAvatar),
  date: nullable(isValidDate),
  assignee_id: nullable(isValidId),
  parent_id: nullable(isValidId),
  area_id: nullable(isValidId),
  position: isValidPosition,
  scope: isScope,
  filter: isFilter,
  group_by: (v) => isEnum(GROUP_BYS, v),
  sort: isSort,
};

function reject(code: RejectCode, message: string): ApiError & { code: RejectCode } {
  return { code, message };
}

function checkColumns(
  table: TableName,
  values: Record<string, unknown>,
  writable: readonly string[],
): (ApiError & { code: RejectCode }) | null {
  for (const [column, value] of Object.entries(values)) {
    if (!COLUMNS[table].includes(column)) {
      return reject('unknown_column', `unknown column ${table}.${column}`);
    }
    if (!writable.includes(column)) {
      return reject('readonly_column', `column ${table}.${column} is not writable here`);
    }
    const rule = VALUE_RULES[column];
    if (rule && !rule(value)) return reject('bad_value', `bad value for ${table}.${column}`);
  }
  return null;
}

/**
 * Stateless validation of one command against this build's schema (§3 "Validation"). Returns the
 * reject error the server would answer with, or null when the command is well formed. Server-state
 * outcomes (conflict rules) are not judged here.
 */
export function validateCommand(command: unknown): (ApiError & { code: RejectCode }) | null {
  if (!isPlainObject(command)) return reject('bad_command', 'command is not an object');
  const { op, table, id } = command;
  if (!isEnum(OPS, op)) return reject('unknown_op', `unknown op ${String(op)}`);
  if (!isEnum(TABLES, table)) return reject('unknown_table', `unknown table ${String(table)}`);
  if (!isValidId(id)) return reject('bad_id', 'missing or malformed id');
  const rules = RULES[table as TableName];
  const tableName = table as TableName;
  const allowed = new Set(['client_seq', 'op', 'table', 'id']);

  switch (op) {
    case 'put': {
      if (!rules.put) return reject('bad_command', `put is not allowed on ${tableName}`);
      allowed.add('values');
      const values = command.values;
      if (!isPlainObject(values)) return reject('bad_command', 'put needs a values object');
      const bad = checkColumns(tableName, values, Object.keys(rules.put));
      if (bad) return bad;
      for (const [column, required] of Object.entries(rules.put)) {
        if (required && !(column in values)) return reject('missing_value', `missing ${column}`);
      }
      if (tableName === 'items') {
        const parent = values.parent_id ?? null;
        const area = values.area_id ?? null;
        if (parent !== null && area !== null) {
          return reject('invalid_placement', 'parent_id and area_id are both set');
        }
      }
      if (tableName === 'areas' && values.parent_id === id) {
        return reject('invalid_placement', 'an area cannot be its own parent');
      }
      break;
    }
    case 'patch': {
      if (!rules.patch) return reject('bad_command', `patch is not allowed on ${tableName}`);
      allowed.add('values');
      const values = command.values;
      if (!isPlainObject(values)) return reject('bad_command', 'patch needs a values object');
      const bad = checkColumns(tableName, values, rules.patch);
      if (bad) return bad;
      break;
    }
    case 'move': {
      if (!rules.move) return reject('bad_command', `move is not allowed on ${tableName}`);
      const placement: Record<string, unknown> = {};
      for (const key of ['parent_id', 'area_id', 'position']) {
        if (key in command) placement[key] = command[key];
        allowed.add(key);
      }
      const bad = checkColumns(tableName, placement, rules.move);
      if (bad) return bad;
      if (tableName === 'items') {
        if (!('parent_id' in placement) || !('area_id' in placement)) {
          return reject('missing_value', 'move of an item needs parent_id and area_id');
        }
        if (placement.parent_id !== null && placement.area_id !== null) {
          return reject('invalid_placement', 'parent_id and area_id are both set');
        }
      } else {
        if (!('position' in placement)) return reject('missing_value', 'move needs a position');
        if (tableName === 'areas' && placement.parent_id === id) {
          return reject('invalid_placement', 'an area cannot be its own parent');
        }
      }
      break;
    }
    case 'delete':
    case 'restore':
      if (!rules.softDelete) return reject('bad_command', `${op} is not allowed on ${tableName}`);
      break;
  }
  for (const key of Object.keys(command)) {
    if (!allowed.has(key)) return reject('bad_command', `unexpected field ${key}`);
  }
  return null;
}
