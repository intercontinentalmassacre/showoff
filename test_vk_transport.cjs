const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plugin = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
const title = 'Кухня + соль & перец';
const guestToken = 'test+key/with=reserved&characters';

// Start a movie search through the registered component and inspect exactly what
// Lampa.Reguest.native receives. Android treats an object body as JSON.
function startSearch(personalToken, preferredSource) {
    const calls = [];
    let Component;
    const element = {
        addClass() { return this; },
        empty() { return this; },
        append() { return this; },
        on() { return this; },
        text() { return this; },
        find() { return this; }
    };
    const $ = () => element;
    $.trim = str => str.trim();
    $.param = fields => new URLSearchParams(fields).toString();
    $.Deferred = () => ({
        promise: extras => Object.assign(extras, {
            done() { return this; }, fail() { return this; }, always() { return this; }
        })
    });
    const Lampa = {
        Reguest: class {
            timeout() {}
            native(url, success, failure, body) { calls.push({url, body, success}); }
        },
        Storage: {get: key => key === 'showoff_preferred_source' ? preferredSource : ''},
        Listener: {follow() {}},
        SettingsApi: {addComponent() {}, addParam() {}},
        Component: {add(name, ctor) { Component = ctor; }},
        Scroll: class { render() { return element; } body() { return element; } append() {} minus() {} },
        Explorer: class { render() { return element; } appendFiles() {} appendHead() {} }
    };
    vm.runInNewContext(plugin, {
        window: {appready: true}, Lampa, $, localStorage: {getItem: () => personalToken}
    });
    new Component({search: title}).create();
    if (preferredSource !== 'vk') {
        const rutube = calls.shift();
        assert.equal(new URL(rutube.url).hostname, 'rutube.ru');
        assert.equal(rutube.body, false);
    }
    return calls;
}

function checkGuestSearch(calls) {
    const login = calls.shift();
    assert.equal(new URL(login.url).searchParams.get('act'), 'get_anonym_token');
    assert.equal(typeof login.body, 'string');
    assert.ok(new URLSearchParams(login.body).has('client_id'));
    login.success({type: 'okay', data: {access_token: guestToken, expired_at: 4e9}});
    const search = calls.shift();
    assert.equal(new URL(search.url).pathname, '/method/catalog.getVideoSearchWeb2');
    assert.equal(typeof search.body, 'string');
    const fields = new URLSearchParams(search.body);
    assert.equal(fields.get('q'), title);
    assert.equal(fields.get('access_token'), guestToken);
    assert.equal(calls.length, 0);
}

test('VK guest login and search reach the Android bridge as form data', () => {
    checkGuestSearch(startSearch(''));
});

test('a saved source limits movie searches before the first network request', () => {
    assert.deepEqual(startSearch('', 'rutube'), []);
    checkGuestSearch(startSearch('', 'vk'));
    checkGuestSearch(startSearch('', 'unrecognized'));
});

test('a rejected personal token falls back to public search', () => {
    const calls = startSearch('stale-example');
    const personal = calls.shift();
    assert.equal(new URL(personal.url).pathname, '/method/video.search');
    assert.equal(typeof personal.body, 'string');
    personal.success({error: {error_code: 5}});
    checkGuestSearch(calls);
});
