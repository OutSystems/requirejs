const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const TIMEOUT_MS = 2000;

function loadRequire(file) {
    const context = vm.createContext({ setTimeout, clearTimeout });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'), context);
    return context;
}

function configure(context, json) {
    context.json = json;
    vm.runInContext('require.config(JSON.parse(json))', context);
}

async function failToLoad(context, modules, entry, failedId, { useErrback = false } = {}) {
    const errors = [];
    let loader;
    context.requirejs.load = (requireContext) => { loader = requireContext; };
    const onError = (error) => errors.push(error);
    context.requirejs.onError = useErrback ? assert.fail : onError;
    Object.entries(modules).forEach(([id, deps]) => context.define(id, deps, () => {}));
    context.require([entry], () => {}, useErrback ? onError : undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));

    context.fail = () => loader.onScriptError({
        type: 'error',
        currentTarget: { getAttribute: () => failedId, removeEventListener() {} }
    });
    vm.runInContext('fail()', context, { timeout: TIMEOUT_MS });
    return errors.map((error) => ({
        type: error.requireType,
        modules: [...error.requireModules],
        parents: [...error.parentModules]
    }));
}

['require.js', 'require.min.js'].forEach((file) => {
    describe(file, () => {
        [
            '{"__proto__":{"polluted":1}}',
            '{"config":{"m":{"__proto__":{"polluted":1}}}}',
            '{"map":{"__proto__":{"polluted":1}}}',
            '{"map":{"*":{"__proto__":{"polluted":1}}}}',
            '{"config":{"constructor":{"prototype":{"polluted":1}}}}'
        ].forEach((json) => {
            test(`config ${json} does not change other objects`, () => {
                // Arrange
                const context = loadRequire(file);

                // Act
                configure(context, json);

                // Assert
                assert.equal(vm.runInContext('({}).polluted', context), undefined);
                assert.equal(vm.runInContext('Object.polluted', context), undefined);
            });
        });

        test('config keeps safe nested values', () => {
            // Arrange
            const context = loadRequire(file);

            // Act
            configure(context, '{"map":{"*":{"a":"b"}},"config":{"m":{"size":"large"}}}');

            // Assert
            const { config } = context.requirejs.s.contexts._;
            assert.equal(config.map['*'].a, 'b');
            assert.equal(config.config.m.size, 'large');
        });

        test('failed load reports the chain of parent modules', async () => {
            // Arrange
            const context = loadRequire(file);

            // Act
            const errors = await failToLoad(context, { A: ['B'], B: ['C'] }, 'A', 'C');

            // Assert
            assert.deepEqual(errors, [{ type: 'scripterror', modules: ['C'], parents: ['B', 'A'] }]);
        });

        test('failed load in a circular dependency reports each parent once', async () => {
            // Arrange
            const context = loadRequire(file);

            // Act
            const errors = await failToLoad(context, { A: ['B', 'C'], B: ['A'] }, 'A', 'C');

            // Assert
            assert.deepEqual(errors, [{ type: 'scripterror', modules: ['C'], parents: ['A', 'B'] }]);
        });

        test('failed load in a circular dependency calls the error callback once', async () => {
            // Arrange
            const context = loadRequire(file);

            // Act
            const errors = await failToLoad(context, { A: ['B', 'C'], B: ['A'] }, 'A', 'C', { useErrback: true });

            // Assert
            assert.deepEqual(errors, [{ type: 'scripterror', modules: ['C'], parents: ['A', 'B'] }]);
        });
    });
});
