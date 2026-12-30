import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL('../src/email/black_list.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm',
});
const { isBlocked } = await import('data:text/javascript;base64,' +
    Buffer.from(outputFiles[0].contents).toString('base64'));

const sender = 'Alice@example.invalid';
const kv = rules => ({
    async get(key, type) {
        assert.equal(key, 'temp-mail-email-black-list');
        assert.equal(type, 'json');
        return rules;
    },
});

for (const source of ['environment', 'KV']) {
    for (const [name, rules, expected] of [
        ['exact address', [sender], true],
        ['substring', ['lice@'], true],
        ['mixed case and padding', ['  ALICE@EXAMPLE.INVALID\t'], true],
        ['trailing empty item', ['other.invalid', ''], false],
        ['empty and whitespace items', ['', '  ', ''], false],
        ['valid item after blanks', ['', ' ', ' EXAMPLE.invalid '], true],
        ['unrelated rule', ['other.invalid'], false],
    ]) {
        test(source + ': ' + name, async () => {
            const env = source === 'KV' ? { KV: kv(rules) } : { BLACK_LIST: rules.join(',') };
            assert.equal(await isBlocked(sender, env), expected);
        });
    }
}

test('absent settings and missing KV data allow mail', async () => {
    assert.equal(await isBlocked(sender, {}), false);
    assert.equal(await isBlocked(sender, { KV: kv(null) }), false);
});

test('ignore non-string KV items', async () => {
    assert.equal(await isBlocked('null@example.invalid', { KV: kv([null, 1]) }), false);
});

test('fall through to KV when environment misses', async () => {
    assert.equal(await isBlocked(sender, { BLACK_LIST: 'other.invalid', KV: kv(['Alice']) }), true);
});

test('environment hit skips KV', async () => {
    const KV = { get: () => assert.fail('unexpected KV read') };
    assert.equal(await isBlocked(sender, { BLACK_LIST: 'Alice', KV }), true);
});
