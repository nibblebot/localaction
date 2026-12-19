// Wire types for the contract (docs/contract.md). The JSON registry is shared with the Go
// server and CLI; this module is the only place the web app reads it.
import contractJson from '../../internal/contract/contract.json';

export const SCHEMA_VERSION: number = contractJson.schema_version;

export type TableName = 'areas' | 'items' | 'people' | 'views' | 'conflicts';
export const TABLES: readonly TableName[] = ['areas', 'items', 'people', 'views', 'conflicts'];

export type Status = 'open' | 'backlog' | 'done';
export type ColorId = 'purple' | 'blue' | 'green' | 'pink' | 'amber' | 'gray';
/** An area icon (`contract.json` → `icons`); the sprite draws it as `area-<id>-icon`. */
export type AreaIconId =
  | 'home'
  | 'work'
  | 'health'
  | 'learn'
  | 'money'
  | 'shop'
  | 'travel'
  | 'star'
  | 'nature'
  | 'code'
  | 'music'
  | 'family';

export interface RowBase {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Area extends RowBase {
  name: string;
  body: string;
  position: string;
  color: ColorId | null;
  /** Drawn in the area's colour; null keeps the colour dot. */
  icon: AreaIconId | null;
  /** The top-level area this is a sub-area of; null = top-level area (contract §2, two levels). */
  parent_id: string | null;
}

export interface Item extends RowBase {
  title: string;
  body: string;
  position: string;
  /** Roots only; null on a root means Inbox. Always null when parent_id is set. */
  area_id: string | null;
  parent_id: string | null;
  status: Status;
  completed_at: string | null;
  /** Calendar day, YYYY-MM-DD. */
  date: string | null;
  assignee_id: string | null;
}

export interface Person extends RowBase {
  name: string;
  /** The person's square photo as a base64 data URL ({@link AVATAR}), or null. */
  avatar: string | null;
}

export type ViewScope =
  | { type: 'all' }
  | { type: 'inbox' }
  | { type: 'area'; id: string }
  | { type: 'item'; id: string }
  | { type: 'person'; id: string }
  | { type: 'trash' };

/** Date expression: YYYY-MM-DD, today, today+N, today-N, week_start, week_end. */
export type DateExpr = string;

export interface ViewFilter {
  status?: Status[];
  date?: 'none' | 'any' | { from?: DateExpr; to?: DateExpr };
  assignee?: 'none' | 'any' | string[];
  text?: string;
}

export type GroupBy = 'none' | 'status' | 'area' | 'date' | 'assignee';
export type SortKey =
  | 'position'
  | 'date'
  | 'title'
  | 'created_at'
  | 'updated_at'
  | 'completed_at'
  | 'deleted_at';
export type Sort = SortKey | `-${SortKey}`;

export interface View extends RowBase {
  name: string;
  position: string;
  scope: ViewScope;
  filter: ViewFilter;
  group_by: GroupBy;
  sort: Sort;
}

export type ConflictRule =
  | 'placement_trashed'
  | 'placement_missing'
  | 'move_target_trashed'
  | 'move_target_missing'
  | 'move_cycle'
  | 'assignee_unavailable'
  | 'edit_in_trash'
  | 'restore_to_inbox'
  | 'restore_to_top_level'
  | 'area_too_deep'
  | 'missing_row'
  | 'row_exists'
  | 'unknown_table'
  | 'unknown_column';

export interface Conflict extends RowBase {
  seq: number;
  client_id: string;
  client_seq: number;
  op: Op;
  row_table: string;
  row_id: string;
  rule: ConflictRule;
  command: Command;
  detail: Record<string, unknown>;
}

export interface RowsByTable {
  areas: Area;
  items: Item;
  people: Person;
  views: View;
  conflicts: Conflict;
}
export type AnyRow = RowsByTable[TableName];

export type Op = 'put' | 'patch' | 'move' | 'delete' | 'restore';

/** Column values as sent in put/patch; JSON columns (scope, filter) travel as objects. */
export type Values = Record<string, unknown>;

export type Command =
  | { op: 'put'; table: TableName; id: string; values: Values }
  | { op: 'patch'; table: TableName; id: string; values: Values }
  | {
      op: 'move';
      table: TableName;
      id: string;
      /** items only: both keys required, at most one non-null. */
      parent_id?: string | null;
      area_id?: string | null;
      position?: string;
    }
  | { op: 'delete'; table: TableName; id: string }
  | { op: 'restore'; table: TableName; id: string };

export type SeqCommand = Command & { client_seq: number };

export interface RowChange {
  table: TableName;
  id: string;
  /** Full after-image; null means the row no longer exists. */
  row: AnyRow | null;
}

export interface Change {
  seq: number;
  client_id: string;
  client_seq: number;
  created_at: string;
  command: Command;
  rows: RowChange[];
}

export interface Snapshot {
  server_id: string;
  schema_version: number;
  cursor: number;
  tables: { [T in TableName]: RowsByTable[T][] };
}

export interface PushRequest {
  client_id: string;
  schema_version: number;
  commands: SeqCommand[];
}

export type RejectCode =
  | 'bad_command'
  | 'bad_id'
  | 'unknown_op'
  | 'unknown_table'
  | 'unknown_column'
  | 'missing_value'
  | 'bad_value'
  | 'readonly_column'
  | 'invalid_placement'
  | 'seq_reused';

export interface ApiError {
  code: string;
  message: string;
}

export type PushResult =
  | { client_seq: number; status: 'applied'; seq: number; duplicate?: boolean; change?: Change }
  | { client_seq: number; status: 'rejected'; error: ApiError & { code: RejectCode } };

export interface PushResponse {
  schema_version: number;
  results: PushResult[];
}

/** SSE `hello` event payload. */
export interface Hello {
  server_id: string;
  schema_version: number;
  cursor: number;
}

/** SSE `reset` event payload. */
export interface Reset {
  reason: 'cursor_expired' | 'cursor_ahead';
}

export type Entity = 'area' | 'task' | 'root_task' | 'person';

export interface ActionDef {
  id: string;
  label: string;
  applies_to: Entity[];
  cli: string;
  conflict_rules: ConflictRule[];
}

export const ACTIONS: readonly ActionDef[] = contractJson.actions as ActionDef[];

/** Bounds of a person's photo (§3): a base64 data URL of `size`×`size` pixels. */
export const AVATAR: {
  readonly size: number;
  readonly max_length: number;
  readonly media_types: readonly string[];
} = contractJson.avatar;

export const COLORS: readonly { id: ColorId; label: string; hex: string }[] =
  contractJson.colors as { id: ColorId; label: string; hex: string }[];

export const AREA_ICONS: readonly { id: AreaIconId; label: string }[] = contractJson.icons as {
  id: AreaIconId;
  label: string;
}[];

export const CONFLICT_RULES: readonly { id: ConflictRule; summary: string }[] =
  contractJson.conflict_rules as { id: ConflictRule; summary: string }[];
