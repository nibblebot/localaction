// View engine (contract §9): pure functions over the client's `Tables`; no Solid, no DOM.
export type {
  EntityRow,
  OutlineNode,
  ViewContext,
  ViewDef,
  ViewGroup,
  ViewResult,
} from './types.ts';
export {
  addDays,
  isDateExpr,
  isoWeekday,
  isValidDay,
  localDay,
  resolveDateExpr,
  WEEKDAY_NAMES,
  weekEnd,
  weekStart,
} from './dates.ts';
export { evaluateView } from './evaluate.ts';
export { areaFocusView, itemFocusView, personFocusView } from './focus.ts';
export { parseSort } from './sort.ts';
export type { ViewDefError, ViewDefErrorCode, ViewDefValidation } from './validate.ts';
export { validateViewDef } from './validate.ts';
export type { CodeError } from '../model/codes.ts';
export type { QueryParse } from './query.ts';
export { formatQuery, parseQuery, sameViewDef } from './query.ts';
export type { AreaChoice, PersonChoice } from './refine.ts';
export {
  areaChoice,
  doneChoice,
  onlyDone,
  personChoice,
  withArea,
  withDone,
  withPerson,
} from './refine.ts';
