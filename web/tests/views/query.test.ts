import { describe, expect, test } from 'bun:test';
import {
  areaFocusView,
  formatQuery,
  itemFocusView,
  parseQuery,
  personFocusView,
  sameViewDef,
  validateViewDef,
  type CodeError,
  type ViewDef,
} from '../../src/views/index.ts';
import { area, item, person, tables } from './fixtures.ts';

const GONE = '2026-12-02T10:00:00.000Z';

const world = tables({
  areas: [
    area('home', { name: 'Home' }),
    area('home-office', { name: 'Home Office' }),
    area('work', { name: 'Work' }),
    area('galas', { name: 'Galas' }),
    area('gallery', { name: 'Gallery' }),
    area('garage', { name: 'Garage' }),
    area('garden', { name: 'Garden' }),
    area('inbox-area', { name: 'Inbox' }),
    area('errands-1', { name: 'Errands' }),
    area('errands-2', { name: 'errands' }),
    area('quoted', { name: 'Say "hi"' }),
    area('old', { name: 'Old', deleted_at: GONE }),
  ],
  people: [
    person('ann', { name: 'Ann' }),
    person('anna', { name: 'Anna' }),
    person('dad', { name: 'Dad' }),
    person('none-person', { name: 'None' }),
    person('gone', { name: 'Gone', deleted_at: GONE }),
  ],
  items: [
    item('trip', { title: 'Plan trip', area_id: 'home' }),
    item('tickets', { title: 'Buy tickets', parent_id: 'trip' }),
    item('scrap', { title: 'Scrap', area_id: 'old' }),
  ],
});

function def(partial: Partial<ViewDef>): ViewDef {
  return { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: 'position', ...partial };
}

/** The parsed def; fails the test with the errors when the query does not parse. */
function parsed(text: string): ViewDef {
  const result = parseQuery(text, world);
  if (!result.ok) throw new Error(`${text}: ${JSON.stringify(result.errors)}`);
  return result.def;
}

function errors(text: string): CodeError[] {
  const result = parseQuery(text, world);
  if (result.ok) throw new Error(`${text} parsed: ${JSON.stringify(result.def)}`);
  return result.errors;
}

/** The messages of a query's errors. */
function messages(text: string): string[] {
  return errors(text).map((error) => error.message);
}

// Contract §9 seed views.
const SEEDS = {
  inbox: def({
    scope: { type: 'inbox' },
    filter: { status: ['open', 'backlog'] },
    group_by: 'status',
  }),
  today: def({
    filter: { status: ['open'], date: { to: 'today' } },
    group_by: 'area',
    sort: 'date',
  }),
  week: def({
    filter: { status: ['open'], date: { to: 'today+6' } },
    group_by: 'date',
    sort: 'date',
  }),
  backlog: def({ filter: { status: ['backlog'] }, group_by: 'area' }),
  logbook: def({ filter: { status: ['done'] }, group_by: 'area', sort: '-completed_at' }),
  trash: def({ scope: { type: 'trash' }, sort: '-deleted_at' }),
};

describe('parseQuery', () => {
  test('empty text is every item, unfiltered, ungrouped, in position order', () => {
    expect(parsed('')).toEqual(def({}));
    expect(parsed('   ')).toEqual(def({}));
  });

  test('scopes: +Area, +inbox, under:, in:trash', () => {
    expect(parsed('+Home').scope).toEqual({ type: 'area', id: 'home' });
    expect(parsed('+inbox').scope).toEqual({ type: 'inbox' });
    expect(parsed('+INBOX').scope).toEqual({ type: 'inbox' });
    expect(parsed('+"Home Office"').scope).toEqual({ type: 'area', id: 'home-office' });
    expect(parsed('under:"Plan trip"').scope).toEqual({ type: 'item', id: 'trip' });
    expect(parsed('in:trash').scope).toEqual({ type: 'trash' });
    expect(parsed('In:Trash').scope).toEqual({ type: 'trash' });
  });

  test('Person + Area is an area scope with an assignee filter', () => {
    expect(parsed('+Home @Ann')).toEqual(
      def({ scope: { type: 'area', id: 'home' }, filter: { assignee: ['ann'] } }),
    );
    expect(parsed('@Dad +work')).toEqual(
      def({ scope: { type: 'area', id: 'work' }, filter: { assignee: ['dad'] } }),
    );
  });

  test('@ codes accumulate in order without duplicates; @none and @any are reserved', () => {
    expect(parsed('@Dad @Ann @dad').filter).toEqual({ assignee: ['dad', 'ann'] });
    expect(parsed('@none').filter).toEqual({ assignee: 'none' });
    expect(parsed('@ANY').filter).toEqual({ assignee: 'any' });
    expect(parsed('@"None"').filter).toEqual({ assignee: ['none-person'] });
    expect(parsed('@none @none').filter).toEqual({ assignee: 'none' });
  });

  test('@none and @any must be the only @ code', () => {
    expect(errors('@none @Ann')).toEqual([
      { start: 0, end: 5, message: "“@none” can't be combined with other people" },
    ]);
    expect(messages('@Ann @any @none')).toEqual([
      "“@any” can't be combined with other people",
      "“@none” can't be combined with other people",
    ]);
  });

  test('parsing never produces a person scope', () => {
    expect(parsed('@Ann').scope).toEqual({ type: 'all' });
  });

  test('status, group (person = assignee), and sort (-updated = -updated_at)', () => {
    expect(parsed('status:open,backlog group:person sort:-updated')).toEqual(
      def({
        filter: { status: ['open', 'backlog'] },
        group_by: 'assignee',
        sort: '-updated_at',
      }),
    );
    expect(parsed('STATUS:Done,done').filter).toEqual({ status: ['done'] });
    expect(parsed('sort:created').sort).toBe('created_at');
    expect(parsed('sort:-completed').sort).toBe('-completed_at');
    expect(parsed('sort:deleted').sort).toBe('deleted_at');
    expect(parsed('group:none sort:position')).toEqual(def({}));
  });

  test('unknown keys and values are errors; quoting makes a key plain text', () => {
    expect(errors('call re:meeting')).toEqual([
      { start: 5, end: 15, message: 'Unknown key “re:”' },
    ]);
    expect(messages('Note: x')).toEqual(['Unknown key “Note:”']);
    expect(parsed('"re:meeting" 10:30').filter).toEqual({ text: 're:meeting 10:30' });
    expect(messages('status:closed')).toEqual(['Unknown status “closed”']);
    expect(messages('group:color')).toEqual(['Unknown grouping “color”']);
    expect(messages('sort:-name')).toEqual(['Unknown sort “-name”']);
    expect(messages('in:archive')).toEqual(['Unknown scope “in:archive”; use “in:trash”']);
    expect(messages('status:')).toEqual(['“status:” needs a value']);
    expect(messages('group:area group:date')).toEqual(['Use “group:” once']);
  });

  test('more than one scope is an error on each extra scope token', () => {
    expect(errors('+Home +Work')).toEqual([
      { start: 6, end: 11, message: '“+Work” is a second scope' },
    ]);
    expect(messages('in:trash +inbox under:plan')).toEqual([
      '“+inbox” is a second scope',
      '“under:plan” is a second scope',
    ]);
    // An unresolved first scope still claims the slot.
    expect(messages('+Nowhere +Home')).toEqual([
      'No area named “Nowhere”',
      '“+Home” is a second scope',
    ]);
  });

  test('other tokens join with single spaces into the text filter, quotes removed', () => {
    expect(parsed('  buy   "oat  milk"  later ').filter).toEqual({ text: 'buy oat  milk later' });
    expect(parsed('"say \\"hi\\" \\\\ bye"').filter).toEqual({ text: 'say "hi" \\ bye' });
    expect(parsed('+Home milk @Ann eggs')).toEqual(
      def({
        scope: { type: 'area', id: 'home' },
        filter: { assignee: ['ann'], text: 'milk eggs' },
      }),
    );
    expect(parsed('""').filter).toEqual({});
  });

  test('a sigil not followed by a letter, digit, or quote is text', () => {
    expect(parsed('C++ + @ !!! a@b x+y').filter).toEqual({ text: 'C++ + @ !!! a@b x+y' });
  });

  test('a leading backslash escapes a sigil; quoting a code makes it text', () => {
    expect(parsed('\\@home \\+Home \\!today').filter).toEqual({ text: '@home +Home !today' });
    expect(parsed('"@home" "+Home"').filter).toEqual({ text: '@home +Home' });
    // A backslash elsewhere is an ordinary character.
    expect(parsed('a\\b').filter).toEqual({ text: 'a\\b' });
  });

  test('a quote without a closing quote is an ordinary character', () => {
    expect(parsed('2" pipe +Home').filter).toEqual({ text: '2" pipe' });
    expect(messages('+"Home')).toEqual(['No area named “"Home”']);
  });

  test('error offsets are UTF-16 indices of the token', () => {
    expect(errors('🙂 @Zed')).toEqual([{ start: 3, end: 7, message: 'No person named “Zed”' }]);
  });
});

describe('ref resolution', () => {
  test('an exact name beats a prefix of another name', () => {
    expect(parsed('+home').scope).toEqual({ type: 'area', id: 'home' });
    expect(parsed('@ann').filter).toEqual({ assignee: ['ann'] });
  });

  test('a bare word falls back to a unique prefix', () => {
    expect(parsed('+gard').scope).toEqual({ type: 'area', id: 'garden' });
    expect(parsed('@da').filter).toEqual({ assignee: ['dad'] });
    expect(parsed('under:plan').scope).toEqual({ type: 'item', id: 'trip' });
  });

  test('an ambiguous prefix names up to three matches', () => {
    expect(messages('+hom')).toEqual(['“hom” could be “Home” or “Home Office”']);
    expect(messages('+gar')).toEqual(['“gar” could be “Garage” or “Garden”']);
    expect(messages('+ga')).toEqual(['“ga” could be “Galas”, “Gallery”, “Garage” or 1 more']);
  });

  test('an ambiguous exact name is an error, never a prefix match', () => {
    expect(messages('+errands')).toEqual(['2 areas are named “errands”']);
    expect(messages('+"Errands"')).toEqual(['2 areas are named “Errands”']);
  });

  test('quoted refs never prefix-match and are never reserved words', () => {
    expect(messages('+"gard"')).toEqual(['No area named “gard”']);
    expect(parsed('+"inbox"').scope).toEqual({ type: 'area', id: 'inbox-area' });
    expect(parsed('+"Home Office"').scope).toEqual({ type: 'area', id: 'home-office' });
    expect(parsed('+"Say \\"hi\\""').scope).toEqual({ type: 'area', id: 'quoted' });
  });

  test('missing names, per kind', () => {
    expect(messages('+Nowhere')).toEqual(['No area named “Nowhere”']);
    expect(messages('@Zed')).toEqual(['No person named “Zed”']);
    expect(messages('under:Nope')).toEqual(['No task titled “Nope”']);
    expect(messages('under:')).toEqual(['“under:” needs a value']);
  });

  test('names resolve among rows not in Trash; id: reaches Trash in queries', () => {
    expect(messages('+Old')).toEqual(['No area named “Old”']);
    expect(messages('under:Scrap')).toEqual(['No task titled “Scrap”']);
    expect(messages('@Gone')).toEqual(['No person named “Gone”']);
    expect(parsed('+id:old').scope).toEqual({ type: 'area', id: 'old' });
    expect(parsed('under:id:scrap').scope).toEqual({ type: 'item', id: 'scrap' });
    expect(parsed('@id:gone').filter).toEqual({ assignee: ['gone'] });
    expect(parsed('+id:home').scope).toEqual({ type: 'area', id: 'home' });
    expect(messages('+id:ghost')).toEqual(['No area with id “ghost”']);
    expect(messages('@id:')).toEqual(['Add an id after “id:”']);
  });
});

describe('date codes in queries', () => {
  const cases: [string, ViewDef['filter']['date']][] = [
    ['!today', { from: 'today', to: 'today' }],
    ['!Tomorrow', { from: 'today+1', to: 'today+1' }],
    ['!yesterday', { from: 'today-1', to: 'today-1' }],
    ['!week_start', { from: 'week_start', to: 'week_start' }],
    ['!WEEK_END', { from: 'week_end', to: 'week_end' }],
    ['!2026-12-25', { from: '2026-12-25', to: '2026-12-25' }],
    ['!2028-02-29', { from: '2028-02-29', to: '2028-02-29' }],
    ['!+3', { from: 'today+3', to: 'today+3' }],
    ['!+3d', { from: 'today+3', to: 'today+3' }],
    ['!+3days', { from: 'today+3', to: 'today+3' }],
    ['!+3 days', { from: 'today+3', to: 'today+3' }],
    ['!+1 DAY', { from: 'today+1', to: 'today+1' }],
    ['!-2w', { from: 'today-14', to: 'today-14' }],
    ['!+1 week', { from: 'today+7', to: 'today+7' }],
    ['!+2weeks', { from: 'today+14', to: 'today+14' }],
    ['!+0', { from: 'today', to: 'today' }],
    ['!-0d', { from: 'today', to: 'today' }],
    ['!..today', { to: 'today' }],
    ['!today..', { from: 'today' }],
    ['!week_start..+2w', { from: 'week_start', to: 'today+14' }],
    ['!-1..+1 days', { from: 'today-1', to: 'today+1' }],
    ['!2026-12-01..2026-12-31', { from: '2026-12-01', to: '2026-12-31' }],
    ['!none', 'none'],
    ['!ANY', 'any'],
  ];
  for (const [code, date] of cases) {
    test(`${code}`, () => {
      expect(parsed(code)).toEqual(def({ filter: { date } }));
    });
  }

  test('the unit word is taken only after a bare ±N', () => {
    expect(parsed('!+3d days').filter).toEqual({
      date: { from: 'today+3', to: 'today+3' },
      text: 'days',
    });
    expect(parsed('!today days').filter.text).toBe('days');
    expect(parsed('!+3 fortnights').filter.text).toBe('fortnights');
  });

  test('invalid dates and calendar days are errors naming the token', () => {
    expect(errors('x !2026-02-30')).toEqual([
      { start: 2, end: 13, message: '“!2026-02-30” is not a date' },
    ]);
    expect(messages('!2026-13-01')).toEqual(['“!2026-13-01” is not a date']);
    expect(messages('!someday')).toEqual(['“!someday” is not a date']);
    expect(messages('!..')).toEqual(['“!..” is not a date']);
    expect(messages('!a..b..c')).toEqual(['“!a..b..c” is not a date']);
    expect(messages('!+100000')).toEqual(['“!+100000” is not a date']);
    expect(messages('!+14286 weeks')).toEqual(['“!+14286 weeks” is not a date']);
    expect(messages('!3d')).toEqual(['“!3d” is not a date']);
  });

  test('one date per query', () => {
    expect(messages('!today !+1 week')).toEqual(['“!+1 week” is a second date']);
  });
});

describe('formatQuery', () => {
  test('seed views in canonical text', () => {
    expect(formatQuery(SEEDS.inbox, world)).toBe('+inbox status:open,backlog group:status');
    expect(formatQuery(SEEDS.today, world)).toBe('status:open !..today group:area sort:date');
    expect(formatQuery(SEEDS.week, world)).toBe('status:open !..+6d group:date sort:date');
    expect(formatQuery(SEEDS.backlog, world)).toBe('status:backlog group:area');
    expect(formatQuery(SEEDS.logbook, world)).toBe('status:done group:area sort:-completed');
    expect(formatQuery(SEEDS.trash, world)).toBe('in:trash sort:-deleted');
  });

  test('focus views; a person scope writes @Person', () => {
    expect(formatQuery(areaFocusView('home'), world)).toBe(
      '+Home status:open,backlog group:status',
    );
    expect(formatQuery(itemFocusView('trip', world), world)).toBe(
      'under:"Plan trip" status:open,backlog group:status',
    );
    expect(formatQuery(personFocusView('ann'), world)).toBe(
      '@Ann status:open,backlog group:area sort:date',
    );
  });

  test('every scope; all with an empty filter is empty text', () => {
    expect(formatQuery(def({}), world)).toBe('');
    expect(formatQuery(def({ scope: { type: 'inbox' } }), world)).toBe('+inbox');
    expect(formatQuery(def({ scope: { type: 'trash' } }), world)).toBe('in:trash');
    expect(formatQuery(def({ scope: { type: 'area', id: 'work' } }), world)).toBe('+Work');
    expect(formatQuery(def({ scope: { type: 'item', id: 'tickets' } }), world)).toBe(
      'under:"Buy tickets"',
    );
    expect(formatQuery(def({ scope: { type: 'person', id: 'dad' } }), world)).toBe('@Dad');
  });

  test('canonical order: scope, @ list, status, date, group, sort, text', () => {
    const full = def({
      scope: { type: 'area', id: 'home' },
      filter: {
        text: 'milk',
        date: { from: 'today+1', to: 'today+1' },
        status: ['done', 'open'],
        assignee: ['dad', 'ann', 'dad'],
      },
      group_by: 'assignee',
      sort: '-updated_at',
    });
    expect(formatQuery(full, world)).toBe(
      '+Home @Dad @Ann status:open,done !tomorrow group:person sort:-updated milk',
    );
    expect(formatQuery(def({ filter: { assignee: 'none' } }), world)).toBe('@none');
    expect(formatQuery(def({ filter: { assignee: 'any' } }), world)).toBe('@any');
  });

  test('refs: bare, quoted, or id:', () => {
    const scoped = (id: string) => formatQuery(def({ scope: { type: 'area', id } }), world);
    expect(scoped('home-office')).toBe('+"Home Office"');
    expect(scoped('inbox-area')).toBe('+"Inbox"');
    expect(scoped('quoted')).toBe('+"Say \\"hi\\""');
    expect(scoped('errands-1')).toBe('+id:errands-1');
    expect(scoped('old')).toBe('+id:old');
    expect(scoped('ghost')).toBe('+id:ghost');
    expect(formatQuery(def({ filter: { assignee: ['none-person', 'gone'] } }), world)).toBe(
      '@"None" @id:gone',
    );
    expect(formatQuery(itemFocusView('scrap', world), world)).toBe(
      'under:id:scrap status:open,backlog group:status',
    );
  });

  test('dates as codes', () => {
    const dated = (date: ViewDef['filter']['date']) =>
      formatQuery(def({ filter: { date } }), world);
    expect(dated({ from: 'today-1', to: 'today-1' })).toBe('!yesterday');
    expect(dated({ from: 'today+0', to: 'today' })).toBe('!today');
    expect(dated({ to: 'today+3' })).toBe('!..+3d');
    expect(dated({ from: 'today-7', to: 'today' })).toBe('!-7d..today');
    expect(dated({ from: 'week_start' })).toBe('!week_start..');
    expect(dated({ from: '2026-12-01', to: '2026-12-31' })).toBe('!2026-12-01..2026-12-31');
    expect(dated({})).toBe('!any');
    expect(dated('none')).toBe('!none');
  });

  test('text stays bare when it reads back the same, else one quoted string', () => {
    const texted = (text: string) => formatQuery(def({ filter: { text } }), world);
    expect(texted('buy milk')).toBe('buy milk');
    expect(texted('C++ !!!')).toBe('C++ !!!');
    expect(texted('@home')).toBe('"@home"');
    expect(texted('re: meeting')).toBe('"re: meeting"');
    expect(texted('a  b')).toBe('"a  b"');
    expect(texted('say "hi"')).toBe('"say \\"hi\\""');
    expect(texted('\\@home')).toBe('"\\\\@home"');
  });
});

describe('round trip: parseQuery(formatQuery(def)) is the same view', () => {
  const defs: ViewDef[] = [
    ...Object.values(SEEDS),
    areaFocusView('home'),
    areaFocusView('home-office'),
    areaFocusView('inbox-area'),
    areaFocusView('errands-2'),
    areaFocusView('quoted'),
    areaFocusView('old'),
    itemFocusView('trip', world),
    itemFocusView('tickets', world),
    itemFocusView('scrap', world),
    personFocusView('ann'),
    personFocusView('none-person'),
    personFocusView('gone'),
    def({ scope: { type: 'person', id: 'dad' }, filter: { assignee: 'any' } }),
    def({ scope: { type: 'person', id: 'dad' }, filter: { assignee: ['ann', 'dad'] } }),
    def({
      scope: { type: 'area', id: 'home' },
      filter: { assignee: ['ann', 'dad'], text: '@not a code' },
    }),
    def({ filter: { assignee: 'none', date: 'none', text: 'C++ +' }, group_by: 'status' }),
    def({ filter: { assignee: 'any', date: 'any', status: ['done'] }, sort: 'completed_at' }),
    def({ filter: { date: { from: 'week_start', to: 'today+14' } }, sort: '-title' }),
    def({ filter: { date: { from: '2026-12-01' } }, sort: '-created_at' }),
    def({ filter: { date: { from: 'today+3', to: 'today+3' }, text: 'days' } }),
    def({ filter: { date: { to: 'today+0' } } }),
    def({ filter: { text: 'status:open' } }),
    def({ filter: { text: '!today +inbox' } }),
    def({ filter: { text: '\\@home' } }),
    def({ filter: { text: ' padded ' } }),
    def({ filter: { text: '"quoted" \\ back' } }),
    def({ scope: { type: 'trash' }, filter: { text: 'old' }, sort: '-deleted_at' }),
    def({ scope: { type: 'inbox' }, filter: { status: ['open', 'backlog'] }, group_by: 'date' }),
  ];
  for (const original of defs) {
    const text = formatQuery(original, world);
    test(text || '(empty)', () => {
      const result = parseQuery(text, world);
      expect(result).toMatchObject({ ok: true });
      if (result.ok) expect(sameViewDef(result.def, original)).toBe(true);
    });
  }

  test('a parse result always passes validateViewDef', () => {
    const result = parseQuery('+Home @Ann @Dad status:open !..+1w group:date x', world);
    expect(result.ok).toBe(true);
    if (result.ok) expect(validateViewDef(result.def)).toEqual({ ok: true, def: result.def });
  });
});

describe('sameViewDef', () => {
  test('a person scope equals all with that person as the assignee filter', () => {
    const scoped = def({ scope: { type: 'person', id: 'ann' }, filter: { status: ['open'] } });
    expect(sameViewDef(scoped, def({ filter: { status: ['open'], assignee: ['ann'] } }))).toBe(
      true,
    );
    expect(sameViewDef(scoped, def({ filter: { status: ['open'] } }))).toBe(false);
    expect(
      sameViewDef(
        def({ scope: { type: 'person', id: 'ann' }, filter: { assignee: 'none' } }),
        def({ filter: { assignee: 'none' } }),
      ),
    ).toBe(false);
  });

  test('lists compare as sets', () => {
    expect(
      sameViewDef(
        def({ filter: { status: ['open', 'done'], assignee: ['b', 'a'] } }),
        def({ filter: { assignee: ['a', 'b', 'a'], status: ['done', 'open'] } }),
      ),
    ).toBe(true);
    expect(sameViewDef(def({ filter: { status: [] } }), def({}))).toBe(false);
  });

  test('dates compare normalised; absent and empty keys do not matter', () => {
    expect(
      sameViewDef(
        def({ filter: { date: { from: 'today+0', to: 'today-0' } } }),
        def({ filter: { date: { to: 'today', from: 'today' } } }),
      ),
    ).toBe(true);
    expect(sameViewDef(def({ filter: { date: {} } }), def({ filter: { date: 'any' } }))).toBe(true);
    expect(sameViewDef(def({ filter: { text: '' } }), def({}))).toBe(true);
    expect(
      sameViewDef(def({ filter: { date: { to: 'today' } } }), def({ filter: { date: 'any' } })),
    ).toBe(false);
  });

  test('scope, group_by, sort, and text must match', () => {
    expect(sameViewDef(def({ group_by: 'area' }), def({}))).toBe(false);
    expect(sameViewDef(def({ sort: '-position' }), def({}))).toBe(false);
    expect(sameViewDef(def({ filter: { text: 'a' } }), def({ filter: { text: 'A' } }))).toBe(false);
    expect(sameViewDef(def({ scope: { type: 'area', id: 'a' } }), def({}))).toBe(false);
  });
});
