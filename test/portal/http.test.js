import { expect, test } from 'vitest';
import { Hono } from 'hono';
import { readForm, readFormValues } from '../../src/portal/http.js';

async function readFormFrom(body, headers) {
    const app = new Hono();
    app.post('/', async (c) => c.json([...(await readForm(c))]));
    const response = await app.request('/', { method: 'POST', body, headers });
    return response.json();
}

test('readForm parses URL-encoded bodies into a Map of text', async () => {
    const fields = await readFormFrom('a=1&b=two+words', { 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(fields).toEqual([['a', '1'], ['b', 'two words']]);
});

test('readForm leaves out files and reads nothing from other content types', async () => {
    const multipart = new FormData();
    multipart.append('a', '1');
    multipart.append('file', new File(['x'], 'x.txt'));
    expect(await readFormFrom(multipart)).toEqual([['a', '1']]);
    expect(await readFormFrom('{"a":"1"}', { 'Content-Type': 'application/json' })).toEqual([]);
});

test('readFormValues returns every value of a repeated field, and an empty array when it is missing', async () => {
    const app = new Hono();
    app.post('/', async (c) => c.json(await readFormValues(c, 'feature')));
    const send = (body) => app.request('/', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }).then((response) => response.json());
    expect(await send('feature=a&feature=b&other=c')).toEqual(['a', 'b']);
    expect(await send('feature=a')).toEqual(['a']);
    expect(await send('other=c')).toEqual([]);
});

test('readFormValues leaves out files from a multipart form', async () => {
    const app = new Hono();
    app.post('/', async (c) => c.json(await readFormValues(c, 'feature')));
    const multipart = new FormData();
    multipart.append('feature', 'a');
    multipart.append('feature', new File(['x'], 'x.txt'));
    multipart.append('feature', 'b');
    const response = await app.request('/', { method: 'POST', body: multipart });
    expect(await response.json()).toEqual(['a', 'b']);
    const onlyFile = new FormData();
    onlyFile.append('feature', new File(['x'], 'x.txt'));
    expect(await (await app.request('/', { method: 'POST', body: onlyFile })).json()).toEqual([]);
});
