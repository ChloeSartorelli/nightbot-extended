import { expect, test } from 'vitest';
import { RESERVED_COMMUNITY_PATHS } from '../../src/portal/slugs.js';
import { actions, buildRegistry, features } from '../../src/features/index.js';

const help = {
    usage: '!one <text>',
    description: 'Does one thing.',
    examples: [{ input: '!one hi', reply: 'ok' }],
};
const action = { modOnly: false, run: async () => 'ok', ...help };

// A feature "a" with one command made from `fields`.
function featureWith(fields) {
    return [{ id: 'a', label: 'A', commands: { one: { ...action, ...fields } } }];
}

test('the real registry has the quotes, clip, and uwu features and their commands', () => {
    expect(features.quotes.id).toBe('quotes');
    expect(features.clip.id).toBe('clip');
    expect(features.uwu.id).toBe('uwu');
    expect(Object.keys(actions).sort()).toEqual(['addquote', 'clip', 'delquote', 'editquote', 'quote', 'uwu']);
    expect(actions.quote.run).toBe(features.quotes.commands.quote.run);
});

test('buildRegistry collects features by id and commands by name', () => {
    const a = { id: 'alpha', label: 'A', commands: { one: action } };
    const b = { id: 'beta', label: 'B', commands: { two: action, three: action } };
    const registry = buildRegistry([a, b]);
    expect(registry.features.alpha).toBe(a);
    expect(registry.features.beta).toBe(b);
    expect(Object.keys(registry.actions)).toEqual(['one', 'two', 'three']);
});

test('each command records the feature that owns it, without changing the feature', () => {
    const a = { id: 'alpha', label: 'A', commands: { one: action } };
    const b = { id: 'beta', label: 'B', commands: { two: action } };
    const registry = buildRegistry([a, b]);
    expect(registry.actions.one.featureId).toBe('alpha');
    expect(registry.actions.two.featureId).toBe('beta');
    expect(registry.actions.one.run).toBe(action.run);
    expect(action).not.toHaveProperty('featureId');
});

test('a feature without commands or portal pages is allowed', () => {
    expect(Object.keys(buildRegistry([{ id: 'plain', label: 'Plain' }]).actions)).toEqual([]);
});

test('two features with the same action name are refused', () => {
    const list = [
        { id: 'a', label: 'A', commands: { dup: action } },
        { id: 'b', label: 'B', commands: { dup: action } },
    ];
    expect(() => buildRegistry(list)).toThrow(/"dup" is used more than once/);
});

test.each(['Quote', 'add quote', 'a&b=c', 'a#b', ''])('the command name %j is refused', (name) => {
    const list = [{ id: 'a', label: 'A', commands: { [name]: action } }];
    expect(() => buildRegistry(list)).toThrow(/must match/);
});

test('a duplicate feature id is refused', () => {
    const list = [{ id: 'a', label: 'A' }, { id: 'a', label: 'Other' }];
    expect(() => buildRegistry(list)).toThrow(/"a" is used more than once/);
});

test('the reserved id "people" is refused', () => {
    expect(() => buildRegistry([{ id: 'people', label: 'P' }])).toThrow(/reserved/);
});

test('ids that do not match [a-z0-9-]{1,32} are refused', () => {
    for (const id of ['', 'UPPER', 'has space', 'a_b', 'a/b', '../x', 'a'.repeat(33), undefined, 5, '__proto__']) {
        expect(() => buildRegistry([{ id, label: 'x' }])).toThrow(/must match/);
    }
});

test("a command's platforms must be a non-empty list of provider ids without repeats", () => {
    for (const platforms of [[], 'twitch', [1], null, ['Twitch'], ['twich'], ['twitch', 'twitch'], ['constructor']]) {
        expect(() => buildRegistry(featureWith({ platforms }))).toThrow(/Command "one" platforms/);
    }
});

test("a command's platforms can be left out or list provider ids", () => {
    expect(() => buildRegistry(featureWith({ platforms: ['twitch'] }))).not.toThrow();
    expect(() => buildRegistry(featureWith({ platforms: ['twitch', 'discord'] }))).not.toThrow();
    expect(() => buildRegistry(featureWith({}))).not.toThrow();
});

test('a command must have a boolean modOnly', () => {
    for (const modOnly of [undefined, 'true', 1, null]) {
        expect(() => buildRegistry(featureWith({ modOnly }))).toThrow(/boolean modOnly/);
    }
});

test('a command must have a run function', () => {
    for (const run of [undefined, 'x', {}, null]) {
        expect(() => buildRegistry(featureWith({ run }))).toThrow(/run function/);
    }
});

test('a command must have a usage and a description', () => {
    for (const field of ['usage', 'description']) {
        for (const value of [undefined, '', 5, null]) {
            expect(() => buildRegistry(featureWith({ [field]: value }))).toThrow(new RegExp(`${field} string`));
        }
    }
});

test('a command must have examples that are a list of { input, reply } strings', () => {
    const bad = [undefined, 'x', {}, [{ input: 'a' }], [{ reply: 'a' }], [{ input: 1, reply: 'a' }], [null]];
    for (const examples of bad) {
        expect(() => buildRegistry(featureWith({ examples }))).toThrow(/examples list/);
    }
    expect(() => buildRegistry(featureWith({ examples: [] }))).not.toThrow();
});

test('a command query is optional, but must be a non-empty string when present', () => {
    expect(() => buildRegistry(featureWith({ query: 'id=$(querystring)' }))).not.toThrow();
    for (const query of ['', 5, null]) {
        expect(() => buildRegistry(featureWith({ query }))).toThrow(/query/);
    }
});

test('the help fields of each command are kept in the registry', () => {
    const { actions } = buildRegistry(featureWith({ query: 'x=$(querystring)' }));
    expect(actions.one).toMatchObject({ ...help, query: 'x=$(querystring)' });
});

test('portal must be a function when it is present', () => {
    for (const portal of [{}, { handle: async () => null }, 'x', null]) {
        expect(() => buildRegistry([{ id: 'a', label: 'A', portal }])).toThrow(/portal must be a function/);
    }
    expect(() => buildRegistry([{ id: 'a', label: 'A', portal: () => {} }])).not.toThrow();
});

test('availableWhenOff is optional, and a list of GET or POST routes is accepted', () => {
    for (const availableWhenOff of [undefined, [], ['POST /remove'], ['GET /other-page', 'POST /a/b-c/1']]) {
        expect(() => buildRegistry([{ id: 'a', label: 'A', portal: () => {}, availableWhenOff }])).not.toThrow();
    }
});

test.each([
    ['a string', 'POST /remove'],
    ['null', null],
    ['an object', { 0: 'POST /remove' }],
    ['a list with a number', [5]],
    ['a list with an array that looks like a route', [['POST /remove']]],
    ['a method that is not GET or POST', ['DELETE /remove']],
    ['a lower-case method', ['post /remove']],
    ['no space', ['POST/remove']],
    ['no leading slash', ['POST remove']],
    ['an upper-case letter', ['POST /Remove']],
    ['a query string', ['GET /remove?x=1']],
    ['a route with a trailing space', ['POST /remove ']],
    ['a route with a newline', ['POST /remove\nGET /']],
    ['an empty string', ['']],
])('availableWhenOff is refused when it is %s', (name, availableWhenOff) => {
    expect(() => buildRegistry([{ id: 'a', label: 'A', portal: () => {}, availableWhenOff }])).toThrow(/availableWhenOff/);
});

test('every name the portal reserves is refused as an id', () => {
    for (const id of RESERVED_COMMUNITY_PATHS) {
        expect(() => buildRegistry([{ id, label: 'x' }])).toThrow(/reserved/);
    }
});
